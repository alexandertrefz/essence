import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import { alignLines, bare } from "../alignment"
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

	it("does not call any other change re-indented", () => {
		expect(
			changesOf(
				"implementation {\n  constant a = 1\n  constant b=2\n}\n",
			),
		).toEqual(["2 lines changed"])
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
		let { pairs } = alignLines(before, after, filePath)

		expect(
			pairs.flatMap((pair) =>
				pair.before === null ? [] : [pair.before],
			),
		).toEqual([...before.keys()])
		expect(
			pairs.flatMap((pair) => (pair.after === null ? [] : [pair.after])),
		).toEqual([...after.keys()])

		for (let pair of pairs) {
			if (pair.before !== null && pair.after !== null) {
				expect(bare(after[pair.after]!)).toBe(
					bare(before[pair.before]!),
				)
			}
		}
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
		let { text, refusal } = format(unsorted)

		expect(refusal).toBeNull()
		expect(
			alignLines(unsorted.split("\n"), text.split("\n")).sorted,
		).toEqual(["imports", "exports"])
	})
})
