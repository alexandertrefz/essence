import type { common, enricher } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
	enumerableMethodName,
	enumerableProtocolName,
	equatableProtocolName,
	printableProtocolName,
} from "../helpers/conformance"
import { countOf, describeType } from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { foldedEdge } from "../types/folding"
import { bindNamespaceTarget } from "../types/inference"
import { exposed, typeKey } from "../types/recursive"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import {
	borrowedGenericName,
	flattenUnionMembers,
	typeWalkFinds,
} from "../types/walks"
import {
	memberConformance,
	providerConformanceHolds,
	routedMemberGenericName,
} from "./conformanceSolving"
import { type Enrichment } from "./enrichment"
import { conformanceProvidersIn } from "./providedBodies"
import {
	choiceAliasCases,
	choiceTypeArgumentsOf,
	choiceTypeOf,
	constrainedGenericOrder,
	declaredChoiceAliasOf,
	knownProtocol,
	typeMentionsGenerics,
} from "./resolvers"
import { structuralIn } from "./structuralSources"

// The runtime `typeKeySymbol` tag a concrete Type's values carry, or null
// where there is no single tag, as for a Union.
function runtimeTagOf(type: common.Type): string | null {
	switch (type.kind) {
		case "Boolean":
			return "Boolean"
		case "String":
			return "String"
		case "Integer":
			return "Integer"
		case "Rational":
			return "Rational"
		case "Algebraic":
			return "Algebraic"
		case "Transcendental":
			return "Transcendental"
		case "Randomness":
			return "Randomness"
		case "Record":
			return "Record"
		case "List":
		case "GenericList":
			return "List"
		// The tag is the value's, so both spellings share it.
		case "Dictionary":
		case "GenericDictionary":
			return "Dictionary"
		case "Case":
			return `${type.choice}#${type.name}`
		// A refinement's values carry their base's tag.
		case "Refinement":
			return runtimeTagOf(type.base)
		default:
			return null
	}
}

// The witness slot a payload member routes through, or null where it is
// compared structurally.
type MemberRouter = (type: common.Type) => number | null

// What a description carries down through a Choice's payload.
type Description = {
	constrainedOrder: Array<string>
	generics: Set<string>
	// The receiver's Type Arguments, which decide the arms of a Union payload.
	bindings: GenericBindings
	// Null for a silent build, as a speculative solve needs.
	position: common.Position | null
	// The slot a member naming no Type Parameter routes through, such as
	// `tag: Tag` with a written `is`, or null for a structural member.
	route: MemberRouter
	// The identity of the Choice being described, whose back edges compare by
	// the whole descriptor again.
	own: string | null
	// The keys of the other recursive Types being unfolded, each named by the
	// `fix` node around its unfolding.
	open: Set<string>
}

// How one payload member is compared. See "Equality descriptors" in
// DEVELOPMENT.md.
function describeMember(
	type: common.Type,
	description: Description,
	diagnostics: Diagnostics,
): common.DescriptorNode {
	let { generics, route } = description

	// A back edge to the Choice itself, as in `next: Chain<Item>`.
	if (
		type.kind === "Recursive" &&
		type.definition.identity === description.own
	) {
		return { k: "self" }
	}

	// A part that reaches the Choice again is walked, not routed. Routing it
	// would ask the Choice's own conformance while it is being built.
	if (
		!typeMentionsGenerics(type, generics) &&
		!reachesRecursion(type, description.own)
	) {
		let slot = route(type)

		return slot === null ? { k: "eq" } : { k: "w", i: slot }
	}

	switch (type.kind) {
		case "GenericUse":
			return {
				k: "w",
				i: description.constrainedOrder.indexOf(type.name),
			}
		case "List":
			return {
				k: "list",
				of: describeMember(type.itemType, description, diagnostics),
			}
		// Keys and values are described apart: a `Dictionary<T, Integer>`
		// routes its keys through `T` and compares its values structurally.
		case "Dictionary":
			return {
				k: "dictionary",
				key: describeMember(type.keyType, description, diagnostics),
				value: describeMember(type.valueType, description, diagnostics),
			}
		case "Record":
			return {
				k: "record",
				m: describeMembers(type.members, description, diagnostics),
			}
		case "Case":
			return {
				k: "case",
				m: describeMembers(type.members, description, diagnostics),
			}
		case "Union":
			return describeUnion(type, description, diagnostics)
		// A refinement compares as its base does, here one naming a Type
		// Parameter, as in `Full { value: NonEmptyList<Item> }`.
		case "Refinement":
			return describeMember(type.base, description, diagnostics)
		// A back edge to another recursive Type unfolds once under a `fix`
		// node, and a back edge inside the unfolding names it again.
		case "Recursive": {
			let key = typeKey(type)

			if (description.open.has(key)) {
				return { k: "again", n: key }
			}

			return {
				k: "fix",
				n: key,
				of: describeMember(
					exposed(type),
					{
						...description,
						open: new Set(description.open).add(key),
					},
					diagnostics,
				),
			}
		}
		default:
			return { k: "eq" }
	}
}

// Whether a Type holds a back edge to the recursive Type `own`, directly or
// through another recursive Type it unfolds.
function reachesRecursion(
	type: common.Type,
	own: string | null,
	unfolded: Set<string> = new Set(),
): boolean {
	if (own === null) {
		return false
	}

	return typeWalkFinds(type, (record) => {
		if (record.kind !== "Recursive") {
			return false
		}

		let edge = record as unknown as common.RecursiveType
		let key = typeKey(edge)

		if (edge.definition.identity === own) {
			return true
		}

		return (
			!unfolded.has(key) &&
			reachesRecursion(exposed(edge), own, new Set(unfolded).add(key))
		)
	})
}

// The descriptor of a recursive Record whose members reach it again, or null
// for any other Record. Its one tag is `Record`, so a back edge to it is
// `self`. See "Records that route their members" in DEVELOPMENT.md.
export function recursiveRecordDescriptor(
	binding: common.RecordType,
	route: MemberRouter,
	diagnostics: Diagnostics,
): common.DerivedEquatableDescriptor | null {
	let own = foldedEdge(binding)?.definition.identity ?? null

	if (
		own === null ||
		!Object.values(binding.members).some((member) =>
			reachesRecursion(member, own),
		)
	) {
		return null
	}

	return {
		Record: describeMembers(
			binding.members,
			{
				constrainedOrder: [],
				generics: new Set(),
				bindings: new Map(),
				position: null,
				route,
				own,
				open: new Set(),
			},
			diagnostics,
		),
	}
}

// One arm of a `union` descriptor node while it is built: the Type and the
// claim it makes at run time.
type UnionArm = {
	// The arm as written, still naming its Type Parameters.
	type: common.Type
	// See `appliedArmType`.
	applied: common.Type | null
	claim: {
		tag: string | null
		shape?: common.Type
		node: common.DescriptorNode
	} | null
}

// A Union-typed payload member, whose arms claim values by tag and by shape.
// See "Union payloads" in DEVELOPMENT.md.
function describeUnion(
	type: common.UnionType,
	description: Description,
	diagnostics: Diagnostics,
): common.DescriptorNode {
	let { generics, bindings, position } = description
	let arms: Array<UnionArm> = flattenUnionMembers(type).map((armType) => ({
		type: armType,
		applied: appliedArmType(armType, generics, bindings),
		claim: null,
	}))

	// The arms standing for a Type Parameter's values. Several would be
	// several fallbacks, so each takes the shape of its Type Argument.
	let parameterArms = arms.filter((arm) =>
		typeMentionsGenerics(arm.type, generics),
	)

	// Without Type Arguments to shape them, no descriptor tells such arms
	// apart, so the comparison is refused.
	if (
		position !== null &&
		parameterArms.length > 1 &&
		parameterArms.some((arm) => arm.applied === null)
	) {
		diagnostics.reportError(
			"This Choice's payload can not be compared here",
			position,
			{
				code: "indistinguishable-union-arms",
				labels: [
					primary(
						position,
						"two arms of a payload Union are one Type at runtime",
					),
				],
				notes: [
					`'${describeType(type)}' names ${countOf(parameterArms.length, "arm")} standing for a Type Parameter's values: ${parameterArms
						.map((arm) => `'${describeType(arm.type)}'`)
						.join(", ")}.`,
					"Type Parameters erase, so which arm a value belongs to is decided by the Type Arguments the receiver was applied to — and here they are Parameters themselves.",
				],
				helps: [
					"Compare the value where its Type Arguments are known, or write the arms so that something other than a Type Parameter tells them apart.",
				],
			},
		)
	}

	// The Types of the Type Parameter arms' values at this receiver, which a
	// concrete arm must not claim. A Union Argument is flattened.
	let witnessTypes = arms.flatMap((arm) =>
		arm.applied === null
			? []
			: arm.applied.kind === "Union"
				? flattenUnionMembers(arm.applied)
				: [arm.applied],
	)

	for (let arm of arms) {
		let node = describeMember(arm.type, description, diagnostics)

		// A Type Parameter arm claims no tag. Where there are several, each
		// one the receiver applies claims its Argument's shape.
		if (typeMentionsGenerics(arm.type, generics)) {
			arm.claim =
				parameterArms.length === 1 || arm.applied === null
					? { tag: null, node }
					: {
							tag: null,
							shape: runtimeShapeOf(arm.applied),
							node,
						}

			continue
		}

		let tag = runtimeTagOf(arm.type)
		let collisions =
			tag === null
				? []
				: witnessTypes.filter(
						(witnessType) => runtimeTagOf(witnessType) === tag,
					)

		if (collisions.length === 0) {
			arm.claim = { tag, node }
			continue
		}

		// An arm accepting exactly the Argument's values stops claiming, and
		// the witness answers for both.
		if (
			collisions.some(
				(witnessType) =>
					matchesType(arm.type, witnessType) &&
					matchesType(witnessType, arm.type),
			)
		) {
			continue
		}

		arm.claim = { tag, shape: runtimeShapeOf(arm.type), node }
	}

	// An Argument that strictly refines a concrete arm gives its Type
	// Parameter arm a shape, which `orderClaims` puts first.
	for (let arm of arms) {
		let applied = arm.applied

		if (applied === null || arm.claim === null) {
			continue
		}

		let refinesAnArm = arms.some(
			(other) =>
				other.applied === null &&
				other.claim?.shape !== undefined &&
				matchesType(other.type, applied),
		)

		if (refinesAnArm) {
			arm.claim.shape = runtimeShapeOf(applied)
		}
	}

	return {
		k: "union",
		arms: orderClaims(
			arms.flatMap((arm) => (arm.claim === null ? [] : [arm.claim])),
		),
	}
}

// The Type a Type Parameter arm stands for at this receiver. Null for a
// concrete arm, without a receiver, or where the receiver leaves its Type
// Parameters unbound.
function appliedArmType(
	arm: common.Type,
	generics: Set<string>,
	bindings: GenericBindings,
): common.Type | null {
	if (bindings.size === 0 || !typeMentionsGenerics(arm, generics)) {
		return null
	}

	let applied = applyGenericBindings(arm, bindings)

	return typeMentionsGenerics(applied, generics) ? null : applied
}

// The shaped claims, most specific first, since Record shapes are open. A tie
// goes to the Type Parameter's arm. Claims without a shape keep their places.
function orderClaims<Claim extends { tag: string | null; shape?: common.Type }>(
	claims: Array<Claim>,
): Array<Claim> {
	let shaped = claims.flatMap((claim, position) =>
		claim.shape === undefined
			? []
			: [{ claim, shape: claim.shape, position }],
	)

	if (shaped.length < 2) {
		return claims
	}

	let ordered = [...shaped].sort((left, right) => {
		let leftFitsRight = matchesType(right.shape, left.shape)
		let rightFitsLeft = matchesType(left.shape, right.shape)

		if (leftFitsRight !== rightFitsLeft) {
			return leftFitsRight ? -1 : 1
		}

		// Two shapes accepting exactly each other's values.
		if (leftFitsRight) {
			return left.claim.tag === null
				? -1
				: right.claim.tag === null
					? 1
					: 0
		}

		return 0
	})

	let claimed = [...claims]

	for (let [index, entry] of ordered.entries()) {
		claimed[shaped[index]!.position] = entry.claim
	}

	return claimed
}

// The part of a Type that `isValueOfType` checks, which is all a descriptor
// needs. Aliases, Type Arguments and a Case's `unitChoice` go. A Case keeps
// its payload, since its instantiations share one tag, and a member still a
// Type Parameter matches anything.
function runtimeShapeOf(type: common.Type): common.Type {
	switch (type.kind) {
		case "Record":
			return {
				kind: "Record",
				members: Object.fromEntries(
					Object.entries(type.members).map(([name, memberType]) => [
						name,
						runtimeShapeOf(memberType),
					]),
				),
			}
		case "List":
			return { kind: "List", itemType: runtimeShapeOf(type.itemType) }
		case "Dictionary":
			return {
				kind: "Dictionary",
				keyType: runtimeShapeOf(type.keyType),
				valueType: runtimeShapeOf(type.valueType),
			}
		case "Case":
			return {
				kind: "Case",
				choice: type.choice,
				name: type.name,
				members: Object.fromEntries(
					Object.entries(type.members).map(([name, memberType]) => [
						name,
						runtimeShapeOf(memberType),
					]),
				),
			}
		case "Union":
			return { kind: "Union", types: type.types.map(runtimeShapeOf) }
		// The predicate never reaches run time.
		case "Refinement":
			return runtimeShapeOf(type.base)
		default:
			return type
	}
}

function describeMembers(
	members: Record<string, common.Type>,
	description: Description,
	diagnostics: Diagnostics,
): Record<string, common.DescriptorNode> {
	let described: Record<string, common.DescriptorNode> = {}

	for (let [name, memberType] of Object.entries(members)) {
		described[name] = describeMember(memberType, description, diagnostics)
	}

	return described
}

// The router for a Choice's payload members, as a Record routes its own.
// `types` is the Type of each slot after the Type Parameters, in the order the
// walk met them. See "Equality descriptors" in DEVELOPMENT.md.
type ChoiceMemberRouting = {
	route: MemberRouter
	types: Array<common.Type>
}

function choiceMemberRouting(
	base: number,
	enrichment: Enrichment,
	position: common.Position,
): ChoiceMemberRouting {
	let types: Array<common.Type> = []

	return {
		types,
		route: (type) => {
			let asked = memberConformance(
				type,
				equatableProtocolName,
				enrichment,
				position,
			)
			let solved = asked.result

			// An ambiguity is forwarded, as `recordMemberRouting` forwards it,
			// but without the member's name, which the router does not have.
			for (let ambiguity of asked.ambiguities) {
				enrichment.diagnostics.report(ambiguity)
			}

			// A member with no conformance takes a slot, and the call reports
			// `unsatisfied-bound` for it. A refusal already reported, or the
			// cycle guard's, takes none: a recursive Type is a fine Program.
			if (
				!solved.ok &&
				(solved.cycle === true || solved.chain.length === 0)
			) {
				return null
			}

			if (
				solved.ok &&
				structuralIn(
					enrichment.scope,
					solved.source,
					equatableProtocolName,
				)
			) {
				return null
			}

			types.push(type)

			return base + types.length - 1
		},
	}
}

// A generic Choice's descriptor, read off the declared Alias, whose Cases
// still name the Type Parameters. `typeArguments` only shape Union payload
// arms. `position` is null for a silent build, as a speculative solve needs.
function derivedEquatableDescriptor(
	alias: common.GenericAliasType,
	typeArguments: Array<common.Type>,
	position: common.Position | null,
	diagnostics: Diagnostics,
	route: MemberRouter = () => null,
): common.DerivedEquatableDescriptor {
	let bindings: GenericBindings = new Map()

	for (let [index, generic] of alias.generics.entries()) {
		let typeArgument = typeArguments[index]

		if (typeArgument !== undefined) {
			bindings.set(generic.name, typeArgument)
		}
	}

	return descriptorForCases(
		choiceAliasCases(alias),
		{
			constrainedOrder: constrainedGenericOrder(alias),
			generics: new Set(alias.generics.map((generic) => generic.name)),
			bindings,
			position,
			route,
			own: null,
			open: new Set(),
		},
		diagnostics,
	)
}

// The descriptor for a receiver's Choice, or null where it has no plan.

export function derivedEquatableDescriptorFor(
	baseType: common.Type,
	enrichment: Enrichment,
	position: common.Position,
): common.DerivedEquatableDescriptor | null {
	return choiceRouting(baseType, enrichment, position)?.descriptor ?? null
}

// A Choice's whole plan: the descriptor and the Types whose witnesses fill
// the routed slots. Null where nothing routes and no payload mentions a Type
// Parameter. See "Equality descriptors" in DEVELOPMENT.md.

export function choiceRouting(
	baseType: common.Type,
	enrichment: Enrichment,
	position: common.Position,
	// Null builds the descriptor silently, for a speculative solve.
	descriptorPosition: common.Position | null = position,
): {
	// Null for a Choice that is not generic.
	alias: common.GenericAliasType | null
	descriptor: common.DerivedEquatableDescriptor
	routedTypes: Array<common.Type>
} | null {
	let { scope } = enrichment

	let alias = declaredChoiceAliasOf(baseType, scope)
	let parameterSlots =
		alias === null ? 0 : constrainedGenericOrder(alias).length
	let routing = choiceMemberRouting(parameterSlots, enrichment, position)

	let descriptor =
		alias === null
			? derivedEquatableDescriptorForCases(
					choiceCasesOf(baseType, scope),
					routing.route,
					enrichment.diagnostics,
				)
			: derivedEquatableDescriptor(
					alias,
					choiceTypeArgumentsOf(baseType),
					descriptorPosition,
					enrichment.diagnostics,
					routing.route,
				)

	if (parameterSlots === 0 && routing.types.length === 0) {
		return null
	}

	return { alias, descriptor, routedTypes: routing.types }
}

// The Cases of a Choice that is not generic, the whole Choice even for a
// receiver narrowed to one Case.
function choiceCasesOf(
	baseType: common.Type,
	scope: enricher.Scope,
): Array<common.Type> {
	let choiceType = choiceTypeOf(baseType, scope)

	if (choiceType === null) {
		return []
	}

	return choiceType.kind === "Union"
		? flattenUnionMembers(choiceType)
		: [choiceType]
}

// The same plan for a Choice without Type Parameters, so every member is
// `eq`, a routed `w` or the Choice itself.
function derivedEquatableDescriptorForCases(
	cases: Array<common.Type>,
	route: MemberRouter,
	diagnostics: Diagnostics,
): common.DerivedEquatableDescriptor {
	return descriptorForCases(
		cases,
		{
			constrainedOrder: [],
			generics: new Set(),
			bindings: new Map(),
			position: null,
			route,
			own: null,
			open: new Set(),
		},
		diagnostics,
	)
}

// Each Case's members under its tag. The Cases name the Choice they belong
// to, so its back edges become `self`.
function descriptorForCases(
	cases: Array<common.Type>,
	description: Description,
	diagnostics: Diagnostics,
): common.DerivedEquatableDescriptor {
	let descriptor: common.DerivedEquatableDescriptor = {}

	for (let caseType of cases) {
		if (caseType.kind !== "Case") {
			continue
		}

		descriptor[`${caseType.choice}#${caseType.name}`] = describeMembers(
			caseType.members,
			{ ...description, own: caseType.choice },
			diagnostics,
		)
	}

	return descriptor
}

// The derived equality of a Choice receiver, a fallback for when no written
// Namespace answers. See "Derived conformances" in DEVELOPMENT.md.

export function derivedEquatableNamespace(
	baseType: common.Type,
	enrichment: Enrichment,
	// Where routing is asked, silently. Completion and Hover come through
	// the same funnel, `namespacesDeclaringMethod`. Null routes nothing.
	position: common.Position | null = null,
): common.NamespaceType | null {
	let { scope } = enrichment

	let choiceType = choiceTypeOf(baseType, scope)

	if (choiceType === null) {
		return null
	}

	return derivedEquatableNamespaceForChoice(choiceType, {
		declaredAlias: declaredChoiceAliasOf(baseType, scope),
		typeArguments: choiceTypeArgumentsOf(baseType),
		routedTypes:
			position === null
				? []
				: (choiceRouting(baseType, enrichment, position, null)
						?.routedTypes ?? []),
	})
}

// The same Namespace built from a Choice in hand, as the language server has
// one. For a generic Choice the Methods are conditional, and `typeArguments`
// pin the receiver's Type Arguments. See "Derived equality for a generic
// Choice" in DEVELOPMENT.md.

export function derivedEquatableNamespaceForChoice(
	choiceType: common.Type,
	{
		declaredAlias = null,
		typeArguments = [],
		routedTypes = [],
	}: {
		declaredAlias?: common.GenericAliasType | null
		typeArguments?: Array<common.Type>
		// The routed payload members, each a bounded Type Parameter pinned to the
		// member's Type, whose witness `resolveConformances` solves.
		routedTypes?: Array<common.Type>
	} = {},
): common.NamespaceType {
	let isGeneric = declaredAlias !== null && declaredAlias.generics.length > 0

	// The bounded Type Parameters, borrowed under names no source can spell,
	// so a caller's own `T` does not capture them.
	let borrowed: GenericBindings = new Map()

	if (isGeneric && declaredAlias !== null) {
		for (let name of constrainedGenericOrder(declaredAlias)) {
			borrowed.set(name, {
				kind: "GenericUse",
				name: borrowedGenericName(name),
			})
		}
	}

	// A fresh list per Method, never the Alias' own Declarations.
	let boundGenerics: Array<common.GenericDeclaration> =
		isGeneric && declaredAlias !== null
			? constrainedGenericOrder(declaredAlias).map((name) => {
					// A receiver's Type Argument is a default, not `infer`, so
					// inference seeds it and checks the Arguments against it.
					let pinned =
						typeArguments[
							declaredAlias.generics.findIndex(
								(generic) => generic.name === name,
							)
						]

					return {
						name: borrowedGenericName(name),
						infer: pinned === undefined,
						defaultType: pinned ?? null,
						constraint: "Equatable",
					}
				})
			: []

	// One per routed member after them, pinned, since nothing at the call
	// could infer it.
	boundGenerics = [
		...boundGenerics,
		...routedTypes.map((memberType, index) => ({
			name: routedMemberGenericName(index),
			infer: false,
			defaultType: memberType,
			constraint: "Equatable",
		})),
	]

	// The unapplied body Union, under the borrowed names, for inference to
	// bind the bounds from.
	let parameterType =
		isGeneric && declaredAlias !== null
			? applyGenericBindings(declaredAlias.aliasedType, borrowed)
			: choiceType

	let method = (
		description: string,
		returns: string,
	): common.SimpleMethodType => ({
		kind: "SimpleMethod",
		generics: boundGenerics.map((generic) => ({ ...generic })),
		parameterTypes: [
			{ name: null, type: parameterType },
			{
				name: null,
				type: parameterType,
				documentation: "the Choice to compare with",
			},
		],
		returnType: { kind: "Boolean" },
		documentation: {
			description,
			parameters: [{ name: "other", text: "the Choice to compare with" }],
			returns,
			examples: [],
			position: null,
		},
	})

	return {
		kind: "Namespace",
		name: derivedEquatableNamespaceName,
		targetType: choiceType,
		generics: [],
		properties: {},
		methods: {
			is: method(
				"Answers whether both are the same Case, carrying equal payloads.",
				"`true` when both are the same Case and their payloads are equal.",
			),
			isNot: method(
				"Answers whether the two are different Cases, or carry differing payloads.",
				"`true` when the Cases differ, or their payloads do.",
			),
		},
		conformsTo: ["Equatable"],
	}
}

// Whether no Case of a Choice carries a payload, so its Case names say
// everything there is to print.

export function choiceCasesArePayloadFree(choiceType: common.Type): boolean {
	let cases =
		choiceType.kind === "Union"
			? flattenUnionMembers(choiceType)
			: [choiceType]

	return (
		cases.length > 0 &&
		cases.every(
			(caseType) =>
				caseType.kind === "Case" &&
				Object.keys(caseType.members).length === 0,
		)
	)
}

// The derived printing of a Choice without payloads, or null. It needs no
// Type Parameters, since no payload can mention one.

export function derivedPrintableNamespaceForChoice(
	choiceType: common.Type,
): common.NamespaceType | null {
	if (!choiceCasesArePayloadFree(choiceType)) {
		return null
	}

	let toString: common.SimpleMethodType = {
		kind: "SimpleMethod",
		generics: [],
		parameterTypes: [{ name: null, type: choiceType }],
		returnType: { kind: "String" },
		documentation: {
			description: "Answers the Case's name as a String.",
			parameters: [],
			returns: "the name of the Case, without its `#`.",
			examples: [],
			position: null,
		},
	}

	return {
		kind: "Namespace",
		name: derivedPrintableNamespaceName,
		targetType: choiceType,
		generics: [],
		properties: {},
		methods: { toString },
		conformsTo: [printableProtocolName],
	}
}

// The runtime tags of a Choice's Cases in declaration order, which is what a
// derived `cases()` answers. Null where a Case carries a payload.

export function derivedCaseTags(choiceType: common.Type): Array<string> | null {
	if (!choiceCasesArePayloadFree(choiceType)) {
		return null
	}

	let cases =
		choiceType.kind === "Union"
			? flattenUnionMembers(choiceType)
			: [choiceType]

	return cases.map((caseType) =>
		caseType.kind === "Case" ? `${caseType.choice}#${caseType.name}` : "",
	)
}

// The derived Case listing of a Choice without payloads, or null. Its
// signature is the Protocol's requirement with `Self` bound to the Choice, so
// the two can not drift.

export function derivedEnumerableNamespaceForChoice(
	choiceType: common.Type,
	protocol: common.ProtocolType,
): common.NamespaceType | null {
	let requirement = protocol.methods[enumerableMethodName]

	if (requirement === undefined || !choiceCasesArePayloadFree(choiceType)) {
		return null
	}

	return {
		kind: "Namespace",
		name: derivedEnumerableNamespaceName,
		targetType: choiceType,
		generics: [],
		properties: {},
		methods: {
			[enumerableMethodName]: applyGenericBindings(
				requirement,
				new Map([["Self", choiceType]]),
			) as common.MethodType,
		},
		conformsTo: [enumerableProtocolName],
	}
}

// The derived Case listing a Namespace over a Choice reaches, or null. A
// written `cases` replaces it, and a generic Namespace derives none. See
// "Derived conformances" in DEVELOPMENT.md.

export function derivedEnumerableNamespaceFor(
	namespace: common.NamespaceType,
	scope: enricher.Scope,
): common.NamespaceType | null {
	if (
		namespace.generics.length > 0 ||
		namespace.targetType === null ||
		Object.hasOwn(namespace.methods, enumerableMethodName)
	) {
		return null
	}

	let protocol = knownProtocol(enumerableProtocolName, scope)

	return protocol === null
		? null
		: derivedEnumerableNamespaceForChoice(namespace.targetType, protocol)
}

// The derived printing a receiver reaches, or null. It answers only where a
// Namespace found for the receiver states `is Printable`.

export function derivedPrintableNamespace(
	baseType: common.Type,
	namespaces: Iterable<common.NamespaceType>,
	enrichment: Enrichment,
): common.NamespaceType | null {
	let { scope } = enrichment

	let choiceType = choiceTypeOf(baseType, scope)

	if (choiceType === null) {
		return null
	}

	let protocol = knownProtocol(printableProtocolName, scope)
	let declared = false

	for (let namespace of namespaces) {
		if (!namespace.conformsTo?.includes(printableProtocolName)) {
			continue
		}

		// A `toString` another of its Protocols provides fulfils the
		// requirement, so no derive stands in.
		let provider =
			protocol === null
				? null
				: conformanceProvidersIn(
						namespace.conformsTo,
						protocol,
						namespace.targetType ?? baseType,
						scope,
					)("toString")
		let bindings =
			namespace.generics.length === 0
				? new Map()
				: bindNamespaceTarget(namespace, baseType)

		if (
			provider !== null &&
			bindings !== null &&
			providerConformanceHolds(
				namespace,
				bindings,
				provider,
				baseType,
				enrichment,
			)
		) {
			return null
		}

		declared = true
		break
	}

	return declared ? derivedPrintableNamespaceForChoice(choiceType) : null
}

export function derivesPrinting(
	binding: common.Type,
	scope: enricher.Scope,
): boolean {
	let choiceType = choiceTypeOf(binding, scope)

	return (
		choiceType !== null &&
		derivedPrintableNamespaceForChoice(choiceType) !== null
	)
}
