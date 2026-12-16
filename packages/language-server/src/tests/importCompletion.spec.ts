import { describe, expect, it } from "bun:test"

import { findCompletions } from "../completion"
import { moduleSectionCursor } from "../importCompletion"
import type { JavaScriptFiles } from "../javascriptFiles"
import type { WorkspaceOffer } from "../workspace"

// A whole Program written as the lines it is made of, since where the
// cursor stands in a Module section is a question about lines.
function source(...lines: Array<string>): string {
	return lines.join("\n") + "\n"
}

// The cursor just past `needle` on `line`, one-based like every Cursor.
function past(text: string, line: number, needle: string) {
	let column = (text.split("\n")[line - 1] ?? "").indexOf(needle)

	expect(column).not.toBe(-1)

	return { line, column: column + needle.length + 1 }
}

function offer(
	name: string,
	specifier: string,
	kind: WorkspaceOffer["kind"] = "type",
): WorkspaceOffer {
	return {
		name,
		kind,
		specifier,
		filePath: `/project/${specifier.slice(2)}`,
		declaredIn: `/project/${specifier.slice(2)}`,
		position: {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 1 },
		},
	}
}

// Two files beside the Module, and what each exports.
const javascript: JavaScriptFiles = {
	specifiers: () => ["./lib/dates.ts", "./slug.js"],
	exportsOf: (specifier) =>
		specifier === "./slug.js" ? ["later", "slug", "words"] : [],
}

const workspace = {
	javascript,
	offers: [
		offer("Rectangle", "./Geometry.es"),
		offer("Circle", "./Geometry.es"),
		offer("area", "./Geometry.es", "function"),
		offer("PI", "./math/Math.es", "constant"),
	],
	namespaces: [],
	specifiers: ["./Geometry.es", "./Season.es", "./math/Math.es"],
}

let completions = (text: string, cursor: { line: number; column: number }) =>
	findCompletions(text, cursor, undefined, workspace)

describe("Completion in the Module sections", () => {
	describe("where the cursor stands", () => {
		it("reads a specifier being typed after from", () => {
			let text = source(
				"import {",
				'\tfrom "./Sea',
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 2, "./Sea")),
			).toEqual({
				at: "path",
				section: "import",
				typed: "./Sea",
				replaces: {
					start: { line: 2, column: 8 },
					end: { line: 2, column: 13 },
				},
				quoted: false,
			})
		})

		it("notices a closing quote the Editor already wrote", () => {
			let text = source(
				"import {",
				'\tfrom ""',
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 2, 'from "')),
			).toMatchObject({ at: "path", typed: "", quoted: true })
		})

		it("reads the group a cursor stands in", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" {',
				"\t\tRectangle",
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), { line: 4, column: 3 }),
			).toEqual({
				at: "names",
				section: "import",
				specifier: "./Geometry.es",
			})
		})

		it("reads a group written flat", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" { Rec }',
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 2, "Rec")),
			).toMatchObject({ at: "names", specifier: "./Geometry.es" })
		})

		it("reads the block itself between two groups", () => {
			let text = source(
				"export {",
				"\tarea",
				"\tfro",
				'\tfrom "./Geometry.es" { Rectangle }',
				"}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 3, "fro")),
			).toEqual({
				at: "members",
				section: "export",
				replaces: {
					start: { line: 3, column: 2 },
					end: { line: 3, column: 5 },
				},
			})
		})

		// `from ` completed to a group must not read `from from …`.
		it("replaces a from already written, space and all", () => {
			let text = source(
				"import {",
				"\tfrom ",
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), { line: 2, column: 7 }),
			).toMatchObject({
				at: "members",
				replaces: {
					start: { line: 2, column: 2 },
					end: { line: 2, column: 7 },
				},
			})
		})

		it("answers nothing below a closed block", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" { Rectangle }',
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), { line: 4, column: 1 }),
			).toBeNull()
		})

		it("answers nothing inside the implementation", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" { Rectangle }',
				"}",
				"",
				"implementation {",
				'\tconstant note = "from "',
				"}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 6, "from ")),
			).toBeNull()
		})

		it("reads past a comment holding a brace", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" { // the shapes {',
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), { line: 3, column: 3 }),
			).toMatchObject({ at: "names", specifier: "./Geometry.es" })
		})
	})

	describe("a specifier", () => {
		it("offers every Module of the workspace as a path from this file", () => {
			let text = source(
				"import {",
				'\tfrom "',
				"}",
				"",
				"implementation {}",
			)
			let entries = completions(text, past(text, 2, 'from "'))

			expect(entries.map((entry) => entry.label)).toEqual([
				"./Geometry.es",
				"./Season.es",
				"./math/Math.es",
			])
			expect(entries.every((entry) => entry.kind === "module")).toBe(true)
		})

		// The Editor's word ends at every `.` and `/`, so the entry replaces
		// everything typed. Otherwise `./ma` completed to `./math/Math.es` reads
		// `./ma./math/Math.es`.
		it("replaces everything typed since the quote", () => {
			let text = source(
				"import {",
				'\tfrom "./ma',
				"}",
				"",
				"implementation {}",
			)
			let entry = completions(text, past(text, 2, "./ma")).find(
				(candidate) => candidate.label === "./math/Math.es",
			)

			expect(entry?.replaces).toEqual({
				start: { line: 2, column: 8 },
				end: { line: 2, column: 12 },
			})
			expect(entry?.insertText).toBe('./math/Math.es" { $0 }')
		})

		it("writes no second quote where one already follows", () => {
			let text = source(
				"import {",
				'\tfrom ""',
				"}",
				"",
				"implementation {}",
			)
			let entry = completions(text, past(text, 2, 'from "')).find(
				(candidate) => candidate.label === "./Season.es",
			)

			expect(entry?.insertText).toBe("./Season.es")
		})

		it("leaves out a Module the block already has a group for", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" { Rectangle }',
				'\tfrom "',
				"}",
				"",
				"implementation {}",
			)

			expect(
				completions(text, past(text, 3, 'from "')).map(
					(entry) => entry.label,
				),
			).toEqual(["./Season.es", "./math/Math.es"])
		})

		it("offers the same paths to a re-export", () => {
			let text = source(
				"implementation {}",
				"",
				"export {",
				'\tfrom "./',
				"}",
			)

			expect(
				completions(text, past(text, 4, "./")).map(
					(entry) => entry.label,
				),
			).toEqual(["./Geometry.es", "./Season.es", "./math/Math.es"])
		})
	})

	describe("the names of a group", () => {
		it("offers what the group's Module exports", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" {',
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)
			let entries = completions(text, { line: 3, column: 3 })

			expect(entries.map((entry) => [entry.label, entry.kind])).toEqual([
				["Rectangle", "type"],
				["Circle", "type"],
				["area", "function"],
			])
			// A Function is named here, not called.
			expect(entries[2]?.insertText).toBe("area")
		})

		it("leaves out a name the block already binds", () => {
			let text = source(
				"import {",
				'\tfrom "./Geometry.es" {',
				"\t\tRectangle",
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)

			expect(
				completions(text, { line: 4, column: 3 }).map(
					(entry) => entry.label,
				),
			).toEqual(["Circle", "area"])
		})

		it("reads the specifier however it was spelled", () => {
			let text = source(
				"import {",
				'\tfrom "././Geometry.es" { ',
				"}",
				"",
				"implementation {}",
			)

			expect(
				completions(text, past(text, 2, "{ ")).map(
					(entry) => entry.label,
				),
			).toEqual(["Rectangle", "Circle", "area"])
		})

		it("offers nothing for a Module the workspace does not know", () => {
			let text = source(
				"import {",
				'\tfrom "./Gone.es" { ',
				"}",
				"",
				"implementation {}",
			)

			expect(completions(text, past(text, 2, "{ "))).toEqual([])
		})
	})

	describe("the host group", () => {
		it("offers each capability the Module does not name yet, with its Type", () => {
			let text = source(
				"import {",
				"\tfrom host {",
				"\t\tterminal",
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)

			expect(
				completions(text, { line: 4, column: 3 }).map((entry) => [
					entry.label,
					entry.detail,
				]),
			).toEqual([
				["clock", "Clock"],
				["files", "Files"],
				["http", "Http"],
				["random", "Randomness"],
				["timer", "Timer"],
			])
		})

		it("offers the Module's Types after a capability it defines", () => {
			let text = source(
				"import {",
				'\tfrom "./Store.es" { KeyValueStore, open }',
				"\tfrom host { storage: K }",
				"}",
				"",
				"implementation {",
				"\ttype Cache = distinct { read: () -> String }",
				"}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 3, ": K")),
			).toEqual({ at: "hostType" })
			expect(
				completions(text, past(text, 3, ": K")).map(
					(entry) => entry.label,
				),
			).toEqual(["Cache", "KeyValueStore"])
		})

		it("reads a group written flat", () => {
			let text = source(
				"import {",
				"\tfrom host { ti }",
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 2, "ti")),
			).toEqual({ at: "host" })
		})

		it("offers a capability in code, naming it in the block on accepting", () => {
			let text = source(
				"import {",
				"\tfrom host { terminal }",
				"}",
				"",
				"implementation {",
				"\tti",
				"}",
			)
			let timer = completions(text, { line: 6, column: 4 }).find(
				(entry) => entry.label === "timer",
			)

			expect(timer?.detail).toBe("Timer — from host")
			expect(timer?.additionalEdits).toEqual([
				{
					range: {
						start: { line: 2, column: 2 },
						end: { line: 2, column: 24 },
					},
					newText: "from host {\n\t\tterminal\n\t\ttimer\n\t}",
				},
			])
		})

		it("is offered once, where the block has none", () => {
			let text = source(
				"import {",
				"\tfrom host { terminal }",
				"\t",
				"}",
				"",
				"implementation {}",
			)

			expect(
				completions(text, { line: 3, column: 2 }).map(
					(entry) => entry.label,
				),
			).not.toContain("from host")
		})
	})

	describe("a JavaScript group", () => {
		let group = (...entries: Array<string>) =>
			source(
				"import {",
				'\tfrom javascript "./slug.js" {',
				...entries.map((entry) => `\t\t${entry}`),
				"\t}",
				"}",
				"",
				"implementation {}",
			)
		let labelsAt = (text: string, line: number, needle: string) =>
			completions(text, past(text, line, needle)).map(
				(entry) => entry.label,
			)

		it("reads a JavaScript specifier being typed", () => {
			let text = source(
				"import {",
				'\tfrom javascript "./sl',
				"}",
				"",
				"implementation {}",
			)

			expect(
				moduleSectionCursor(text.split("\n"), past(text, 2, "./sl")),
			).toEqual({
				at: "javascriptPath",
				replaces: {
					start: { line: 2, column: 19 },
					end: { line: 2, column: 23 },
				},
				quoted: false,
			})
		})

		it("offers every JavaScript file without a group, opening one", () => {
			let text = source(
				"import {",
				'\tfrom javascript "./slug.js" { slug(_ text: String) -> String }',
				'\tfrom javascript "',
				"}",
				"",
				"implementation {}",
			)
			let entries = completions(text, past(text, 3, '"'))

			expect(entries.map((entry) => entry.label)).toEqual([
				"./lib/dates.ts",
			])
			expect(entries[0]?.insertText).toBe('./lib/dates.ts" {\n\t$0\n}')
		})

		it("offers the paths of JavaScript files only after from javascript", () => {
			let text = source(
				"import {",
				'\tfrom "',
				"}",
				"",
				"implementation {}",
			)

			expect(labelsAt(text, 2, '"')).not.toContain("./slug.js")
		})

		it("offers the file's exports where an entry starts, as an entry", () => {
			let text = group("")
			let entries = completions(text, { line: 3, column: 3 })

			expect(entries.map((entry) => entry.label)).toEqual([
				"later",
				"slug",
				"words",
			])
			expect(entries[1]).toMatchObject({
				kind: "function",
				detail: "from ./slug.js",
				insertText: "slug($1) -> $0",
			})
		})

		it("leaves out an export the Module declares already", () => {
			let text = group("slug(_ text: String) -> String", "")

			expect(
				completions(text, { line: 4, column: 3 }).map(
					(entry) => entry.label,
				),
			).toEqual(["later", "words"])
		})

		it("offers the exports past a documentation comment", () => {
			let text = group("/// Splits (a text", "")

			expect(
				completions(text, { line: 4, column: 3 }).map(
					(entry) => entry.label,
				),
			).toEqual(["later", "slug", "words"])
		})

		it("offers nothing at a parameter's label or after the parameters", () => {
			let text = group(
				"slug(_ text: String, )",
				"words(_ text: { a: String }, )",
				"later(_ count: Integer) ",
			)

			expect(labelsAt(text, 3, "String, ")).toEqual([])
			expect(labelsAt(text, 4, "}, ")).toEqual([])
			expect(labelsAt(text, 5, ") ")).toEqual([])
		})

		it("offers nothing on the next line of an entry written across lines", () => {
			let text = group("slug(", "\t_ text: String,", "\t", ") -> String")

			expect(completions(text, { line: 5, column: 4 })).toEqual([])
		})

		it("leaves a Type and a default to the completion of code", () => {
			let text = group(
				"slug(_ text: S) -> S",
				"words(_ text: List<S>) -> String",
				"later(_ count: Integer = c) -> String",
			)

			expect(labelsAt(text, 3, "text: S")).toContain("String")
			expect(labelsAt(text, 3, "-> S")).toContain("String")
			expect(labelsAt(text, 4, "List<S")).toContain("String")
			expect(labelsAt(text, 5, "= c")).toContain("clock")
		})

		it("takes no parenthesis in a default's String for a bracket", () => {
			let text = group('slug(_ text: String = "(,") -> String', "")

			expect(
				completions(text, { line: 4, column: 3 }).map(
					(entry) => entry.label,
				),
			).toEqual(["later", "words"])
		})

		it("offers no export of a file it can not read", () => {
			let text = source(
				"import {",
				'\tfrom javascript "./missing.js" {',
				"\t\t",
				"\t}",
				"}",
				"",
				"implementation {}",
			)

			expect(completions(text, { line: 3, column: 3 })).toEqual([])
		})
	})

	describe("the block itself", () => {
		it("offers a group for every Module not yet written", () => {
			let text = source(
				"import {",
				'\tfrom "./Season.es" { fixtures }',
				"\t",
				"}",
				"",
				"implementation {}",
			)
			let entries = completions(text, { line: 3, column: 2 })

			// The bare `from` last is the snippet. It writes a group for a Module
			// the workspace cannot offer, such as a file that is not there yet.
			expect(entries.map((entry) => entry.label)).toEqual([
				"from host",
				'from "./Geometry.es"',
				'from "./math/Math.es"',
				"from",
				"from-javascript",
			])
			expect(entries[1]?.insertText).toBe('from "./Geometry.es" { $0 }')
			expect(entries[1]?.replaces).toEqual({
				start: { line: 3, column: 2 },
				end: { line: 3, column: 2 },
			})
		})

		it("offers an export block the Module's own unexported names first", () => {
			let text = source(
				"implementation {",
				"\tconstant width = 1",
				"\tfunction area() -> Integer { <- 1 }",
				"\tnamespace Shapes for Integer {}",
				"\tconstant { a, b } = { a = 1, b = 2 }",
				"}",
				"",
				"export {",
				"\twidth",
				"\t",
				"}",
			)

			expect(
				completions(text, { line: 10, column: 2 }).map((entry) => [
					entry.label,
					entry.kind,
				]),
			).toEqual([
				["area", "function"],
				["Shapes", "namespace"],
				['from "./Geometry.es"', "module"],
				['from "./Season.es"', "module"],
				['from "./math/Math.es"', "module"],
				["export-from", "snippet"],
			])
		})

		it("offers no name in Scope", () => {
			let text = source(
				"import {",
				"\t",
				"}",
				"",
				"implementation {",
				"\tconstant width = 1",
				"}",
			)

			expect(
				completions(text, { line: 2, column: 2 }).map(
					(entry) => entry.label,
				),
			).not.toContain("width")
		})
	})
})
