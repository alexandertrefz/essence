import type { common } from "@essence-lang/interfaces"

import type { AlgebraicType } from "./Algebraic"
import type { BooleanType } from "./Boolean"
import { is as boolIs, createBoolean } from "./Boolean"
import type { IntegerType } from "./Integer"
import { createInteger } from "./Integer"
import type { ListType } from "./List"
import { createList, itemOfView, slice, viewOf, walkOf } from "./List"
import { formatAsFraction, type RationalType } from "./Rational"
import type { RecordType } from "./Record"
import { sameDistinctType } from "./Record"
import { kindOf } from "./registry"
import {
	answerFor,
	type Answers,
	type Attempt,
	attemptIn,
	endAttempt,
	firstStretch,
	type Met,
	metBefore,
	remember,
	stepsPerRepeat,
	stretchAfter,
} from "./repeats"
import type { StringType } from "./String"
import { createString, normalisedFormOf } from "./String"
import { getStringRepresentation } from "./Terminal"
import type { TranscendentalType } from "./Transcendental"
import type { AnyType } from "./type"
import { createCase, isValueOfType, typeKeySymbol } from "./type"

// The Argument a call passes for a lazy Parameter. It evaluates `compute` the
// first time the callee reads it and answers the same value after, so the
// Argument runs at most once.
export function lazy<Value>(compute: () => Value): () => Value {
	let held: { value: Value } | null = null

	return () => {
		if (held === null) {
			held = { value: compute() }
		}

		return held.value
	}
}

export function getInt32(number: IntegerType): number {
	let value = number.value

	// `| 0` keeps the low 32 bits signed, as `BigInt.asIntN(32, …)` does,
	// without building a bigint.
	return typeof value === "number"
		? value | 0
		: Number(BigInt.asIntN(32, value))
}

// The two kinds that can spell one value two ways.
function isRationalKind(value: AnyType): value is IntegerType | RationalType {
	return (
		value[typeKeySymbol] === "Integer" ||
		value[typeKeySymbol] === "Rational"
	)
}

function numeratorOf(number: IntegerType | RationalType): bigint {
	return number[typeKeySymbol] === "Integer"
		? BigInt(number.value)
		: number.numerator
}

function denominatorOf(number: IntegerType | RationalType): bigint {
	return number[typeKeySymbol] === "Integer" ? 1n : number.denominator
}

// What `String::is` answers: the same code units, or failing that the same
// remembered NFC form. Emitted for `a::is(b)` on two Strings. See "Universal
// equality" in DEVELOPMENT.md.
export function stringEquals(a: StringType, b: StringType): boolean {
	return a.value === b.value || normalisedFormOf(a) === normalisedFormOf(b)
}

// The pairs `anyIs` has still to compare, two entries a pair. Shared, since a
// Dictionary's key lookup asks `anyIs` again, and each call pops only the pairs
// it pushed. See "Universal equality" in DEVELOPMENT.md.
const pendingPairs: Array<AnyType> = []

// A deep value is compared from this stack rather than the engine's, so no
// depth overflows it.
export function anyIs(a: AnyType, b: AnyType): boolean {
	let base = pendingPairs.length

	// Most comparisons push nothing, and those skip the loop.
	if (!sameAtTop(a, b)) {
		dropPairs(base)

		return false
	}

	return pendingPairs.length === base || drainPairs(base)
}

function drainPairs(base: number): boolean {
	let stretch = firstStretch
	let steps = stretch.steps
	let met: Met | null = null

	try {
		while (pendingPairs.length > base) {
			// The stretches take turns inside the loop, since a Function around
			// each would cost a nested comparison engine stack.
			if (steps <= 0) {
				stretch = stretchAfter(stretch)
				steps = stretch.steps
				met = stretch.met
			}

			let second = pendingPairs.pop()!
			let first = pendingPairs.pop()!

			if (met !== null && metBefore(met, first, second)) {
				steps += stepsPerRepeat

				continue
			}

			if (!sameAtTop(first, second)) {
				return false
			}

			steps--
		}

		return true
	} finally {
		dropPairs(base)
	}
}

// Empties the stack back to `base`. Setting an Array's length is slow even where
// it changes nothing. A scan for a key is mostly comparisons that fail before
// they push anything, so those must not pay for it.
function dropPairs(base: number): void {
	if (pendingPairs.length > base) {
		pendingPairs.length = base
	}
}

// A pair of parts: compared at once where neither holds anything, and
// otherwise pushed for `anyIs` to compare.
function pairUp(a: AnyType, b: AnyType): boolean {
	if (a === b) {
		return true
	}

	if (typeof a !== "function" && typeof b !== "function") {
		let tag = a[typeKeySymbol]

		if (tag === b[typeKeySymbol]) {
			switch (tag) {
				case "Integer":
					return (a as IntegerType).value === (b as IntegerType).value
				case "String":
					return stringEquals(a as StringType, b as StringType)
				case "Boolean":
					return boolIs(a as BooleanType, b as BooleanType).value
			}
		}
	}

	pendingPairs.push(a, b)

	return true
}

// Whether two values agree at their outermost level. The pairs of what they
// hold are pushed for `anyIs` to compare.
function sameAtTop(a: AnyType, b: AnyType): boolean {
	// Equality is reflexive, and shared instances make identical operands
	// common. See "Universal equality" in DEVELOPMENT.md.
	if (a === b) {
		return true
	}

	// A Function carries no tag and compares by identity.
	if (typeof a === "function" || typeof b === "function") {
		return false
	}

	const aTag = a[typeKeySymbol]
	const bTag = b[typeKeySymbol]

	// Only an Integer and a Rational can be equal across tags, so `1` equals
	// `1/1` inside a Record too.
	if (aTag !== bTag) {
		return (
			isRationalKind(a) &&
			isRationalKind(b) &&
			numeratorOf(a) * denominatorOf(b) ===
				numeratorOf(b) * denominatorOf(a)
		)
	}

	switch (aTag) {
		case "Boolean":
			return boolIs(a as BooleanType, b as BooleanType).value
		case "String":
			return stringEquals(a as StringType, b as StringType)
		case "Integer":
			// One Integer has one representation, so `===` is the answer.
			return a.value === (b as IntegerType).value
		case "Rational":
			// A Rational holds the parts it was built with, so it
			// cross-multiplies.
			return (
				numeratorOf(a as IntegerType | RationalType) *
					denominatorOf(b as IntegerType | RationalType) ===
				numeratorOf(b as IntegerType | RationalType) *
					denominatorOf(a as IntegerType | RationalType)
			)
		case "Algebraic":
			return algebraicEquals(a, b as AlgebraicType)
		case "Transcendental":
			return transcendentalEquals(a, b as TranscendentalType)
		case "Record":
			return sameMembers(a as RecordType, b as RecordType)
		case "List": {
			// No user code runs, so the views need no seal.
			let first = viewOf(a)
			let second = viewOf(b as ListType<AnyType>)

			if (first.total !== second.total) {
				return false
			}

			for (let index = 0; index < first.total; index++) {
				if (
					!pairUp(itemOfView(first, index), itemOfView(second, index))
				) {
					return false
				}
			}

			return true
		}
		default: {
			// A container registers how it pairs up what it holds. See "The
			// kind registry" in DEVELOPMENT.md.
			let kind = kindOf(aTag)

			if (kind !== undefined) {
				let parts = kind.equalParts(a, b, anyIs)

				if (parts === null) {
					return false
				}

				for (let part of parts) {
					pendingPairs.push(part)
				}

				return true
			}

			// A Case: the tags already match, so the payloads compare as
			// Records.
			return (
				aTag.includes("#") &&
				sameMembers(
					a as unknown as RecordType,
					b as unknown as RecordType,
				)
			)
		}
	}
}

// The same keys, built as one distinct Type, with each pair of values pushed.
// The second key Array is only counted, but a `for…in` is slower: the Symbol
// key keeps a Record off the engine's fast enumeration path.
function sameMembers(first: RecordType, second: RecordType): boolean {
	if (!sameDistinctType(first, second)) {
		return false
	}

	let firstKeys = Object.keys(first)

	if (firstKeys.length !== Object.keys(second).length) {
		return false
	}

	for (let key of firstKeys) {
		if (!Object.hasOwn(second, key)) {
			return false
		}

		if (!pairUp(first[key], second[key])) {
			return false
		}
	}

	return true
}

// One number can be held over two radicands, so the fields are not compared
// directly. Equal rational parts, one coefficient sign and `b²·d = b'²·e`. See
// "Universal equality" in DEVELOPMENT.md.
function algebraicEquals(a: AlgebraicType, other: AlgebraicType): boolean {
	return (
		a.rationalPartNumerator * other.rationalPartDenominator ===
			other.rationalPartNumerator * a.rationalPartDenominator &&
		a.radicalCoefficientNumerator < 0n ===
			other.radicalCoefficientNumerator < 0n &&
		a.radicalCoefficientNumerator ** 2n *
			other.radicalCoefficientDenominator ** 2n *
			a.radicand ===
			other.radicalCoefficientNumerator ** 2n *
				a.radicalCoefficientDenominator ** 2n *
				other.radicand
	)
}

// Held in canonical form, so the fields compare directly.
function transcendentalEquals(
	a: TranscendentalType,
	other: TranscendentalType,
): boolean {
	return (
		a.rationalPartNumerator === other.rationalPartNumerator &&
		a.rationalPartDenominator === other.rationalPartDenominator &&
		a.terms.length === other.terms.length &&
		a.terms.every((term, index) => {
			const otherTerm = other.terms[index]!

			return (
				term.base === otherTerm.base &&
				term.coefficientNumerator === otherTerm.coefficientNumerator &&
				term.coefficientDenominator === otherTerm.coefficientDenominator
			)
		})
	)
}

export function anyIsNot(a: AnyType, b: AnyType): boolean {
	return !anyIs(a, b)
}

// How many items a List holds, for a List Pattern's test.
// See "List Patterns" in packages/compiler/src/rewriter/DEVELOPMENT.md.
export function listCount(list: ListType<AnyType>): number {
	return viewOf(list).total
}

// The item a List Pattern names, counted from the front from 0 or from the
// back from -1. The Pattern's test made sure the List holds it.
export function listItem<ItemType extends AnyType>(
	list: ListType<ItemType>,
	index: number,
): ItemType {
	let view = viewOf(list)

	return itemOfView(view, index < 0 ? view.total + index : index)
}

// The items a List Pattern's rest binds: from `from` up to `to`, counted back
// from the end. A rest of the whole List is the List itself.
export function listRest<ItemType extends AnyType>(
	list: ListType<ItemType>,
	from: number,
	to: number,
): ListType<ItemType> {
	if (from === 0 && to === 0) {
		return list
	}

	return slice(
		list,
		createInteger(from),
		createInteger(viewOf(list).total + to),
	)
}

// A Choice's derived `is` and `isNot`: `anyIs`, answering a Boolean. See
// "Derived conformances" in DEVELOPMENT.md.
export function choiceIs(a: AnyType, b: AnyType): BooleanType {
	return createBoolean(anyIs(a, b))
}

export function choiceIsNot(a: AnyType, b: AnyType): BooleanType {
	return createBoolean(!anyIs(a, b))
}

// A payload-free Choice's derived `toString`: the Case name after the tag's
// last `#`, since a user Choice's tag carries its Module.
export function choiceName(value: AnyType): StringType {
	let tag = String(value[typeKeySymbol])

	return createString(tag.slice(tag.lastIndexOf("#") + 1))
}

// A Choice's derived `cases`, curried with its tags in declaration order. A
// fresh List per call. `CaseInstanceType` lies outside `AnyType`, so the Cases
// are cast.
export function choiceCases(tags: Array<string>): () => ListType<AnyType> {
	return () =>
		createList(tags.map((tag) => createCase(tag) as unknown as AnyType))
}

// How each payload member of a generic Choice compares, per Case tag. See
// "Derived conformances" in DEVELOPMENT.md.
type DescriptorNode =
	| { k: "eq" }
	| { k: "w"; i: number }
	| { k: "list"; of: DescriptorNode }
	| { k: "dictionary"; key: DescriptorNode; value: DescriptorNode }
	| { k: "record"; m: Record<string, DescriptorNode> }
	| { k: "case"; m: Record<string, DescriptorNode> }
	| { k: "self" }
	| { k: "fix"; n: string; of: DescriptorNode }
	| { k: "again"; n: string }
	// `shape` tells apart arms that share a tag, most specific first.
	| { k: "union"; arms: Array<UnionArm> }

type UnionArm = {
	tag: string | null
	shape?: common.Type
	node: DescriptorNode
}

type DerivedEquatableDescriptor = Record<string, Record<string, DescriptorNode>>

// A Record routes printing and equality on separate member lists.
type PrintableWitness = { toString: (value: AnyType) => StringType }

// A conditional witness arrives with its own witnesses curried on.
type EquatableWitness = { is: (a: AnyType, b: AnyType) => BooleanType }

// A generic Choice's derived `is`, with the witnesses as trailing Arguments.
export function boundChoiceIs(descriptor: DerivedEquatableDescriptor) {
	linkDescriptor(descriptor)

	return (
		a: AnyType,
		b: AnyType,
		...witnesses: Array<EquatableWitness>
	): BooleanType => createBoolean(casesEqual(a, b, descriptor, witnesses))
}

export function boundChoiceIsNot(descriptor: DerivedEquatableDescriptor) {
	linkDescriptor(descriptor)

	return (
		a: AnyType,
		b: AnyType,
		...witnesses: Array<EquatableWitness>
	): BooleanType => createBoolean(!casesEqual(a, b, descriptor, witnesses))
}

// A Record whose routed members compare through their witnesses, curried with
// their names. See "Derived conformances" in DEVELOPMENT.md.
export function boundRecordIs(members: Array<string>) {
	return (
		a: RecordType,
		b: RecordType,
		...witnesses: Array<EquatableWitness>
	): BooleanType => createBoolean(recordRoutesEqual(a, b, members, witnesses))
}

// A recursive Record whose members reach it again, compared by a descriptor
// with the one tag `Record`. See "Derived conformances" in DEVELOPMENT.md.
export function boundRecordDescribed(descriptor: DerivedEquatableDescriptor) {
	linkDescriptor(descriptor)

	return (
		a: RecordType,
		b: RecordType,
		...witnesses: Array<EquatableWitness>
	): BooleanType => createBoolean(casesEqual(a, b, descriptor, witnesses))
}

// The printing half, with `Record.toString`'s own Arguments and a renderer per
// routed member.
export function boundRecordToString(members: Array<string>) {
	return (
		record: RecordType,
		...witnesses: Array<PrintableWitness>
	): StringType =>
		createString(
			getStringRepresentation(
				record,
				0,
				formatAsFraction,
				"",
				renderersOf(members, witnesses),
			),
		)
}

// Built per call, since the witnesses arrive as Arguments. It has no prototype,
// so a member named `toString` finds no renderer of `Object.prototype`'s.
function renderersOf(
	members: Array<string>,
	witnesses: Array<PrintableWitness>,
): Record<string, (value: AnyType) => string> {
	let renderers: Record<string, (value: AnyType) => string> =
		Object.create(null)

	for (let [index, name] of members.entries()) {
		let witness = witnesses[index]!

		renderers[name] = (value) => witness.toString(value).value
	}

	return renderers
}

// One pass over the left side's keys checks the member sets and compares. No
// `boundRecordIsNot` exists, since `Equatable` negates the routed `is`.
function recordRoutesEqual(
	a: RecordType,
	b: RecordType,
	routed: Array<string>,
	witnesses: Array<EquatableWitness>,
): boolean {
	let aKeys = Object.keys(a)

	if (aKeys.length !== Object.keys(b).length || !sameDistinctType(a, b)) {
		return false
	}

	for (let key of aKeys) {
		if (!Object.hasOwn(b, key)) {
			return false
		}

		let slot = routed.indexOf(key)

		if (slot < 0) {
			if (!anyIs(a[key]!, b[key]!)) {
				return false
			}
		} else if (!witnesses[slot]!.is(a[key]!, b[key]!).value) {
			return false
		}
	}

	return true
}

// The tag decides the Case first (nominal), then each payload member is
// compared as the descriptor says. A tag the descriptor does not name carries
// no generic payload, so it falls back to the universal structural comparison.
//
// A recursive Choice admits values deeper than the engine stack, so the walk
// keeps its own stack of pending comparisons, three entries each.
function casesEqual(
	a: AnyType,
	b: AnyType,
	descriptor: DerivedEquatableDescriptor,
	witnesses: Array<EquatableWitness>,
): boolean {
	return descriptorWalk(a, b, SELF, descriptor, witnesses)
}

const SELF: DescriptorNode = { k: "self" }

// Two Dictionaries whose keys are being paired up. A written `is` may compare
// them, so no index applies: one side is searched and each match struck out.
type KeySearch = {
	mine: Array<[AnyType, AnyType]>
	// `null` for an entry already matched.
	theirs: Array<[AnyType, AnyType] | null>
	node: DescriptorNode & { k: "dictionary" }
	// The entry of `mine` searched for, and the one of `theirs` it is compared
	// with now.
	sought: number
	candidate: number
	// The values under the keys matched so far, with how they compare.
	values: Array<AnyType | DescriptorNode>
	// Where the candidate's comparisons begin on the stack.
	base: number
	// The comparison with the candidate, once something is remembered in it.
	attempt: Attempt | null
}

// The stack of comparisons, three entries each, and of the searches they stand
// in. A comparison that fails ends the innermost search's candidate only.
type DescriptorState = {
	pending: Array<AnyType | DescriptorNode>
	searches: Array<KeySearch>
	descriptor: DerivedEquatableDescriptor
	witnesses: Array<EquatableWitness>
	// The answers for keys compared in a nested search. A key held in several
	// places would otherwise be compared again at every level.
	answers: NodeAnswers
}

type NodeAnswers = Map<DescriptorNode, Answers>

function descriptorWalk(
	a: AnyType,
	b: AnyType,
	node: DescriptorNode,
	descriptor: DerivedEquatableDescriptor,
	witnesses: Array<EquatableWitness>,
): boolean {
	let pending: Array<AnyType | DescriptorNode> = [a, b, node]
	let searches: Array<KeySearch> = []
	let state: DescriptorState = {
		pending,
		searches,
		descriptor,
		witnesses,
		answers: new Map(),
	}
	let same = true
	let stretch = firstStretch
	let steps = stretch.steps
	let met: NodeAnswers | null = null

	while (true) {
		let search = searches[searches.length - 1] as KeySearch | undefined
		let base = search === undefined ? 0 : search.base

		if (same && pending.length > base) {
			// As in `drainPairs`.
			if (steps <= 0) {
				stretch = stretchAfter(stretch)
				steps = stretch.steps
				met = stretch.met
			}

			let next = pending.pop() as DescriptorNode
			let second = pending.pop() as AnyType
			let first = pending.pop() as AnyType
			let known =
				state.answers.size === 0
					? undefined
					: answerFor(answersBy(next, state.answers), first, second)

			// Only a back edge leads deeper than the descriptor is written, so
			// nothing else can double the work at every level.
			if (met !== null && (next.k === "self" || next.k === "again")) {
				let answers = answersBy(next, met)

				known ??= answerFor(answers, first, second)

				if (known === undefined) {
					remember(answers, first, second, attemptIn(search))
				}
			}

			if (known !== undefined) {
				same = known
				steps += stepsPerRepeat

				continue
			}

			same = comparedAt(first, second, next, state)
			steps--
		} else if (search === undefined) {
			return same
		} else {
			same = searchedOn(search, same, state)
		}
	}
}

// Every back edge to the whole descriptor is a node of its own, and all of them
// compare alike.
function answersBy(node: DescriptorNode, answers: NodeAnswers): Answers {
	let shared = node.k === "self" ? SELF : node
	let known = answers.get(shared)

	if (known === undefined) {
		known = new Map()
		answers.set(shared, known)
	}

	return known
}

// Takes the answer for a search's candidate, and compares the next one. Answers
// `false` where a key has no partner. The values under the matched keys are
// compared after the search, since one that differs ends the comparison around
// it.
function searchedOn(
	search: KeySearch,
	matched: boolean,
	state: DescriptorState,
): boolean {
	let { mine, theirs, node } = search

	// Guarded for the reason `dropPairs` gives.
	if (state.pending.length > search.base) {
		state.pending.length = search.base
	}

	endAttempt(search, !matched)

	if (state.searches.length > 1) {
		remember(
			answersBy(node.key, state.answers),
			mine[search.sought]![0],
			theirs[search.candidate]![0],
			matched,
		)
	}

	if (matched) {
		search.values.push(
			mine[search.sought]![1],
			theirs[search.candidate]![1],
			node.value,
		)
		theirs[search.candidate] = null
		search.sought++
		search.candidate = -1
	}

	return nextCandidate(search, state)
}

// Pushes the comparison with the next entry not yet matched.
function nextCandidate(search: KeySearch, state: DescriptorState): boolean {
	let { mine, theirs, node } = search

	if (search.sought === mine.length) {
		state.searches.pop()

		for (let part of search.values) {
			state.pending.push(part)
		}

		return true
	}

	do {
		search.candidate++
	} while (theirs[search.candidate] === null)

	if (search.candidate === theirs.length) {
		state.searches.pop()

		return false
	}

	state.pending.push(
		mine[search.sought]![0],
		theirs[search.candidate]![0],
		node.key,
	)

	return true
}

// One comparison: answered here, or split into the comparisons of its parts,
// pushed onto `pending`.
function comparedAt(
	a: AnyType,
	b: AnyType,
	node: DescriptorNode,
	state: DescriptorState,
): boolean {
	let { pending, descriptor, witnesses } = state

	switch (node.k) {
		case "eq":
			return anyIs(a, b)
		case "w":
			return witnesses[node.i].is(a, b).value
		case "self": {
			if (a[typeKeySymbol] !== b[typeKeySymbol]) {
				return false
			}

			let members = descriptor[a[typeKeySymbol]]

			if (members === undefined) {
				return anyIs(a, b)
			}

			// A Record value may hold more members than its Type declares, so
			// both member sets are compared as `anyIs` compares them.
			if (
				a[typeKeySymbol] === "Record" &&
				!sameMemberNames(a as RecordType, b as RecordType)
			) {
				return false
			}

			pushMembers(a, b, members, pending)

			return true
		}
		case "fix":
			pending.push(a, b, node.of)

			return true
		case "again":
			pending.push(a, b, fixOf.get(node)!)

			return true
		case "list": {
			// A witness is user code, so both runs are sealed.
			let aView = walkOf(a as ListType<AnyType>)
			let bView = walkOf(b as ListType<AnyType>)

			if (aView.total !== bView.total) {
				return false
			}

			for (let index = aView.total - 1; index >= 0; index--) {
				pending.push(
					itemOfView(aView, index),
					itemOfView(bView, index),
					node.of,
				)
			}

			return true
		}
		case "dictionary": {
			// The kind registry reads the entries, so this walk carries no
			// Dictionary code. A descriptor naming a Dictionary means one was
			// built.
			let kind = kindOf((a as AnyType)[typeKeySymbol])
			let mine = kind?.entries(a)
			let theirs = kind?.entries(b)

			if (!mine || !theirs || mine.length !== theirs.length) {
				return false
			}

			let search: KeySearch = {
				mine,
				theirs,
				node,
				sought: 0,
				candidate: -1,
				values: [],
				base: pending.length,
				attempt: null,
			}

			state.searches.push(search)

			return nextCandidate(search, state)
		}
		case "record":
			pushMembers(a, b, node.m, pending)

			return true
		case "case":
			if (a[typeKeySymbol] !== b[typeKeySymbol]) {
				return false
			}

			pushMembers(a, b, node.m, pending)

			return true
		case "union": {
			let arm = armFor(node.arms, a, b)

			if (arm === null) {
				return false
			}

			if (arm === undefined) {
				return anyIs(a, b)
			}

			pending.push(a, b, arm.node)

			return true
		}
	}
}

function sameMemberNames(first: RecordType, second: RecordType): boolean {
	let names = Object.keys(first)

	return (
		sameDistinctType(first, second) &&
		names.length === Object.keys(second).length &&
		names.every((name) => Object.hasOwn(second, name))
	)
}

// Last first, so the members are compared in the order the descriptor names
// them.
function pushMembers(
	a: AnyType,
	b: AnyType,
	members: Record<string, DescriptorNode>,
	pending: Array<AnyType | DescriptorNode>,
): void {
	let names = Object.keys(members)

	for (let index = names.length - 1; index >= 0; index--) {
		let name = names[index]!

		pending.push(
			(a as Record<string, AnyType>)[name],
			(b as Record<string, AnyType>)[name],
			members[name]!,
		)
	}
}

// The arm both sides land on, or `null` where they land on different arms.
// `undefined` means no arm claims either and no generic arm takes them.
function armFor(
	arms: Array<UnionArm>,
	a: AnyType,
	b: AnyType,
): UnionArm | null | undefined {
	// Both sides must land on one arm. A value no arm claims falls to the
	// generic arm.
	let aArm = arms.find((arm) => armClaims(arm, a))
	let bArm = arms.find((arm) => armClaims(arm, b))

	if (aArm !== undefined || bArm !== undefined) {
		return aArm === bArm ? aArm : null
	}

	// INVARIANT: the Enricher leaves at most one arm with nothing to tell it
	// apart.
	if (
		arms.filter((arm) => arm.tag === null && arm.shape === undefined)
			.length > 1
	) {
		throw new Error(
			"A Union payload descriptor leaves several arms with nothing to tell them apart. This is a bug in the Compiler.",
		)
	}

	return arms.find((arm) => arm.tag === null)
}

// Each `again` node's `fix`: the nearest one around it of the same name.
const fixOf = new WeakMap<DescriptorNode, DescriptorNode>()

// Links a descriptor's `again` nodes once, when the helper is built. The
// descriptor is a finite literal, so this walk recurses.
function linkDescriptor(descriptor: DerivedEquatableDescriptor): void {
	for (let members of Object.values(descriptor)) {
		for (let node of Object.values(members)) {
			linkNode(node, new Map())
		}
	}
}

function linkNode(
	node: DescriptorNode,
	fixes: Map<string, DescriptorNode>,
): void {
	switch (node.k) {
		case "fix":
			linkNode(node.of, new Map(fixes).set(node.n, node.of))
			break
		case "again":
			fixOf.set(node, fixes.get(node.n)!)
			break
		case "list":
			linkNode(node.of, fixes)
			break
		case "dictionary":
			linkNode(node.key, fixes)
			linkNode(node.value, fixes)
			break
		case "record":
		case "case":
			for (let member of Object.values(node.m)) {
				linkNode(member, fixes)
			}

			break
		case "union":
			for (let arm of node.arms) {
				linkNode(arm.node, fixes)
			}

			break
		default:
			break
	}
}

// Whether an arm claims the value, by tag and shape. The generic arm claims
// only when shaped, since it is otherwise the fallback.
function armClaims(arm: UnionArm, value: AnyType): boolean {
	if (arm.tag === null) {
		return arm.shape !== undefined && isValueOfType(value, arm.shape)
	}

	return (
		arm.tag === value[typeKeySymbol] &&
		(arm.shape === undefined || isValueOfType(value, arm.shape))
	)
}
