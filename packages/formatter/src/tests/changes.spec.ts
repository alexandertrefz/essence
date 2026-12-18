import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import { alignLines, bare, type Range } from "../alignment"
import { describeChanges } from "../changes"
import { format } from "../index"

function changesOf(source: string): Array<string> {
	let { text, refusal } = format(source)

	expect(refusal).toBeNull()

	return describeChanges(source, text)
}

describe("what formatting did", () => {
	it("says that lines were only re-indented", () => {
		expect(
			changesOf(
				"implementation {\n  constant a = 1\n\n  // note\n  constant b = 2\n}\n",
			),
		).toEqual(["3 lines re-indented"])
		expect(changesOf("implementation {\n  constant a = 1\n}\n")).toEqual([
			"1 line re-indented",
		])
	})

	for (let [name, source, changes] of [
		[
			"a shorter name beside a longer one",
			"implementation {\n\tconstant a = 1\n\tconstant bcd = 2\n}\n",
			["1 line re-spaced"],
		],
		[
			"a line that is too long",
			'implementation {\n\tconstant bolt = { name = "a long bolt name", count = 4, size = "another long text", x = 2 }\n}\n',
			["1 line broken up"],
		],
		[
			"lines that fit on one",
			'implementation {\n\tconstant names = [\n\t\t"a",\n\t\t"b"\n\t]\n}\n',
			["4 lines joined"],
		],
		[
			"a trailing comma on one line",
			"implementation {\n\tconstant a = { x = 1, y = 2, }\n}\n",
			["1 comma removed"],
		],
		[
			"blank lines",
			"implementation {\n\tconstant a = 1\n\n\n\n\tconstant b = 2\n}\n",
			["2 blank lines removed"],
		],
		[
			"spaces at the end of a line",
			"implementation {\n\tconstant a = 1  \n}\n",
			["spaces removed from 1 line end"],
		],
		[
			"the end of the file",
			"implementation {\n\tconstant a = 1\n}",
			["final line break added"],
		],
		[
			"line endings",
			"implementation {\r\n\tconstant a = 1\r\n}\r\n",
			["line endings changed to LF"],
		],
		[
			"the order of a section",
			'import {\n\tfrom "./B.es" { b }\n\tfrom "./A.es" { a }\n}\n\nimplementation {\n\tconstant x = a\n}\n',
			["imports sorted"],
		],
		[
			"several at once",
			"implementation {\n  constant a = 1\n  constant bcd=2\n\n\n  constant c = 3\n}\n",
			[
				"3 lines re-indented",
				"2 lines re-spaced",
				"1 blank line removed",
			],
		],
		[
			"a byte order mark",
			"\uFEFFimplementation {\n\tconstant a = 1\n}\n",
			["byte order mark removed"],
		],
	] as Array<[string, string, Array<string>]>) {
		it(`names ${name}`, () => {
			expect(changesOf(source)).toEqual(changes)
		})
	}

	it("says nothing of a source that is formatted", () => {
		expect(changesOf("implementation {\n\tconstant a = 1\n}\n")).toEqual([])
	})
})

describe("the lines of a source beside those of its result", () => {
	let corpus = [
		...new Bun.Glob("**/*.es").scanSync({
			cwd: path.dirname(fixturePath("HelloWorld.es")),
			absolute: true,
		}),
		...new Bun.Glob("**/*.es").scanSync({
			cwd: STDLIB_DIRECTORY,
			absolute: true,
		}),
	].sort()
	let unsorted =
		'import {\n  from "./B.es" { b a }\n  from "./A.es" { d c }\n}\n\nimplementation {\n  constant x = a\n}\n\nexport {\n  x\n  a\n}\n'

	let expectWhole = (source: string, filePath?: string): void => {
		let { text } = format(source, { filePath })
		let before = source.split("\n")
		let after = text.split("\n")
		let blocks = alignLines(before, after, filePath)
		let linesIn = (ranges: Array<Range>): Array<number> =>
			ranges.flatMap(({ from, to }) =>
				Array.from({ length: to - from }, (_, index) => from + index),
			)

		expect(linesIn(blocks.map((block) => block.before))).toEqual([
			...before.keys(),
		])
		expect(linesIn(blocks.map((block) => block.after))).toEqual([
			...after.keys(),
		])

		for (let block of blocks.filter(({ sorted }) => sorted === undefined)) {
			expect(
				bare(after.slice(block.after.from, block.after.to).join("")),
			).toBe(
				bare(before.slice(block.before.from, block.before.to).join("")),
			)
		}

		// A change that no word is found for would be a file that changed for nothing.
		expect(describeChanges(source, text, filePath).length > 0).toBe(
			text !== source,
		)
	}

	it("names every line of both once and in order, whatever the layout was", () => {
		expect(corpus.length).toBeGreaterThan(50)

		for (let filePath of corpus) {
			let source = readFileSync(filePath, "utf8")

			expectWhole(
				source.replaceAll("\t", "  ").replaceAll("\n\n", "\n\n\n"),
				filePath,
			)
		}
	})

	it("does so for sections that were sorted, and for lone line breaks", () => {
		for (let source of [
			unsorted,
			"implementation {\n  constant parts = [{ a = 1 }, { a = 2, }]\n}\n",
			"\n\nimplementation {\n\n\n}",
		]) {
			expectWhole(source)
		}
	})

	it("says which sections were sorted", () => {
		expect(changesOf(unsorted)).toEqual(
			expect.arrayContaining(["imports sorted", "exports sorted"]),
		)
	})
})
