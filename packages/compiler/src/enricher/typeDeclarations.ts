import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	booleanQuestionFor,
	choiceIdentity,
	describeType,
} from "../helpers/describe"
import { reducedRationalSpelling } from "../helpers/predicateEval"
import { canonicalPredicateConjuncts } from "../types/predicates"
import { typeContainsError } from "../types/walks"
import { refusedBound, resolveWrittenBounds } from "./bounds"
import { silentCheckedConformances } from "./conformanceChecks"
import { declareVariableInScope, enrichExpression } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { isConjunction } from "./flowNarrowing"
import { inferAssociatedTypes } from "./inferredAssociatedTypes"
import { weaveMethodBounds } from "./methodBounds"
import { orphanedProtocol } from "./orphanConformances"
import { isOpaquePredicate, resolvedConjunct } from "./predicateAliases"
import { resolveAppliedProtocol } from "./protocolArguments"
import {
	impliedTargetBounds,
	resolveAliasedType,
	resolveDeclaredType,
	resolveGenericDeclarations,
	resolveMethodType,
	resolveType,
	scopeWithGenerics,
} from "./resolvers"
import { childScope, modulePathOf } from "./scope"
import { typeBodiedProperties } from "./staticProperties"
import { boundNamespaceGenerics } from "./typeParameters"
import { whereBoundsByGeneric } from "./whereGenerics"

// What a Type Alias means, `where` clause included. The predicate is enriched
// on every call and never kept, since the hoist may read it before the
// Namespace answering it exists.

export function resolveTypeAliasStatementType(
	node: parser.TypeAliasStatementNode,
	enrichment: Enrichment,
): common.Type {
	let type = resolveTypeAliasStatementSkeleton(node, enrichment)
	let refinement = pendingRefinementIn(type)

	if (refinement === null || node.predicate === null) {
		return type
	}

	let conjuncts = resolveRefinementConjuncts(
		node.predicate,
		refinement.base,
		enrichment.within(refinementPredicateScope(node, enrichment)),
	)

	// A refused clause leaves the Alias meaning what it would without one. A
	// generic Alias keeps its wrapper, so `NonEmptyList<String>` still takes
	// Arguments. A distinct Type stays distinct.
	if (conjuncts === null && refinement.distinct !== undefined) {
		refinement.predicate.conjuncts = []

		return type
	}

	if (conjuncts === null) {
		return type.kind === "GenericAlias"
			? { ...type, aliasedType: refinement.base }
			: refinement.base
	}

	refinement.predicate.conjuncts = conjuncts

	return type
}

// The Refinement a skeleton hoisted with its predicate unread, or null. A
// generic refined Alias wraps it, so this looks inside the wrapper.

export function pendingRefinementIn(
	type: common.Type,
): common.RefinementType | null {
	let refinement =
		type.kind === "GenericAlias" && type.aliasedType.kind === "Refinement"
			? type.aliasedType
			: type

	return refinement.kind === "Refinement" &&
		refinement.predicate.conjuncts === null
		? refinement
		: null
}

// The Scope a refined Alias' predicate resolves in, with a generic one's Type
// Parameters as opaque uses. See "Reading a refined Alias" in DEVELOPMENT.md.

export function refinementPredicateScope(
	node: parser.TypeAliasStatementNode,
	enrichment: Enrichment,
): enricher.Scope {
	return node.generics.length === 0
		? enrichment.scope
		: scopeWithGenerics(node.generics, enrichment)
}

// The Alias' Type without its predicate, the half hoisting can always resolve.
// See "Reading a refined Alias" in DEVELOPMENT.md.

export function resolveTypeAliasStatementSkeleton(
	node: parser.TypeAliasStatementNode,
	enrichment: Enrichment,
): common.Type {
	let aliasedType = resolveAliasedType(node, enrichment)

	if (node.predicate === null && node.distinct !== true) {
		return aliasedType
	}

	let base =
		aliasedType.kind === "GenericAlias"
			? aliasedType.aliasedType
			: aliasedType

	let refined =
		node.predicate !== null &&
		refinementSkeletonAdmissible(node, base, enrichment.diagnostics)

	if (node.distinct !== true && !refined) {
		return aliasedType
	}

	let refinement: common.RefinementType = {
		kind: "Refinement",
		name: node.name.content,
		base: node.distinct === true ? withoutAliasName(base, node) : base,
		predicate: { conjuncts: refined ? null : [] },
		...(node.distinct === true
			? distinctFields(node, enrichment.scope, aliasedType)
			: {}),
	}

	return aliasedType.kind === "GenericAlias"
		? { ...aliasedType, aliasedType: refinement }
		: refinement
}

// A distinct Type's identity, by the Choice rule. A generic one stamps its
// own Type Parameters as Type Arguments, so an application substitutes them
// even where no member names one. See "Distinct Types" in DEVELOPMENT.md.
function distinctFields(
	node: parser.TypeAliasStatementNode,
	scope: enricher.Scope,
	aliasedType: common.Type,
): Pick<common.RefinementType, "distinct" | "typeArguments"> {
	let distinct = {
		identity: choiceIdentity(modulePathOf(scope), node.name.content),
	}

	if (aliasedType.kind !== "GenericAlias") {
		return { distinct }
	}

	return {
		distinct,
		typeArguments: aliasedType.generics.map(
			(generic): common.GenericUse => ({
				kind: "GenericUse",
				name: generic.name,
				...(generic.constraint == null
					? {}
					: { constraint: generic.constraint }),
			}),
		),
	}
}

// The base of a distinct Type without the name `resolveAliasedType` lends an
// anonymous Record or Union. The name is the distinct Type's, not its base's.
function withoutAliasName(
	base: common.Type,
	node: parser.TypeAliasStatementNode,
): common.Type {
	if (
		(base.kind === "Record" || base.kind === "Union") &&
		base.name === node.name.content
	) {
		let unnamed = { ...base }

		delete unnamed.name

		return unnamed
	}

	return base
}

// The Scope a predicate is read in: `@` bound to the base as a Constant, in a
// child Scope.
export function scopeWithRefinedSelf(
	base: common.Type,
	enrichment: Enrichment,
): enricher.Scope {
	return declareVariableInScope(
		"@",
		base,
		enrichment.within(
			childScope(enrichment.scope, { isRefinementPredicate: true }),
		),
		"constant",
	)
}

// The refusals that need no predicate. Each reports before it answers false.
function refinementSkeletonAdmissible(
	node: parser.TypeAliasStatementNode,
	aliasedType: common.Type,
	diagnostics: Diagnostics,
): boolean {
	// A poisoned base was already reported, so it is refused silently.
	if (typeContainsError(aliasedType)) {
		return false
	}

	if (!isRefinableBase(aliasedType)) {
		let described = describeRefinementBase(aliasedType)

		diagnostics.reportError(
			`A 'where' clause can not refine ${described}`,
			node.type.position,
			{
				code: "invalid-refinement-predicate",
				labels: [primary(node.type.position, `this is ${described}`)],
				notes: [
					"A checked refinement is written on an Integer, a Rational, a String, an applied List or an applied Dictionary — 'List<String>', never a bare 'List'.",
				],
				// Dropping the clause answers a different Declaration, so the
				// Help says what it costs. The other Help names the bases that
				// can carry the clause.
				helps: [
					`Drop the 'where' clause from '${node.name.content}', which leaves the Alias naming ${described} and nothing more.`,
					"Or write the refinement on a base one can be checked against — an Integer, a Rational, a String, an applied List or an applied Dictionary.",
				],
			},
		)

		return false
	}

	return true
}

// The predicate read at last, once the answering Namespace is in Scope. Null
// when the clause is refused, and every refusal is reported.

export function resolveRefinementConjuncts(
	predicateNode: parser.ExpressionNode,
	base: common.Type,
	enrichment: Enrichment,
): Array<common.PredicateConjunct> | null {
	let predicate = enrichExpression(
		predicateNode,
		enrichment.within(scopeWithRefinedSelf(base, enrichment)),
	)

	// As `validateCondition` asks of an `if`. An Error was already reported.
	if (predicate.type.kind !== "Boolean") {
		if (predicate.type.kind !== "Error") {
			enrichment.diagnostics.reportError(
				"This predicate is not a Boolean",
				predicateNode.position,
				{
					code: "predicate-not-boolean",
					labels: [
						primary(
							predicateNode.position,
							`this is ${describeType(predicate.type)}`,
						),
					],
					notes: [
						"A 'where' clause is a question about the value being refined, so it has to answer 'true' or 'false'.",
					],
					// A predicate is one call on `@`, so the Help names a
					// Boolean Method the base has.
					helps: [
						`Call a Method on '@' that answers a Boolean — '@::${booleanQuestionFor(base)}', for instance.`,
					],
				},
			)
		}

		return null
	}

	let conjuncts = extractPredicateConjuncts(predicate, enrichment)

	if (conjuncts === null) {
		return null
	}

	return canonicalPredicateConjuncts(conjuncts)
}

// The bases a `where` clause may refine. See "Reading a refined Alias" in
// DEVELOPMENT.md.
function isRefinableBase(type: common.Type): boolean {
	return (
		type.kind === "Integer" ||
		type.kind === "Rational" ||
		type.kind === "String" ||
		type.kind === "List" ||
		type.kind === "Dictionary"
	)
}

// An anonymous Union takes the Alias' own name, so the borrowed name is dropped
// and the members are spelled out.
function describeRefinementBase(type: common.Type): string {
	return type.kind === "Union" && type.name !== undefined
		? describeType({ ...type, name: undefined })
		: describeType(type)
}

// The conjunct set a typed predicate spells, or null after a report. See
// "Reading a refined Alias" in DEVELOPMENT.md.
function extractPredicateConjuncts(
	predicate: common.typed.ExpressionNode,
	enrichment: Enrichment,
): Array<common.PredicateConjunct> | null {
	if (predicate.nodeType !== "MethodInvocation") {
		reportInvalidPredicateLeaf(
			predicate.position,
			"this is not a Method call on '@'",
			"Write a Method call on '@' — '@::isNot(0)' — optionally joined with '::and(…)'.",
			enrichment.diagnostics,
		)

		return null
	}

	if (isConjunction(predicate)) {
		let left = extractPredicateConjuncts(predicate.base, enrichment)
		let right = extractPredicateConjuncts(
			predicate.arguments[0].value,
			enrichment,
		)

		return left === null || right === null ? null : [...left, ...right]
	}

	if (predicate.base.nodeType !== "Self") {
		reportInvalidPredicateLeaf(
			predicate.base.position,
			"this is not '@'",
			"Call the Method on '@' directly.",
			enrichment.diagnostics,
		)

		return null
	}

	let args: Array<string | boolean> = []

	for (let argument of predicate.arguments) {
		let literal = literalPredicateArgument(argument.value)

		if (literal === null) {
			reportInvalidPredicateLeaf(
				argument.value.position,
				"this is not a literal value",
				"Pass a written Integer, Rational, String or Boolean.",
				enrichment.diagnostics,
			)

			return null
		}

		args.push(literal)
	}

	let conjunct = resolvedConjunct(predicate, args, enrichment.scope)

	if (isOpaquePredicate(predicate, conjunct)) {
		reportOpaquePredicate(predicate, enrichment.diagnostics)
	}

	return [conjunct]
}

// A leaf whose Method the compiler reads nothing off. The refinement still
// works, but only a call of that very Method proves it. See "Opaque
// predicates" in DEVELOPMENT.md.
function reportOpaquePredicate(
	predicate: common.typed.MethodInvocationNode,
	diagnostics: Diagnostics,
): void {
	let name = predicate.member.name
	let position = predicate.member.position

	diagnostics.reportInformation(
		`'${name}' is related to no other question`,
		position,
		{
			code: "opaque-predicate",
			labels: [
				primary(
					position,
					`only a call of '${name}' itself proves this`,
				),
			],
			notes: [
				`Only a body written '<- @::other(…)', maybe ending in '::negate()', is read. '${name}' is written another way, so an 'if' asking any other question proves nothing about it.`,
			],
			helps: [
				`Write '${name}' as one call on '@' where it asks what another predicate asks.`,
			],
		},
	)
}

function reportInvalidPredicateLeaf(
	position: common.Position,
	label: string,
	help: string,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"This is not a predicate a refinement can be checked by",
		position,
		{
			code: "invalid-refinement-predicate",
			labels: [primary(position, label)],
			notes: [
				"A predicate is one Method call on '@' with literal Arguments, or several of them joined with '::and(…)'.",
			],
			helps: [help],
		},
	)
}

// A literal Argument as the stable scalar a conjunct key is built from. An
// Integer keeps its digits, and a Rational its lowest terms, so `0/1` and `0/2`
// are one key. A String keeps its JSON quotes, so `@::check(1)` and
// `@::check("1")` differ.

export function literalPredicateArgument(
	value: common.typed.ExpressionNode,
): string | boolean | null {
	switch (value.nodeType) {
		case "IntegerValue":
			return value.value
		case "StringValue":
			return JSON.stringify(value.value)
		case "BooleanValue":
			return value.value
		case "RationalValue":
			return reducedRationalSpelling(value.numerator, value.denominator)
		default:
			return null
	}
}

// A Namespace's own name bound to the Namespace, so `Reader.readsBase` reads
// the same inside `namespace Reader` as outside. It is a member only, so a
// same-named Type Alias is not shadowed.
export function scopeWithNamespaceSelf(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	scope: enricher.Scope,
): enricher.Scope {
	return childScope(scope, {
		members: { [node.name.content]: type },
		declarations: { [node.name.content]: node.name.position },
		constants: new Set([node.name.content]),
		// Read only by `unknown-name`; see `Scope.namespace`.
		namespace: { name: node.name.content, type },
	})
}

// What a declaration read by the hoist is told, and what a Namespace tells
// back. See "Hoisting" in DEVELOPMENT.md.
export type HoistView = {
	// The Protocols of the Scope not hoisted yet. A clause naming one throws,
	// which keeps the Namespace back.
	pendingProtocols: ReadonlySet<string>
	// The Modules hoisted together, which a static Property left untyped
	// records. See "Static Properties while hoisting" in DEVELOPMENT.md.
	group: ReadonlySet<string | null>
	// Set for the pass over what the first kept back, where a static
	// Property whose value does not resolve takes its annotation.
	settling: boolean
	// The Namespaces whose clauses named a Protocol that had not arrived.
	// `settleConformanceClauses` reads them again after the hoist.
	unsettled: Set<common.NamespaceType>
}

export function resolveNamespaceDefinitionStatementType(
	node: parser.NamespaceDefinitionStatementNode,
	enrichment: Enrichment,
	// Set only by the hoist. It turns on the silent bound weave, so earlier use
	// sites see the bounds.
	hoist: HoistView | null = null,
): common.NamespaceType {
	let { scope } = enrichment

	// Namespace Type Parameters are visible in the target Type and every
	// signature, with any bound the target Type implies; see
	// `impliedTargetBounds`.
	let impliedBounds = impliedTargetBounds(node, enrichment)
	let typeParameterScope = scopeWithGenerics(
		node.generics,
		enrichment,
		impliedBounds,
	)
	// `type Item = Integer` reads as `Item` in every signature of the body.
	let associatedTypes: Record<string, common.Type> = {}

	for (let associated of node.associatedTypes) {
		associatedTypes[associated.name.content] = resolveType(
			associated.type,
			enrichment.within(typeParameterScope),
		)
	}

	let genericScope =
		node.associatedTypes.length === 0
			? typeParameterScope
			: childScope(typeParameterScope, { types: associatedTypes })

	let clauses = resolveConformanceClauses(node, enrichment)

	// The maps the Type carries are filled in place, so the Namespace seen
	// inside its own body has every member resolved so far.
	let properties: Record<string, common.Type> = {}
	let methods: Record<string, common.MethodType> = {}

	let resultType: common.NamespaceType = {
		kind: "Namespace",
		targetType:
			node.targetType === null
				? null
				: resolveType(node.targetType, enrichment.within(genericScope)),
		name: node.name.content,
		generics: boundNamespaceGenerics(
			resolveGenericDeclarations(node.generics, enrichment),
			impliedBounds,
		),
		properties,
		methods,
		conformsTo: clauses.conformsTo,
		conformanceConditions: clauses.conformanceConditions,
		...(node.associatedTypes.length === 0 ? {} : { associatedTypes }),
	}

	if (clauses.unsettled && hoist !== null) {
		hoist.unsettled.add(resultType)
	}

	// Native Properties first: the runtime answers them, so any Property may
	// read one.
	for (let [memberKey, memberValue] of Object.entries(node.properties)) {
		if (memberValue.value !== null) {
			// A bodied Property is seeded as Error until its value is enriched.
			// The validator, which knows the initialiser order, refuses a read
			// that comes too early.
			properties[memberKey] = { kind: "Error" }

			continue
		}

		// A native static Property's annotation is its Type, as in
		// `static Pi: Transcendental`. One with neither a value nor an
		// annotation is reported, rather than shipping a Property of no Type.
		if (memberValue.type === null) {
			enrichment.diagnostics.reportError(
				`Native Property '${memberKey}' declares no Type`,
				memberValue.name.position,
				{
					code: "native-property-without-type",
					labels: [
						primary(
							memberValue.name.position,
							"no Type and no value",
						),
					],
					helps: [`Annotate it: 'static ${memberKey}: Type'.`],
				},
			)
		}

		properties[memberKey] = resolveDeclaredType(
			memberValue.type,
			enrichment,
		)
	}

	// Methods resolve before the Property values, since a Method is installed
	// ahead of every static initialiser and a value may call one.
	for (let [methodName, methodValue] of Object.entries(node.methods)) {
		methods[methodName] = resolveMethodType(
			methodValue,
			enrichment.within(
				scopeWithNamespaceSelf(node, resultType, genericScope),
			),
			resultType.targetType,
			resultType.generics,
		)
	}

	// An associated Type no entry fixes is read off these signatures.
	inferAssociatedTypes(resultType, scope)

	// A Property's Type is its value's.
	typeBodiedProperties(
		node,
		properties,
		scopeWithNamespaceSelf(node, resultType, scope),
		enrichment,
		hoist,
	)

	if (hoist !== null) {
		weaveMethodBounds(
			node,
			resultType,
			silentCheckedConformances(
				node,
				resultType,
				enrichment,
				hoist.pendingProtocols,
			),
			enrichment,
			"silent",
		)
	}

	return resultType
}

// A Namespace's `is` clauses as identities, each expanded through every
// Protocol it extends. A name that resolves to nothing is left out and makes
// the answer `unsettled`; `checkProtocolConformance` is what reports it.
function resolveConformanceClauses(
	node: parser.NamespaceDefinitionStatementNode,
	enrichment: Enrichment,
): {
	conformsTo: Array<string>
	conformanceConditions: Record<
		string,
		Array<{ generic: string; protocol: string }>
	>
	unsettled: boolean
} {
	let conformanceConditions: Record<
		string,
		Array<{ generic: string; protocol: string }>
	> = {}
	// Every Protocol a clause names and each one it extends, kept flat. A
	// clause's conditions apply to each Protocol it grants.
	let conformsTo: Array<string> = []
	// The Protocols some clause grants outright, which a later conditional
	// clause can not put conditions back on.
	let unconditional = new Set<string>()
	let unsettled = false
	// A clause's Type Arguments may name the Namespace's Type Parameters, as in
	// `is Wrapping<Item>`.
	let argumentScope = scopeWithGenerics(node.generics, enrichment)

	for (let clause of node.conformsTo) {
		let conditions =
			clause.conditions.length === 0
				? null
				: [...whereBoundsByGeneric(clause.conditions)].flatMap(
						([generic, bounds]) => {
							let bound = resolveWrittenBounds(
								bounds,
								enrichment.within(argumentScope),
								"silent",
							)

							if (bound === null || bound === refusedBound) {
								unsettled = true

								return []
							}

							return [{ generic, protocol: bound }]
						},
					)

		let protocol = resolveAppliedProtocol(
			clause,
			enrichment.within(argumentScope),
			"silent",
		)

		if (protocol === null) {
			unsettled = true

			continue
		}

		// An orphan clause is reported where the Namespace is, and grants nothing.
		if (orphanedProtocol(node, protocol, enrichment) !== undefined) {
			continue
		}

		for (let identity of [
			protocol.identity,
			...(protocol.conformsTo ?? []),
		]) {
			if (!conformsTo.includes(identity)) {
				conformsTo.push(identity)
			}

			// The weakest grant wins: in
			// `is Ordered where Item is Ordered, is Ranked`, both extending
			// `Named`, the second grants `Named` outright.
			if (conditions === null) {
				unconditional.add(identity)
				delete conformanceConditions[identity]
			} else if (
				!unconditional.has(identity) &&
				conformanceConditions[identity] === undefined
			) {
				conformanceConditions[identity] = conditions
			}
		}
	}

	return { conformsTo, conformanceConditions, unsettled }
}

// Reads a hoisted Namespace's clauses again once every import is bound, writing
// into the list and record every copy of the Type shares. False where nothing
// is unsettled.

export function settleConformanceClauses(
	type: common.NamespaceType,
	node: parser.NamespaceDefinitionStatementNode,
	enrichment: Enrichment,
	unsettled: ReadonlySet<common.NamespaceType>,
): boolean {
	if (!unsettled.has(type)) {
		return false
	}

	let settled = resolveConformanceClauses(node, enrichment)
	let conformsTo = type.conformsTo ?? []
	let conditions = type.conformanceConditions ?? {}

	conformsTo.splice(0, conformsTo.length, ...settled.conformsTo)

	for (let identity of Object.keys(conditions)) {
		delete conditions[identity]
	}

	Object.assign(conditions, settled.conformanceConditions)
	inferAssociatedTypes(type, enrichment.scope)

	return true
}
