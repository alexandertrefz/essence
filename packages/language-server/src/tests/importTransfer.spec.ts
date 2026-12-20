import { afterEach, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"

import { parseWithDiagnostics } from "@essence-lang/compiler/parser"

import {
	copiedImports,
	droppedFileEdits,
	pastedImportEdits,
} from "../importTransfer"
import { createWorkspace } from "../workspace"
import { makeSessionWorkspace } from "./lspSession"

const shapes = [
	"import {",
	"\tfrom host { terminal }",
	'\tfrom "./units/Lengths.es" {',
	"\t\tLength",
	"\t\tmeters as inMeters",
	"\t}",
	'\tfrom "essence:randomness" { Randomness }',
	"}",
	"",
	"implementation {",
	"\tconstant hidden = 2",
	"\tconstant side = 3",
	"",
	"\tfunction area(_ width: Integer) -> Length {",
	"\t\t<- inMeters(width::multiply(with side))",
	"\t}",
	"",
	"\tfunction draw() -> Integer {",
	"\t\tterminal::print(hidden)",
	"\t\t<- Randomness.seeded(1)::drawInteger(between 1, and 6)",
	"\t}",
	"",
	"\tfunction doubled(_ length: Length) -> Length {",
	"\t\t<- length::twice()",
	"\t}",
	"}",
	"",
	"export {",
	"\tarea",
	"\tside as edge",
	"}",
	"",
].join("\n")

const lengths = [
	"implementation {",
	"\ttype Length = { meters: Integer }",
	"\tnamespace Length for Length {",
	"\t\ttwice() -> Length { <- { meters = @.meters::multiply(with 2) } }",
	"\t}",
	"\tfunction meters(_ meters: Integer) -> Length { <- { meters } }",
	"}",
	"",
	"export {",
	"\tLength",
	"\tmeters",
	"}",
	"",
].join("\n")

let disposals: Array<() => void> = []

afterEach(() => {
	for (let dispose of disposals) {
		dispose()
	}

	disposals = []
})

function workspaceOf(files: Record<string, string>) {
	let session = makeSessionWorkspace({
		"Shapes.es": shapes,
		"units/Lengths.es": lengths,
		...files,
	})
	let workspace = createWorkspace()

	disposals.push(session.dispose)
	workspace.setFolders([session.root])

	return { workspace, pathOf: session.pathOf }
}

// The text of a source from one line to another, both whole.
function linesOf(source: string, first: string, last: string) {
	let lines = source.split("\n")
	let start = lines.findIndex((line) => line.includes(first))
	let end = lines.findIndex((line, index) => index >= start && line === last)

	return {
		start: { line: start + 1, column: 1 },
		end: { line: end + 1, column: last.length + 1 },
	}
}

type Setup = ReturnType<typeof workspaceOf>

// What `target` holds once the text between two lines of `Shapes.es` brought
// its imports.
function pasted(
	{ workspace, pathOf }: Setup,
	target: string,
	first: string,
	last = "\t}",
): string {
	let copied = copiedImports(
		pathOf("Shapes.es"),
		[linesOf(shapes, first, last)],
		workspace,
	)

	return applied(
		workspace.sourceOf(pathOf(target))!,
		pastedImportEdits(pathOf(target), copied, workspace),
	)
}

// One edit at most, over whole lines.
function applied(
	source: string,
	edits: ReturnType<typeof pastedImportEdits>,
): string {
	expect(edits.length).toBeLessThanOrEqual(1)

	let [edit] = edits

	if (edit === undefined) {
		return source
	}

	let lines = source.split("\n")
	let result = [
		...lines.slice(0, edit.range.start.line - 1),
		...edit.newText.split("\n").slice(0, -1),
		...lines.slice(edit.range.end.line - 1),
	].join("\n")

	expect(parseWithDiagnostics(result).diagnostics).toEqual([])

	return result
}

const empty = "implementation {\n}\n"

describe("Imports of pasted code", () => {
	it("should bring what the code imports, aliases included", () => {
		let setup = workspaceOf({ "Main.es": empty })

		expect(pasted(setup, "Main.es", "function area")).toBe(
			[
				"import {",
				'\tfrom "./Shapes.es" { edge as side }',
				'\tfrom "./units/Lengths.es" {',
				"\t\tLength",
				"\t\tmeters as inMeters",
				"\t}",
				"}",
				"",
				"implementation {",
				"}",
				"",
			].join("\n"),
		)
	})

	// Each is worked out against the text the one before it left, or both would
	// open an import block of their own.
	it("should bring capabilities and library names into one block", () => {
		let setup = workspaceOf({ "Main.es": empty })

		expect(pasted(setup, "Main.es", "function draw")).toBe(
			[
				"import {",
				"\tfrom host { terminal }",
				'\tfrom "essence:randomness" { Randomness }',
				"}",
				"",
				"implementation {",
				"}",
				"",
			].join("\n"),
		)
	})

	it("should bring the Namespace a call reaches without naming it", () => {
		let setup = workspaceOf({ "Main.es": empty })
		let body = copiedImports(
			setup.pathOf("Shapes.es"),
			[linesOf(shapes, "<- length::twice()", "\t\t<- length::twice()")],
			setup.workspace,
		)

		expect(body).toEqual([
			{
				local: "Length",
				from: {
					kind: "module",
					filePath: setup.pathOf("units/Lengths.es"),
					name: "Length",
				},
			},
		])
	})

	it("should spell a path as the file it lands in reads it", () => {
		let setup = workspaceOf({ "deep/down/Main.es": empty })

		expect(
			pasted(setup, "deep/down/Main.es", "function doubled"),
		).toContain('from "../../units/Lengths.es" { Length }')
	})

	it("should join a group, and leave bound names alone", () => {
		let target = [
			"import {",
			'\tfrom "./units/Lengths.es" { Length }',
			"}",
			"",
			"implementation {",
			"\tconstant side = 1",
			"}",
			"",
		].join("\n")
		let setup = workspaceOf({ "Main.es": target })

		expect(pasted(setup, "Main.es", "function area")).toBe(
			target.replace(
				"{ Length }",
				"{\n\t\tLength\n\t\tmeters as inMeters\n\t}",
			),
		)
		expect(pasted(setup, "Main.es", "function doubled")).toBe(target)
	})

	it("should bring nothing into the same file, or to the module that declares it", () => {
		let setup = workspaceOf({})

		expect(pasted(setup, "Shapes.es", "function area")).toBe(shapes)
		expect(pasted(setup, "units/Lengths.es", "function doubled")).toBe(
			lengths,
		)
	})

	it("should leave out what the copied text declares itself", () => {
		let { workspace, pathOf } = workspaceOf({})

		expect(
			copiedImports(
				pathOf("Shapes.es"),
				[linesOf(shapes, "constant side", "\t}")],
				workspace,
			).map(({ local }) => local),
		).toEqual(["Length", "inMeters"])
	})

	it("should read nothing off a copied import block", () => {
		let { workspace, pathOf } = workspaceOf({})

		expect(
			copiedImports(
				pathOf("Shapes.es"),
				[linesOf(shapes, "import {", "}")],
				workspace,
			),
		).toEqual([])
	})
})

describe("Imports of dropped files", () => {
	it("should import every name a file publishes", () => {
		let { workspace, pathOf } = workspaceOf({ "Main.es": empty })

		expect(
			applied(
				empty,
				droppedFileEdits(
					pathOf("Main.es"),
					[pathOf("Shapes.es"), pathOf("units/Lengths.es")],
					workspace,
				),
			),
		).toBe(
			[
				"import {",
				'\tfrom "./Shapes.es" {',
				"\t\tarea",
				"\t\tedge",
				"\t}",
				'\tfrom "./units/Lengths.es" {',
				"\t\tLength",
				"\t\tmeters",
				"\t}",
				"}",
				"",
				empty,
			].join("\n"),
		)
	})

	it("should give a name two files publish to the first", () => {
		let { workspace, pathOf } = workspaceOf({
			"Main.es": empty,
			"One.es":
				"implementation {\n\tconstant fee = 1\n}\n\nexport { fee }\n",
			"Two.es":
				"implementation {\n\tconstant fee = 2\n}\n\nexport { fee }\n",
		})

		expect(
			applied(
				empty,
				droppedFileEdits(
					pathOf("Main.es"),
					[pathOf("Two.es"), pathOf("One.es")],
					workspace,
				),
			),
		).toBe(`import {\n\tfrom "./Two.es" { fee }\n}\n\n${empty}`)
	})

	it("should answer nothing for a file that publishes nothing", () => {
		let { workspace, pathOf } = workspaceOf({ "Main.es": empty })

		writeFileSync(pathOf("Main.es"), empty)

		expect(
			droppedFileEdits(
				pathOf("Shapes.es"),
				[pathOf("Main.es")],
				workspace,
			),
		).toEqual([])
	})
})
