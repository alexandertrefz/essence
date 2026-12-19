import { describe, expect, it } from "bun:test"

import { comparisonsIn, type Sibling } from "../src/lib/comparisons.ts"

let code = (
	language: string,
	options: { isNamed?: boolean; isAlone?: boolean } = {},
): Sibling => ({
	kind: "code",
	language,
	isNamed: false,
	isAlone: false,
	...options,
})
let marker: Sibling = { kind: "marker" }
let heading: Sibling = { kind: "heading" }
let paragraph: Sibling = { kind: "paragraph" }
let other: Sibling = { kind: "other" }

describe("pairing a comparison with its sample", () => {
	it("should pair a marked block with the nearest sample above", () => {
		expect(
			comparisonsIn([
				code("essence"),
				paragraph,
				code("essence"),
				other,
				marker,
				code("ts"),
				paragraph,
			]),
		).toEqual([{ sample: 2, other: 5, marker: 4, comment: 6 }])
	})

	it("should pair a block right below a sample, if neither names a file", () => {
		expect(comparisonsIn([code("essence"), code("ts")])).toEqual([
			{ sample: 0, other: 1 },
		])
		expect(
			comparisonsIn([code("essence", { isNamed: true }), code("js")]),
		).toEqual([])
		expect(
			comparisonsIn([code("essence"), code("js", { isNamed: true })]),
		).toEqual([])
	})

	it("should leave a block alone that has no sample to go with", () => {
		let pages: Array<Array<Sibling>> = [
			[marker, code("ts"), paragraph],
			[code("essence"), heading, marker, code("ts")],
			[code("essence"), paragraph, code("ts")],
			[code("essence"), marker, code("sh")],
			[code("essence"), marker, code("ts", { isAlone: true })],
			[code("essence"), paragraph, code("js"), marker, code("ts")],
		]

		for (let page of pages) {
			expect(comparisonsIn(page)).toEqual([])
		}
	})

	it("should give a sample one comparison", () => {
		expect(
			comparisonsIn([
				code("essence"),
				marker,
				code("ts"),
				paragraph,
				marker,
				code("js"),
			]),
		).toEqual([{ sample: 0, other: 2, marker: 1, comment: 3 }])
	})
})
