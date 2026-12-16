import { describe, expect, it } from "bun:test"
import { tmpdir } from "node:os"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { analyseLinkedModules } from "../analysis"
import { enrich } from "../enricher/index"
import { loadModuleGraph } from "../modules/graph"
import { linkModuleGraph } from "../modules/link"
import { canonicalPath } from "../modules/resolve"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { analysedDiagnosticsFor, compiles } from "./followedHelps"

// `from host { terminal }` binds a capability the host hands in. See
// "Capabilities" in packages/compiler/src/enricher/DEVELOPMENT.md.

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

// A Module graph read from memory, as the linker reads a project.
function graphDiagnosticsFor(
	files: Record<string, string>,
): Array<common.Diagnostic> {
	let directory = canonicalPath(path.join(tmpdir(), "essence-capabilities"))
	let entry = Object.keys(files)[0]!
	let graph = loadModuleGraph(path.join(directory, entry), {
		readFile: (filePath) => files[path.relative(directory, filePath)],
	})
	let linked = linkModuleGraph(graph)
	let analyses = analyseLinkedModules([...linked.modules.values()])

	return [...linked.diagnostics, ...[...(analyses?.values() ?? [])].flat()]
}

function emitted(source: string): string {
	let parsed = parseWithDiagnostics(source)

	return rewrite(optimise(simplify(enrich(parsed.program).program)))
}

describe("A capability the host hands in", () => {
	it("parses a host group beside the Module groups, in written order", () => {
		let { program: parsed, diagnostics } = parseWithDiagnostics(
			program(
				'\tfrom "essence:async" { Async }\n\tfrom host { terminal }',
				"\tTerminal.inspect(Async)",
			),
		)

		expect(diagnostics).toEqual([])
		expect(parsed.imports?.groups).toHaveLength(1)
		expect(
			parsed.imports?.host.flatMap((group) =>
				group.entries.map((entry) => entry.name.content),
			),
		).toEqual(["terminal"])
	})

	it("leaves 'host' an ordinary name outside the import block", () => {
		expect(
			compiles(
				program(
					"\tfrom host { terminal }",
					"\tconstant host = 1\n\n\tterminal::print(host)",
				),
			),
		).toBe(true)
	})

	it("binds the terminal for the whole Module, a Parameter included", () => {
		expect(
			compiles(
				program(
					"\tfrom host { terminal }",
					[
						"\tfunction greet(_ name: String, on screen: Terminal) -> {} {",
						'\t\tscreen::print("Hello, {name}!")',
						"\t}",
						"",
						'\tgreet("Ada", on terminal)',
						"\tterminal::write(terminal::readAll())",
					].join("\n"),
				),
			),
		).toBe(true)
	})

	// A Module that reads no capability may still import the runtime's `Host`,
	// which the bundler drops.
	it("reads the host's terminal where it is used, and nowhere else", () => {
		let printing = emitted(
			program("\tfrom host { terminal }", '\tterminal::print("hi")'),
		)
		let pure = emitted('implementation {\n\tTerminal.inspect("hi")\n}\n')

		expect(printing).toContain("$host.terminal")
		expect(pure).not.toContain("$host.terminal")
	})

	describe("a name the host does not offer", () => {
		let misspelled = program(
			"\tfrom host { terminl }",
			"\tTerminal.inspect(1)",
		)

		it("is reported where it is written, with the name it is near", () => {
			let [reported] = analysedDiagnosticsFor(misspelled)

			expect(reported?.code).toBe("unknown-capability")
			expect(reported?.message).toBe("The host offers no 'terminl'")
			expect(reported?.position?.start).toEqual({ line: 2, column: 14 })
			expect(reported?.helps).toEqual(["Did you mean 'terminal'?"])
			expect(reported?.notes).toEqual([
				"The host offers 'clock', 'files', 'http', 'random', 'terminal', 'timer'.",
			])
		})

		// The linker binds a Module's names on its own path, which once
		// dropped this report.
		it("is reported by the linker too", () => {
			expect(
				reportsOf(graphDiagnosticsFor({ "Main.es": misspelled })),
			).toEqual([["unknown-capability", "The host offers no 'terminl'"]])
		})
	})

	it("refuses a host name bound a second time", () => {
		let codesOf = (imports: string, body: string) =>
			analysedDiagnosticsFor(program(imports, body)).map(
				(diagnostic) => diagnostic.code,
			)

		expect(
			codesOf(
				"\tfrom host { terminal }\n\tfrom host { terminal }",
				'\tterminal::print("hi")',
			),
		).toEqual(["duplicate-import"])
		expect(
			codesOf(
				"\tfrom host { terminal }",
				"\tconstant terminal = 1\n\n\tTerminal.inspect(terminal)",
			),
		).toEqual(["duplicate-variable"])
	})

	describe("a capability the Module never named", () => {
		let unnamed = 'implementation {\n\tterminal::print("hi")\n}\n'

		it("asks for the import that names it", () => {
			let [reported] = analysedDiagnosticsFor(unnamed)

			expect(reported?.code).toBe("unknown-name")
			expect(reported?.helps).toEqual([
				"Name it in the import block: 'from host { terminal }'.",
			])
		})

		it("is reported by the linker the same way", () => {
			expect(
				reportsOf(graphDiagnosticsFor({ "Main.es": unnamed })),
			).toEqual([["unknown-name", "'terminal' is not declared"]])
		})

		// The name is the Module's own once it declares it.
		it("leaves a Module's own 'terminal' alone", () => {
			expect(
				compiles(
					"implementation {\n\tconstant terminal = 1\n\n\tTerminal.inspect(terminal)\n}\n",
				),
			).toBe(true)
		})
	})

	describe("the host's randomness", () => {
		it("calls Randomness's Methods with no import of the Type", () => {
			expect(
				compiles(
					program(
						"\tfrom host { random }",
						"\tconstant roll = random::drawInteger(between 1, and 6)",
					),
				),
			).toBe(true)
		})

		// Both keys reach one Namespace, so the call is not ambiguous.
		it("calls them once when the Module imports the Type too", () => {
			let source = program(
				'\tfrom "essence:randomness" { Randomness }\n\tfrom host { random }',
				'\tconstant roll = random::drawInteger(between 1, and 6)\n\tconstant fixed = Randomness.seeded("x")::drawInteger(between 1, and 6)',
			)

			expect(compiles(source)).toBe(true)
			expect(compiles({ "Main.es": source })).toBe(true)
		})

		it("reads the host's source where it is used", () => {
			expect(
				emitted(
					program(
						"\tfrom host { random }",
						"\tconstant roll = random::drawInteger(between 1, and 6)",
					),
				),
			).toContain("$host.random")
		})

		// A seeded source is a value like any other, so it may be stored.
		it("may be stored, as a seeded source may", () => {
			expect(
				compiles(
					program(
						"\tfrom host { random }",
						"\tconstant sources = [random]",
					),
				),
			).toBe(true)
		})
	})

	describe("the host's timer", () => {
		it("waits through 'timer::sleep', and is stored nowhere", () => {
			expect(
				compiles(
					program(
						"\tfrom host { timer }",
						"\tfunction later() -> Future<Integer> {\n\t\tcomplete timer::sleep(milliseconds 1)\n\n\t\t<- 1\n\t}\n\n\tconstant answer = complete later()",
					),
				),
			).toBe(true)
			expect(
				analysedDiagnosticsFor(
					program(
						"\tfrom host { timer }",
						"\tconstant timers = [timer]",
					),
				).map((each) => each.code),
			).toEqual(["stored-capability"])
		})

		// The Namespace is kept under a hidden key, which no report shows.
		it("is named 'Timer' where a call to it is refused", () => {
			let diagnostic = analysedDiagnosticsFor(
				program(
					"\tfrom host { timer }",
					"\tconstant waited = timer::sleep(1)",
				),
			)[0]!

			expect(diagnostic.notes).toEqual([
				"'Timer::sleep' takes 1 Argument: Parameter 'milliseconds' is Integer.",
			])
		})
	})

	describe("the host's http", () => {
		it("sends through 'http::get', and is stored nowhere", () => {
			expect(
				compiles(
					program(
						"\tfrom host { http }",
						'\tfunction ask() -> Future<Boolean> {\n\t\tconstant answered = complete http::get("https://example.test/")\n\n\t\t<- answered::hasValue()\n\t}',
					),
				),
			).toBe(true)
			expect(
				analysedDiagnosticsFor(
					program(
						"\tfrom host { http }",
						"\tconstant clients = [http]",
					),
				).map((each) => each.code),
			).toEqual(["stored-capability"])
		})

		// The one way to build an Http outside `Http.es`, and what a test
		// hands in to reach no host.
		it("builds one that answers from a Function", () => {
			expect(
				compiles(
					program(
						'\tfrom "essence:http" { Http }',
						"\tconstant fake = Http.answering((request) {\n\t\t<- #Value({ status = 200, headers = [=], body = request.url })\n\t})",
					),
				),
			).toBe(true)
		})
	})

	describe("the host's files", () => {
		it("reads through 'files::readText', and is stored nowhere", () => {
			expect(
				compiles(
					program(
						"\tfrom host { files }",
						'\tfunction read() -> Future<String> {\n\t\tconstant text = complete files::readText(at "a.txt")\n\n\t\t<- text::value(defaultingTo "")\n\t}',
					),
				),
			).toBe(true)
			expect(
				analysedDiagnosticsFor(
					program(
						"\tfrom host { files }",
						"\tconstant stores = [files]",
					),
				).map((each) => each.code),
			).toEqual(["stored-capability"])
		})

		// So a bundle links the host's file system only where a Program names
		// `files`, as it links `Http.standardHttp`.
		it("falls back to the host's own where no double is installed", () => {
			expect(
				emitted(
					program(
						"\tfrom host { files }",
						'\tconstant found = files::exists(at "a.txt")',
					),
				),
			).toContain("$host.files ?? Files.standardFiles")
		})
	})

	describe("a test's 'with'", () => {
		function hostedTest(written: string): string {
			return [
				"import {",
				'\tfrom "essence:async" { Async }',
				'\tfrom "essence:http" { Http }',
				"}",
				"",
				"tests {",
				"\tconstant teapot = Http.answering((request) {",
				"\t\t<- #Value({ status = 418, headers = [=], body = request.url })",
				"\t})",
				"",
				`\ttest "hands one in" with { ${written} } {`,
				"\t\texpect true",
				"\t}",
				"}",
				"",
			].join("\n")
		}

		it("takes a capability the Module never named", () => {
			expect(compiles(hostedTest("http = teapot"), { tests: true })).toBe(
				true,
			)
		})

		it("refuses a name the host does not offer, a second binding and a wrong value", () => {
			expect(
				reportsOf(
					analysedDiagnosticsFor(hostedTest("htp = teapot"), {
						tests: true,
					}),
				),
			).toEqual([["unknown-capability", "The host offers no 'htp'"]])
			expect(
				reportsOf(
					analysedDiagnosticsFor(
						hostedTest("http = teapot, http = teapot"),
						{ tests: true },
					),
				),
			).toEqual([
				["duplicate-member", "Member 'http' is already defined"],
			])
			expect(
				reportsOf(
					analysedDiagnosticsFor(hostedTest("http = 5"), {
						tests: true,
					}),
				),
			).toEqual([
				["assignment-type-mismatch", "This value does not fit 'http'"],
			])
		})

		it("waits for nothing, since the host has it before the body runs", () => {
			let [report] = analysedDiagnosticsFor(
				hostedTest("http = complete Async.deferred(() { <- teapot })"),
				{ tests: true },
			)

			expect(report?.code).toBe("complete-outside-future")
			expect(report?.helps).toEqual([
				"Complete the work above this test, into a Constant the 'with' reads.",
			])
		})
	})

	// The Program's Types live on the top level Scope, so the lookup walks up
	// from the test's own.
	it("takes a terminal in a test's 'with'", () => {
		expect(
			compiles(
				`import {
	from host { terminal }
}

tests {
	test "hands the terminal on" with { terminal = terminal } {
		expect true
	}
}
`,
				{ tests: true },
			),
		).toBe(true)
	})

	describe("a test's 'printed'", () => {
		function printing(tests: string): Array<[string, string]> {
			return reportsOf(
				analysedDiagnosticsFor(
					`import {\n\tfrom host { terminal }\n}\n\ntests {\n${tests}\n}\n`,
					{ tests: true },
				),
			)
		}

		it("is refused in a benchmark, which records nothing", () => {
			expect(
				printing(`benchmark "times" {
	constant seen = printed
}`),
			).toEqual([["misplaced-printed", "A benchmark has no 'printed'"]])
		})

		it("is refused where the test or its suite hands in a terminal", () => {
			let refusal: [string, string] = [
				"misplaced-printed",
				"This test hands in its own terminal, so 'printed' reads nothing",
			]

			expect(
				printing(`test "hands one in" with { terminal = terminal } {
	expect printed::is("")
}`),
			).toEqual([refusal])
			expect(
				printing(`suite "handing" with { terminal = terminal } {
	test "inside" {
		expect printed::is("")
	}
}`),
			).toEqual([refusal])
		})

		it("is unknown outside a test's body", () => {
			let [report] = analysedDiagnosticsFor(
				"implementation {\n\tconstant outside = printed\n}\n",
			)

			expect(report?.code).toBe("unknown-name")
			expect(report?.notes).toEqual([
				"'printed' is what a test has printed so far, and only a test's body reads it.",
			])
		})

		it("gives way to a name the Module declares", () => {
			expect(
				compiles(
					`implementation {
	constant printed = "the Module's own"
}

tests {
	test "reads the Module's" {
		expect printed::is("the Module's own")
	}
}
`,
					{ tests: true },
				),
			).toBe(true)
		})

		it("can not be declared again in the body", () => {
			expect(
				printing(`test "declares" {
	constant printed = "mine"
	expect printed::is("mine")
}`),
			).toEqual([
				[
					"duplicate-variable",
					"Variable 'printed' is already declared",
				],
			])
		})
	})

	// D3: a capability is a Parameter or a top-level Constant, never a part
	// of a value.
	describe("a capability stored in a value", () => {
		function storedAt(body: string, declarations = ""): Array<string> {
			let source = `import {\n\tfrom host { terminal }\n}\n\nimplementation {\n${declarations}${body}\n}\n`

			return analysedDiagnosticsFor(source)
				.filter((each) => each.code === "stored-capability")
				.map((each) => {
					let start = each.position!.start
					let line = source.split("\n")[start.line - 1] ?? ""

					return line.slice(start.column - 1).split(/[ ,\]})>]/)[0]!
				})
		}

		it("is refused in a List, a Dictionary, a Record and a Case", () => {
			expect(storedAt("\tconstant all = [terminal]")).toEqual([
				"terminal",
			])
			expect(storedAt('\tconstant byName = ["main" = terminal]')).toEqual(
				["terminal"],
			)
			expect(storedAt("\tconstant held = { screen = terminal }")).toEqual(
				["terminal"],
			)
			expect(
				storedAt("\tconstant some = Optional#Value(terminal)"),
			).toEqual(["terminal"])
		})

		it("is refused once, where the innermost value holds it", () => {
			expect(storedAt("\tconstant nested = [[terminal]]")).toEqual([
				"terminal",
			])
		})

		it("is refused in a written Type, but not as a Function's Parameter", () => {
			expect(
				storedAt(
					"",
					"\ttype Held = { screen: Terminal, run: (_: Terminal) -> {} }\n",
				),
			).toEqual(["Terminal"])
			expect(
				storedAt(
					"",
					"\tfunction all(screens: List<Terminal>) -> {} {}\n",
				),
			).toEqual(["Terminal"])
			expect(
				storedAt(
					"",
					"\tchoice Output {\n\t\tScreen { on: Terminal },\n\t\tNowhere,\n\t}\n",
				),
			).toEqual(["Terminal"])
		})

		it("is refused where a generic call would answer one inside a List", () => {
			expect(
				storedAt(
					"\tconstant all = wrapped(terminal)",
					"\tfunction wrapped<Item>(_ item: Item) -> List<Item> {\n\t\t<- [item]\n\t}\n\n",
				),
			).toEqual(["wrapped(terminal"])
		})

		it("stays free as a Parameter, a Constant and a capture", () => {
			expect(
				compiles(
					program(
						"\tfrom host { terminal }",
						'\tfunction greet(on screen: Terminal) -> {} {\n\t\tscreen::print("hi")\n\t}\n\n\tconstant screen = terminal\n\tconstant later = () -> {} {\n\t\tgreet(on screen)\n\t}\n\n\tlater()',
					),
				),
			).toBe(true)
		})
	})
})
