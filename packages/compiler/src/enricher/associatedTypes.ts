import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary } from "../diagnostics/index"
import { composedIdentity } from "../helpers/composedIdentity"
import { projectionName } from "../helpers/conformance"
import { describeType } from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { NotHoistedYet } from "../types/pendingRefinements"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { refusedBound, resolveWrittenBounds } from "./bounds"
import { solveConformance } from "./conformanceSolving"
import type { Enrichment } from "./enrichment"
import { disagreeingMethods } from "./inferredAssociatedTypes"
import type { InferredInvocation } from "./invocations"
import { resolveWrittenTypeName } from "./resolvedNames"
import {
	describeProtocol,
	protocolOf,
	resolveWrittenProtocol,
} from "./resolvers"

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
			{ kind: "GenericUse", name: projectionName("Self", member) },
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

// The bound each associated Type of a bound carries, as `type Item is
// Printable` declares it. Empty for a refused bound or none.
export function boundAssociatedTypeBounds(
	constraint: string | null | undefined,
	scope: enricher.Scope,
): Record<string, string> {
	return constraint == null
		? {}
		: (protocolOf(constraint, scope).associatedTypeBounds ?? {})
}

// The one bound `type Item is Printable` puts on an associated Type, read
// where the Protocol's Type Parameters name themselves. Null for none or a
// refused one.
export function resolveAssociatedTypeBound(
	associated: parser.AssociatedTypeDeclarationNode,
	enrichment: Enrichment,
	options: { deferOnPendingProtocols?: ReadonlySet<string> },
): string | null {
	for (let bound of associated.bounds) {
		if (
			resolveWrittenProtocol(bound.protocol, enrichment.scope) === null &&
			options.deferOnPendingProtocols?.has(bound.protocol.content) ===
				true
		) {
			throw new NotHoistedYet(
				`Protocol '${bound.protocol.content}' has not been hoisted yet`,
			)
		}
	}

	let bound = resolveWrittenBounds(associated.bounds, enrichment, "report")

	return bound === refusedBound ? null : bound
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

// The Scope entries `C.Item` resolves through, for each bounded Type
// Parameter.
export function associatedTypeScopeEntries(
	generics: Array<parser.GenericDeclarationNode>,
	bounds: Map<string, string>,
	scope: enricher.Scope,
): Record<string, common.Type> {
	let types: Record<string, common.Type> = {}

	for (let generic of generics) {
		let name = generic.name.content
		let fixed = boundFixedTypes(bounds.get(name), scope)
		let memberBounds = boundAssociatedTypeBounds(bounds.get(name), scope)

		for (let member of Object.keys(
			boundAssociatedTypes(bounds.get(name), scope),
		)) {
			let projected = projectionName(name, member)

			// A bound that fixes it reads it as the fixed Type.
			types[projected] = fixed[member] ?? {
				kind: "GenericUse",
				name: projected,
				...(memberBounds[member] === undefined
					? {}
					: { constraint: memberBounds[member] }),
			}
		}
	}

	return types
}

// `C.Item` in a Type annotation.
export function resolveMemberTypeDeclarationType(
	node: parser.MemberTypeDeclarationNode,
	enrichment: Enrichment,
): common.Type {
	let { scope } = enrichment

	let base = node.base.content
	let member = node.member.content
	let projected = resolveWrittenTypeName(projectionName(base, member), scope)

	if (projected !== null) {
		return projected
	}

	let baseType = resolveWrittenTypeName(base, scope)

	if (baseType === null) {
		enrichment.diagnostics.reportError(
			`Type '${base}' is not declared`,
			node.base.position,
			{
				code: "unknown-type",
				labels: [primary(node.base.position, "no such Type")],
			},
		)

		return { kind: "Error" }
	}

	let constraint =
		baseType.kind === "GenericUse" ? baseType.constraint : undefined
	let declared = Object.keys(boundAssociatedTypes(constraint, scope))
	let bare = resolveWrittenTypeName(member, scope)

	// `Self.Item` in a Protocol, whose signatures name `Item` bare.
	if (
		base === "Self" &&
		bare?.kind === "GenericUse" &&
		bare.name === projectionName(base, member)
	) {
		enrichment.diagnostics.reportError(
			`'Self.${member}' is written '${member}' in a Protocol`,
			node.position,
			{
				code: "unknown-associated-type",
				labels: [primary(node.position, `write '${member}' here`)],
				notes: [
					"A Protocol's signatures name its associated Types bare.",
				],
				helps: [`Write '${member}'.`],
			},
		)

		return bare
	}

	enrichment.diagnostics.reportError(
		`'${base}' has no associated Type '${member}'`,
		node.member.position,
		{
			code: "unknown-associated-type",
			labels: [primary(node.member.position, "no such associated Type")],
			notes:
				constraint === undefined
					? [
							`Only a Type Parameter bounded by a Protocol has associated Types, one for each 'type' its Protocol declares.`,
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
				declared.length === 1 && declared[0] !== member
					? [`Write '${projectionName(base, declared[0]!)}'.`]
					: [],
		},
	)

	return { kind: "Error" }
}

// Each Protocol a Namespace conforms to has every associated Type fixed, and
// each `type` entry fixes one of them.
export function checkAssociatedTypes(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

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

		enrichment.diagnostics.reportError(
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

	// Written, or read off the Methods (`inferAssociatedTypes`).
	let fixed = new Set(Object.keys(type.associatedTypes ?? {}))

	for (let [member, declaring] of owed) {
		if (fixed.has(member)) {
			continue
		}

		let protocol = describeProtocol(declaring, scope)
		let disagreeing = disagreeingMethods(type, member)

		enrichment.diagnostics.reportError(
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
					`'${protocol}' declares 'type ${member}', and each conformance says which Type it is, through its Methods or with 'type ${member} = …'.`,
					...(disagreeing.length === 0
						? []
						: [
								`Its Methods disagree: ${disagreeing
									.map(
										({ methodName, answer }) =>
											`'${methodName}' fixes it as ${describeType(answer)}`,
									)
									.join(", ")}.`,
							]),
				],
				helps: [
					disagreeing.length === 0
						? `Write 'type ${member} = …' in '${node.name.content}', with the Type its Methods use.`
						: `Write 'type ${member} = …' in '${node.name.content}', and give each of those Methods that Type.`,
				],
			},
		)
	}
}

// Each Type a conformance fixes has to meet the bound its Protocol puts on
// that associated Type, as `type Item is Comparable` does. A Namespace's Type
// Parameter meets it only through that conformance's `where`.
export function checkAssociatedTypeBounds(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	enrichment: Enrichment,
): void {
	for (let identity of type.conformsTo ?? []) {
		let protocol = protocolOf(identity, enrichment.scope)
		let bindings = whereBindings(
			type.generics,
			type.conformanceConditions?.[identity] ?? [],
		)

		for (let [member, bound] of Object.entries(
			protocol.associatedTypeBounds ?? {},
		)) {
			let entry = node.associatedTypes.find(
				(candidate) => candidate.name.content === member,
			)
			let fixed = type.associatedTypes?.[member]

			// A missing entry is `missing-associated-type`.
			if (fixed === undefined) {
				continue
			}

			// One the Methods fixed is reported where the Namespace is named.
			let position = entry?.type.position ?? node.name.position
			let solved = solveConformance(
				applyGenericBindings(fixed, bindings),
				bound,
				enrichment.trial(),
				position,
			)

			if (!solved.ok) {
				reportUnmetAssociatedBound(
					position,
					entry === undefined,
					fixed,
					{ identity, member, bound },
					type,
					enrichment,
				)
			}
		}
	}
}

// A Namespace's Type Parameters, each bounded by what one conformance's
// `where` asks of it.
function whereBindings(
	generics: Array<common.GenericDeclaration>,
	conditions: Array<{ generic: string; protocol: string }>,
): GenericBindings {
	return new Map(
		generics.map((generic) => {
			let protocols = conditions
				.filter((condition) => condition.generic === generic.name)
				.map((condition) => condition.protocol)

			return [
				generic.name,
				{
					kind: "GenericUse",
					name: generic.name,
					...(protocols.length === 0
						? {}
						: {
								constraint:
									protocols.length === 1
										? protocols[0]!
										: composedIdentity(protocols),
							}),
				},
			]
		}),
	)
}

function reportUnmetAssociatedBound(
	position: common.Position,
	// Whether the Methods fixed it, with no `type Item = …` written.
	inferred: boolean,
	fixed: common.Type,
	asked: { identity: string; member: string; bound: string },
	type: common.NamespaceType,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let protocol = describeProtocol(asked.identity, scope)
	let wanted = describeProtocol(asked.bound, scope)
	let parameter =
		fixed.kind === "GenericUse" &&
		type.generics.some((generic) => generic.name === fixed.name)

	enrichment.diagnostics.reportError(
		`${describeType(fixed)} does not conform to '${wanted}'`,
		position,
		{
			code: "unsatisfied-bound",
			labels: [
				primary(
					position,
					inferred
						? `its Methods fix '${asked.member}' as ${describeType(fixed)}, which '${protocol}' bounds by '${wanted}'`
						: `'${protocol}' bounds '${asked.member}' by '${wanted}'`,
				),
			],
			notes: [
				`'${protocol}' declares 'type ${asked.member} is ${wanted}', so the Type each conformance fixes has to conform.`,
			],
			helps: parameter
				? [
						`Add '${describeType(fixed)} is ${wanted}' to the 'where' of 'is ${protocol}'.`,
					]
				: [
						`Fix '${asked.member}' as a Type that conforms to '${wanted}', or make ${describeType(fixed)} conform.`,
					],
		},
	)
}

// The Type the conformance of `binding` fixes for an associated Type, or
// undefined where it has none. A Type Parameter answers with its own `X.Item`.
function fixedAssociatedType(
	binding: common.Type,
	associatedOf: NonNullable<common.GenericDeclaration["associatedOf"]>,
	enrichment: Enrichment,
	position: common.Position,
): common.Type | undefined {
	let { scope } = enrichment

	if (binding.kind === "GenericUse") {
		let declaring = boundAssociatedTypes(binding.constraint, scope)[
			associatedOf.member
		]
		let fixed = boundFixedTypes(binding.constraint, scope)[
			associatedOf.member
		]

		if (declaring === associatedOf.protocol && fixed !== undefined) {
			return fixed
		}

		let bound = boundAssociatedTypeBounds(binding.constraint, scope)[
			associatedOf.member
		]

		return declaring === associatedOf.protocol
			? {
					kind: "GenericUse",
					name: projectionName(binding.name, associatedOf.member),
					...(bound === undefined ? {} : { constraint: bound }),
				}
			: undefined
	}

	let solved = solveConformance(
		binding,
		associatedOf.protocol,
		enrichment,
		position,
	)

	return solved.ok && solved.source.kind === "namespace"
		? solved.source.associatedTypes?.[associatedOf.member]
		: undefined
}

// `Picked<Shelf>` for `type Picked<C is Container> = { item: C.Item }`: each
// `C.Item` the body names binds to what C's conformance fixes. A bound a
// Type Argument does not meet was reported, and its projections are Errors.
export function bindAliasProjections(
	generics: Array<common.GenericDeclaration>,
	bindings: GenericBindings,
	enrichment: Enrichment,
	position: common.Position,
): void {
	for (let generic of generics) {
		let base = bindings.get(generic.name)

		for (let [member, protocol] of Object.entries(
			boundAssociatedTypes(generic.constraint, enrichment.scope),
		)) {
			let fixed =
				base === undefined || base.kind === "Error"
					? undefined
					: fixedAssociatedType(
							base,
							{ base: generic.name, protocol, member },
							enrichment,
							position,
						)

			bindings.set(
				projectionName(generic.name, member),
				fixed ?? { kind: "Error" },
			)
		}
	}
}

// A call's hidden associated Type Parameters, each bound to what its base's
// conformance fixes. One an Argument bound already keeps the fixed Type where
// it fits, and is refused where it does not.
export function withAssociatedTypes(
	signature: common.BaseFunction,
	inferred: InferredInvocation,
	enrichment: Enrichment,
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

		if (base === undefined || base.kind === "Error") {
			continue
		}

		let fixed = fixedAssociatedType(
			base,
			associatedOf,
			enrichment,
			position,
		)

		if (fixed === undefined) {
			continue
		}

		let written = bindings.get(generic.name)

		if (
			written !== undefined &&
			written.kind !== "Error" &&
			!matchesType(fixed, written)
		) {
			enrichment.diagnostics.reportError(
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
						`The conformance of ${describeType(base)} to '${describeProtocol(associatedOf.protocol, enrichment.scope)}' writes 'type ${associatedOf.member} = ${describeType(fixed)}'.`,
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
		substituted.set(generic.name, { kind: "Error" })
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
