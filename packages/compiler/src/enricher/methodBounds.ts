import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { withoutOverloadSuffix } from "../helpers/names"
import type { CheckedConformance } from "./conformanceChecks"
import { protocolGrants } from "./conformanceSolving"
import type { Enrichment } from "./enrichment"
import {
	describeProtocol,
	impliedTargetBounds,
	type MethodGenericSplit,
	methodGenericSplits,
	resolveType,
} from "./resolvers"
import { refuseDuplicateTypeParameters } from "./typeParameters"
import {
	reportListedMethodBound,
	reportUnknownMethodWhereGeneric,
} from "./whereGenerics"

// The bounds a Namespace's Methods put on its Type Parameters, refused where
// malformed and threaded into the Methods they reach. See "Method bounds on
// Namespace Type Parameters" in DEVELOPMENT.md.

// Refuses the two entries a Method may write against a Namespace Type Parameter
// that are no bound. See "Method bounds on Namespace Type Parameters" in
// DEVELOPMENT.md.
export function refuseMalformedMethodBounds(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	diagnostics: Diagnostics,
): void {
	// Every Method, generic Namespace or not, checked per form: two Overloads
	// may each name `Item`.
	for (let method of Object.values(node.methods)) {
		for (let form of methodGenericForms(method)) {
			refuseDuplicateTypeParameters(form, diagnostics)
		}
	}

	let declared = new Map(
		type.generics.map((generic) => [generic.name, generic] as const),
	)

	for (let [methodName, method] of Object.entries(node.methods)) {
		// One report per Parameter per Method, across the forms of an Overload
		// set and across a list that names it twice.
		let reported = new Set<string>()

		for (let form of methodGenericForms(method)) {
			for (let entry of form) {
				if (
					entry.inWhereClause === true &&
					!declared.has(entry.name.content) &&
					!form.some(
						(other) =>
							other !== entry &&
							other.name.content === entry.name.content,
					)
				) {
					reportUnknownMethodWhereGeneric(
						entry,
						form,
						type,
						diagnostics,
					)
				}
			}
		}

		for (let entry of methodGenericEntries(method)) {
			let parameter = entry.name.content

			if (!declared.has(parameter) || reported.has(parameter)) {
				continue
			}

			reported.add(parameter)

			if (entry.inWhereClause !== true && entry.bounds.length > 0) {
				reportListedMethodBound(entry, methodName, diagnostics)

				continue
			}

			if (entry.bounds.length === 0) {
				// Nothing can bind this entry, since the receiver binds the
				// Namespace's Parameter. Where the body needs a bound, dropping
				// the entry raises `unsatisfied-bound`, which names the
				// Protocol.
				diagnostics.reportError(
					`'${parameter}' is already this Namespace's Type Parameter`,
					entry.position,
					{
						code: "shadowed-type-parameter",
						labels: [
							primary(
								entry.position,
								`'${node.name.content}' declares '${parameter}' already`,
							),
						],
						notes: [
							`'${parameter}' is worked out from the receiver at every call to '${methodName}', so a second one here could only shadow it — and nothing would ever bind that.`,
						],
						helps: [
							`Drop '${parameter}' from '${methodName}'s Type Parameters.`,
						],
						data: {
							kind: "shadowed-type-parameter" as const,
							parameter,
						},
					},
				)
			}
		}
	}
}
// Every `<…>` list a Namespace Method writes, one per form.

export function methodGenericForms(
	method: parser.NamespaceMethods[string],
): Array<Array<parser.GenericDeclarationNode>> {
	switch (method.nodeType) {
		case "SimpleMethod":
		case "StaticMethod":
			return [method.method.value.generics]
		case "SimpleMethodSignature":
		case "StaticMethodSignature":
			return [method.signature.generics]
		default:
			return method.methods.map((overload) =>
				overload.nodeType === "NativeMethodSignature"
					? overload.generics
					: overload.value.generics,
			)
	}
}
// Every `<…>` entry a Namespace Method writes, across all its forms.

export function methodGenericEntries(
	method: parser.NamespaceMethods[string],
): Array<parser.GenericDeclarationNode> {
	switch (method.nodeType) {
		case "SimpleMethod":
		case "StaticMethod":
			return method.method.value.generics
		case "SimpleMethodSignature":
		case "StaticMethodSignature":
			return method.signature.generics
		default:
			return method.methods.flatMap((overload) =>
				overload.nodeType === "NativeMethodSignature"
					? overload.generics
					: overload.value.generics,
			)
	}
}
// Threads per-Method and conditional conformance bounds into the Methods they
// reach, and answers the Generic Declarations to inject into their typed Nodes.
// See "Method bounds on Namespace Type Parameters" in DEVELOPMENT.md.

export function weaveMethodBounds(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	checkedConformances: Array<CheckedConformance>,
	enrichment: Enrichment,
	conflicts: "reported" | "silent",
): Map<string, Array<Array<common.typed.GenericDeclarationNode>>> {
	let { scope } = enrichment

	// Which Namespace Type Parameter each Method treats as bound, one map per
	// Overload, keyed by Method name. The Overload index orders the retained
	// Type, the typed Node and the witness list alike.
	let methodBounds = new Map<string, Array<Map<string, string>>>()
	// The Type Parameters whose entry a `where` condition wrote, which a
	// weaker condition may replace.
	let conditionBounds = new WeakMap<Map<string, string>, Set<string>>()
	let splitsOf = new Map<string, Array<MethodGenericSplit>>()

	let boundsFor = (methodName: string): Array<Map<string, string>> => {
		let existing = methodBounds.get(methodName)

		if (existing !== undefined) {
			return existing
		}

		let methodNode = node.methods[methodName]
		let splits =
			methodNode === undefined
				? []
				: methodGenericSplits(methodNode, type.generics, enrichment)

		splitsOf.set(methodName, splits)

		// Seeded from the Method's own bounds and those its target Type
		// implies, so a conflicting condition is reported rather than
		// overwriting one.
		let implied = impliedTargetBounds(node, enrichment)
		let bounds = splits.map(
			(split) => new Map([...implied, ...split.bounds]),
		)

		methodBounds.set(methodName, bounds)

		return bounds
	}

	// Per-Method bounds first, since a Method that fulfils no conformance needs
	// them too.
	for (let methodName of Object.keys(node.methods)) {
		boundsFor(methodName)
	}

	// A conformance that passed its check grants every bound its fulfilling
	// Methods carry, so two bounds meeting here grant one another. A silent
	// pass keeps the first. INVARIANT: a reporting pass never meets a pair
	// where neither grants the other.
	let refuseConflict = (
		methodName: string,
		generic: string,
		existing: string,
		wanted: string,
	) => {
		if (conflicts === "silent") {
			return
		}

		throw new Error(
			`Method '${methodName}' meets '${generic} is ${existing}' and '${generic} is ${wanted}', which the conformance check let through`,
		)
	}

	for (let conformance of checkedConformances) {
		if (conformance.conditions.length === 0) {
			continue
		}

		// The values are emitted names, which carry an overloaded fulfiller's
		// suffix.
		let fulfillingMethods = new Set(
			Object.values(conformance.methodMap).map(withoutOverloadSuffix),
		)

		for (let methodName of fulfillingMethods) {
			for (let bounds of boundsFor(methodName)) {
				for (let condition of conformance.conditions) {
					let existing = bounds.get(condition.generic)

					// Each conformance hands the Method its own condition's
					// witness, so the Method takes the weakest bound every
					// condition grants. A bound the Method or its target
					// carries stands as it is.
					if (
						existing !== undefined &&
						existing !== condition.protocol &&
						protocolGrants(condition.protocol, existing, scope)
					) {
						continue
					}

					if (
						existing !== undefined &&
						existing !== condition.protocol &&
						conditionBounds.get(bounds)?.has(condition.generic) ===
							true &&
						protocolGrants(existing, condition.protocol, scope)
					) {
						bounds.set(condition.generic, condition.protocol)

						continue
					}

					if (
						existing !== undefined &&
						existing !== condition.protocol
					) {
						refuseConflict(
							methodName,
							condition.generic,
							existing,
							condition.protocol,
						)

						continue
					}

					bounds.set(condition.generic, condition.protocol)

					if (existing === undefined) {
						conditionBounds.set(
							bounds,
							new Set([
								...(conditionBounds.get(bounds) ?? []),
								condition.generic,
							]),
						)
					}
				}
			}
		}
	}

	// The bounded Namespace Type Parameters to inject per Overload, leading the
	// Method's own so their witness Parameters are emitted first. INVARIANT:
	// the Method Type, the typed Node and the curried witnesses agree. See
	// "Method bounds on Namespace Type Parameters" in DEVELOPMENT.md.
	let injectedGenerics = new Map<
		string,
		Array<Array<common.typed.GenericDeclarationNode>>
	>()

	for (let [methodName, bounds] of methodBounds) {
		let methodNode = node.methods[methodName]
		let methodType = type.methods[methodName]

		if (
			methodNode === undefined ||
			methodType === undefined ||
			bounds.every((entry) => entry.size === 0)
		) {
			continue
		}

		// The names each form declares itself, telling a retained Namespace
		// Type Parameter from a Method one that shadows it.
		let ownGenerics = ownGenericNames(splitsOf.get(methodName) ?? [])

		// Puts bound Namespace Type Parameters back on Overloads that pruned
		// them, on fresh objects so shared ones stay untouched. Idempotent.
		methodType = retainNamespaceBounds(
			methodType,
			ownGenerics,
			bounds,
			type.generics,
		)

		type.methods[methodName] = methodType

		if (conflicts === "silent") {
			continue
		}

		// Read back off the retained Type, so the two views agree by
		// construction.
		let retained =
			methodType.kind === "SimpleMethod" ||
			methodType.kind === "StaticMethod"
				? [methodType.generics]
				: methodType.overloads.map((overload) => overload.generics)

		let injected = retained.map((generics, index) => {
			let entryBounds = bounds[index] ?? new Map()

			return node.generics
				.filter(
					(generic) =>
						entryBounds.has(generic.name.content) &&
						!(ownGenerics[index] ?? new Set()).has(
							generic.name.content,
						) &&
						generics.some(
							(candidate) =>
								candidate.name === generic.name.content,
						),
				)
				.map((generic): common.typed.GenericDeclarationNode => {
					let identity = entryBounds.get(generic.name.content)!

					return {
						nodeType: "GenericDeclaration",
						name: generic.name.content,
						inferred: generic.inferred,
						defaultType: generic.defaultType
							? resolveType(generic.defaultType, enrichment)
							: null,
						constraint: identity,
						spelling: describeProtocol(identity, scope),
						position: generic.position,
					}
				})
		})

		if (injected.some((list) => list.length > 0)) {
			injectedGenerics.set(methodName, injected)
		}
	}

	return injectedGenerics
}
// The Type Parameter names each form of a Namespace Method declares for itself,
// one Set per Overload. An entry that only bounds the Namespace's Parameter
// counts as neither.

export function ownGenericNames(
	splits: Array<MethodGenericSplit>,
): Array<Set<string>> {
	return splits.map(
		(split) => new Set(split.own.map((generic) => generic.name.content)),
	)
}
// A copy of a Method Type whose every Overload carries the bound Namespace Type
// Parameters its own entry of `bounds` names, re-added where pruned. Fresh
// objects throughout, and idempotent. See "Method bounds on Namespace Type
// Parameters" in DEVELOPMENT.md.

export function retainNamespaceBounds(
	method: common.MethodType,
	ownGenerics: Array<Set<string>>,
	bounds: Array<Map<string, string>>,
	namespaceGenerics: Array<common.GenericDeclaration>,
): common.MethodType {
	let apply = (
		generics: Array<common.GenericDeclaration>,
		own: Set<string>,
		entryBounds: Map<string, string>,
	): Array<common.GenericDeclaration> => {
		let leading: Array<common.GenericDeclaration> = []

		for (let namespaceGeneric of namespaceGenerics) {
			// A Method Type Parameter of the same name shadows this one, and
			// re-adding it would duplicate the name.
			if (own.has(namespaceGeneric.name)) {
				continue
			}

			let existing = generics.find(
				(generic) => generic.name === namespaceGeneric.name,
			)
			let constraint = entryBounds.get(namespaceGeneric.name)

			if (existing === undefined && constraint === undefined) {
				continue
			}

			let base = existing ?? namespaceGeneric

			leading.push({
				...base,
				...(constraint === undefined ? {} : { constraint }),
				ofNamespace: true,
			})
		}

		return [
			...leading,
			...generics.filter((generic) => own.has(generic.name)),
		]
	}

	if (method.kind === "SimpleMethod" || method.kind === "StaticMethod") {
		return {
			...method,
			generics: apply(
				method.generics,
				ownGenerics[0] ?? new Set(),
				bounds[0] ?? new Map(),
			),
		}
	}

	return {
		...method,
		overloads: method.overloads.map((overload, index) => ({
			...overload,
			generics: apply(
				overload.generics,
				ownGenerics[index] ?? new Set(),
				bounds[index] ?? new Map(),
			),
		})),
	}
}
