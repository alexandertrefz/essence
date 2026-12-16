import { describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { analyseLinkedModules, analyseSource } from "../analysis"
import { compileToMemory } from "../embed/index"
import { enrich } from "../enricher/index"
import { loadModuleGraph } from "../modules/graph"
import { linkModuleGraph } from "../modules/link"
import { canonicalPath } from "../modules/resolve"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { withJavaScriptFunctions } from "../parser/javascriptFunctions"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { compiles } from "./followedHelps"

// `from javascript "./slug.js" { … }` calls functions a JavaScript file
// exports. See "JavaScript imports" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const SLUG = [
	'\tfrom javascript "./slug.js" {',
	'\t\tslug(_ text: String, separator: String = "-") -> String',
	"\t}",
].join("\n")

const SLUG_JS = [
	"export function slug(text, separator) {",
	'\treturn text.toLowerCase().split(" ").join(separator)',
	"}",
	"",
].join("\n")

function program(imports: string, body: string): string {
	return `import {\n${imports}\n}\n\nimplementation {\n${body}\n}\n`
}

function codesOf(diagnostics: Array<common.Diagnostic>): Array<string> {
	return diagnostics.map((diagnostic) => diagnostic.code)
}

const directory = canonicalPath(path.join(tmpdir(), "essence-javascript"))

function graphOf(files: Record<string, string>) {
	let entry = Object.keys(files)[0]!

	return loadModuleGraph(path.join(directory, entry), {
		readFile: (filePath) => files[path.relative(directory, filePath)],
	})
}

function graphDiagnosticsFor(
	files: Record<string, string>,
): Array<common.Diagnostic> {
	let graph = graphOf(files)
	let linked = linkModuleGraph(graph)
	let analyses = analyseLinkedModules([...linked.modules.values()])

	return [
		...graph.diagnostics,
		...[...linked.modules.values()].flatMap((module) => module.diagnostics),
		...[...(analyses?.values() ?? [])].flat(),
	]
}

function emitted(source: string): string {
	let parsed = parseWithDiagnostics(source)

	return rewrite(optimise(simplify(enrich(parsed.program).program)))
}

// A project on disk, removed afterwards, for the whole compile.
async function withProject<Result>(
	files: Record<string, string>,
	work: (directory: string) => Promise<Result>,
): Promise<Result> {
	let made = mkdtempSync(path.join(tmpdir(), "essence-javascript-"))

	try {
		for (let [name, source] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(made, name)), { recursive: true })
			writeFileSync(path.join(made, name), source)
		}

		return await work(realpathSync.native(made))
	} finally {
		rmSync(made, { recursive: true, force: true })
	}
}

const slugging = program(SLUG, '\tconstant slugged = slug("Hello World")')

describe("A function a JavaScript file exports", () => {
	it("parses as an entry of its group", () => {
		let { program: parsed, diagnostics } = parseWithDiagnostics(slugging)
		let group = parsed.imports?.javascript[0]

		expect(diagnostics).toEqual([])
		expect(group?.source.path).toBe("./slug.js")
		expect(group?.entries.map((entry) => entry.name.content)).toEqual([
			"slug",
		])
		expect(group?.entries[0]?.parameters.length).toBe(2)
	})

	it("refuses a Pattern for a parameter", () => {
		let source = program(
			'\tfrom javascript "./x.js" {\n\t\tfirst(_ { a }: { a: String }) -> String\n\t}',
			'\tconstant x = first({ a = "a" })',
		)

		expect(codesOf(analyseSource(source).diagnostics)).toEqual([
			"pattern-without-body",
		])
	})

	it("refuses two entries of one name, once", () => {
		let source = program(
			'\tfrom javascript "./slug.js" {\n\t\tshout(_ text: String) -> String\n\t\tshout(_ count: Integer) -> String\n\t}',
			'\tconstant x = shout("a")',
		)

		expect(codesOf(analyseSource(source).diagnostics)).toEqual([
			"duplicate-import",
		])
	})

	// Once, however often a stage asks.
	it("becomes a Function of the Module", () => {
		let parsed = parseWithDiagnostics(slugging).program
		let desugared = withJavaScriptFunctions(parsed)

		expect(withJavaScriptFunctions(desugared)).toBe(desugared)
		expect(
			desugared.implementation.nodes.filter(
				(node) => node.nodeType === "FunctionStatement",
			).length,
		).toBe(1)
	})

	it("is called with its labels and defaults", () => {
		expect(compiles(slugging)).toBe(true)
		expect(
			compiles(
				program(
					SLUG,
					'\tconstant slugged = slug("Hello World", separator "_")',
				),
			),
		).toBe(true)
	})

	it("checks a call like one to any Function", () => {
		let source = program(SLUG, "\tconstant slugged = slug(4)")

		expect(compiles(source)).toBe(false)
	})

	// Top-level names are judged where the file is compiled with its tests.
	it("warns where nothing calls it", () => {
		let unused = analyseSource(
			`${program(SLUG, "\tconstant x = 1")}\ntests {\n\ttest "x" {\n\t\texpect x::is(1)\n\t}\n}\n`,
			undefined,
			{ tests: true },
		).diagnostics
		let warning = unused.find(
			(diagnostic) => diagnostic.code === "unused-name",
		)

		expect(warning?.helps).toEqual([
			"Remove the entry from its 'from javascript' group.",
		])
	})

	it("imports the export and wraps it in the boundary", () => {
		let code = emitted(slugging)

		expect(code).toContain(
			'import { slug as $javascript_slug$export } from "./slug.js"',
		)
		expect(code).toContain(
			"$local.importJavaScript($javascript_slug$export",
		)
	})

	it("writes no boundary into a Module that imports none", () => {
		expect(
			emitted(
				program("\tfrom host { terminal }", '\tterminal::print("hi")'),
			),
		).not.toContain("importJavaScript")
	})

	describe("in a graph", () => {
		it("reads the file beside the Module", () => {
			let graph = graphOf({ "Main.es": slugging, "slug.js": SLUG_JS })
			let main = graph.modules.get(path.join(directory, "Main.es"))

			expect(graph.diagnostics).toEqual([])
			expect([...(main?.javascript?.keys() ?? [])]).toEqual([
				path.join(directory, "slug.js"),
			])
		})

		it("reports a file that is not there", () => {
			let diagnostics = graphDiagnosticsFor({ "Main.es": slugging })

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.message,
				]),
			).toContainEqual([
				"module-not-found",
				"No JavaScript file was found at './slug.js'",
			])
		})

		it("refuses a specifier that is no relative path", () => {
			let source = program(
				'\tfrom javascript "slug" {\n\t\tslug(_ text: String) -> String\n\t}',
				'\tconstant slugged = slug("a")',
			)

			expect(
				codesOf(graphDiagnosticsFor({ "Main.es": source })),
			).toContain("invalid-module-specifier")
		})
	})

	describe("compiled", () => {
		const files = { "Main.es": slugging, "slug.js": SLUG_JS }

		it("watches the file and hashes what it says", async () => {
			await withProject(files, async (project) => {
				let entry = path.join(project, "Main.es")
				let first = await compileToMemory(entry)

				expect(first.diagnostics).toEqual([])
				expect(first.files).toContain(path.join(project, "slug.js"))

				writeFileSync(
					path.join(project, "slug.js"),
					SLUG_JS.replace("toLowerCase", "toUpperCase"),
				)

				let second = await compileToMemory(entry)

				expect(second.bundleHash).not.toBe(first.bundleHash)
			})
		})

		it("names an export the file does not have", async () => {
			await withProject(
				{ "Main.es": slugging, "slug.js": "export const other = 1\n" },
				async (project) => {
					let result = await compileToMemory(
						path.join(project, "Main.es"),
					)

					expect(
						result.diagnostics.map((diagnostic) => [
							diagnostic.code,
							diagnostic.message,
						]),
					).toEqual([
						[
							"javascript-export-missing",
							`'${path.join(project, "slug.js")}' exports no 'slug'`,
						],
					])
				},
			)
		})
	})
})
