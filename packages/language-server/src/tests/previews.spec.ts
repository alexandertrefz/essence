import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import type { common } from "@essence-lang/interfaces"

import { analyseDocument } from "../analyse"
import { type CodeActionEdit, findCodeActions } from "../codeActions/index"
import { helpPreviews } from "../codeActions/previews"
import { samePosition } from "../positions"

const everywhere: common.Position = {
	start: { line: 1, column: 1 },
	end: { line: 100_000, column: 1 },
}

// The document with the edits applied, from the last to the first, as an editor
// applies them.
function applied(text: string, edits: Array<CodeActionEdit>): string {
	let lines = text.split("\n")
	let offsetOf = ({ line, column }: common.Cursor): number =>
		lines
			.slice(0, line - 1)
			.reduce((total, each) => total + each.length + 1, 0) +
		column -
		1

	return edits
		.map((edit) => ({
			start: offsetOf(edit.range.start),
			end: offsetOf(edit.range.end),
			newText: edit.newText,
		}))
		.sort((left, right) => left.start - right.start)
		.reduceRight(
			(result, { start, end, newText }) =>
				result.slice(0, start) + newText + result.slice(end),
			text,
		)
}

function previewsIn(text: string) {
	let analysis = analyseDocument(text, undefined, { tests: true })

	if (analysis.program === null || analysis.enrichedProgram === null) {
		throw new Error("The Compiler threw")
	}

	let { program, enrichedProgram, imported, diagnostics } = analysis
	let previews = helpPreviews(
		text,
		{ program, enrichedProgram, imported },
		diagnostics,
	)

	return diagnostics.flatMap((diagnostic) =>
		(previews.get(diagnostic) ?? []).map((preview) => ({
			diagnostic,
			preview,
		})),
	)
}

// What a report shows under each Help, with the new text in brackets.
function shown(text: string): Array<string> {
	return previewsIn(text).map(({ diagnostic, preview }) => {
		let marked = preview.added.reduceRight(
			(line, { start, end }) =>
				`${line.slice(0, start)}⟦${line.slice(start, end)}⟧${line.slice(end)}`,
			preview.text,
		)

		return `${diagnostic.helps[preview.help]} ${preview.line}: ${marked.trim()}`
	})
}

function inImplementation(...lines: Array<string>): string {
	return `implementation {\n${lines.map((line) => `\t${line}\n`).join("")}}\n`
}

let directory = fixturePath("diagnostics")
let showcases = readdirSync(directory)
	.filter((name) => name.endsWith(".es"))
	.sort()
	.map((name) => ({
		name,
		text: readFileSync(path.join(directory, name), "utf8"),
	}))

describe("the previews of the showcases", () => {
	it("should be exactly what a Quick Fix of the Diagnostic writes", () => {
		let checked = 0

		for (let { name, text } of showcases) {
			let actions = findCodeActions(text, everywhere, {
				only: ["quickfix"],
			})

			for (let { diagnostic, preview } of previewsIn(text)) {
				let results = actions
					.filter(
						(action) =>
							action.diagnosticCode === diagnostic.code &&
							action.diagnosticPosition !== null &&
							diagnostic.position !== null &&
							samePosition(
								action.diagnosticPosition,
								diagnostic.position,
							),
					)
					.map((action) => applied(text, action.edits))
				let expected = text.split("\n")

				expected[preview.line - 1] = preview.text

				// The whole document, so an edit the preview left out fails too.
				expect({ name, results }).toEqual({
					name,
					results: expect.arrayContaining([expected.join("\n")]),
				})
				checked += 1
			}
		}

		expect(checked).toBeGreaterThan(40)
	})

	// Read as pairs, each line has to be what the Help in front of it asks for.
	it("should stand under the Help they answer", () => {
		expect(
			showcases.flatMap(({ name, text }) =>
				shown(text).map((line) => `${name}: ${line}`),
			),
		).toMatchSnapshot()
	})
})

describe("the pairing of a Help with a fix", () => {
	it("should show a word, a wrap and a declaration on another line", () => {
		expect(shown(inImplementation('constant name: Strng = "Ada"'))).toEqual(
			["Did you mean 'String'? 2: constant name: ⟦String⟧ = \"Ada\""],
		)
		expect(
			shown(inImplementation("constant count = 1", "count = 2")),
		).toEqual([
			"Declare it with 'variable' instead of 'constant' if it needs to change. 2: ⟦variable⟧ count = 1",
		])
		expect(
			shown(
				inImplementation(
					"constant nested: Optional<Optional<Integer>> = #Value(#Empty)",
					"constant same = nested::is(#Empty)",
				),
			),
		).toEqual([
			"Write '#Value(…)' around the Argument to ask whether the receiver holds it. 3: constant same = nested::is(⟦#Value(⟧#Empty⟦)⟧)",
		])
	})

	it("should give each of several Helps its own fix", () => {
		expect(
			shown(
				inImplementation(
					"choice Colour { Red, Blue }",
					"choice Shade { Red, Grey }",
					"constant red = #Red",
				),
			),
		).toEqual([
			"Write 'Colour#Red' to pick 'Colour'. 4: constant red = ⟦Colour⟧#Red",
			"Write 'Shade#Red' to pick 'Shade'. 4: constant red = ⟦Shade⟧#Red",
		])
	})

	it("should show nothing where the Help spells more than the fix writes", () => {
		// The Help asks for Type Arguments, which the fix does not know.
		expect(shown(inImplementation("constant a = #Value(3)"))).toEqual([])
	})

	it("should show nothing where two fixes answer one Help", () => {
		expect(shown(inImplementation("constant a = 1.5/2"))).toEqual([])
	})

	it("should show nothing for a deletion", () => {
		expect(shown(inImplementation("constant a = 1;"))).toEqual([])
	})

	it("should show nothing for a hole or for more than one line", () => {
		expect(
			shown(
				inImplementation(
					"choice Light { Red, Green }",
					"function name(_ light: Light) -> String {",
					"\t<- match light -> String {",
					'\t\tcase #Red { <- "red" }',
					"\t}",
					"}",
				),
			),
		).toEqual([])
		expect(shown(inImplementation('terminal::print("a")'))).toEqual([])
	})

	it("should show nothing where the fix does not do what the Help says", () => {
		// The Help keeps both entries under two names, and the fix removes one.
		let analysis = analyseDocument(
			'import {\n\tfrom "./A.es" { one, one }\n}\n\nimplementation {}\n',
			undefined,
			{ tests: true },
		)
		let duplicate = analysis.diagnostics.filter(
			({ code }) => code === "duplicate-import",
		)

		expect(
			helpPreviews(
				'import {\n\tfrom "./A.es" { one, one }\n}\n\nimplementation {}\n',
				{
					program: analysis.program!,
					enrichedProgram: analysis.enrichedProgram!,
					imported: null,
				},
				duplicate,
			).size,
		).toBe(0)
	})

	it("should keep the line ending of Windows out of the line", () => {
		let [found] = previewsIn(
			'implementation {\r\n\tconstant name: Strng = "Ada"\r\n}\r\n',
		)

		expect(found?.preview.text).toBe('\tconstant name: String = "Ada"')
	})
})
