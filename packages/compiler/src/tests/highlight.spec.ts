import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import { Source, stripAnsi } from "@essence-lang/ariadne"
import { fixturePath } from "@essence-lang/fixtures"

import { analyseSource } from "../analysis"
import { highlight, sourceStyles } from "../diagnostics/highlight"
import { renderDiagnostic, renderDiagnostics } from "../diagnostics/render"

// The source with marks around each styled run. They are `‹…›` for a Keyword or
// a Comment, `«…»` for a Type and `[[…]]` for a literal.
function marked(sourceText: string): string {
	let styleAt = highlight(sourceText)
	let marks = new Map([
		[sourceStyles.keyword, ["‹", "›"]],
		[sourceStyles.type, ["«", "»"]],
		[sourceStyles.literal, ["[[", "]]"]],
	])
	let result = ""
	let current: ReturnType<typeof styleAt> = null

	for (let offset = 0; offset <= sourceText.length; offset++) {
		let style = offset < sourceText.length ? styleAt(offset) : null

		if (style !== current) {
			result += current === null ? "" : marks.get(current)?.[1]
			result += style === null ? "" : marks.get(style)?.[0]
			current = style
		}

		result += sourceText[offset] ?? ""
	}

	return result
}

describe("highlighting the source of a report", () => {
	test("tells Keywords, Types, literals and Comments from names", () => {
		expect(marked("constant price: Integer = 3/4 // cents")).toBe(
			"‹constant› price: «Integer» = [[3]]/[[4]] ‹// cents›",
		)
		expect(marked("if ready::is(true) { <- List.empty }")).toBe(
			"‹if› ready::is([[true]]) { <- «List».empty }",
		)
	})

	test("leaves a hole in a String to the code inside it", () => {
		expect(marked('"a {count::add(1)} b"')).toBe(
			'[["a ]]{count::add([[1]])}[[ b"]]',
		)
	})

	test("takes a Keyword that names something for a name", () => {
		expect(marked("count::multiply(with 2, for 3)")).toBe(
			"count::multiply(with [[2]], for [[3]])",
		)
		expect(marked("span.from::start()")).toBe("span.from::start()")
		expect(marked("{ from = 1, type: String }")).toBe(
			"{ from = [[1]], type: «String» }",
		)
		expect(marked("print(match x { case #Type { <- 1 } })")).toBe(
			"print(‹match› x { ‹case› #Type { <- [[1]] } })",
		)
		expect(marked("{ base with a = 1 }")).toBe("{ base ‹with› a = [[1]] }")
	})

	test("styles what stands before a String that never closes", () => {
		expect(marked('constant a = 1\nconstant b = "oops\n}\n')).toBe(
			'‹constant› a = [[1]]\n‹constant› b = "oops\n}\n',
		)
	})

	test("reads text that is not Essence without failing", () => {
		for (let sourceText of [
			"",
			"\uFEFF",
			"/* never closed",
			"0xFF § ½ \u0000 ```",
			'"{"{"',
			"let x = 1 + 2;",
		]) {
			expect(() => highlight(sourceText)(0)).not.toThrow()
		}
	})
})

describe("a highlighted report", () => {
	let directory = fixturePath("diagnostics")
	let showcases = readdirSync(directory)
		.filter((name) => name.endsWith(".es"))
		.sort()

	test("holds the same text as a plain one, over every showcase", () => {
		for (let name of showcases) {
			let source = readFileSync(path.join(directory, name), "utf8")
			let { diagnostics } = analyseSource(source, undefined, {
				tests: true,
			})
			let render = (color: boolean) =>
				renderDiagnostics(diagnostics, source, name, { color })

			expect(render(false)).not.toContain("\x1b")
			expect(stripAnsi(render(true))).toBe(render(false))
		}
	})

	test("draws the labelled span in bold over its own style", () => {
		let source = 'implementation {\n\tconstant a: Integer = "one"\n}\n'
		let [diagnostic] = analyseSource(source).diagnostics
		let render = (options: { highlight?: boolean }) =>
			renderDiagnostic(diagnostic, new Source(source), "Test.es", options)

		expect(render({})).toContain(
			'\x1b[2mconstant\x1b[0m a: \x1b[3mInteger\x1b[0m = \x1b[1;31m"one"\x1b[0m',
		)
		expect(render({ highlight: false })).toContain(
			'constant a: Integer = \x1b[1;31m"one"\x1b[0m',
		)
	})
})
