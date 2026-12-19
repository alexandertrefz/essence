import { describe, expect, test } from "bun:test"

import type { AlgebraicType } from "../Algebraic"
import { createBoolean } from "../Boolean"
import {
	createDictionary,
	remove__overload$1 as removeAt,
	set as setAt,
} from "../Dictionary"
import type { SeenEntry } from "../equalityClasses"
import { sameClass } from "../equalityClasses"
import { of as futureOf } from "../Future"
import { createInteger } from "../Integer"
import { anyIs } from "../internalHelpers"
import { createList, prepend__overload$1 as prepend } from "../List"
import { createRational } from "../Rational"
import { createRecord } from "../Record"
import { createString } from "../String"
import {
	type AnyType,
	createCase,
	distinctRecord,
	existential,
	liveEntriesOf,
	typeKeySymbol,
} from "../type"

// Everything rests on one claim: two values get one class exactly when `anyIs`
// calls them equal. The values here are small, so `anyIs` searches their
// Dictionaries directly and never asks for the classes it is checked against.

const asValue = (value: unknown) => value as AnyType
const integer = (value: number) => createInteger(value)
const text = createString

const equality = {
	is: (first: AnyType, second: AnyType) =>
		createBoolean(anyIs(first, second)),
	structural: true as const,
}

const dictionary = (...entries: Array<[AnyType, AnyType]>): AnyType =>
	createDictionary(entries, equality)

const liveEntries = (value: AnyType) =>
	liveEntriesOf(value as never) as Array<SeenEntry>

const algebraic = (
	coefficient: bigint,
	radicand: bigint,
	rationalPart = 0n,
): AnyType =>
	({
		[typeKeySymbol]: "Algebraic",
		rationalPartNumerator: rationalPart,
		rationalPartDenominator: 1n,
		radicalCoefficientNumerator: coefficient,
		radicalCoefficientDenominator: 1n,
		radicand,
	}) satisfies AlgebraicType

const pi = (coefficient: bigint): AnyType => ({
	[typeKeySymbol]: "Transcendental",
	rationalPartNumerator: 0n,
	rationalPartDenominator: 1n,
	terms: [
		{
			base: "pi",
			coefficientNumerator: coefficient,
			coefficientDenominator: 1n,
		},
	],
})

const first = asValue((value: never) => value)
const second = asValue((value: never) => value)
const future = asValue(futureOf(() => integer(1)))

// Every kind of value, and for most an equal one that is held another way.
const parts: Array<AnyType> = [
	integer(1),
	createRational(1n, 1n),
	createRational(2n, 4n),
	createRational(1n, 2n),
	createInteger(2n ** 70n),
	text("caf\u00e9"),
	text("cafe\u0301"),
	text("i1;"),
	text("#1;"),
	text(""),
	createBoolean(true),
	first,
	second,
	future,
	asValue(futureOf(() => integer(1))),
	algebraic(1n, 8n),
	algebraic(2n, 2n),
	algebraic(-2n, 2n),
	algebraic(2n, 2n, 1n),
	pi(1n),
	pi(1n),
	pi(2n),
	asValue(createCase("Colour#Red")),
	asValue({ [typeKeySymbol]: "Colour#Red" }),
	asValue(createCase("Colour#Blue")),
	createRecord({}),
	distinctRecord(["Metres"], createRecord({})),
	createList([]),
	dictionary(),
]

// Composites of those, whose texts would run together if a part did not say
// where it ends.
const composites: Array<AnyType> = [
	createRecord({ a: integer(1), b: first }),
	createRecord({ b: first, a: createRational(1n, 1n) }),
	distinctRecord(["Metres"], createRecord({ a: integer(1), b: first })),
	distinctRecord(["Feet"], createRecord({ a: integer(1), b: first })),
	createRecord({ a: integer(1) }),
	createRecord({ ab: integer(1) }),
	asValue(createCase("Shape#Round", { a: integer(1) })),
	asValue(createCase("Shape#Square", { a: integer(1) })),
	createList([integer(1), integer(2)]),
	prepend(createList([integer(2)]), integer(1)) as AnyType,
	createList([integer(2), integer(1)]),
	createList([createList([]), createList([])]),
	createList([createList([createList([])])]),
	createList([dictionary(), createList([])]),
	dictionary([text("a"), integer(1)], [text("b"), integer(2)]),
	dictionary([text("b"), integer(2)], [text("a"), integer(1)]),
	dictionary([text("a"), integer(2)], [text("b"), integer(1)]),
	dictionary([text("a"), integer(1)]),
	dictionary([integer(1), text("a")]),
	dictionary([first, integer(1)], [algebraic(1n, 8n), integer(2)]),
	dictionary([algebraic(2n, 2n), integer(2)], [first, integer(1)]),
	removeAt(
		createDictionary<AnyType, AnyType>(
			[
				[text("a"), integer(1)],
				[first, integer(2)],
			],
			equality,
		),
		first,
		equality,
	),
	dictionary([
		dictionary([dictionary(), integer(1)]),
		dictionary([integer(1), dictionary()]),
	]),
	dictionary([
		dictionary([dictionary(), createRational(1n, 1n)]),
		dictionary([createRational(1n, 1n), dictionary()]),
	]),
	dictionary([
		dictionary([integer(1), dictionary()]),
		dictionary([dictionary(), integer(1)]),
	]),
]

describe("the class of a value", () => {
	test("is shared by two values exactly when they are equal", () => {
		let bare = [...parts, ...composites]
		// The same values inside a Dictionary's key, where a part's class is
		// spelled into the text around it.
		let held = bare.map((value) =>
			dictionary([createRecord({ value }), createList([value])]),
		)
		let wrong: Array<[number, number]> = []

		for (let values of [bare, held]) {
			for (let [row, one] of values.entries()) {
				for (let [column, other] of values.entries()) {
					if (
						sameClass(one, other, liveEntries, anyIs) !==
						anyIs(one, other)
					) {
						wrong.push([row, column])
					}
				}
			}
		}

		expect(wrong).toEqual([])
	})

	// A written `is` can keep two keys in one Dictionary that `anyIs` calls
	// equal. Which one a lookup meets depends on their order.
	test("is refused where two keys of a Dictionary are equal", () => {
		let entries: Array<[AnyType, AnyType]> = [
			[first, integer(1)],
			[first, integer(2)],
		]
		let twice = createDictionary(entries, {
			is: () => createBoolean(false),
		})

		expect(sameClass(twice, twice, liveEntries, anyIs)).toBeNull()
		expect(
			sameClass(createList([twice]), dictionary(), liveEntries, anyIs),
		).toBeNull()
	})

	// A lookup by a scan stops at a removed key, whatever stands behind it.
	test("is refused where a removed key equals one that stands", () => {
		let removed = Symbol("removed")
		let entries = (standing: AnyType) => (): Array<SeenEntry> => [
			[first, removed],
			[standing, integer(1)],
		]

		expect(
			sameClass(dictionary(), dictionary(), entries(first), anyIs),
		).toBeNull()
		expect(
			sameClass(dictionary(), dictionary(), entries(second), anyIs),
		).toBe(true)
	})

	// `anyIs` throws where it meets two such boxes, and they may never meet.
	test("is refused for a box of an existential Type", () => {
		let box = asValue(existential(integer(1), {}))

		expect(sameClass(box, integer(1), liveEntries, anyIs)).toBeNull()
	})
})

// More keys than a comparison searches for, so that it goes by the classes.
describe("a comparison of many keys with no encoding", () => {
	const keys = Array.from({ length: 200 }, (_, index) =>
		createRecord({ inner: dictionary([text("at"), integer(index)]) }),
	)
	const keyed = (spell: (index: number) => AnyType, order = keys): AnyType =>
		dictionary(
			...order.map((key, index): [AnyType, AnyType] => [
				key,
				spell(index),
			]),
		)

	test("ignores the order and sees every key and value", () => {
		let one = keyed(() => integer(1))

		expect(
			anyIs(
				one,
				keyed(() => integer(1), keys.toReversed()),
			),
		).toBe(true)
		expect(
			anyIs(
				one,
				keyed(
					(index) => integer(index === 199 ? 2 : 1),
					keys.toReversed(),
				),
			),
		).toBe(false)
		expect(
			anyIs(
				one,
				keyed(
					() => integer(1),
					[
						...keys.slice(1).reverse(),
						createRecord({ inner: dictionary() }),
					],
				),
			),
		).toBe(false)
	})

	// Each lookup meets the first of the two equal keys, as it does in a small
	// Dictionary, so the later value is never reached.
	test("searches on where a written `is` let equal keys in", () => {
		let twice = (last: number) =>
			createDictionary<AnyType, AnyType>(
				[
					...keys.map((key): [AnyType, AnyType] => [key, integer(1)]),
					[keys[0]!, integer(last)],
				],
				{ is: () => createBoolean(false) },
			)

		expect(anyIs(twice(1), twice(2))).toBe(true)
		expect(anyIs(twice(2), twice(1))).toBe(false)
	})

	// The written `is` here tells an equal copy of a removed key from it, so the
	// copy stands behind the removed one. A lookup stops at the first of them. The
	// key stands last, so a large Dictionary has given the search up before it.
	test("stops at a removed key, as a small Dictionary does", () => {
		let byIdentity = {
			is: (one: AnyType, other: AnyType) => createBoolean(one === other),
		}

		for (let count of [3, keys.length]) {
			let entries = keys
				.slice(0, count)
				.map((key): [AnyType, AnyType] => [key, integer(1)])
			let standing = createDictionary(entries, byIdentity)
			let copied = setAt(
				removeAt(standing, keys[count - 1]!, byIdentity),
				createRecord({
					inner: dictionary([text("at"), integer(count - 1)]),
				}),
				integer(1),
				byIdentity,
			)

			expect(anyIs(standing, copied)).toBe(false)
			expect(anyIs(copied, standing)).toBe(true)
		}
	})

	// A search that gives up leaves its allowance behind.
	test("leaves nothing behind for the next one", () => {
		let reversed = keyed(() => integer(1), keys.toReversed())

		expect(
			anyIs(
				keyed(() => integer(1)),
				reversed,
			),
		).toBe(true)
		expect(
			anyIs(
				dictionary([keys[0]!, integer(1)], [keys[1]!, integer(2)]),
				dictionary([keys[1]!, integer(2)], [keys[0]!, integer(1)]),
			),
		).toBe(true)
	})
})
