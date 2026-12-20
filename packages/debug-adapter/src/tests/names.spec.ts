import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { Lexer } from "@essence-lang/compiler/lexer"

import { isCompilerBinding, isSingleWord } from "../names"

// Whether the Lexer reads all of `text` as one Identifier, Keyword or Boolean.
function lexesAsOneWord(text: string): boolean {
	let reader = new Lexer()

	reader.reset(text)

	let first = reader.next()

	if (
		first === undefined ||
		first.value !== text ||
		reader.next() !== undefined
	) {
		return false
	}

	let type: string = first.type

	return (
		type === "Identifier" ||
		type === "LiteralTrue" ||
		type === "LiteralFalse" ||
		type.startsWith("Keyword")
	)
}

describe("isSingleWord", () => {
	it("takes as one word what the Lexer reads as one word", () => {
		for (let text of [
			"greet",
			"ok?",
			"a+b",
			"new",
			"with",
			"true",
			"$type",
			"café",
			"x2",
			"initial.degrees",
			"f()",
			"x[0]",
			"a b",
			"2x",
			"12",
			"#Case",
			"name//",
			'"text"',
			"a_b",
			"_unused",
			"_",
			"",
		]) {
			expect([text, isSingleWord(text)]).toEqual([
				text,
				lexesAsOneWord(text),
			])
		}
	})
})

describe("isCompilerBinding", () => {
	it("knows the compiler's names from the author's", () => {
		expect(isCompilerBinding("$type")).toBe(true)
		expect(isCompilerBinding("$_")).toBe(true)
		expect(isCompilerBinding("$es_List_sorted")).toBe(true)
		expect(isCompilerBinding("Item__conformance")).toBe(true)
		expect(isCompilerBinding("greet")).toBe(false)
		expect(isCompilerBinding("_self")).toBe(false)
	})

	// A `require` subject's Constant is the only binding holding that value,
	// so the Variables view keeps it. The other names the Enricher mints go.
	it("keeps a require subject and leaves out the other names the Enricher mints", () => {
		expect(isCompilerBinding("$assertion_11_20")).toBe(false)

		for (let name of [
			"$pattern_6_12",
			"$parameter_4_18",
			"$row_14_4",
			"$any_3_9",
			"$candidate_3_9",
			"$source_3_9",
			"$drawn_3_9",
		]) {
			expect(isCompilerBinding(name)).toBe(true)
		}
	})
})

// The README names everything the adapter takes from the compiler, so an import
// it adds must be named there too. An import of
// another shape could hide a name, so every import is held to the braced one.
describe("the compiler imports", () => {
	it("are each named in the README", () => {
		let sourceDirectory = join(import.meta.dir, "..")
		let readme = readFileSync(join(sourceDirectory, "../README.md"), "utf8")
		let sources = readdirSync(sourceDirectory)
			.filter((name) => name.endsWith(".ts"))
			.map((name) => readFileSync(join(sourceDirectory, name), "utf8"))
		let braced = sources.flatMap((source) => [
			...source.matchAll(
				/import (?:type )?\{([^}]*)\} from "@essence-lang\/compiler(?:\/[^"]+)?"/g,
			),
		])
		let imported = braced
			.flatMap((match) => (match[1] as string).split(","))
			.map((name) => name.trim().replace(/^type /, ""))
			.filter((name) => name !== "")

		expect(
			sources.flatMap((source) => [
				...source.matchAll(
					/from "@essence-lang\/compiler(?:\/[^"]+)?"/g,
				),
			]).length,
		).toBe(braced.length)
		expect(imported.length).toBeGreaterThan(0)
		expect(
			imported.filter((name) => !readme.includes(`\`${name}\``)),
		).toEqual([])
	})
})
