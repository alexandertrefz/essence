// A refinement's predicate as conjuncts: their keys, what one implies, and
// what a value is proven to satisfy. See "Predicate conjuncts" in
// DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"

import { refusePendingPredicate } from "./pendingRefinements"

// The key that makes two leaves one question: Namespace, Method, negation and
// Arguments, without the spelling. See "Predicate conjuncts" in DEVELOPMENT.md.
export function predicateConjunctKey(
	conjunct: common.PredicateConjunct,
): string {
	return `${conjunct.namespaceName}::${conjunct.methodName}:${
		conjunct.negated ? "!" : ""
	}${JSON.stringify(conjunct.args)}`
}

// The leaf negated, without its spelling, which named the other polarity.
export function negatedPredicateConjunct(
	conjunct: common.PredicateConjunct,
): common.PredicateConjunct {
	let { spelling: _spelling, ...leaf } = conjunct

	return { ...leaf, negated: !conjunct.negated }
}

// The keys a set of leaves proves, its own and those an ordering's law implies
// for the same Argument, where the base answered the leaf. See "Predicate
// conjuncts" in DEVELOPMENT.md.
let impliedKeyMemos = new WeakMap<
	Array<common.PredicateConjunct>,
	Map<string, ReadonlySet<string>>
>()

export function impliedConjunctKeys(
	conjuncts: Array<common.PredicateConjunct>,
	base: common.Type,
): ReadonlySet<string> {
	let tag = refinableBaseTag(base)
	let byBase = impliedKeyMemos.get(conjuncts)
	let remembered = byBase?.get(tag)

	if (remembered !== undefined) {
		return remembered
	}

	let keys = new Set<string>()

	for (let conjunct of conjuncts) {
		keys.add(predicateConjunctKey(conjunct))

		if (!answersForBase(conjunct, tag)) {
			continue
		}

		for (let implied of excludedByConjunct(conjunct)) {
			keys.add(predicateConjunctKey(implied))
		}
	}

	for (let left of conjuncts) {
		if (!answersForBase(left, tag)) {
			continue
		}

		for (let remaining of leftByExclusions(left, conjuncts)) {
			keys.add(predicateConjunctKey(remaining))
		}
	}

	if (byBase === undefined) {
		byBase = new Map()
		impliedKeyMemos.set(conjuncts, byBase)
	}

	byBase.set(tag, keys)

	return keys
}

// Whether the base's own ordering answered a leaf: the base's Namespace, or the
// covering `Number`.
export function answersForBase(
	conjunct: common.PredicateConjunct,
	tag: string,
): boolean {
	return namespaceAnswersForBase(conjunct.namespaceName, tag)
}

// The same question of a Namespace name, for the Enricher reading a body before
// it has a conjunct.
export function namespaceAnswersForBase(
	namespaceName: string,
	tag: string,
): boolean {
	return namespaceName === tag || namespaceName === "Number"
}

// The tag of the Type a refinement is written on, through nested refinements
// and generic Aliases.
export function refinableBaseTag(type: common.Type): string {
	let current = type

	while (current.kind === "Refinement" || current.kind === "GenericAlias") {
		current =
			current.kind === "Refinement" ? current.base : current.aliasedType
	}

	return current.kind
}

// The two comparisons one leaf rules out, over its own Argument.
function excludedByConjunct(
	conjunct: common.PredicateConjunct,
): Array<common.PredicateConjunct> {
	if (conjunct.negated) {
		return []
	}

	if (conjunct.args.length === 1) {
		let others = COMPARISON_TRIO[conjunct.methodName]

		return others === undefined
			? []
			: others.map((methodName) =>
					comparisonLeaf(conjunct, methodName, conjunct.args[0]!, {
						negated: true,
					}),
				)
	}

	if (conjunct.methodName === "isBetween" && conjunct.args.length === 2) {
		let first = boundArgument(conjunct.args[0]!)
		let second = boundArgument(conjunct.args[1]!)

		if (first === null || second === null) {
			return []
		}

		// The bounds name one range in either order, as the standard library reads them.
		let exchanged =
			first.numerator * second.denominator >
			second.numerator * first.denominator
		let lowest = exchanged ? conjunct.args[1]! : conjunct.args[0]!
		let highest = exchanged ? conjunct.args[0]! : conjunct.args[1]!

		return [
			comparisonLeaf(conjunct, "isLessThan", lowest, { negated: true }),
			comparisonLeaf(conjunct, "isGreaterThan", highest, {
				negated: true,
			}),
		]
	}

	return []
}

// The comparison two exclusions over one bound leave standing: not equal to
// and not less than zero prove greater than zero.
function leftByExclusions(
	conjunct: common.PredicateConjunct,
	conjuncts: Array<common.PredicateConjunct>,
): Array<common.PredicateConjunct> {
	let others = conjunct.negated
		? COMPARISON_TRIO[conjunct.methodName]
		: undefined

	if (others === undefined || conjunct.args.length !== 1) {
		return []
	}

	let argument = conjunct.args[0]!
	let standing = others.filter(
		(methodName) =>
			!conjuncts.some(
				(other) =>
					other.negated &&
					other.namespaceName === conjunct.namespaceName &&
					other.methodName === methodName &&
					other.args.length === 1 &&
					other.args[0] === argument,
			),
	)

	return standing.length === 1
		? [comparisonLeaf(conjunct, standing[0]!, argument, { negated: false })]
		: []
}

// The three comparisons over one bound, each mapped to the other two.
const COMPARISON_TRIO: Record<string, Array<string>> = {
	is: ["isLessThan", "isGreaterThan"],
	isLessThan: ["is", "isGreaterThan"],
	isGreaterThan: ["is", "isLessThan"],
}

function comparisonLeaf(
	source: common.PredicateConjunct,
	methodName: string,
	argument: string | boolean,
	{ negated }: { negated: boolean },
): common.PredicateConjunct {
	return {
		namespaceName: source.namespaceName,
		methodName,
		args: [argument],
		negated,
	}
}

// A bound as an exact pair with the sign on the numerator, for comparing.
// `predicateEval.ts` imports this module, so its reader can not be borrowed.
function boundArgument(
	scalar: string | boolean,
): { numerator: bigint; denominator: bigint } | null {
	if (typeof scalar !== "string") {
		return null
	}

	let parts = /^(-?\d+)(?:\/(-?\d+))?$/.exec(scalar)

	if (parts === null) {
		return null
	}

	let numerator = BigInt(parts[1]!)
	let denominator = parts[2] === undefined ? 1n : BigInt(parts[2])

	if (denominator === 0n) {
		return null
	}

	return denominator < 0n
		? { numerator: -numerator, denominator: -denominator }
		: { numerator, denominator }
}

// A refinement's conjuncts, refused while still null, as they are while the
// Namespace answering the predicate waits to hoist.
export function provenConjuncts(
	refinement: common.RefinementType,
): Array<common.PredicateConjunct> {
	let { conjuncts } = refinement.predicate

	if (conjuncts === null) {
		refusePendingPredicate(refinement)
	}

	return conjuncts
}

// The canonical conjunct set: sorted by key, duplicates dropped, so one
// predicate is one set however it was written.
export function canonicalPredicateConjuncts(
	conjuncts: Array<common.PredicateConjunct>,
): Array<common.PredicateConjunct> {
	let byKey = new Map<string, common.PredicateConjunct>()

	for (let conjunct of conjuncts) {
		let key = predicateConjunctKey(conjunct)

		if (!byKey.has(key)) {
			byKey.set(key, conjunct)
		}
	}

	return [...byKey.entries()]
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([, conjunct]) => conjunct)
}
