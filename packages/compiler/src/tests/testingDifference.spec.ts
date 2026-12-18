import { describe, expect, it } from "bun:test"

import type { common } from "@essence-lang/interfaces"

import {
	changedRanges,
	comparedNote,
	differenceHeading,
	differenceNote,
	type MarkedNote,
} from "../testing/difference"

// The two texts with every changed part in brackets.
function changed(left: string, right: string): [string, string] {
	let ranges = changedRanges(left, right)
	let bracketed = (
		text: string,
		parts: Array<{ start: number; end: number }>,
	) =>
		parts.reduceRight(
			(marked, { start, end }) =>
				`${marked.slice(0, start)}[${marked.slice(start, end)}]${marked.slice(end)}`,
			text,
		)

	return [bracketed(left, ranges.left), bracketed(right, ranges.right)]
}

function marked({ marks, text }: MarkedNote, kind: common.NoteMark["kind"]) {
	return marks
		.filter((mark) => mark.kind === kind)
		.map(({ start, end }) => text.slice(start, end))
}

describe("What changed between two texts", () => {
	it("names the tokens that the other side does not have", () => {
		expect(
			changed("Identifier#Numeric(1),", 'Identifier#Word("1"),'),
		).toEqual(["Identifier#[Numeric](1),", 'Identifier#[Word](["]1["]),'])
		expect(changed("points = 7,", "points = 18,")).toEqual([
			"points = [7],",
			"points = [18],",
		])
	})

	it("finds what stayed between two changes", () => {
		expect(
			changed(
				"the Lions lead by two points",
				"the Tigers lead by three points",
			),
		).toEqual([
			"the [Lions] lead by [two] points",
			"the [Tigers] lead by [three] points",
		])
	})

	it("joins words that changed together", () => {
		expect(changed("it was a close win", "it was no win")).toEqual([
			"it was [a close] win",
			"it was [no] win",
		])
	})

	it("marks one side alone where the other only lost something", () => {
		expect(changed("[ 1, 2 ]", "[ 1, 2, 3 ]")).toEqual([
			"[ 1, 2 ]",
			"[ 1, 2[, 3] ]",
		])
	})

	it("marks nothing where no word stayed", () => {
		expect(changed("0", "3")).toEqual(["0", "3"])
		expect(changed("    2,", "    5,")).toEqual(["    2,", "    5,"])
	})

	it("counts in UTF-16 code units, and never splits a character", () => {
		expect(changed("goal 🦁 in", "goal 🐅 in")).toEqual([
			"goal [🦁] in",
			"goal [🐅] in",
		])
	})

	it("compares two long texts from their ends alone", () => {
		let words = (first: string, last: string) =>
			[
				"start",
				first,
				..."ab ".repeat(2_000).split(" "),
				last,
				"end",
			].join(" ")
		let { left } = changedRanges(words("one", "two"), words("six", "ten"))

		expect(left).toHaveLength(1)
		expect(left[0]!.start).toBe("start ".length)
	})
})

describe("A difference as a Note", () => {
	it("puts a sign before each line and marks the changed ones", () => {
		let note = differenceNote("the difference:", [
			{ kind: "same", text: "{" },
			{ kind: "left", text: "    points = 7," },
			{ kind: "right", text: "    points = 8," },
			{ kind: "same", text: "}" },
		])

		expect(note.text).toBe(
			[
				"the difference:",
				"  {",
				"-     points = 7,",
				"+     points = 8,",
				"  }",
			].join("\n"),
		)
		expect(marked(note, "left")).toEqual(["-     points = 7,"])
		expect(marked(note, "right")).toEqual(["+     points = 8,"])
		expect(marked(note, "changed")).toEqual(["7", "8"])
	})

	it("compares the lines of a block in the order they stand", () => {
		let note = differenceNote("", [
			{ kind: "left", text: "beta.11" },
			{ kind: "left", text: "beta.2" },
			{ kind: "right", text: "beta.2" },
			{ kind: "right", text: "beta.11" },
		])

		expect(marked(note, "changed")).toEqual(["11", "2", "2", "11"])
	})

	it("compares no line where one side has more of them", () => {
		let note = differenceNote("", [
			{ kind: "left", text: "beta 1" },
			{ kind: "right", text: "beta 2" },
			{ kind: "right", text: "beta 3" },
		])

		expect(marked(note, "changed")).toEqual([])
		expect(marked(note, "left")).toHaveLength(1)
		expect(marked(note, "right")).toHaveLength(2)
	})

	it("says over it which comparison was made, and which side is which", () => {
		expect(differenceHeading("is")).toBe(
			"the difference `is` found, - what it held, + what it was compared with:",
		)
		expect(differenceHeading("snapshot")).toBe(
			"the difference from the snapshot, - what was recorded, + what this run held:",
		)
	})

	it("marks both values of a sentence", () => {
		let note = comparedNote("is", "[ 1, 2 ]", "[ 1, 3 ]")

		expect(note.text).toBe("`is` compared [ 1, 2 ] with [ 1, 3 ]")
		expect(marked(note, "value")).toEqual(["[ 1, 2 ]", "[ 1, 3 ]"])
		expect(marked(note, "changed")).toEqual(["2", "3"])
	})
})
