import { describe, expect, test } from "bun:test"

import { createBoolean } from "../Boolean"
import {
	createDictionary,
	length as lengthOf,
	remove__overload$1 as removeAt,
	set as setAt,
	value__overload$1 as valueAt,
} from "../Dictionary"
import { createInteger } from "../Integer"
import { anyIs, boundChoiceIs } from "../internalHelpers"
import { encodeKey } from "../keyEncoding"
import {
	createList,
	length as listLength,
	removeDuplicates__overload$1 as removeDuplicates,
} from "../List"
import { createEmpty, createValue } from "../Optional"
import { createRecord } from "../Record"
import type { StringType } from "../String"
import { createString } from "../String"
import { getStringRepresentation } from "../Terminal"
import { structuralDiff } from "../Testing"
import { type AnyType, createCase, isValueOfType } from "../type"

// A recursive Type admits values deeper than the engine stack. The derived
// operations walk them with an explicit stack, so none of these overflow.
const DEPTH = 100_000

const caseValue = (tag: string, payload?: Record<string, AnyType>): AnyType =>
	createCase(tag, payload) as unknown as AnyType

// A Chain of `DEPTH` links ending in `last`.
function chain(last: AnyType): AnyType {
	let value = caseValue("Chain#End", { item: last })

	for (let index = 0; index < DEPTH; index++) {
		value = caseValue("Chain#Link", {
			item: createInteger(BigInt(index)),
			rest: value,
		})
	}

	return value
}

// Lists and Records nested `DEPTH` times around `last`.
function nested(last: AnyType): AnyType {
	let value = last

	for (let index = 0; index < DEPTH; index++) {
		value =
			index % 2 === 0
				? createList([value])
				: createRecord({ inner: value, tag: createString("r") })
	}

	return value
}

// One kind nested `DEPTH` times around `last`, for a walk that forgot a kind.
const wrappers: Array<[string, (inner: AnyType) => AnyType]> = [
	["Records", (inner) => createRecord({ inner })],
	["Cases", (inner) => caseValue("Nest#Deeper", { inner })],
	["Lists", (inner) => createList([inner])],
]

function wrappedIn(wrap: (inner: AnyType) => AnyType, last: AnyType): AnyType {
	let value = last

	for (let index = 0; index < DEPTH; index++) {
		value = wrap(value)
	}

	return value
}

const equality = {
	is: (first: AnyType, second: AnyType) =>
		createBoolean(anyIs(first, second)),
	structural: true as const,
}

describe("equality on a deep value", () => {
	test("answers true for two equal Chains", () => {
		expect(anyIs(chain(createInteger(0n)), chain(createInteger(0n)))).toBe(
			true,
		)
	})

	test("finds a difference at the bottom of a Chain", () => {
		expect(anyIs(chain(createInteger(0n)), chain(createInteger(1n)))).toBe(
			false,
		)
	})

	test("walks Lists and Records nested inside each other", () => {
		let base = createString("x")

		expect(anyIs(nested(base), nested(createString("x")))).toBe(true)
		expect(anyIs(nested(base), nested(createString("y")))).toBe(false)
	})

	// A failed walk leaves pairs behind, so the next comparison has to start
	// from an empty stack.
	test("answers a shallow comparison right after a failed deep one", () => {
		anyIs(chain(createInteger(0n)), chain(createInteger(1n)))

		expect(anyIs(createInteger(3n), createInteger(3n))).toBe(true)
		expect(
			anyIs(
				createList([createInteger(1n)]),
				createList([createInteger(2n)]),
			),
		).toBe(false)
	})
})

describe("a deep value as a Dictionary key", () => {
	test("encodes equal Chains to one key and different ones apart", () => {
		let first = encodeKey(chain(createInteger(0n)), equality)

		expect(first).not.toBeNull()
		expect(encodeKey(chain(createInteger(0n)), equality)).toEqual(first)
		expect(encodeKey(chain(createInteger(1n)), equality)).not.toEqual(first)
	})

	test("finds the value stored under an equal key", () => {
		let held = createDictionary<AnyType, AnyType>(
			[[nested(createString("x")), createInteger(1n)]],
			equality,
		)

		expect(
			getStringRepresentation(
				valueAt(
					held,
					nested(createString("x")),
					equality,
				) as unknown as AnyType,
			),
		).toBe("Optional#Value(1)")
	})

	describe.each(wrappers)("of %s", (_, wrap) => {
		const key = (last: number) => wrappedIn(wrap, createInteger(last))

		test("is found by its encoding", () => {
			let held = createDictionary<AnyType, AnyType>(
				[[key(1), createInteger(7)]],
				equality,
			)

			expect(encodeKey(key(1), equality)).not.toBeNull()
			expect(valueAt(held, key(1), equality)).toEqual(
				createValue(createInteger(7)),
			)
			expect(valueAt(held, key(2), equality)).toEqual(createEmpty())
		})

		// A Dictionary at the bottom has no encoding, so the key has none.
		test("is found by a scan", () => {
			const scanned = (last: number) =>
				wrappedIn(
					wrap,
					createDictionary<AnyType, AnyType>(
						[[createString("a"), createInteger(last)]],
						equality,
					),
				)
			let held = createDictionary<AnyType, AnyType>(
				[
					[scanned(1), createInteger(7)],
					[scanned(2), createInteger(8)],
				],
				equality,
			)

			expect(encodeKey(scanned(1), equality)).toBeNull()
			expect(valueAt(held, scanned(2), equality)).toEqual(
				createValue(createInteger(8)),
			)
			expect(valueAt(held, scanned(3), equality)).toEqual(createEmpty())
		})
	})
})

// A key that holds a Dictionary has no encoding, so it has to be searched for,
// and here at every level. A chain of single keys is nested `DEPTH` times. The
// rest hold more at every level and take longer to build.
const SEARCHED_DEPTH = 20_000

describe("a deep value nested through Dictionary keys", () => {
	const dictionary = (entries: Array<[AnyType, AnyType]>) =>
		createDictionary<AnyType, AnyType>(entries, equality) as AnyType
	const one = createInteger(1)
	const two = createInteger(2)

	// What every level holds, with its entries as written or reversed.
	const nests: Array<
		[string, (inner: AnyType) => Array<[AnyType, AnyType]>]
	> = [
		["keys alone", (inner) => [[createRecord({ inner }), one]]],
		[
			"keys and values",
			(inner) => [
				[createRecord({ inner }), inner],
				[createString("same"), createList([inner])],
			],
		],
		// The two keys differ only in the part compared last, and share the
		// rest. Nested searches double at every level here.
		[
			"two keys that are nearly alike",
			(inner) => [
				[createRecord({ a: createList([one]), inner }), one],
				[createRecord({ a: createList([two]), inner }), two],
			],
		],
		[
			"Records, Cases and Lists in turn",
			(inner) => [
				[
					createRecord({
						inner: caseValue("Nest#Deeper", {
							inner: createList([one, inner]),
						}),
					}),
					one,
				],
				[inner, two],
			],
		],
	]

	function keyed(
		entriesOf: (inner: AnyType) => Array<[AnyType, AnyType]>,
		last: number,
		reversed = false,
		depth = SEARCHED_DEPTH,
	): AnyType {
		let value = dictionary([[createString("last"), createInteger(last)]])

		for (let index = 0; index < depth; index++) {
			let entries = entriesOf(value)

			value = dictionary(reversed ? entries.reverse() : entries)
		}

		return value
	}

	test.each(nests)("is compared, through %s", (_, entriesOf) => {
		let value = keyed(entriesOf, 1)

		expect(anyIs(value, keyed(entriesOf, 1, true))).toBe(true)
		expect(anyIs(value, keyed(entriesOf, 2, true))).toBe(false)
	})

	test("is compared at every depth the other kinds are", () => {
		let deepest = (last: number) => keyed(nests[0]![1], last, false, DEPTH)
		let value = deepest(1)

		expect(anyIs(value, deepest(1))).toBe(true)
		expect(anyIs(value, deepest(2))).toBe(false)
	})

	const key = (last: number) => keyed(nests[0]![1], last)

	test("is a Dictionary key to build with, look up, set and remove", () => {
		let held = createDictionary<AnyType, AnyType>(
			[
				[key(1), one],
				[key(2), one],
				[key(1), two],
			],
			equality,
		)

		expect(lengthOf(held)).toEqual(two)
		expect(valueAt(held, key(1), equality)).toEqual(createValue(two))
		expect(valueAt(held, key(3), equality)).toEqual(createEmpty())

		let left = removeAt(
			setAt(held, key(2), two, equality),
			key(1),
			equality,
		)

		expect(lengthOf(left)).toEqual(one)
		expect(valueAt(left, key(2), equality)).toEqual(createValue(two))
	})

	test("is told apart in a List without duplicates", () => {
		let items = createList([key(1), key(2), key(1), key(2)])

		expect(listLength(removeDuplicates(items, equality))).toEqual(two)
	})

	test("is printed, tested against a Type and taken apart", () => {
		// `type Deep = Dictionary<Deep | { inner: Deep } | String, Integer>`
		const deep = {
			kind: "Recursion",
			name: "Deep",
			body: {
				kind: "Dictionary",
				keyType: {
					kind: "Union",
					types: [
						{ kind: "String" },
						{
							kind: "Record",
							members: {
								inner: { kind: "BackEdge", name: "Deep" },
							},
						},
					],
				},
				valueType: { kind: "Integer" },
			},
		} as never

		expect(getStringRepresentation(key(1)).match(/inner = /g)?.length).toBe(
			SEARCHED_DEPTH,
		)
		expect(isValueOfType(key(1), deep)).toBe(true)
		expect(
			isValueOfType(dictionary([[key(1), createString("x")]]), deep),
		).toBe(false)
		expect(structuralDiff(key(1), key(2)).map((line) => line.kind)).toEqual(
			["same", "left", "right", "same"],
		)
	})

	// A generic Choice compares by a descriptor, and here by an `is` that
	// ignores case. So neither an encoding nor a class may stand in for it.
	describe("of a generic Choice", () => {
		const treeIs = boundChoiceIs({
			"Tree#Leaf": { item: { k: "w", i: 0 } },
			"Tree#Node": {
				children: {
					k: "dictionary",
					key: { k: "self" },
					value: { k: "self" },
				},
			},
		})
		const textOf = (value: AnyType) => (value as StringType).value
		const ignoringCase = {
			is: (first: AnyType, second: AnyType) =>
				createBoolean(
					textOf(first).toLowerCase() ===
						textOf(second).toLowerCase(),
				),
		}
		const leaf = (item: string) =>
			caseValue("Tree#Leaf", { item: createString(item) })
		const node = (...entries: Array<[AnyType, AnyType]>) =>
			caseValue("Tree#Node", { children: dictionary(entries) })

		const trees: Array<
			[string, number, (inner: AnyType) => Array<[AnyType, AnyType]>]
		> = [
			["one key", DEPTH, (inner) => [[inner, leaf("a")]]],
			[
				"a key that is its own value",
				SEARCHED_DEPTH,
				(inner) => [[inner, inner]],
			],
			[
				"two keys that are nearly alike",
				SEARCHED_DEPTH,
				(inner) => [
					[node([inner, leaf("a")]), leaf("a")],
					[node([inner, leaf("b")]), leaf("b")],
				],
			],
		]

		test.each(trees)("is compared, through %s", (_, depth, entriesOf) => {
			const tree = (last: string, reversed: boolean) => {
				let value = leaf(last)

				for (let index = 0; index < depth; index++) {
					let entries = entriesOf(value)

					value = node(...(reversed ? entries.reverse() : entries))
				}

				return value
			}
			const held = tree("x", false)
			const same = (last: string) =>
				treeIs(held, tree(last, true), ignoringCase).value

			expect(same("X")).toBe(true)
			expect(same("y")).toBe(false)
		})
	})
})

describe("printing a deep value", () => {
	let printed = getStringRepresentation(chain(createInteger(0n)))
	let lines = printed.split("\n")

	test("prints every link", () => {
		expect(lines.filter((line) => line.includes("#Link")).length).toBe(
			DEPTH,
		)
	})

	// Past 16 levels a printed line stops moving right, so the text grows
	// with the depth rather than with its square.
	test("stops indenting past 16 levels", () => {
		let widest = Math.max(
			...lines.map((line) => line.length - line.trimStart().length),
		)

		expect(widest).toBe(4 * 16)
	})
})

describe("testing a deep value against a Type", () => {
	// `type Deep = { inner: Deep | Integer }`, as the Compiler describes it.
	const deep = {
		kind: "Recursion",
		name: "Deep",
		body: {
			kind: "Record",
			members: {
				inner: {
					kind: "Union",
					types: [
						{ kind: "BackEdge", name: "Deep" },
						{ kind: "Integer" },
					],
				},
			},
		},
	} as never

	function wrapped(last: AnyType): AnyType {
		let value = last

		for (let index = 0; index < DEPTH; index++) {
			value = createRecord({ inner: value })
		}

		return value
	}

	test("walks every level", () => {
		expect(isValueOfType(wrapped(createInteger(0n)), deep)).toBe(true)
	})

	test("finds a part that does not fit at the bottom", () => {
		expect(isValueOfType(wrapped(createString("x")), deep)).toBe(false)
	})
})

describe("the difference of two deep values", () => {
	// Past 16 levels the two sides are shown whole, rendered from the
	// printer's own stack.
	test("takes 16 levels apart and shows the rest whole", () => {
		let lines = structuralDiff(
			chain(createInteger(0n)),
			chain(createInteger(1n)),
		)

		expect(lines.filter((line) => line.kind === "left").length).toBe(1)
		expect(lines.filter((line) => line.kind === "right").length).toBe(1)
		expect(lines.length).toBeLessThan(100)
	})
})
