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

// Where every level holds the next one twice, a tree of the value doubles at
// every level. The values here count how often their innermost part is read,
// which needs no clock.
describe("a value that holds one part in many places", () => {
	const one = createInteger(1)
	const two = createInteger(2)
	const dictionary = (...entries: Array<[AnyType, AnyType]>): AnyType =>
		createDictionary(entries, equality)

	let reads = 0
	const counted = (): AnyType =>
		Object.defineProperty(createRecord({}), "item", {
			enumerable: true,
			get: () => {
				reads++

				return one
			},
		})

	// What a level holds: the level inside it, and the one inside that.
	type Level = (inner: AnyType, second: AnyType, index: number) => AnyType

	const kinds: Array<[string, Level]> = [
		["Records", (inner) => createRecord({ left: inner, right: inner })],
		[
			"Cases",
			(inner) => caseValue("Nest#Two", { left: inner, right: inner }),
		],
		["Lists", (inner) => createList([inner, inner])],
		["Lists of five", (inner) => createList(Array(5).fill(inner))],
		[
			"Dictionary values",
			(inner) => dictionary([one, inner], [two, inner]),
		],
		[
			"Dictionary keys and values",
			(inner) => dictionary([createRecord({ inner }), inner]),
		],
		[
			"parts that skip a level",
			(inner, second) => createRecord({ left: inner, right: second }),
		],
		[
			"every kind in turn",
			(inner, second, index) => kinds[index % 7]![1](inner, second, 0),
		],
	]

	// The difference lies in the part compared last, so all the rest is walked.
	function shared(
		level: Level,
		levels: number,
		innermost: AnyType,
		last = 1,
	): AnyType {
		let second = innermost
		let inner = innermost

		for (let index = 0; index < levels; index++) {
			;[second, inner] = [inner, level(inner, second, index)]
		}

		return createRecord({ last: createList([createInteger(last)]), inner })
	}

	// Without remembering, 20 levels read it about a million times.
	const LEVELS = 20
	const MOST_READS = 20_000

	test.each(kinds)("is compared once for each part, in %s", (_, level) => {
		let value = shared(level, LEVELS, counted())

		reads = 0

		expect(anyIs(value, shared(level, LEVELS, counted()))).toBe(true)
		expect(anyIs(value, shared(level, LEVELS, counted(), 2))).toBe(false)
		expect(reads).toBeLessThan(MOST_READS)
	})

	test.each(kinds)("is compared at any depth, in %s", (name, level) => {
		let depth =
			name.includes("key") || name.includes("turn") ? 5_000 : DEPTH
		let value = shared(level, depth, one)

		expect(anyIs(value, shared(level, depth, one))).toBe(true)
		expect(anyIs(value, shared(level, depth, one, 2))).toBe(false)
		expect(anyIs(value, shared(level, depth, two))).toBe(false)
	})

	// Both sides are shared, in different ways, so one part has many partners.
	test("is compared with one that shares its parts another way", () => {
		// Each level has `width` equal parts, held in a changing order.
		const woven = (width: number, step: number, last: number) => {
			let parts: Array<AnyType> = Array.from({ length: width }, () =>
				createRecord({ last: createInteger(last) }),
			)

			for (let index = 0; index < 200; index++) {
				parts = parts.map((part, at) =>
					createRecord({
						left: part,
						right: parts[(at + step) % width]!,
					}),
				)
			}

			return parts[0]!
		}

		for (let [left, right] of [
			[woven(1, 0, 1), woven(7, 2, 1)],
			[woven(7, 2, 1), woven(1, 0, 1)],
			[woven(5, 1, 1), woven(7, 2, 1)],
		]) {
			expect(anyIs(left!, right!)).toBe(true)
		}

		expect(anyIs(woven(5, 1, 1), woven(7, 2, 2))).toBe(false)
	})

	// The answers a candidate leaves behind hold for that candidate alone. Here
	// the first one differs in its last part, after its other parts were met.
	test("is compared beside Dictionaries that have to be searched", () => {
		const level: Level = (inner) =>
			createRecord({
				found: dictionary(
					[createRecord({ at: dictionary(), one, inner }), one],
					[createRecord({ at: dictionary(), one: two, inner }), two],
				),
				left: inner,
				right: inner,
			})
		const reversed: Level = (inner) =>
			createRecord({
				left: inner,
				right: inner,
				found: dictionary(
					[createRecord({ at: dictionary(), one: two, inner }), two],
					[createRecord({ at: dictionary(), one, inner }), one],
				),
			})
		let value = shared(level, LEVELS, counted())

		reads = 0

		expect(anyIs(value, shared(reversed, LEVELS, counted()))).toBe(true)
		expect(anyIs(value, shared(reversed, LEVELS, counted(), 2))).toBe(false)
		expect(reads).toBeLessThan(MOST_READS)
	})

	// Two equal keys in one Dictionary have no class, so every key around them
	// is searched for without a limit.
	test("is searched for once where a written `is` let equal keys in", () => {
		const twice = () =>
			createDictionary<AnyType, AnyType>(
				[
					[counted(), one],
					[createRecord({ item: dictionary() }), one],
					[createRecord({ item: dictionary() }), one],
				],
				{ is: () => createBoolean(false) },
			)
		const level: Level = (inner) =>
			dictionary(
				[createRecord({ differs: createList([one]), inner }), one],
				[createRecord({ differs: createList([two]), inner }), two],
			)
		const reversed: Level = (inner) =>
			dictionary(
				[createRecord({ differs: createList([two]), inner }), two],
				[createRecord({ differs: createList([one]), inner }), one],
			)
		let value = shared(level, 24, twice())
		let equal = shared(reversed, 24, twice())
		let different = shared(reversed, 24, twice(), 2)

		reads = 0

		expect(anyIs(value, equal)).toBe(true)
		expect(anyIs(value, different)).toBe(false)
		expect(reads).toBeLessThan(MOST_READS)
	})

	// Enough repeats of one part that the walk remembers what it meets, and goes
	// on remembering while the rest is compared.
	const repeated = (part: AnyType) => Array<AnyType>(5_000).fill(part)

	test("is compared again with a partner it has not met", () => {
		let part = createRecord({ item: one })
		let equal = createRecord({ item: one })
		let different = createRecord({ item: two })

		// A List is compared from its last item on.
		expect(
			anyIs(
				createList([part, ...repeated(part)]),
				createList([different, ...repeated(equal)]),
			),
		).toBe(false)
		expect(
			anyIs(
				createList([part, part, ...repeated(part)]),
				createList([
					createRecord({ item: one }),
					different,
					...repeated(equal),
				]),
			),
		).toBe(false)
	})

	// `words` is tested against `Nest` in the first arm and fails there, and the
	// second arm takes the Record around it. The last Record holds it too, and
	// fits neither arm.
	test("is tested again after the arm it was met in failed", () => {
		// `type Nest = List<Nest> | { held: Nest } | { held: List<String>, also: Integer }`
		const back = { kind: "BackEdge", name: "Nest" }
		const type = {
			kind: "Recursion",
			name: "Nest",
			body: {
				kind: "Union",
				types: [
					{ kind: "List", itemType: back },
					{ kind: "Record", members: { held: back } },
					{
						kind: "Record",
						members: {
							held: {
								kind: "List",
								itemType: { kind: "String" },
							},
							also: { kind: "Integer" },
						},
					},
				],
			},
		} as never
		let words = createList([createString("a")])
		let fits = createRecord({ held: words, also: one })
		let fitsNeither = createRecord({ held: words, also: words })

		expect(isValueOfType(createList(repeated(fits)), type)).toBe(true)
		expect(
			isValueOfType(createList([...repeated(fits), fitsNeither]), type),
		).toBe(false)
		expect(
			isValueOfType(createList([fitsNeither, ...repeated(fits)]), type),
		).toBe(false)
	})

	test("is tested against a Type once for each part", () => {
		// `type Two = { left: Two, right: Two } | { item: Integer }`
		const type = {
			kind: "Recursion",
			name: "Two",
			body: {
				kind: "Union",
				types: [
					{
						kind: "Record",
						members: {
							left: { kind: "BackEdge", name: "Two" },
							right: { kind: "BackEdge", name: "Two" },
						},
					},
					{ kind: "Record", members: { item: { kind: "Integer" } } },
				],
			},
		} as never
		const [, level] = kinds[0]!
		const inside = (levels: number, innermost: AnyType) =>
			(shared(level, levels, innermost) as Record<string, AnyType>).inner!

		// Both arms are Records, so they are tried in turn at every level.
		reads = 0

		expect(isValueOfType(inside(LEVELS, counted()), type)).toBe(true)
		expect(reads).toBeLessThan(MOST_READS)
		expect(
			isValueOfType(inside(DEPTH, createRecord({ item: one })), type),
		).toBe(true)
		expect(
			isValueOfType(
				inside(DEPTH, createRecord({ item: createString("x") })),
				type,
			),
		).toBe(false)
	})

	describe("as a Dictionary key", () => {
		const [, level] = kinds[0]!
		const key = (last: number) => shared(level, 1_000, one, last)

		test("is built with, looked up, set and removed", () => {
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

		test("is compared with another such Dictionary", () => {
			let held = (...order: Array<number>) =>
				dictionary(
					...order.map((last): [AnyType, AnyType] => [
						key(last),
						createInteger(last),
					]),
				)

			expect(anyIs(held(1, 2), held(2, 1))).toBe(true)
			expect(anyIs(held(1, 2), held(3, 1))).toBe(false)
		})
	})

	describe("of a generic Choice", () => {
		const self = { k: "self" } as const
		const treeIs = boundChoiceIs({
			"Tree#Leaf": { item: { k: "w", i: 0 } },
			"Tree#Node": {
				parts: { k: "list", of: self },
				named: { k: "dictionary", key: self, value: self },
			},
		})
		let asked = 0
		const counting = {
			is: (first: AnyType, second: AnyType) => {
				asked++

				return equality.is(first, second)
			},
		}
		const leaf = (item: number) =>
			caseValue("Tree#Leaf", { item: createInteger(item) })
		const node = (
			parts: Array<AnyType>,
			...named: Array<[AnyType, AnyType]>
		) =>
			caseValue("Tree#Node", {
				parts: createList(parts),
				named: dictionary(...named),
			})

		// The last one has keys that are nearly alike, so a search leaves a
		// failed candidate behind at every level.
		const trees: Array<[string, number, (inner: AnyType) => AnyType]> = [
			["its parts", DEPTH, (inner) => node([inner, inner])],
			[
				"the values of a Dictionary",
				SEARCHED_DEPTH,
				(inner) => node([], [leaf(1), inner], [leaf(2), inner]),
			],
			[
				"parts beside keys that are nearly alike",
				1_000,
				(inner) =>
					node(
						[inner, inner],
						[node([leaf(1), inner]), inner],
						[node([leaf(2), inner]), leaf(0)],
					),
			],
		]

		const tree = (
			levels: number,
			wrap: (inner: AnyType) => AnyType,
			innermost: number,
			last = 0,
		) => {
			let value = leaf(innermost)

			for (let index = 0; index < levels; index++) {
				value = wrap(value)
			}

			return node([leaf(last), value])
		}

		// The search tries the key around `one` against the key around `other`,
		// which fails. The same two then stand beside the Dictionary.
		test("is compared again after the candidate it was met in failed", () => {
			const part = node([leaf(0)])
			const beside = (
				first: AnyType,
				second: AnyType,
				last: AnyType,
			): AnyType =>
				node([
					...repeated(part),
					node(
						[],
						[node([first]), leaf(0)],
						[node([second]), leaf(0)],
					),
					last,
				])
			let one = node([leaf(1)])
			let other = node([leaf(2)])
			let value = beside(one, node([leaf(2)]), one)

			expect(
				treeIs(value, beside(other, node([leaf(1)]), other), counting)
					.value,
			).toBe(false)
			expect(
				treeIs(
					value,
					beside(other, node([leaf(1)]), node([leaf(1)])),
					counting,
				).value,
			).toBe(true)
		})

		test.each(trees)("is compared, through %s", (_, depth, wrap) => {
			let value = tree(LEVELS, wrap, 1)

			asked = 0

			expect(treeIs(value, tree(LEVELS, wrap, 1), counting).value).toBe(
				true,
			)
			expect(
				treeIs(value, tree(LEVELS, wrap, 1, 2), counting).value,
			).toBe(false)
			expect(asked).toBeLessThan(MOST_READS)

			let deep = tree(depth, wrap, 1)

			expect(treeIs(deep, tree(depth, wrap, 1), counting).value).toBe(
				true,
			)
			expect(treeIs(deep, tree(depth, wrap, 3), counting).value).toBe(
				false,
			)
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
