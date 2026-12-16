import { describe, expect, it } from "bun:test"
import { tmpdir } from "node:os"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { analyseLinkedModules } from "../analysis"
import { missingCapabilities } from "../embed/capabilities"
import { enrich } from "../enricher/index"
import { loadModuleGraph } from "../modules/graph"
import { linkModuleGraph } from "../modules/link"
import { canonicalPath } from "../modules/resolve"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { analysedDiagnosticsFor, compiles } from "./followedHelps"

// `from host { storage: KeyValueStore }` binds a capability the JavaScript
// host defines. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const STORE = [
	"\ttype KeyValueStore = distinct {",
	"\t\tread: (_ key: String) -> Optional<String>,",
	"\t\twrite: (_ key: String, _ value: String) -> {},",
	"\t}",
].join("\n")

function program(imports: string, body: string): string {
	return `import {\n${imports}\n}\n\nimplementation {\n${body}\n}\n`
}

function reportsOf(
	diagnostics: Array<common.Diagnostic>,
): Array<[string, string]> {
	return diagnostics.map((diagnostic) => [
		diagnostic.code,
		diagnostic.message,
	])
}

const directory = canonicalPath(path.join(tmpdir(), "essence-defined"))

function graphOf(files: Record<string, string>) {
	let entry = Object.keys(files)[0]!

	return loadModuleGraph(path.join(directory, entry), {
		readFile: (filePath) => files[path.relative(directory, filePath)],
	})
}

function graphDiagnosticsFor(
	files: Record<string, string>,
): Array<common.Diagnostic> {
	let linked = linkModuleGraph(graphOf(files))
	let analyses = analyseLinkedModules([...linked.modules.values()])

	return [
		...[...linked.modules.values()].flatMap((module) => module.diagnostics),
		...[...(analyses?.values() ?? [])].flat(),
	].filter(
		(diagnostic, index, all) =>
			all.findIndex(
				(other) =>
					other.code === diagnostic.code &&
					other.message === diagnostic.message,
			) === index,
	)
}

function emitted(source: string): string {
	let parsed = parseWithDiagnostics(source)

	return rewrite(optimise(simplify(enrich(parsed.program).program)))
}

const remembering = program(
	"\tfrom host {\n\t\tstorage: KeyValueStore\n\t}",
	[
		STORE,
		"",
		"\tfunction remember(_ name: String) -> String {",
		'\t\tstorage.write("last", name)',
		"",
		"\t\t<- name",
		"\t}",
	].join("\n"),
)

describe("A capability the JavaScript host defines", () => {
	it("parses its written Type", () => {
		let { program: parsed, diagnostics } = parseWithDiagnostics(remembering)
		let entry = parsed.imports?.host[0]?.entries[0]

		expect(diagnostics).toEqual([])
		expect(entry?.name.content).toBe("storage")
		expect(entry?.type?.nodeType).toBe("IdentifierTypeDeclaration")
	})

	it("binds the name for the whole Module, against a Type declared below", () => {
		expect(compiles(remembering)).toBe(true)
	})

	it("binds a Record Type the Module imports", () => {
		let store = `implementation {\n${STORE}\n}\n\nexport {\n\tKeyValueStore\n}\n`
		let main = program(
			'\tfrom host { storage: KeyValueStore }\n\tfrom "./Store.es" { KeyValueStore }',
			'\tstorage.write("last", "Ada")',
		)

		expect(
			reportsOf(
				graphDiagnosticsFor({ "Main.es": main, "Store.es": store }),
			),
		).toEqual([])
	})

	it("reads the host's object where it is used", () => {
		let code = emitted(remembering)

		expect(code).toContain('$host.definedCapability("storage")')
		expect(code).toContain('$local.defineCapability("storage"')
	})

	it("writes no boundary into a Module that defines nothing", () => {
		let code = emitted(
			program("\tfrom host { terminal }", '\tterminal::print("hi")'),
		)

		expect(code).not.toContain("$local")
	})

	it("refuses a Type written for the host's own", () => {
		let [reported] = analysedDiagnosticsFor(
			program(
				'\tfrom host { clock: Clock }\n\tfrom "essence:time" { Clock }',
				"\tTerminal.inspect(1)",
			),
		)

		expect(reported?.code).toBe("capability-type-written")
		expect(reported?.message).toBe(
			"The host's own 'clock' takes no written Type",
		)
	})

	it("refuses a Type that is no Record", () => {
		let reported = analysedDiagnosticsFor(
			program(
				"\tfrom host { apiKey: String }",
				"\tTerminal.inspect(apiKey)",
			),
		)

		expect(reportsOf(reported)[0]).toEqual([
			"capability-not-record",
			"The capability 'apiKey' must be a Record",
		])
	})

	it("refuses a name the Module declares too", () => {
		let reported = analysedDiagnosticsFor(
			program(
				"\tfrom host { storage: KeyValueStore }",
				`${STORE}\n\n\tconstant storage = 1\n\n\tTerminal.inspect(storage)`,
			),
		)

		expect(reported.map((diagnostic) => diagnostic.code)).toEqual([
			"duplicate-variable",
		])
	})

	it("helps a name the host does not offer to a written Type", () => {
		let [reported] = analysedDiagnosticsFor(
			program("\tfrom host { storage }", "\tTerminal.inspect(1)"),
		)

		expect(reported?.code).toBe("unknown-capability")
		expect(reported?.helps).toEqual([
			"A capability the JavaScript host defines writes its Type, as in 'storage: KeyValueStore'.",
		])
	})

	it("refuses two Modules that define one name with two Types", () => {
		let other = program(
			"\tfrom host { storage: Store }",
			"\ttype Store = distinct { read: () -> String }",
		)
		let main = program(
			'\tfrom host { storage: KeyValueStore }\n\tfrom "./Other.es" {}',
			STORE,
		)

		expect(
			reportsOf(
				graphDiagnosticsFor({ "Main.es": main, "Other.es": other }),
			).filter(([code]) => code === "capability-type-mismatch"),
		).toEqual([
			[
				"capability-type-mismatch",
				"'storage' is defined with another Type in Other.es",
			],
		])
	})

	describe("a test's 'with'", () => {
		let tested = `${remembering}\ntests {\n\ttest "remembers" with {\n\t\tstorage = KeyValueStore({ read = (key) { <- #Empty }, write = (key, value) { <- {} } })\n\t} {\n\t\texpect remember("Ada")::is("Ada")\n\t}\n}\n`

		it("hands one in", () => {
			expect(compiles(tested, { tests: true })).toBe(true)
		})

		it("refuses a value of another Type", () => {
			let wrong = tested.replace(
				/storage = KeyValueStore\(.*\)\n/,
				"storage = 5\n",
			)

			expect(
				reportsOf(analysedDiagnosticsFor(wrong, { tests: true })),
			).toEqual([
				[
					"assignment-type-mismatch",
					"This value does not fit 'storage'",
				],
			])
		})
	})

	describe("on the standard host", () => {
		it("is missing, since that host defines nothing", () => {
			let missing = missingCapabilities(
				graphOf({ "Main.es": remembering }).modules.values(),
				"standard",
			)
			let [reported] = [...missing.values()].flat()

			expect(reported?.code).toBe("missing-capability")
			expect(reported?.helps).toEqual([
				"A JavaScript host hands it in, as 'loadModule(entry, { host: { storage } })' does.",
			])
		})

		it("leaves the host's own alone", () => {
			let missing = missingCapabilities(
				graphOf({
					"Main.es": program(
						"\tfrom host { terminal }",
						'\tterminal::print("hi")',
					),
				}).modules.values(),
				"standard",
			)

			expect(missing.size).toBe(0)
		})
	})
})
