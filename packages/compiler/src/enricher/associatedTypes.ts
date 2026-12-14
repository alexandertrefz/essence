import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError } from "../diagnostics/index"
import { projectionName } from "../helpers/conformance"
import { describeType } from "../helpers/describe"
import {
	applyGenericBindings,
	type GenericBindings,
	matchesType,
} from "../types/algebra"
import { solveConformance } from "./conformanceSolving"
import type { InferredInvocation } from "./invocations"
import { resolveWrittenTypeName } from "./resolvedNames"
import { describeProtocol, protocolOf } from "./resolvers"

// A Protocol's associated Types, and the Types a conformance fixes for them.
// See "Associated Types" in packages/compiler/src/enricher/DEVELOPMENT.md.

// Inside a Protocol, each associated Type `Item` reads as `Self.Item`, which
// every conformer binds.
export function selfProjections(
	associatedTypes: Record<string, string> | undefined,
): Record<string, common.Type> {
	return Object.fromEntries(
		Object.keys(associatedTypes ?? {}).map((member) => [
			member,
			{ type: "GenericUse", name: projectionName("Self", member) },
		]),
	)
}

// The associated Types a bound declares, each under the Protocol that
// declares it. Empty for a refused bound or none.
export function boundAssociatedTypes(
	constraint: string | null | undefined,
	scope: enricher.Scope,
): Record<string, string> {
	return constraint == null
		? {}
		: (protocolOf(constraint, scope).associatedTypes ?? {})
}

// The associated Types a bound fixes, as `<C is Container<Item = Integer>>`
// fixes `Item`. Empty for a refused bound or none.
export function boundFixedTypes(
	constraint: string | null | undefined,
	scope: enricher.Scope,
): Record<string, common.Type> {
	return constraint == null
		? {}
		: (protocolOf(constraint, scope).fixedAssociatedTypes ?? {})
}

// One hidden Type Parameter per associated Type of each bound. A call binds
// it from an Argument, or else from the binding's conformance. Only an
// inferred Type Parameter takes them, since a Choice's are applied by name.
export function associatedTypeGenerics(
	generics: Array<common.GenericDeclaration>,
	scope: enricher.Scope,
): Array<common.GenericDeclaration> {
	return generics.flatMap((generic) =>
		generic.infer
			? Object.entries(boundAssociatedTypes(generic.constraint, scope))
					.filter(
						([member]) =>
							!Object.hasOwn(
								boundFixedTypes(generic.constraint, scope),
								member,
							),
					)
					.map(([member, protocol]) => ({
						name: projectionName(generic.name, member),
						infer: true,
						defaultType: null,
						associatedOf: { base: generic.name, protocol, member },
					}))
			: [],
	)
}

// The Scope entries `C.Item` resolves through, for each inferred bounded Type
// Parameter.
export function associatedTypeScopeEntries(
	generics: Array<parser.GenericDeclarationNode>,
	bounds: Map<string, string>,
	scope: enricher.Scope,
): Record<string, common.Type> {
	let types: Record<string, common.Type> = {}

	for (let generic of generics) {
		if (!generic.inferred) {
			continue
		}

		let name = generic.name.content
		let fixed = boundFixedTypes(bounds.get(name), scope)

		for (let member of Object.keys(
			boundAssociatedTypes(bounds.get(name), scope),
		)) {
			let projected = projectionName(name, member)

			// A bound that fixes it reads it as the fixed Type.
			types[projected] = fixed[member] ?? {
				type: "GenericUse",
				name: projected,
			}
		}
	}

	return types
}

// `C.Item` in a Type annotation.
export function resolveMemberTypeDeclarationType(
	node: parser.MemberTypeDeclarationNode,
	scope: enricher.Scope,
): common.Type {
	let base = node.base.content
	let member = node.member.content
	let projected = resolveWrittenTypeName(projectionName(base, member), scope)

	if (projected !== null) {
		return projected
	}

	let baseType = resolveWrittenTypeName(base, scope)

	if (baseType === null) {
		reportError(`Type '${base}' is not declared`, node.base.position, {
			code: "unknown-type",
			labels: [primary(node.base.position, "no such Type")],
		})

		return { type: "Error" }
	}

	let constraint =
		baseType.type === "GenericUse" ? baseType.constraint : undefined
	let declared = Object.keys(boundAssociatedTypes(constraint, scope))

	reportError(
		`'${base}' has no associated Type '${member}'`,
		node.member.position,
		{
			code: "unknown-associated-type",
			labels: [primary(node.member.position, "no such associated Type")],
			notes:
				constraint === undefined
					? [
							`Only a Function's or a Method's Type Parameter bounded by a Protocol has associated Types, one for each 'type' its Protocol declares.`,
						]
					: declared.length === 0
						? [
								`The bound of '${base}' declares no associated Types.`,
							]
						: [
								`The bound of '${base}' declares ${declared
									.map((name) => `'${name}'`)
									.join(", ")}.`,
							],
			helps:
				declared.length === 1
					? [`Write '${projectionName(base, declared[0]!)}'.`]
					: [],
		},
	)

	return { type: "Error" }
}

// Each Protocol a Namespace conforms to has every associated Type fixed, and
// each `type` entry fixes one of them.
export function checkAssociatedTypes(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	scope: enricher.Scope,
): void {
	// Each associated Type owed, under the Protocol that declares it.
	let owed = new Map<string, string>()

	for (let identity of type.conformsTo ?? []) {
		for (let [member, declaring] of Object.entries(
			protocolOf(identity, scope).associatedTypes ?? {},
		)) {
			owed.set(member, declaring)
		}
	}

	for (let entry of node.associatedTypes) {
		let member = entry.name.content

		if (owed.has(member)) {
			continue
		}

		reportError(
			`No Protocol of '${node.name.content}' declares an associated Type '${member}'`,
			entry.name.position,
			{
				code: "unknown-associated-type",
				labels: [
					primary(
						entry.name.position,
						"no conformance asks for this",
					),
				],
				notes:
					owed.size === 0
						? [
								`'${node.name.content}' conforms to no Protocol with associated Types.`,
							]
						: [
								`Its Protocols declare ${[...owed.keys()]
									.map((name) => `'${name}'`)
									.join(", ")}.`,
							],
				helps: [
					`Remove 'type ${member}', or conform to the Protocol that declares it.`,
				],
			},
		)
	}

	let fixed = new Set(node.associatedTypes.map((entry) => entry.name.content))

	for (let [member, declaring] of owed) {
		if (fixed.has(member)) {
			continue
		}

		let protocol = describeProtocol(declaring, scope)

		reportError(
			`'${node.name.content}' does not fix '${member}' for '${protocol}'`,
			node.name.position,
			{
				code: "missing-associated-type",
				labels: [
					primary(
						node.name.position,
						`this conformance to '${protocol}' needs 'type ${member}'`,
					),
				],
				notes: [
					`'${protocol}' declares 'type ${member}', and each conformance says which Type it is.`,
				],
				helps: [
					`Write 'type ${member} = …' in '${node.name.content}', with the Type its Methods use.`,
				],
			},
		)
	}
}

// The Type the conformance of `binding` fixes for an associated Type, or
// undefined where it has none. A Type Parameter answers with its own `X.Item`.
function fixedAssociatedType(
	binding: common.Type,
	associatedOf: NonNullable<common.GenericDeclaration["associatedOf"]>,
	scope: enricher.Scope,
	position: common.Position,
): common.Type | undefined {
	if (binding.type === "GenericUse") {
		let declaring = boundAssociatedTypes(binding.constraint, scope)[
			associatedOf.member
		]
		let fixed = boundFixedTypes(binding.constraint, scope)[
			associatedOf.member
		]

		if (declaring === associatedOf.protocol && fixed !== undefined) {
			return fixed
		}

		return declaring === associatedOf.protocol
			? {
					type: "GenericUse",
					name: projectionName(binding.name, associatedOf.member),
				}
			: undefined
	}

	let solved = solveConformance(
		binding,
		associatedOf.protocol,
		scope,
		position,
	)

	return solved.ok && solved.source.kind === "namespace"
		? solved.source.associatedTypes?.[associatedOf.member]
		: undefined
}

// A call's hidden associated Type Parameters, each bound to what its base's
// conformance fixes. One an Argument bound already keeps the fixed Type where
// it fits, and is refused where it does not.
export function withAssociatedTypes(
	signature: common.BaseFunction,
	inferred: InferredInvocation,
	scope: enricher.Scope,
	position: common.Position,
): InferredInvocation {
	let associated = signature.generics.filter(
		(generic) => generic.associatedOf !== undefined,
	)

	if (associated.length === 0) {
		return inferred
	}

	let bindings: GenericBindings = new Map(inferred.bindings)

	for (let generic of associated) {
		let associatedOf = generic.associatedOf!
		let base = bindings.get(associatedOf.base)

		if (base === undefined || base.type === "Error") {
			continue
		}

		let fixed = fixedAssociatedType(base, associatedOf, scope, position)

		if (fixed === undefined) {
			continue
		}

		let written = bindings.get(generic.name)

		if (
			written !== undefined &&
			written.type !== "Error" &&
			!matchesType(fixed, written)
		) {
			reportError(
				`${describeType(base)} fixes '${associatedOf.member}' as ${describeType(fixed)}, not ${describeType(written)}`,
				position,
				{
					code: "mismatched-associated-type",
					labels: [
						primary(
							position,
							`this binds '${generic.name}' to ${describeType(written)}`,
						),
					],
					notes: [
						`The conformance of ${describeType(base)} to '${describeProtocol(associatedOf.protocol, scope)}' writes 'type ${associatedOf.member} = ${describeType(fixed)}'.`,
					],
				},
			)
		}

		bindings.set(generic.name, fixed)
	}

	let unbound = signature.generics.filter(
		(generic) => !bindings.has(generic.name),
	)
	let substituted: GenericBindings = new Map(bindings)

	for (let generic of unbound) {
		substituted.set(generic.name, { type: "Error" })
	}

	// An associated Type left unbound follows a base that was reported.
	let unboundGenerics = unbound
		.filter((generic) => generic.associatedOf === undefined)
		.map((generic) => generic.name)

	return {
		...inferred,
		returnType: applyGenericBindings(signature.returnType, substituted),
		unboundGenerics,
		bindings,
	}
}
