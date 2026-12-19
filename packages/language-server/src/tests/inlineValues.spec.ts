import { describe, expect, it } from "bun:test"

import { parseDocument } from "@essence-lang/compiler/documents"
import {
	type InlineValueEvaluatableExpression,
	InlineValueRequest,
} from "vscode-languageserver/node"

import { uriOf } from "../analyse"
import { findInlineValues } from "../inlineValues"
import { indexProgram } from "../rename"
import { makeSessionWorkspace, startSession } from "./lspSession"

const source = [
	"import {",
	'\tfrom "./Other.es" { limit }',
	"}",
	"",
	"implementation {",
	"\tconstant count = 10",
	"\tfunction apart(_ count: Integer) -> Integer {",
	"\t\t<- count::add(limit)",
	"\t}",
	"\tfunction shadow(_ names: List<String>) -> Integer {",
	"\t\tconstant before = count",
	"\t\tvariable count = names::length()",
	"\t\tif count::isGreaterThan(limit) {",
	"\t\t\tconstant inner = count::add(count)",
	"\t\t\tcount = inner",
	"\t\t}",
	"\t\t<- count::add(before)",
	"\t}",
	"\tconstant later = shadow([])",
	"}",
].join("\n")

const lines = source.split("\n")

// The answer for a pause at the first line holding a text, as `line: name`, with
// the line by its own text.
function valuesAt(text: string, range = { from: 1, to: lines.length }) {
	let line = lines.findIndex((each) => each.includes(text)) + 1
	let { program } = parseDocument(source, "/nowhere/Main.es")

	return findInlineValues(
		indexProgram(program),
		{
			start: { line: range.from, column: 1 },
			end: { line: range.to, column: 100 },
		},
		{ line, column: lines[line - 1]!.search(/\S/) + 1 },
	).map(
		({ position: { start }, name }) =>
			`${lines[start.line - 1]!.trim()} | ${name}`,
	)
}

describe("Inline Values", () => {
	it("should leave out a capability of the host", () => {
		let { program } = parseDocument(
			[
				"import {",
				"\tfrom host { terminal }",
				"}",
				"",
				"implementation {",
				"\tconstant count = 1",
				"\tterminal::print(count)",
				"}",
			].join("\n"),
			"/nowhere/Main.es",
		)
		let found = findInlineValues(
			indexProgram(program),
			{ start: { line: 1, column: 1 }, end: { line: 8, column: 2 } },
			{ line: 7, column: 2 },
		)

		expect(found.map(({ name }) => name)).toEqual(["count", "count"])
	})

	it("should show each name in scope up to the paused line", () => {
		expect(valuesAt("<- count::add(before)").sort()).toEqual(
			[
				'from "./Other.es" { limit } | limit',
				"function shadow(_ names: List<String>) -> Integer { | names",
				"constant before = count | before",
				"variable count = names::length() | count",
				"variable count = names::length() | names",
				"if count::isGreaterThan(limit) { | count",
				"if count::isGreaterThan(limit) { | limit",
				"<- count::add(before) | count",
				"<- count::add(before) | before",
			].sort(),
		)
	})

	it("should tell two bindings of one name apart", () => {
		// Before its own `count` is declared, the name means the file's.
		let values = valuesAt("variable count")

		expect(values).toContain("constant count = 10 | count")
		expect(values).toContain("constant before = count | count")
		expect(values).not.toContain("variable count = names::length() | count")
		expect(values).not.toContain("<- count::add(limit) | count")
	})

	it("should reach into the blocks around the pause", () => {
		let values = valuesAt("count = inner")

		expect(values).toContain("constant inner = count::add(count) | inner")
		expect(
			values.filter(
				(each) => each === "constant inner = count::add(count) | count",
			),
		).toHaveLength(1)
	})

	it("should answer for the lines that are asked about", () => {
		expect(valuesAt("<- count::add(before)", { from: 11, to: 11 })).toEqual(
			["constant before = count | before"],
		)
	})

	it("should answer an Editor with what it evaluates", async () => {
		let files = makeSessionWorkspace({
			"Main.es": source,
			"Other.es":
				"implementation {\n\tconstant limit = 3\n}\n\nexport {\n\tlimit\n}\n",
		})
		let session = startSession()
		let line = lines.findIndex((each) => each.includes("constant before"))

		try {
			await session.initialize([files.root])
			await session.open(files.pathOf("Main.es"), source)

			let { result } = await session.request<
				Array<InlineValueEvaluatableExpression>
			>(InlineValueRequest.type, {
				textDocument: { uri: uriOf(files.pathOf("Main.es")) },
				range: {
					start: { line, character: 0 },
					end: { line: line + 1, character: 0 },
				},
				context: {
					frameId: 1,
					stoppedLocation: {
						start: { line: line + 1, character: 2 },
						end: { line: line + 1, character: 2 },
					},
				},
			})

			expect(result).toEqual([
				{
					range: {
						start: { line, character: 11 },
						end: { line, character: 17 },
					},
					expression: "before",
				},
				{
					range: {
						start: { line, character: 20 },
						end: { line, character: 25 },
					},
					expression: "count",
				},
			])
		} finally {
			await session.dispose()
			files.dispose()
		}
	})
})
