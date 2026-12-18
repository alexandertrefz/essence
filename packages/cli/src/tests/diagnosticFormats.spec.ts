import { describe, expect, it } from "bun:test"
import { mkdirSync, realpathSync, symlinkSync } from "node:fs"
import path from "node:path"

import { stripAnsi } from "@essence-lang/ariadne"
import { renderDiagnostics } from "@essence-lang/compiler/diagnostics/render"
import { testDiagnostic } from "@essence-lang/compiler/tests/diagnosticFactory"
import type { common } from "@essence-lang/interfaces"

import { parseArguments, UsageError } from "../args"
import {
	type DiagnosticFormat,
	renderDiagnosticFiles,
} from "../diagnosticFormats"
import {
	annotationOf,
	escapeWorkflowData,
	escapeWorkflowProperty,
	inTurns,
	MOST_ANNOTATIONS,
	renderAnnotation,
	repositoryPath,
	withoutCommands,
	WorkflowLog,
} from "../githubActions"
import { run } from "../index"
import { createPalette, createTheme } from "../theme"
import { capture, withFiles, within } from "./harness"

function span(
	line: number,
	column: number,
	endLine: number,
	endColumn: number,
): common.Position {
	return {
		start: { line, column },
		end: { line: endLine, column: endColumn },
	}
}

function render(
	format: DiagnosticFormat,
	diagnostic: common.Diagnostic,
	{ color = false, fileName = "Test.es" } = {},
): string {
	let theme = createTheme(color, true)

	return renderDiagnosticFiles(
		format,
		[{ fileName, sourceText: "one\ntwo\n", diagnostics: [diagnostic] }],
		{
			theme,
			palette: createPalette(theme),
			hyperlinks: false,
			locationTarget: () => null,
		},
	)
}

function annotate(
	diagnostic: common.Diagnostic,
	{ fileName = "Test.es" } = {},
): string {
	return renderAnnotation(annotationOf(diagnostic, fileName))
}

let placed = testDiagnostic({
	severity: "error",
	code: "unknown-name",
	message: "'a' is not declared",
	position: span(1, 2, 1, 4),
	labels: [
		{ position: span(1, 2, 1, 4), message: "nothing has this name" },
		{
			position: span(2, 1, 2, 2),
			message: "declared here",
			kind: "secondary",
		},
	],
	notes: ["Names are case-sensitive."],
	helps: ["Did you mean 'b'?"],
})
let unplaced = testDiagnostic({
	severity: "error",
	code: "file-not-found",
	message: "No such file",
	position: null,
	labels: [],
})

// What GitHub's runner does with a line, so a command is read back by the rules it
// is written for.
function readCommand(line: string): {
	name: string
	properties: Record<string, string>
	data: string
} {
	let end = line.indexOf("::", 2)
	let head = line.slice(2, end)
	let space = head.indexOf(" ")
	let unescape = (text: string, escapes: Array<[string, string]>): string =>
		escapes.reduce(
			(result, [escape, character]) =>
				result.replaceAll(escape, character),
			text,
		)

	expect(line.startsWith("::")).toBe(true)

	return {
		name: head.slice(0, space),
		properties: Object.fromEntries(
			head
				.slice(space + 1)
				.split(",")
				.map((property) => {
					let equals = property.indexOf("=")

					return [
						property.slice(0, equals),
						unescape(property.slice(equals + 1), [
							["%0D", "\r"],
							["%0A", "\n"],
							["%3A", ":"],
							["%2C", ","],
							["%25", "%"],
						]),
					]
				}),
		),
		data: unescape(line.slice(end + 2), [
			["%0D", "\r"],
			["%0A", "\n"],
			["%25", "%"],
		]),
	}
}

describe("the full format", () => {
	it("is the shared report, byte for byte", () => {
		for (let color of [true, false]) {
			expect(render("full", placed, { color })).toBe(
				renderDiagnostics([placed], "one\ntwo\n", "Test.es", { color }),
			)
		}
	})
})

describe("the short format", () => {
	it("writes the place, the code and the message on one line", () => {
		expect(render("short", placed)).toBe(
			"Test.es:1:2: error[unknown-name]: 'a' is not declared",
		)
	})

	it("names only the file where there is no Position", () => {
		expect(render("short", unplaced)).toBe(
			"Test.es: error[file-not-found]: No such file",
		)
	})

	it("keeps a message with line breaks on one line", () => {
		expect(
			render("short", {
				...placed,
				message: "first\r\n\n  second\nlast",
			}),
		).toBe("Test.es:1:2: error[unknown-name]: first second last")
	})

	it("names every severity by its own word", () => {
		expect(render("short", { ...placed, severity: "warning" })).toContain(
			": warning[",
		)
		expect(
			render("short", { ...placed, severity: "information" }),
		).toContain(": information[")
	})

	it("adds nothing but colour to the line", () => {
		let coloured = render("short", placed, { color: true })

		expect(coloured).not.toBe(render("short", placed))
		expect(stripAnsi(coloured)).toBe(render("short", placed))
	})
})

describe("the github format", () => {
	it("escapes data and properties by GitHub's rules", () => {
		expect(escapeWorkflowData("50% a:b,c\r\nd %0A")).toBe(
			"50%25 a:b,c%0D%0Ad %250A",
		)
		expect(escapeWorkflowProperty("50% a:b,c\r\nd %0A")).toBe(
			"50%25 a%3Ab%2Cc%0D%0Ad %250A",
		)
	})

	it("writes one command, with the report's words in its message", () => {
		expect(annotate(placed)).toBe(
			"::error file=Test.es,line=1,endLine=1,col=2,endColumn=4," +
				"title=unknown-name::'a' is not declared%0A" +
				"nothing has this name%0ALine 2: declared here%0A" +
				"Help: Did you mean 'b'?%0ANote: Names are case-sensitive.",
		)
	})

	it("is read back whole, whatever the message and the path hold", () => {
		let message = "100%: a,b::c\r\n%0A ::error::d"
		let line = annotate(
			{ ...unplaced, message },
			{ fileName: "odd, 5%: name.es" },
		)

		expect(line).not.toMatch(/[\r\n]/)
		expect(readCommand(line)).toEqual({
			name: "error",
			properties: { file: "odd, 5%: name.es", title: "file-not-found" },
			data: message,
		})
	})

	it("maps the severities to GitHub's three commands", () => {
		let names = (["error", "warning", "information"] as const).map(
			(severity) => readCommand(annotate({ ...placed, severity })).name,
		)

		expect(names).toEqual(["error", "warning", "notice"])
	})

	it("leaves the columns out over several lines, which GitHub refuses", () => {
		let { properties } = readCommand(
			annotate(testDiagnostic({ ...placed, position: span(1, 2, 2, 1) })),
		)

		expect(properties).toEqual({
			file: "Test.es",
			line: "1",
			endLine: "2",
			title: "unknown-name",
		})
	})

	it("cuts a text that is longer than GitHub keeps", () => {
		let { data } = readCommand(
			annotate({ ...unplaced, message: "a".repeat(5000) }),
		)

		expect(data).toBe(`${"a".repeat(4095)}…`)
	})

	it("takes one annotation of every file in turn", () => {
		expect(inTurns([["a1", "a2", "a3"], [], ["c1"], ["d1", "d2"]])).toEqual(
			["a1", "c1", "d1", "a2", "d2", "a3"],
		)
		expect(inTurns([])).toEqual([])
	})
})

describe("a text that GitHub's runner could take for a command", () => {
	it.each([
		["::error::a", "\u2060::error::a"],
		["  \t::error::a", "  \t\u2060::error::a"],
		// The runner counts this one as whitespace, and JavaScript does not.
		["\x85::error::a", "\x85\u2060::error::a"],
		["a\n::error::b", "a\n\u2060::error::b"],
		["a\r::error::b", "a\r\u2060::error::b"],
		["a\n\n  ::error::b\n::c", "a\n\n  \u2060::error::b\n\u2060::c"],
		// The older form counts anywhere in a line.
		["name ##[error]b", "name ##\u2060[error]b"],
	])("holds no command any more: %j", (text, shown) => {
		expect(withoutCommands(text)).toBe(shown)
	})

	it.each([["a::b::c"], ["✗ ::error::a"], ["\x1b[31m::error::a"], ["# [a]"]])(
		"stays as it is where it holds none: %j",
		(text) => {
			expect(withoutCommands(text)).toBe(text)
		},
	)
})

describe("what the runner is told", () => {
	function written(body: (log: WorkflowLog) => void): Array<string> {
		let text = ""

		body(
			new WorkflowLog({
				raw: (line: string) => {
					text += `${line}\n`
				},
			} as never),
		)

		return text.split("\n").slice(0, -1)
	}
	let reportOf = (
		name: string,
		errors: number,
		body: string | null = null,
	) => ({
		title: name,
		body,
		annotations: Array.from({ length: errors }, () =>
			annotationOf(unplaced, name),
		),
	})

	it("has the reports in groups, and the annotations after them", () => {
		let lines = written((log) => {
			log.report([
				reportOf("A, 100%.es", 1, "first\n::error::quoted"),
				reportOf("B.es", 1, "second"),
			])
		})

		expect(lines).toEqual([
			"::group::A, 100%25.es",
			"first",
			"\u2060::error::quoted",
			"::endgroup::",
			"::group::B.es",
			"second",
			"::endgroup::",
			expect.stringMatching(/^::error file=A%2C 100%25\.es,/),
			expect.stringMatching(/^::error file=B\.es,/),
		])
	})

	it("stops where GitHub drops annotations, over the whole run", () => {
		let lines = written((log) => {
			log.report([reportOf("A.es", 8)])
			log.report([reportOf("B.es", 12), reportOf("C.es", 1)])
		})
		let annotations = lines.filter((line) => line.startsWith("::error"))

		expect(annotations).toHaveLength(MOST_ANNOTATIONS)
		// The file with one error is not lost behind the one with many.
		expect(annotations.slice(8)).toEqual([
			expect.stringContaining("file=B.es"),
			expect.stringContaining("file=C.es"),
		])
		expect(lines.at(-1)).toContain("11 more annotations left out")
	})

	it("writes nothing where there is nothing to say", () => {
		expect(written((log) => log.report([]))).toEqual([])
	})

	it("holds the commands around what a program prints", () => {
		let lines = written((log) => {
			log.hold()
			log.hold()
			log.report([reportOf("A.es", 1)])
			log.release()
			log.release()
		})
		let tokens = lines.flatMap(
			(line) =>
				/^::stop-commands::(essence-[-0-9a-f]{36})$/.exec(line)?.[1] ??
				[],
		)

		expect(new Set(tokens).size).toBe(2)
		expect(lines).toEqual([
			`::stop-commands::${tokens[0]}`,
			// What ran may have left a line open.
			"",
			`::${tokens[0]}::`,
			expect.stringMatching(/^::error/),
			`::stop-commands::${tokens[1]}`,
			"",
			`::${tokens[1]}::`,
		])
	})
})

describe("the path of an annotation", () => {
	it("starts at the workspace, not at the working directory", async () => {
		await withFiles({ "app/Main.es": "" }, async (directory) => {
			await within(path.join(directory, "app"), async () => {
				expect(repositoryPath("Main.es", directory)).toBe("app/Main.es")
			})
		})
	})

	it("starts at a repository checked out into a folder of the workspace", async () => {
		await withFiles({ "checkout/app/Main.es": "" }, async (directory) => {
			mkdirSync(path.join(directory, "checkout/.git"))

			expect(
				repositoryPath(
					path.join(directory, "checkout/app/Main.es"),
					directory,
				),
			).toBe("app/Main.es")
		})
	})

	it("starts at the repository that holds a submodule", async () => {
		await withFiles(
			{ "vendor/.git": "gitdir: elsewhere\n", "vendor/Main.es": "" },
			async (directory) => {
				mkdirSync(path.join(directory, ".git"))

				expect(
					repositoryPath(
						path.join(directory, "vendor/Main.es"),
						directory,
					),
				).toBe("vendor/Main.es")
			},
		)
	})

	it("is the whole path for a file outside the workspace", async () => {
		await withFiles(
			{ "Main.es": "", "workspace/Other.es": "" },
			async (directory) => {
				expect(
					repositoryPath(
						path.join(directory, "Main.es"),
						path.join(directory, "workspace"),
					),
				).toBe(path.join(realpathSync(directory), "Main.es"))
			},
		)
	})

	it("holds for a missing file and for a linked workspace", async () => {
		await withFiles({ "real/Main.es": "" }, async (directory) => {
			let linked = path.join(directory, "linked")

			symlinkSync(path.join(directory, "real"), linked)

			await within(linked, async () => {
				expect(repositoryPath("Main.es", linked)).toBe("Main.es")
				expect(repositoryPath("Gone.es", linked)).toBe("Gone.es")
			})
		})
	})
})

describe("--diagnostics", () => {
	let formatOf = (...argv: Array<string>) =>
		parseArguments(argv, "essence").options.diagnostics

	it("is left to the environment unless asked for", () => {
		expect(formatOf("check", "a.es")).toBeNull()
		expect(formatOf("check", "a.es", "--diagnostics", "short")).toBe(
			"short",
		)
		expect(formatOf("check", "a.es", "--diagnostics=github")).toBe("github")
	})

	it("refuses a format it does not know", () => {
		expect(() =>
			formatOf("check", "a.es", "--diagnostics", "pretty"),
		).toThrow(
			'--diagnostics expects full, short or github, but got "pretty".',
		)
	})

	it.each(["build", "run", "check", "watch"])(
		"contradicts --json under %s",
		(command) => {
			expect(() =>
				formatOf(command, "a.es", "--json", "--diagnostics", "short"),
			).toThrow(UsageError)
			expect(formatOf(command, "a.es", "--json")).toBeNull()
		},
	)

	it("goes with test --json, whose Diagnostics stay on stderr", () => {
		expect(formatOf("test", "--json", "--diagnostics", "short")).toBe(
			"short",
		)
	})
})

describe("the commands under --diagnostics", () => {
	// With a tests section, since `essence test` compiles no file without one.
	let files = {
		"essence.json": '{ "nonsense": 1 }\n',
		"Broken.es":
			'implementation {\n\tconstant a: Integer = "no"\n}\n\ntests {\n\ttest "a" {\n\t\texpect true\n\t}\n}\n',
	}
	let setting = `essence.json:1:3: warning[unknown-setting]: "nonsense" is not a setting`
	let mistake =
		"Broken.es:2:24: error[assignment-type-mismatch]: This value does " +
		"not fit the declared Type of Constant 'a'"
	let essence = (directory: string, argv: Array<string>) =>
		within(directory, () =>
			capture(() => run([...argv, "--color", "never"], "essence")),
		)

	it.each([["check"], ["build"], ["run"], ["test"]])(
		"writes the settings and the Program alike under %s",
		async (command) => {
			await withFiles(files, async (directory) => {
				let { out, err } = await essence(directory, [
					command,
					"Broken.es",
					"--diagnostics",
					"short",
				])

				expect(err.split("\n").slice(0, 2)).toEqual([setting, mistake])
				expect(err).not.toContain("───")
				expect(out).not.toContain("assignment-type-mismatch")
			})
		},
	)

	it("leaves no blank line between Modules under dump", async () => {
		await withFiles(files, async (directory) => {
			let { out, err } = await essence(directory, [
				"dump",
				"Broken.es",
				"--stage",
				"typed",
				"--diagnostics",
				"short",
			])

			expect(err).toBe(`${mistake}\n`)
			expect(() => JSON.parse(out)).not.toThrow()
		})
	})

	it("writes a group for each file and a command for each Diagnostic", async () => {
		await withFiles(files, async (directory) => {
			let { out, err } = await essence(directory, [
				"check",
				"Broken.es",
				"--diagnostics",
				"github",
			])
			let lines = err.trimEnd().split("\n")
			let closing = lines.pop()
			let commands = lines
				.filter((line) => /^::(error|warning)/.test(line))
				.map(readCommand)

			expect(lines.filter((line) => line.startsWith("::group"))).toEqual([
				"::group::essence.json · 1 warning",
				"::group::Broken.es · 1 error",
			])
			// The whole report, with its source.
			expect(err).toContain('constant a: Integer = "no"')

			expect(closing).toBe("  CHECK FAILED  Broken.es 1 error")

			expect(out).not.toContain("::")
			expect(commands.map(({ name }) => name)).toEqual([
				"warning",
				"error",
			])
			expect(commands.map(({ properties }) => properties.title)).toEqual([
				"unknown-setting",
				"assignment-type-mismatch",
			])
		})
	})

	it("leaves previews and the count per code to the full report", async () => {
		await withFiles(
			{
				"Two.es":
					"implementation {\n\tconstant count = 1\n\tconstant a = coun\n\tconstant b = coun\n}\n",
			},
			async (directory) => {
				let full = await essence(directory, ["check", "Two.es"])
				let short = await essence(directory, [
					"check",
					"Two.es",
					"--diagnostics",
					"short",
				])

				expect(full.err).toContain("+++++")
				expect(full.err).toMatch(/2 {2}unknown-name/)
				expect(short.err.trimEnd().split("\n")).toEqual([
					expect.stringMatching(
						/^Two\.es:3:15: error\[unknown-name]/,
					),
					expect.stringMatching(
						/^Two\.es:4:15: error\[unknown-name]/,
					),
					"  CHECK FAILED  Two.es 2 errors",
				])
			},
		)
	})

	// A failed test is a result of the Program, not a mistake the Compiler found.
	it("keeps a failed test's own report", async () => {
		await withFiles(
			{
				"Failing.es":
					'implementation {}\n\ntests {\n\ttest "adds" {\n\t\texpect 1::is(2)\n\t}\n}\n',
			},
			async (directory) => {
				let plain = await essence(directory, ["test", "Failing.es"])
				let short = await essence(directory, [
					"test",
					"Failing.es",
					"--diagnostics",
					"short",
				])

				// Without the closing line, which holds the time.
				let reportOf = ({ err }: { err: string }) =>
					err.slice(0, err.indexOf("TESTS FAILED"))

				expect(reportOf(plain)).toContain("expect 1::is(2)")
				expect(reportOf(short)).toBe(reportOf(plain))
				expect(short.code).toBe(1)
			},
		)
	})
})
