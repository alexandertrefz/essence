import type { common, enricher } from "@essence-lang/interfaces"

import { derivedEquatableNamespaceName } from "../helpers/conformance"
import { describeType } from "../helpers/describe"
import {
	admissionOfWrittenValue,
	describePredicate,
} from "../helpers/predicateEval"
import { matchesType, matchesTypeWithBindings } from "../types/algebra"
import { noAdmission } from "../types/existentialAdmission"
import { refinementWithTypeArguments } from "../types/pendingRefinements"
import {
	canonicalPredicateConjuncts,
	impliedConjunctKeys,
	negatedPredicateConjunct,
	predicateConjunctKey,
	provenConjuncts,
} from "../types/predicates"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { typeContainsError } from "../types/walks"
import { narrowedToCases } from "./caseTests"
import { declareVariableInScope, findDeclaringScope } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { casesProvenBy, resolvedConjunct } from "./predicateAliases"
import {
	bindValue,
	childScope,
	expectedReturnTypeIn,
	scopeMap,
	typeDeclarationCount,
} from "./scope"
import { literalPredicateArgument } from "./typeDeclarations"

// What a condition proves about one binding, and the binding's Type where it
// was asked. The Type comes from the typed receiver, since an enclosing `else`
// may already have narrowed the name.
type ProvenConjuncts = {
	receiverType: common.Type
	conjuncts: Array<common.PredicateConjunct>
}

// Keyed by the name a shadow is declared under: an Identifier's, or `@`.
type ConditionEvidence = Map<string, ProvenConjuncts>
// A binding and the Type a branch has established for it: a refinement, or the
// Cases of a Choice a Case test proved.
export type Narrowing = { name: string; type: common.Type }
// What a condition establishes for the branch it opens. The answer is also
// recorded for coverage, which can not tell later, since refinements are erased
// before the optimiser runs.
export function trueBranchNarrowings(
	condition: common.typed.ExpressionNode,
	scope: enricher.Scope,
): Array<Narrowing> {
	return narrowingsFor(conditionEvidence(condition, scope), scope)
}

// The Scope a branch's body is enriched in: a child of the shadows, so the body
// may declare a narrowed name again.
export function branchScope(
	narrowings: Array<Narrowing>,
	enrichment: Enrichment,
): enricher.Scope {
	return childScope(scopeShadowing(narrowings, enrichment))
}

// What a condition establishes for the branch it answered `false` in. A nested
// `else if` is enriched in that Scope, so it adds to the complement.
export function falseBranchNarrowings(
	condition: common.typed.ExpressionNode,
	scope: enricher.Scope,
): Array<Narrowing> {
	return narrowingsFor(complementEvidence(condition, scope), scope)
}

// The Scope a branch's shadows are declared in, or the Scope itself when there
// are none. A shadow carries the name's `selfMemberAliases`. See "Narrowing" in
// DEVELOPMENT.md.
export function scopeShadowing(
	narrowings: Array<Narrowing>,
	enrichment: Enrichment,
): enricher.Scope {
	let { scope } = enrichment

	if (narrowings.length === 0) {
		return scope
	}

	let narrowScope = childScope(scope)

	for (let narrowing of narrowings) {
		let declaring = findDeclaringScope(narrowing.name, scope)
		let alias = declaring?.selfMemberAliases?.[narrowing.name]
		let declaration = declaring?.declarations[narrowing.name]

		if (alias !== undefined) {
			;(narrowScope.selfMemberAliases ??= scopeMap())[narrowing.name] =
				alias
		}

		declareVariableInScope(
			narrowing.name,
			narrowing.type,
			enrichment.within(narrowScope),
			"constant",
		)

		// The shadow is the same value, declared where the name was.
		if (declaration !== undefined) {
			narrowScope.declarations[narrowing.name] = declaration
		}
	}

	return narrowScope
}

// Narrows names for the rest of the block a guard stands in, after an `if`
// whose branch always leaves. Declared in the block's own Scope, so it ends
// with the block. See "Narrowing after a guard" in DEVELOPMENT.md.
export function narrowRestOfBlock(
	narrowings: Array<Narrowing>,
	scope: enricher.Scope,
): void {
	if (narrowings.length === 0 || expectedReturnTypeIn(scope) === undefined) {
		return
	}

	for (let narrowing of narrowings) {
		let declaring = findDeclaringScope(narrowing.name, scope)

		// A name this block declared is retyped where it stands.
		if (declaring === scope) {
			bindValue(scope, narrowing.name, narrowing.type)

			continue
		}

		let alias = declaring?.selfMemberAliases?.[narrowing.name]
		let declaration = declaring?.declarations[narrowing.name]

		if (alias !== undefined) {
			;(scope.selfMemberAliases ??= scopeMap())[narrowing.name] = alias
		}

		bindValue(scope, narrowing.name, narrowing.type)
		scope.constants.add(narrowing.name)

		if (declaration !== undefined) {
			scope.declarations[narrowing.name] = declaration
		}
	}
}

// Whether a branch never reaches its end: its last Statement is a `<-`, or an
// `if` whose two branches both leave.
export function alwaysLeaves(
	body: Array<common.typed.ImplementationNode>,
): boolean {
	let last = body.at(-1)

	if (last === undefined) {
		return false
	}

	if (last.nodeType === "ReturnStatement") {
		return true
	}

	return (
		last.nodeType === "IfElseStatement" &&
		alwaysLeaves(last.trueBody) &&
		alwaysLeaves(last.falseBody)
	)
}

// The evidence a condition hands its true branch, read as a flattened
// conjunction. Nothing here reports, since an `if` asks rather than claims.
export function conditionEvidence(
	condition: common.typed.ExpressionNode,
	scope: enricher.Scope,
): ConditionEvidence {
	let evidence: ConditionEvidence = new Map()

	collectConditionEvidence(condition, scope, evidence)

	return evidence
}

function collectConditionEvidence(
	condition: common.typed.ExpressionNode,
	scope: enricher.Scope,
	evidence: ConditionEvidence,
): void {
	if (condition.nodeType !== "MethodInvocation") {
		return
	}

	if (isConjunction(condition)) {
		collectConditionEvidence(condition.base, scope, evidence)
		collectConditionEvidence(condition.arguments[0].value, scope, evidence)

		return
	}

	// `c::negate()` holds where `c` answered `false`.
	if (isNegation(condition)) {
		for (let [name, proven] of complementEvidence(condition.base, scope)) {
			let earlier = evidence.get(name)

			if (earlier === undefined) {
				evidence.set(name, proven)
			} else {
				earlier.conjuncts.push(...proven.conjuncts)
			}
		}

		return
	}

	let name = narrowableReceiverName(condition.base, scope)

	if (name === null) {
		return
	}

	let args: Array<string | boolean> = []

	for (let argument of condition.arguments) {
		let literal =
			literalPredicateArgument(argument.value) ??
			derivedCaseArgument(condition, argument.value)

		if (literal === null) {
			return
		}

		args.push(literal)
	}

	let conjunct = resolvedConjunct(condition, args, scope)
	let proven = evidence.get(name)

	if (proven === undefined) {
		evidence.set(name, {
			receiverType: condition.base.type,
			conjuncts: [conjunct],
		})
	} else {
		proven.conjuncts.push(conjunct)
	}
}

// The name a receiver may be narrowed under: a Constant, `@`, or a member of
// `@` lent to a Guard. A Variable never narrows. See "Narrowing" in
// DEVELOPMENT.md.
function narrowableReceiverName(
	base: common.typed.ExpressionNode,
	scope: enricher.Scope,
): string | null {
	if (base.nodeType === "Self") {
		return "@"
	}

	if (base.nodeType === "Lookup") {
		let path = selfLookupPath(base)

		return path === null ? null : lentBindingName(path, scope)
	}

	if (base.nodeType !== "Identifier") {
		return null
	}

	return findDeclaringScope(base.content, scope)?.constants.has(base.content)
		? base.content
		: null
}

// The member names a chain of Lookups reads off `@`, outermost last:
// `@.state.total` gives `["state", "total"]`. Null where it does not start at
// `@`.
function selfLookupPath(
	node: common.typed.ExpressionNode,
): Array<string> | null {
	if (node.nodeType === "Self") {
		return []
	}

	if (node.nodeType !== "Lookup") {
		return null
	}

	let prefix = selfLookupPath(node.base)

	return prefix === null ? null : [...prefix, node.member.content]
}

// The name a member of `@` is lent to, or null for an ordinary member. Nearest
// Scope first, stopping at the Scope that binds this `@`.
function lentBindingName(
	path: Array<string>,
	scope: enricher.Scope,
): string | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		for (let [name, alias] of Object.entries(
			current.selfMemberAliases ?? {},
		)) {
			// The whole path, so `@.x` does not answer with a nested `origin.x`
			// binding.
			if (
				alias.path.length === path.length &&
				alias.path.every((step, index) => step === path[index])
			) {
				return name
			}
		}

		if (current.members["@"] != null) {
			return null
		}
	}

	return null
}

// The refinements a branch's evidence establishes. See "Choosing a refinement"
// in DEVELOPMENT.md.
export function narrowingsFor(
	evidence: ConditionEvidence,
	scope: enricher.Scope,
): Array<Narrowing> {
	if (evidence.size === 0) {
		return []
	}

	let narrowings: Array<Narrowing> = []
	let refined = new Map<string, ProvenConjuncts>()

	for (let [name, proven] of evidence) {
		// An Error matches every Type, so a poisoned binding establishes
		// nothing.
		if (typeContainsError(proven.receiverType)) {
			continue
		}

		let cases = caseNarrowing(proven, scope)

		if (cases === null) {
			refined.set(name, proven)
		} else {
			narrowings.push({ name, type: cases })
		}
	}

	let declared = refinementCandidatesInScope(scope)

	if (declared.concrete.length === 0 && declared.generic.length === 0) {
		return narrowings
	}

	for (let [name, proven] of refined) {
		// Evidence the binding's Type already carries counts, closed over what
		// all the leaves imply together.
		let keys = impliedConjunctKeys(
			proven.receiverType.kind === "Refinement"
				? [...proven.conjuncts, ...provenConjuncts(proven.receiverType)]
				: proven.conjuncts,
			proven.receiverType,
		)

		let established: common.RefinementType | null = null

		for (let refinement of refinementsFor(declared, proven.receiverType)) {
			if (
				!matchesType(refinement.base, proven.receiverType) ||
				// The shadow must flow into the binding's Type, so it forgets
				// nothing the Type already proves.
				!matchesType(proven.receiverType, refinement) ||
				!provenConjuncts(refinement).every((conjunct) =>
					keys.has(predicateConjunctKey(conjunct)),
				)
			) {
				continue
			}

			// The refinement answering the most implied questions wins, and on
			// a tie the one walked first stands. The tie only decides the name
			// Hover prints.
			if (
				established === null ||
				impliedConjunctKeys(
					provenConjuncts(refinement),
					refinement.base,
				).size >
					impliedConjunctKeys(
						provenConjuncts(established),
						established.base,
					).size
			) {
				established = refinement
			}
		}

		if (established !== null) {
			narrowings.push({ name, type: established })
		}
	}

	return narrowings
}

// The Cases every Case test among the conjuncts leaves the binding, as its
// Type. Null where no conjunct is a Case test, or where they leave every Case
// or none. See "Case tests" in DEVELOPMENT.md.
function caseNarrowing(
	proven: ProvenConjuncts,
	scope: enricher.Scope,
): common.Type | null {
	let kept: Set<string> | null = null

	for (let conjunct of proven.conjuncts) {
		let cases = casesProvenBy(conjunct, proven.receiverType, scope)

		if (cases !== null) {
			kept = kept === null ? cases : intersection(kept, cases)
		}
	}

	return kept === null ? null : narrowedToCases(proven.receiverType, kept)
}

function intersection(
	left: ReadonlySet<string>,
	right: ReadonlySet<string>,
): Set<string> {
	return new Set([...left].filter((name) => right.has(name)))
}

// The refinements declared in scope. A `generic` one stands for nothing until a
// receiver decides its Type Arguments.
type RefinementCandidates = {
	concrete: Array<common.RefinementType>
	generic: Array<common.GenericAliasType>
}

// Every refinement a Type name in scope stands for, nearest Scope first, an
// inner name shadowing an outer one. Generic refined Aliases are collected in
// the same walk.
function refinementCandidatesInScope(
	scope: enricher.Scope,
): RefinementCandidates {
	let concrete: Array<common.RefinementType> = []
	let generic: Array<common.GenericAliasType> = []
	let seen = new Set<string>()

	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		for (let name in current.types) {
			if (seen.has(name)) {
				continue
			}

			seen.add(name)

			let type = current.types[name]!

			if (type.kind === "Refinement") {
				concrete.push(type)
			} else if (
				type.kind === "GenericAlias" &&
				type.aliasedType.kind === "Refinement"
			) {
				generic.push(type)
			}
		}
	}

	return { concrete, generic }
}

// The candidates one receiver could establish: the concrete ones, and every
// generic one this receiver instantiates.
function refinementsFor(
	declared: RefinementCandidates,
	receiverType: common.Type,
): Array<common.RefinementType> {
	if (declared.generic.length === 0) {
		return declared.concrete
	}

	let refinements = [...declared.concrete]

	for (let alias of declared.generic) {
		let instantiated = instantiatedRefinementFor(alias, receiverType)

		if (instantiated !== null) {
			refinements.push(instantiated)
		}
	}

	return refinements
}

// The refinement a generic Alias stands for at this receiver, with the applied
// spelling stamped on. A unification that leaves a Type Parameter undecided is
// no candidate. See "Choosing a refinement" in DEVELOPMENT.md.
function instantiatedRefinementFor(
	alias: common.GenericAliasType,
	receiverType: common.Type,
): common.RefinementType | null {
	let refinement = alias.aliasedType

	if (refinement.kind !== "Refinement") {
		return null
	}

	let bindings: GenericBindings = new Map()

	if (
		!matchesTypeWithBindings(refinement.base, receiverType, {
			// Every Type Parameter binds, since an Alias applies its Parameters
			// and a receiver is what they are worked out from here.
			bindableNames: new Set(
				alias.generics.map((generic) => generic.name),
			),
			bindings,
		}) ||
		alias.generics.some((generic) => !bindings.has(generic.name))
	) {
		return null
	}

	// Remembered per Alias and receiver, after the cheap unification, so a
	// receiver gets the same object each time. A pending predicate is never
	// remembered.
	let remembered =
		refinement.predicate.conjuncts === null
			? undefined
			: (instantiatedRefinementMemos.get(alias) ?? {
					byType: new WeakMap<common.Type, common.RefinementType>(),
					bySpelling: new Map<string, common.RefinementType>(),
				})
	let spelling: string | null = null

	if (remembered !== undefined) {
		instantiatedRefinementMemos.set(alias, remembered)

		let answer = remembered.byType.get(receiverType)

		if (answer !== undefined) {
			return answer
		}

		if (spellingIdentifies(receiverType)) {
			spelling = describeType(receiverType)
			answer = remembered.bySpelling.get(spelling)

			if (answer !== undefined) {
				return answer
			}
		}
	}

	let instantiated = applyGenericBindings(refinement, bindings)

	// An unchanged substitution is the declared object, whose base names the
	// Alias' own Parameters. The stamp goes through
	// `refinementWithTypeArguments`, like every refinement copy.
	if (instantiated.kind !== "Refinement" || instantiated === refinement) {
		return null
	}

	let stamped = refinementWithTypeArguments(
		instantiated,
		alias.generics.map(
			(generic) => bindings.get(generic.name) ?? { kind: "Error" },
		),
	)

	if (remembered !== undefined) {
		if (spelling === null) {
			remembered.byType.set(receiverType, stamped)
		} else {
			remembered.bySpelling.set(spelling, stamped)
		}
	}

	return stamped
}

// Remembered by spelling where the spelling identifies the Type, and by
// identity otherwise, since a name may be declared twice and print alike.
type RefinementInstantiations = {
	byType: WeakMap<common.Type, common.RefinementType>
	bySpelling: Map<string, common.RefinementType>
}

let instantiatedRefinementMemos = new WeakMap<
	common.GenericAliasType,
	RefinementInstantiations
>()
// Whether `describeType` tells this Type apart from every other: scalars, and
// Lists and Dictionaries of them.
function spellingIdentifies(type: common.Type): boolean {
	switch (type.kind) {
		case "Integer":
		case "Rational":
		case "String":
		case "Boolean":
			return true
		case "List":
			return spellingIdentifies(type.itemType)
		// Both slots, since `describeType` prints both.
		case "Dictionary":
			return (
				spellingIdentifies(type.keyType) &&
				spellingIdentifies(type.valueType)
			)
		default:
			return false
	}
}

// The conjunction Types written receivers were given, keyed by base, conjuncts
// and name, so equal proofs share one object. Hung off the Module's root Scope,
// so it lives only as long as the Module.
let literalReceiverConjunctions = new WeakMap<
	enricher.Scope,
	Map<string, common.RefinementType>
>()
// The Scope with no parent, which `topLevelScope` builds per Module.
function rootScopeOf(scope: enricher.Scope): enricher.Scope {
	let current = scope

	while (current.parent !== null) {
		current = current.parent
	}

	return current
}

// What a written receiver proves about itself: the conjunction of every
// refinement in scope that admits it. See "Written receivers" in
// DEVELOPMENT.md.
function refinedLiteralReceiverType(
	base: common.typed.ExpressionNode,
	scope: enricher.Scope,
): common.RefinementType | null {
	// Remembered per Scope and written value; see `remembersRefinedReceivers`.
	// A written List is not remembered, since its item Type is part of the
	// question.
	let key = writtenReceiverKey(base)

	if (key === null) {
		return provenLiteralReceiverType(base, scope)
	}

	let answers = remembersRefinedReceivers(scope)

	if (answers.has(key)) {
		return answers.get(key) ?? null
	}

	let answer = provenLiteralReceiverType(base, scope)

	answers.set(key, answer)

	return answer
}

// This Scope's answers, dropped whenever a Type is declared anywhere, so no
// answer outlives its candidates.
function remembersRefinedReceivers(
	scope: enricher.Scope,
): Map<string, common.RefinementType | null> {
	let declarations = typeDeclarationCount()
	let remembered = refinedReceiverAnswers.get(scope)

	if (remembered === undefined || remembered.declarations !== declarations) {
		remembered = { declarations, answers: new Map() }
		refinedReceiverAnswers.set(scope, remembered)
	}

	return remembered.answers
}

let refinedReceiverAnswers = new WeakMap<
	enricher.Scope,
	{
		declarations: number
		answers: Map<string, common.RefinementType | null>
	}
>()
// The written value as a key, with its kind, since an already refined receiver
// is a different question. Null takes the value off the memo.
function writtenReceiverKey(base: common.typed.ExpressionNode): string | null {
	switch (base.nodeType) {
		case "IntegerValue":
			return base.type.kind === "Integer" ? `I${base.value}` : null
		case "RationalValue":
			return base.type.kind === "Rational"
				? `R${base.numerator}/${base.denominator}`
				: null
		case "StringValue":
			return base.type.kind === "String" ? `S${base.value}` : null
		case "BooleanValue":
			return `B${base.value}`
		default:
			return null
	}
}

function provenLiteralReceiverType(
	base: common.typed.ExpressionNode,
	scope: enricher.Scope,
): common.RefinementType | null {
	// A receiver is no admission, so a written Integer proves no refinement of
	// Rational about itself, and nothing in it is boxed.
	let admits = admissionOfWrittenValue(base, noAdmission)

	if (admits === null) {
		return null
	}

	let declared = refinementCandidatesInScope(scope)

	if (declared.concrete.length === 0 && declared.generic.length === 0) {
		return null
	}

	let admitted: Array<common.RefinementType> = []
	let proven = new Set<string>()

	for (let refinement of refinementsFor(declared, base.type)) {
		// A predicate not read yet is no candidate. This runs while
		// declarations hoist, where throwing would keep the declaration back.
		if (refinement.predicate.conjuncts !== null && admits(refinement)) {
			admitted.push(refinement)

			for (let conjunct of refinement.predicate.conjuncts) {
				proven.add(predicateConjunctKey(conjunct))
			}
		}
	}

	// One admitted refinement is the conjunction itself.
	if (admitted.length <= 1) {
		return admitted[0] ?? null
	}

	// A refinement whose implied keys cover the whole conjunction names it:
	// `PositiveInteger` covers the three refinements `3` is admitted into.
	let named = admitted.find((refinement) => {
		let implied = impliedConjunctKeys(
			provenConjuncts(refinement),
			refinement.base,
		)

		return (
			implied.size >= proven.size &&
			[...proven].every((key) => implied.has(key))
		)
	})

	if (named !== undefined) {
		return named
	}

	let conjuncts = canonicalPredicateConjuncts(
		admitted.flatMap(provenConjuncts),
	)
	let name = `${describeType(base.type)} where ${describePredicate({
		kind: "Refinement",
		name: "",
		base: base.type,
		predicate: { conjuncts },
	})}`
	let conjunction: common.RefinementType = {
		kind: "Refinement",
		name,
		base: base.type,
		predicate: { conjuncts },
		receiverConjunction: true,
	}

	// Remembered only where the base's spelling identifies it, since the key is
	// a spelling.
	if (!spellingIdentifies(base.type)) {
		return conjunction
	}

	let root = rootScopeOf(scope)
	let byKey = literalReceiverConjunctions.get(root)

	if (byKey === undefined) {
		byKey = new Map()
		literalReceiverConjunctions.set(root, byKey)
	}

	let key = `${name}${conjuncts.map(predicateConjunctKey).join("")}`
	let remembered = byKey.get(key)

	if (remembered === undefined) {
		remembered = conjunction
		byKey.set(key, remembered)
	}

	return remembered
}

// The receiver Node carrying what it proved about itself. Only written values
// and a Dictionary update are refined; every other Expression comes back
// untouched. See "Written receivers" in DEVELOPMENT.md.
export function writtenReceiver(
	base: common.typed.ExpressionNode,
	enrichment: Enrichment,
): common.typed.ExpressionNode {
	// While the caller's proof is erased, a written receiver proves nothing
	// about itself.
	let refinement = enrichment.proofsErased
		? null
		: refinedLiteralReceiverType(base, enrichment.scope)

	if (refinement === null) {
		return base
	}

	switch (base.nodeType) {
		case "IntegerValue":
			return { ...base, type: refinement }
		case "RationalValue":
			return { ...base, type: refinement }
		case "StringValue":
			return { ...base, type: refinement }
		case "ListValue":
			return { ...base, type: refinement }
		case "DictionaryValue":
			return { ...base, type: refinement }
		case "Combination":
			return { ...base, type: refinement }
		default:
			return base
	}
}

// `a::and(b)`, the one Expression a condition is read through.
export function isConjunction(
	condition: common.typed.MethodInvocationNode,
): boolean {
	return (
		condition.namespace.name === "Boolean" &&
		condition.member.name === "and" &&
		condition.arguments.length === 1
	)
}

// The key of a bare Case without a payload compared by a Choice's derived
// `is`, as `#Red`. A String key is quoted, so the two never meet. See "Case
// tests" in DEVELOPMENT.md.
function derivedCaseArgument(
	condition: common.typed.MethodInvocationNode,
	value: common.typed.ExpressionNode,
): string | null {
	return condition.namespace.name === derivedEquatableNamespaceName &&
		value.nodeType === "CaseValue" &&
		value.value === null &&
		value.type.kind === "Case"
		? `#${value.caseName.content}`
		: null
}

// `::negate()` on a Boolean.
function isNegation(condition: common.typed.MethodInvocationNode): boolean {
	return (
		condition.namespace.name === "Boolean" &&
		condition.member.name === "negate" &&
		condition.arguments.length === 0
	)
}

// What a condition answering `false` proves, readable only for a single
// question. A conjunction is refused here, since `collectConditionEvidence`
// drops leaves it can not read and `d::isNot(0)::and(flag)` would look like one
// question.
function complementEvidence(
	condition: common.typed.ExpressionNode,
	scope: enricher.Scope,
): ConditionEvidence {
	let complemented: ConditionEvidence = new Map()

	if (condition.nodeType !== "MethodInvocation" || isConjunction(condition)) {
		return complemented
	}

	// `c::negate()` answering `false` is `c` answering `true`.
	if (isNegation(condition)) {
		return conditionEvidence(condition.base, scope)
	}

	let evidence: ConditionEvidence = new Map()

	collectConditionEvidence(condition, scope, evidence)

	for (let [name, proven] of evidence) {
		complemented.set(name, {
			receiverType: proven.receiverType,
			// The opposite of a leaf is the leaf with its polarity flipped. A
			// conjunct is stored resolved, so contrary Methods are one leaf in
			// two polarities: the false branch of `if n::isZero()` proves
			// `NonZeroInteger`.
			conjuncts: [negatedPredicateConjunct(proven.conjuncts[0]!)],
		})
	}

	return complemented
}

// The Type of `@` in a Match Handler: the Matcher's, unless a declared
// refinement says more given the values earlier Handlers named. See "Match
// Handlers and Guards" in DEVELOPMENT.md.
export function refinedSelfType(
	matcher: common.Type,
	namedAbove: Array<common.PredicateConjunct>,
	literal: common.typed.ExpressionNode | null,
	scope: enricher.Scope,
): common.Type {
	let proven = namedAbove.map(negatedPredicateConjunct)
	let named = literal === null ? null : namedValueConjunct(literal)

	if (named !== null) {
		proven.push(named)
	}

	if (proven.length === 0) {
		return matcher
	}

	// The machinery an `if` narrows through, so the wrong base, an Error or an
	// Unknown wildcard establishes nothing here either.
	let narrowings = narrowingsFor(
		new Map([["@", { receiverType: matcher, conjuncts: proven }]]),
		scope,
	)

	return narrowings[0]?.type ?? matcher
}

// The question a literal Matcher asks, as a conjunct: `case 0` is `@::is(0)`.
// Integer and String only, the literals a `match` admits, where `anyIs` answers
// exactly what the Namespace's `is` does.
export function namedValueConjunct(
	literal: common.typed.ExpressionNode,
): common.PredicateConjunct | null {
	if (literal.type.kind !== "Integer" && literal.type.kind !== "String") {
		return null
	}

	let argument = literalPredicateArgument(literal)

	return argument === null
		? null
		: {
				namespaceName: literal.type.kind,
				methodName: "is",
				args: [argument],
				negated: false,
			}
}
