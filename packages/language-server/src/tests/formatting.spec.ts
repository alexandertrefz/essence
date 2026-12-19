import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import { format } from "@essence-lang/formatter"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"
import { TextDocument } from "vscode-languageserver-textdocument"

import { findFormattingEdits, findRangeFormattingEdits } from "../formatting"

describe("Document Formatting", () => {
	// The untouched lead and tail are pared off, so fixing one line does
	// not replace the whole buffer under the cursor. Here only the four spaces
	// of indentation become a tab.
	it("should narrow the edit to the changed span", () => {
		let source = "implementation {\n    constant a = 1\n}\n"
		let { edits } = findFormattingEdits(source)

		expect(edits).toEqual([
			{
				range: {
					start: { line: 1, character: 0 },
					end: { line: 1, character: 4 },
				},
				newText: "\t",
			},
		])
	})

	it("should insert at the very end when only the tail changes", () => {
		let { edits } = findFormattingEdits(
			"implementation {\n\tconstant a = 1\n}",
		)

		expect(edits).toEqual([
			{
				range: {
					start: { line: 2, character: 1 },
					end: { line: 2, character: 1 },
				},
				newText: "\n",
			},
		])
	})

	// An editor that formats on save would otherwise mark an untouched
	// buffer dirty on every save of an already formatted file.
	it("should offer no edit when the document is already formatted", () => {
		expect(
			findFormattingEdits("implementation {\n\tconstant a = 1\n}\n"),
		).toEqual({ edits: null, warning: null })
	})

	// Most keystrokes leave the document unparseable. A request then does
	// nothing, since the Diagnostics already say what is wrong.
	it("should offer no edit and no warning while the document does not parse", () => {
		expect(
			findFormattingEdits("implementation {\n\tconstant = = =\n}\n"),
		).toEqual({ edits: null, warning: null })
	})

	it("should offer no edit for an empty document", () => {
		expect(findFormattingEdits("").edits).toBeNull()
	})

	// An `unsafe` refusal means the formatter distrusted its own output, a bug
	// the editor must surface. No real source produces one on demand, so the
	// formatter is stubbed through the seam.
	it("should carry an unsafe refusal's message as a warning", () => {
		let source = "implementation {\n\tconstant a = 1\n}\n"
		let result = findFormattingEdits(source, undefined, (text) => ({
			text,
			changed: false,
			refusal: {
				kind: "unsafe",
				message:
					"Formatting is not stable — a second pass changes the result.",
				diagnostics: [],
			},
		}))

		expect(result.edits).toBeNull()
		expect(result.warning).toContain("not stable")
	})

	// `declarations { … }` parses only in a standard library document, so the
	// path must reach the formatter.
	it("should format a standard library document by its path", () => {
		let source = "declarations {\n  namespace A for Integer {}\n}\n"
		let filePath = path.join(STDLIB_DIRECTORY, "Scratch.es")

		expect(findFormattingEdits(source, filePath).edits).not.toBeNull()
	})

	it("should refuse the same source when it is not a standard library path", () => {
		let source = "declarations {\n  namespace A for Integer {}\n}\n"

		expect(findFormattingEdits(source, "/tmp/Scratch.es").edits).toBeNull()
	})
})

describe("Range Formatting", () => {
	// The text an Editor is left with, applied from the end as the protocol
	// allows, and the text whole-document formatting gives.
	function formatLines(source: string, from: number, to = from): string {
		let { edits } = findRangeFormattingEdits(source, { from, to })
		let document = TextDocument.create("", "essence", 1, source)

		return TextDocument.applyEdits(document, edits ?? [])
	}

	const untidy = [
		"implementation {",
		"    constant a = 1",
		"    constant b   = 2",
		"",
		"",
		"    constant c = 3",
		"}",
	]

	it("should change the selected lines alone", () => {
		expect(formatLines(untidy.join("\n"), 2).split("\n")).toEqual([
			...untidy.slice(0, 2),
			"\tconstant b = 2",
			...untidy.slice(3),
		])
	})

	it("should change nothing where the selected lines are in shape", () => {
		expect(
			findRangeFormattingEdits(untidy.join("\n"), { from: 0, to: 0 }),
		).toEqual({ edits: null, warning: null })
	})

	it("should take out a blank line inside the selection only", () => {
		expect(formatLines(untidy.join("\n"), 3, 5).split("\n")).toEqual([
			...untidy.slice(0, 4),
			"\tconstant c = 3",
			"}",
		])
		expect(formatLines(untidy.join("\n"), 5).split("\n")).toEqual([
			...untidy.slice(0, 5),
			"\tconstant c = 3",
			"}",
		])
	})

	it("should format the whole document where all of it is selected", () => {
		for (let source of [
			untidy.join("\n"),
			`${untidy.join("\n")}\n\n\n`,
			untidy.join("\r\n"),
			`\n\n${untidy.join("\n")}\n`,
		]) {
			expect(
				formatLines(source, 0, source.split("\n").length - 1).replace(
					/\r\n/g,
					"\n",
				),
			).toBe(format(source).text)
		}
	})

	it("should keep every line ending the document has", () => {
		expect(formatLines(untidy.join("\r\n"), 1).split("\r\n")).toEqual([
			untidy[0]!,
			"\tconstant a = 1",
			...untidy.slice(2),
		])
	})

	it("should leave a construct alone that is only partly selected", () => {
		let source = [
			"implementation {",
			"\tconstant a = [",
			"\t\t1, 2,",
			"\t\t3",
			"\t]",
			"}",
			"",
		].join("\n")
		let formatted = format(source).text

		expect(formatted).not.toBe(source)
		expect(formatLines(source, 1, 4)).toBe(formatted)
		expect(formatLines(source, 2)).toBe(source)
	})

	// Half of a sorted section would name one import twice and lose another.
	it("should sort a section only where every line that moves is selected", () => {
		let source = [
			"import {",
			'\tfrom "./B.es" { b }',
			'\tfrom "./A.es" { a }',
			"}",
			"",
			"implementation {",
			"  constant c = a::add(b)",
			"}",
			"",
		].join("\n")
		let formatted = format(source).text

		expect(formatted.indexOf("A.es")).toBeLessThan(
			formatted.indexOf("B.es"),
		)
		expect(formatLines(source, 1)).toBe(source)
		expect(formatLines(source, 2)).toBe(source)
		expect(formatLines(source, 0, 7)).toBe(formatted)
		expect(formatLines(source, 2, 6)).toBe(
			source.replace("  constant", "\tconstant"),
		)
	})

	// The comma moves up a line. Either half alone would leave two, or none.
	it("should leave a comma alone that crosses the edge of the selection", () => {
		let source = [
			"implementation {",
			"\tconstant a = {",
			"\t\twidth = 100000000000000000000000000000",
			"\t\t, height = 200000000000000000000000000000000000000",
			"\t}",
			"}",
			"",
		].join("\n")

		for (let line of [2, 3]) {
			let result = format(formatLines(source, line))

			expect(result.refusal).toBeNull()
			expect(result.text).toBe(format(source).text)
		}
	})

	// Whatever is selected, formatting the rest afterwards gives the file that
	// formatting it at once does. So no selection lost or doubled a line.
	it("should leave every file a selection of it can be finished from", () => {
		for (let fileName of readdirSync(STDLIB_DIRECTORY).slice(0, 6)) {
			let filePath = path.join(STDLIB_DIRECTORY, fileName)
			let source = readFileSync(filePath, "utf-8")
				.replaceAll("\t", "  ")
				.replaceAll("{ ", "{")
			let whole = format(source, { filePath })

			expect(whole.refusal).toBeNull()

			for (let from = 0; from < 60; from += 7) {
				let { edits } = findRangeFormattingEdits(
					source,
					{ from, to: from + 9 },
					filePath,
				)
				let text = TextDocument.applyEdits(
					TextDocument.create("", "essence", 1, source),
					edits ?? [],
				)

				expect(format(text, { filePath }).text).toBe(whole.text)
			}
		}
	})

	it("should offer no edit while the document does not parse", () => {
		expect(
			findRangeFormattingEdits("implementation {\n\tconstant = =\n}\n", {
				from: 1,
				to: 1,
			}),
		).toEqual({ edits: null, warning: null })
	})
})
