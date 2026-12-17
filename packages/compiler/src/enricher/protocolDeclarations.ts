import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary } from "../diagnostics/index"
import {
	providedMethodProtocol,
	restatementAccepts,
} from "../helpers/conformance"
import { protocolIdentity } from "../helpers/describe"
import { NotHoistedYet } from "../types/pendingRefinements"
import { typeContainsError } from "../types/walks"
import { resolveAssociatedTypeBound, selfProjections } from "./associatedTypes"
import type { Enrichment } from "./enrichment"
import {
	reportDocumentationParameters,
	resolvedDocumentation,
} from "./parameterDocumentation"
import {
	protocolParameterScope,
	resolveAppliedProtocol,
} from "./protocolArguments"
import { providedBodyReads } from "./providedReads"
import {
	describeProtocol,
	protocolOf,
	reportReservedTypeName,
	resolveParameterTypes,
	resolveType,
	resolveWrittenProtocol,
} from "./resolvers"
import { childScope, modulePathOf } from "./scope"

// A Protocol declaration read into its Type, with the Protocols it extends, its
// associated Types and its Methods.

export function resolveProtocolDeclarationStatementType(
	node: parser.ProtocolDeclarationStatementNode,
	enrichment: Enrichment,
	options: {
		// The Protocols still to hoist. Extending one throws `NotHoistedYet`,
		// since its Methods are part of this surface.
		deferOnPendingProtocols?: ReadonlySet<string>
		// Set for a Protocol in an extension cycle, which resolves to its own
		// surface.
		ignoreExtensions?: boolean
	} = {},
): common.ProtocolType {
	let { scope } = enrichment

	// `Self` names the conforming Type inside a Protocol. Checked here because
	// the hoist skips the declaration check.
	if (node.name.content === "Self") {
		reportReservedTypeName(node.name.position, enrichment.diagnostics)
	}

	// `Self` is a GenericUse in the signatures, substituted per conformer.
	let selfType: common.GenericUse = { kind: "GenericUse", name: "Self" }

	let methods: Record<string, common.MethodType> = {}
	let identity = protocolIdentity(
		modulePathOf(scope),
		node.name.content,
		scope.programTop === true ? null : node.name.position,
	)
	let associatedTypes: Record<string, string> = {}
	let associatedTypeBounds: Record<string, string> = {}
	// Which Methods carry a body, and which Protocol wrote it, so a provided
	// Method is emitted once, under its writer.
	let providedMethods: Record<string, string> = {}
	let conformsTo: Array<string> = []
	let ancestors: Array<DeclaredAncestor> = []
	let inherited = new Map<string, Array<common.MethodType>>()
	let parameters = protocolParameterScope(node, enrichment, "report")

	// The ancestors first, so the Protocol's own entries replace inherited
	// ones of the same name.
	if (options.ignoreExtensions !== true) {
		for (let clause of node.conformsTo) {
			let ancestor = resolveExtendedProtocol(
				clause,
				enrichment.within(parameters.scope),
				options,
			)

			if (ancestor === null) {
				continue
			}

			ancestors.push({ clause, ancestor })

			for (let ancestorIdentity of [
				ancestor.identity,
				...(ancestor.conformsTo ?? []),
			]) {
				if (!conformsTo.includes(ancestorIdentity)) {
					conformsTo.push(ancestorIdentity)
				}
			}

			for (let [methodName, method] of Object.entries(ancestor.methods)) {
				inherited.set(methodName, [
					...(inherited.get(methodName) ?? []),
					method,
				])
			}

			Object.assign(providedMethods, ancestor.providedMethods ?? {})
			Object.assign(associatedTypes, ancestor.associatedTypes ?? {})
			Object.assign(
				associatedTypeBounds,
				ancestor.associatedTypeBounds ?? {},
			)
		}
	}

	for (let associated of node.associatedTypes) {
		associatedTypes[associated.name.content] = identity

		let bound = resolveAssociatedTypeBound(
			associated,
			enrichment.within(parameters.scope),
			options,
		)

		if (bound !== null) {
			associatedTypeBounds[associated.name.content] = bound
		}
	}

	// An associated Type reads as `Self.Item`, which each conformer binds.
	let signatureScope = childScope(parameters.scope, {
		types: { Self: selfType, ...selfProjections(associatedTypes) },
	})

	for (let [methodName, entries] of inherited) {
		let entry = inheritedEntry(methodName, entries)
		let writer = inheritedBodyWriter(methodName, entry, ancestors)

		methods[methodName] = entry

		if (writer !== null) {
			providedMethods[methodName] = writer
		}
	}

	for (let [methodName, methodValue] of Object.entries(node.methods)) {
		methods[methodName] = resolveProtocolMethodType(
			methodValue,
			enrichment.within(signatureScope),
			selfType,
		)

		if (protocolMethodBody(methodValue) === null) {
			// A requirement of this Protocol's own replaces an ancestor's
			// body, so conformers owe the Method again.
			delete providedMethods[methodName]
		} else {
			providedMethods[methodName] = identity
		}
	}

	let providedReads: Record<string, Array<string>> = {}

	for (let [methodName, methodValue] of Object.entries(node.methods)) {
		let body = protocolMethodBody(methodValue)

		if (body !== null) {
			providedReads[methodName] = providedBodyReads(
				body.value,
				methods[methodName]!,
				methods,
			)
		}
	}

	let protocol: common.ProtocolType = {
		kind: "Protocol",
		name: node.name.content,
		identity,
		methods,
		...(Object.keys(providedMethods).length === 0
			? {}
			: { providedMethods }),
		...(Object.keys(providedReads).length === 0 ? {} : { providedReads }),
		...(conformsTo.length === 0 ? {} : { conformsTo }),
		...(Object.keys(associatedTypes).length === 0
			? {}
			: { associatedTypes }),
		...(Object.keys(associatedTypeBounds).length === 0
			? {}
			: { associatedTypeBounds }),
		...(parameters.generics.length === 0
			? {}
			: { generics: parameters.generics }),
		documentation: node.documentation ?? undefined,
	}

	declaredAncestors.set(protocol, ancestors)

	return protocol
}
export type DeclaredAncestor = {
	clause: parser.ConformanceClauseNode
	ancestor: common.ProtocolType
}
// The Protocol each clause of a declaration extends, read where the clause
// is written. Later, the name may bind the declaration itself.

export let declaredAncestors = new WeakMap<
	common.ProtocolType,
	Array<DeclaredAncestor>
>()
export type IncompatibleRestatement = {
	methodName: string
	// The clause whose Protocol declares the Method in a way the entry
	// does not accept.
	refused: DeclaredAncestor
	// The clause the entry came from, or null where the Protocol writes it.
	source: DeclaredAncestor | null
}
// Of the extensions' entries under one name, the last that every other one
// accepts in its place. Where none does, the last entry, which is refused.

export function inheritedEntry(
	methodName: string,
	entries: Array<common.MethodType>,
): common.MethodType {
	return (
		entries.findLast((entry) =>
			entries.every(
				(other) =>
					other === entry ||
					typeContainsError(other) ||
					typeContainsError(entry) ||
					restatementAccepts(methodName, other, entry),
			),
		) ?? entries.at(-1)!
	)
}
// The Protocol whose body goes with an inherited entry: the extension it came
// from, else the last whose body fulfils it. Null where none does.

export function inheritedBodyWriter(
	methodName: string,
	entry: common.MethodType,
	ancestors: Array<DeclaredAncestor>,
): string | null {
	let writing = ancestors.filter(
		({ ancestor }) => providedMethodProtocol(ancestor, methodName) !== null,
	)
	let carrying =
		writing.findLast(
			({ ancestor }) => ancestor.methods[methodName] === entry,
		) ??
		writing.findLast(({ ancestor }) => {
			let inherited = ancestor.methods[methodName]

			return (
				inherited !== undefined &&
				restatementAccepts(methodName, entry, inherited)
			)
		})

	return carrying === undefined
		? null
		: providedMethodProtocol(carrying.ancestor, methodName)
}
export let restatementsOf = new WeakMap<
	common.ProtocolType,
	Array<IncompatibleRestatement>
>()
// The entries a Protocol holds under an inherited name that do not take every
// call the ancestor's entry takes. Each is refused where it is declared, unless
// the extension refuses it itself.

export function incompatibleRestatements(
	protocol: common.ProtocolType,
): Array<IncompatibleRestatement> {
	let known = restatementsOf.get(protocol)

	if (known !== undefined) {
		return known
	}

	let ancestors = declaredAncestors.get(protocol) ?? []
	let found: Array<IncompatibleRestatement> = []
	let refusesItself = (ancestor: common.ProtocolType, methodName: string) =>
		incompatibleRestatements(ancestor).some(
			(restatement) => restatement.methodName === methodName,
		)

	for (let [methodName, entry] of Object.entries(protocol.methods)) {
		let refused = ancestors.find(({ ancestor }) => {
			if (!Object.hasOwn(ancestor.methods, methodName)) {
				return false
			}

			let inherited = ancestor.methods[methodName]

			return (
				inherited !== entry &&
				!typeContainsError(inherited) &&
				!typeContainsError(entry) &&
				!restatementAccepts(methodName, inherited, entry)
			)
		})
		let source =
			ancestors.findLast(
				({ ancestor }) => ancestor.methods[methodName] === entry,
			) ?? null

		if (
			refused !== undefined &&
			(source === null ||
				(!refusesItself(source.ancestor, methodName) &&
					!refusesItself(refused.ancestor, methodName)))
		) {
			found.push({ methodName, refused, source })
		}
	}

	restatementsOf.set(protocol, found)

	return found
}
// A Namespace's mismatch of a Method that a Protocol it conforms to is
// refused for restating repeats that refusal. It is silent where this Module
// reports it, and names it in a Note where another Module does.

export function restatementEcho(
	namespace: common.NamespaceType,
	methodNames: ReadonlyArray<string>,
	scope: enricher.Scope,
): { silent: boolean; notes: Array<string> } {
	for (let identity of namespace.conformsTo ?? []) {
		let protocol = protocolOf(identity, scope)
		let restatement = incompatibleRestatements(protocol).find(
			({ methodName }) => methodNames.includes(methodName),
		)

		if (restatement === undefined) {
			continue
		}

		let modulePath = identityModulePath(protocol.identity)
		let reader = modulePathOf(scope)

		if (modulePath === reader) {
			return { silent: true, notes: [] }
		}

		let restates = restatement.source === null ? "restates" : "inherits"
		let declared =
			modulePath === null || reader === null
				? "where it is declared"
				: `where ${modulePath.slice(modulePath.lastIndexOf("/") + 1)} declares it`

		return {
			silent: false,
			notes: [
				`'${describeProtocol(protocol.identity, scope)}' ${restates} '${restatement.methodName}' with a signature '${describeProtocol(restatement.refused.ancestor.identity, scope)}' does not accept, and is refused ${declared}.`,
			],
		}
	}

	return { silent: false, notes: [] }
}
export function identityModulePath(identity: string): string | null {
	let separator = identity.lastIndexOf("#")

	return separator === -1 ? null : identity.slice(0, separator)
}
// One `is X` of a Protocol's extension list, or null where it names nothing.
// A `where` clause is refused, since a Protocol has no Type Parameters for it
// to bound.

export function resolveExtendedProtocol(
	clause: parser.ConformanceClauseNode,
	enrichment: Enrichment,
	options: { deferOnPendingProtocols?: ReadonlySet<string> },
): common.ProtocolType | null {
	let identifier = clause.protocol

	if (
		resolveWrittenProtocol(identifier, enrichment.scope) === null &&
		options.deferOnPendingProtocols?.has(identifier.content) === true
	) {
		throw new NotHoistedYet(
			`Protocol '${identifier.content}' has not been hoisted yet`,
		)
	}

	let ancestor = resolveAppliedProtocol(clause, enrichment, "report")

	if (ancestor === null) {
		return null
	}

	for (let condition of clause.conditions) {
		enrichment.diagnostics.reportError(
			"A Protocol extension can not carry a 'where' clause",
			condition.position,
			{
				code: "where-on-protocol-extension",
				labels: [
					primary(
						condition.position,
						"this condition has nothing to bound",
					),
				],
				notes: [
					"A 'where' condition bounds one of the declaring Namespace's Type Parameters, and a Protocol declares none.",
				],
				helps: [
					`Write 'is ${identifier.content}' on its own, and bound the Type Parameter where the conforming Namespace is declared.`,
				],
			},
		)
	}

	return ancestor
}
// The body a Protocol Method carries, or null for a requirement. A static or
// overloaded entry is refused at the declaration and read as a requirement.

export function protocolMethodBody(
	method: parser.ProtocolMethods[string],
): parser.FunctionValueNode | null {
	return method.nodeType === "SimpleProtocolMethod"
		? method.signature.body
		: null
}
export function resolveProtocolSignature(
	signature: parser.ProtocolMethodSignatureNode,
	enrichment: Enrichment,
	selfType: common.GenericUse | null,
): common.BaseFunction {
	let parameterTypes = resolveParameterTypes(signature, enrichment)

	if (selfType !== null) {
		parameterTypes = [{ name: null, type: selfType }, ...parameterTypes]
	}

	return {
		generics: [],
		parameterTypes,
		returnType: resolveType(signature.returnType, enrichment),
		documentation: resolvedDocumentation(
			signature.documentation,
			signature.parameters,
		),
	}
}
export function resolveProtocolMethodType(
	node: parser.ProtocolMethods[string],
	enrichment: Enrichment,
	selfType: common.GenericUse,
): common.MethodType {
	if (node.nodeType === "SimpleProtocolMethod") {
		return {
			kind: "SimpleMethod",
			...resolveProtocolSignature(node.signature, enrichment, selfType),
		}
	} else if (node.nodeType === "StaticProtocolMethod") {
		return {
			kind: "StaticMethod",
			...resolveProtocolSignature(node.signature, enrichment, null),
		}
	} else if (node.nodeType === "OverloadedProtocolMethod") {
		reportDocumentationParameters(
			node.documentation,
			node.signatures.map((signature) => signature.parameters),
			enrichment.diagnostics,
		)

		return {
			kind: "OverloadedMethod",
			overloads: node.signatures.map((signature) =>
				resolveProtocolSignature(signature, enrichment, selfType),
			),
			documentation: node.documentation ?? undefined,
		}
	} else {
		reportDocumentationParameters(
			node.documentation,
			node.signatures.map((signature) => signature.parameters),
			enrichment.diagnostics,
		)

		return {
			kind: "OverloadedStaticMethod",
			overloads: node.signatures.map((signature) =>
				resolveProtocolSignature(signature, enrichment, null),
			),
			documentation: node.documentation ?? undefined,
		}
	}
}
