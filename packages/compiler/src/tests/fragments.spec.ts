import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { FragmentCompiler, isBoolean, typeOf } from "../fragments/index"
import { slotAt } from "../fragments/place"
import { parseWithDiagnostics } from "../parser/index"

const main = `implementation {
	type Size = { width: Integer }

	function wide(_ size: Size, _ limit: Optional<Integer>) -> Boolean {
		constant width = size.width

		if width::isGreaterThan(3) {
			constant inner = "in"
			<- inner::is("in")
		}

		<- false
	}

	constant after = wide({ width = 4 }, 1)
	Terminal.inspect(after)
}
`

describe("the place of a fragment", () => {
	let textAt = (line: number, column: number) => {
		let slot = slotAt(main, parseWithDiagnostics(main).program, {
			line,
			column,
		})

		return slot === null
			? null
			: main.slice(slot.offset, main.indexOf("\n", slot.offset))
	}

	it("is in front of the innermost Statement around it", () => {
		expect(textAt(8, 25)).toBe('constant inner = "in"')
		expect(textAt(7, 8)).toBe("if width::isGreaterThan(3) {")
		expect(textAt(5, 3)).toBe("constant width = size.width")
	})

	// A Function's end is mapped behind its last Statement.
	it("is in front of the last Statement where none is around it", () => {
		expect(textAt(13, 2)).toBe("<- false")
	})

	it("is nowhere in front of the first Statement", () => {
		expect(textAt(1, 1)).toBeNull()
	})
})

describe("a fragment", () => {
	let directory = ""
	let compiler: FragmentCompiler

	beforeAll(() => {
		directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-fragments-")),
		)
		writeFileSync(path.join(directory, "Main.es"), main)
		compiler = new FragmentCompiler(path.join(directory, "Main.es"))
	})

	afterAll(() => rmSync(directory, { recursive: true }))

	let compiled = (text: string, line: number) =>
		compiler.compile(text, {
			filePath: path.join(directory, "Main.es"),
			line,
			// Where the line's Statement starts, as a bundle is mapped.
			column: main.split("\n")[line - 1]!.search(/\S/) + 1,
		})
	let typed = (text: string, line: number) => {
		let fragment = compiled(text, line)

		return "problem" in fragment ? fragment.problem : typeOf(fragment)
	}

	it("sees the names of its place and no later ones", () => {
		expect(typed("width::add(1)", 12)).toBe("Integer")
		expect(typed("inner", 9)).toBe("String")
		expect(typed("inner", 12)).toContain("'inner' is not declared")
		// The Statement it stands in front of has not run.
		expect(typed("width", 5)).toContain("'width' is not declared")
	})

	it("emits the expression with the Program's names free", () => {
		let fragment = compiled("width::isBetween(1, and 3)", 12)

		if ("problem" in fragment) {
			throw new Error(fragment.problem)
		}

		expect(isBoolean(fragment)).toBe(true)
		expect(fragment.module).toBe("./Main.es")
		expect(fragment.statements).toContain("(width, ")
		// The library it needs comes along, off the runtime it is handed.
		expect(fragment.setup).toContain("$es_Orderable__isBetween")
		expect(fragment.setup).not.toContain("import ")
	})

	it("takes one expression and nothing around it", () => {
		for (let text of [
			"1\nconstant other = 2",
			"1 } constant other = { 2",
			"",
			"(",
		]) {
			expect(compiled(text, 12)).toHaveProperty("problem")
		}

		expect(typed("width // and a Comment", 12)).toBe("Integer")
		expect(typed("// first\nwidth", 12)).toBe("Integer")
	})

	it("does not wait for a Future", () => {
		let filePath = path.join(directory, "Waits.es")

		writeFileSync(
			filePath,
			[
				"import {",
				"\tfrom host { timer }",
				"}",
				"",
				"implementation {",
				"\tconstant work = timer::sleep(milliseconds 1)",
				"\tcomplete work",
				"}",
			].join("\n"),
		)

		expect(
			new FragmentCompiler(filePath).compile("complete work", {
				filePath,
				line: 7,
				column: 2,
			}),
		).toEqual({
			problem:
				"A Future can not be completed while the program is paused.",
		})
	})
})
