import { describe, expect, test } from "bun:test"

import { createBoolean } from "../Boolean"
import { createDictionary, value__overload$1 as valueAt } from "../Dictionary"
import { createInteger } from "../Integer"
import { anyIs } from "../internalHelpers"
import { encodeKey } from "../keyEncoding"
import { createList } from "../List"
import { createRecord } from "../Record"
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
		type: "Recursion",
		name: "Deep",
		body: {
			type: "Record",
			members: {
				inner: {
					type: "Union",
					types: [
						{ type: "BackEdge", name: "Deep" },
						{ type: "Integer" },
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
