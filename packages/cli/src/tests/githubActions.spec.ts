import { afterAll, describe, expect, it } from "bun:test"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { emptyOptions } from "../args"
import { createContext } from "../context"
import { codeSpan, LARGEST_SUMMARY, summariseTests } from "../jobSummary"
import { verdicts } from "../report"
import { emptyRun, type TestRecord } from "../testReport"
import { withFiles } from "./harness"

// `essence` as a step of GitHub Actions runs it. Each command is a process of its
// own, since what it tells the runner ends with the process.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-github-"))

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

type Step = {
	code: number | null
	stdout: string
	stderr: string
	// What the runner takes for a command, by its own rules.
	commands: Array<string>
	summary: string
}

const KNOWN = new Set(["error", "warning", "notice", "group", "endgroup"])

// Reads one stream as GitHub's runner does. See "GitHub Actions" in DEVELOPMENT.md.
function commandsIn(output: string): Array<string> {
	let token: string | null = null

	return output.split(/\r\n|\r|\n/).flatMap((line) => {
		let [, name = null, data = ""] =
			/^\s*::([^\s:]+)(?: [^\n]*?)?::(.*)$/.exec(line) ??
			/##\[([^\s\]]+)[^\]]*\](.*)$/.exec(line) ??
			[]

		if (token !== null) {
			token = name === token ? null : token

			return []
		}

		if (name === "stop-commands") {
			token = data

			return []
		}

		return name !== null && KNOWN.has(name) ? [line] : []
	})
}

async function step(
	directory: string,
	argv: Array<string>,
	env: Record<string, string> = {},
): Promise<Step> {
	let file = path.join(caches, "summary.md")

	rmSync(file, { force: true })

	let { code, stdout, stderr } = await spawnAndWait(
		[process.execPath, binary, ...argv],
		{
			cwd: directory,
			env: {
				...process.env,
				NO_COLOR: "1",
				CI: "true",
				GITHUB_ACTIONS: "true",
				GITHUB_WORKSPACE: directory,
				GITHUB_STEP_SUMMARY: file,
				ESSENCE_CLI_CACHE: path.join(caches, "cli"),
				ESSENCE_RESULTS_CACHE: path.join(caches, "results"),
				...env,
			},
		},
	)

	return {
		code,
		stdout,
		stderr,
		commands: [...commandsIn(stderr), ...commandsIn(stdout)],
		summary: existsSync(file) ? readFileSync(file, "utf8") : "",
	}
}

const loud = [
	"import {",
	"\tfrom host { terminal }",
	"}",
	"",
	"implementation {",
	'\tconstant _seen = terminal::print("::error::from the module")',
	"}",
	"",
	"tests {",
	'\tsuite "##[error]math" {',
	'\t\ttest "adds" {',
	'\t\t\tconstant _said = terminal::print("::error::from the test")',
	"",
	"\t\t\texpect 1::add(1)::is(3)",
	"\t\t}",
	"",
	'\t\ttest "holds" {',
	"\t\t\texpect 1::is(1)",
	"\t\t}",
	"\t}",
	"}",
	"",
].join("\n")
const broken = [
	"tests {",
	'\ttest "stops" {',
	"\t\texpect missing",
	"\t}",
	"}",
	"",
].join("\n")
const fine = [
	"tests {",
	'\ttest "holds" {',
	"\t\texpect 1::is(1)",
	"\t}",
	"}",
	"",
].join("\n")

describe("a step of GitHub Actions", () => {
	it("annotates errors and failed tests, and nothing that they print", async () => {
		await withFiles(
			{ "league/Loud.tests.es": loud, "league/Broken.tests.es": broken },
			async (directory) => {
				let { code, commands, stderr } = await step(
					path.join(directory, "league"),
					["test"],
					{ GITHUB_WORKSPACE: directory },
				)

				expect(code).toBe(1)
				expect(commands).toEqual([
					"::group::Broken.tests.es · 1 error",
					"::endgroup::",
					expect.stringMatching(
						/^::error file=league\/Broken\.tests\.es,line=3,endLine=3,col=10,endColumn=17,title=unknown-name::'missing' is not declared%0A/,
					),
					"::group::Loud.tests.es · 1 failed",
					"::endgroup::",
					"::error file=league/Loud.tests.es,line=14,endLine=14,col=11,endColumn=27,title=test-failed::'##[error]math › adds' failed%0AValue: 1::add(1) is 2%0ANote: `is` compared 2 with 3",
				])
				// It is all still there to read.
				expect(stderr).toContain("::error::from the module")
				expect(stderr).toContain("::error::from the test")
			},
		)
	})

	it("reads commands again once the process has ended", async () => {
		await withFiles({ "Loud.tests.es": loud }, async (directory) => {
			let { stderr } = await step(directory, ["test"])

			expect(
				commandsIn(`${stderr}::warning::of the next command`),
			).toContain("::warning::of the next command")
		})
	})

	it("takes nothing that a program prints for a command", async () => {
		let program = [
			"import {",
			"\tfrom host { terminal }",
			"}",
			"",
			"implementation {",
			'\tconstant _seen = terminal::write("::error::no line break")',
			"}",
			"",
		].join("\n")

		await withFiles({ "App.es": program }, async (directory) => {
			let held = await step(directory, ["run", "App.es"])
			let open = await step(directory, [
				"run",
				"App.es",
				"--diagnostics",
				"full",
			])

			expect(held.code).toBe(0)
			expect(held.stdout).toBe("::error::no line break")
			expect(held.stderr).toMatch(/^::stop-commands::(\S+)\n\n::\1::\n/m)
			// An explicit format says nothing to the runner, and a program that means to
			// can then speak to it.
			expect(open.stderr).not.toContain("::stop-commands::")
		})
	})

	it("annotates under --json too, and leaves the events alone", async () => {
		await withFiles(
			{ "Loud.tests.es": loud, "Broken.tests.es": broken },
			async (directory) => {
				let { commands, stdout } = await step(directory, [
					"test",
					"--json",
				])
				let kinds = stdout
					.trimEnd()
					.split("\n")
					.map((line) => JSON.parse(line).kind)

				expect(kinds.at(0)).toBe("run-start")
				expect(kinds.at(-1)).toBe("run-end")
				expect(
					commands.filter((line) => line.startsWith("::error")),
				).toHaveLength(2)
			},
		)
	})

	it.each(["full", "short"])("writes no command under %s", async (format) => {
		await withFiles({ "Loud.tests.es": loud }, async (directory) => {
			let { stderr } = await step(directory, [
				"test",
				"--diagnostics",
				format,
			])

			expect(stderr).not.toContain("::group::")
			expect(stderr).not.toContain("::stop-commands::")
			expect(stderr).not.toContain("::error file=")
		})
	})

	it("names a focused test and a coverage that is too low", async () => {
		await withFiles(
			{
				"essence.json":
					'{ "test": { "coverage": { "minimum": { "lines": 100 } } } }\n',
				"Focused.tests.es": fine.replace('"holds"', '"holds" focused'),
				"Half.es": [
					"implementation {",
					"\tfunction half(_ value: Integer) -> Integer {",
					"\t\t<- value::add(1)",
					"\t}",
					"}",
					"",
					fine,
				].join("\n"),
			},
			async (directory) => {
				let focused = await step(directory, ["test"])

				expect(focused.code).toBe(2)
				expect(focused.commands.at(-1)).toMatch(
					/^::error file=Focused\.tests\.es,line=2,.*title=focused-tests-remain::/,
				)

				writeFileSync(path.join(directory, "Focused.tests.es"), fine)

				let uncovered = await step(directory, ["test", "--coverage"])

				expect(uncovered.code).toBe(3)
				expect(uncovered.commands.at(-1)).toBe(
					"::error title=coverage-too-low::lines 0%25, 1 line short of 100%25",
				)
				expect(uncovered.summary).toContain(
					"### ❌ Coverage too low · ",
				)
			},
		)
	})

	it("keeps what it prints as data to the byte", async () => {
		await withFiles(
			{ "Main.es": 'implementation {\n\tconstant a = "##[error]b"\n}\n' },
			async (directory) => {
				let { stdout } = await step(directory, [
					"dump",
					"Main.es",
					"--stage",
					"typed",
				])

				expect(stdout).toContain("##[error]b")
			},
		)
	})

	it("reports what the formatter refuses", async () => {
		await withFiles(
			{ "Main.es": "implementation {" },
			async (directory) => {
				let { code, commands } = await step(directory, [
					"format",
					"--check",
					"Main.es",
				])

				expect(code).toBe(1)
				expect(commands).toEqual([
					"::group::Main.es · 1 error",
					"::endgroup::",
					expect.stringMatching(/^::error file=Main\.es,line=1,/),
				])
			},
		)
	})
})

describe("the job summary", () => {
	it("has the counts, the failures, the slowest tests and the coverage", async () => {
		await withFiles(
			{ "Loud.tests.es": loud, "Broken.tests.es": broken },
			async (directory) => {
				mkdirSync(path.join(directory, "league"))

				let { summary } = await step(
					path.join(directory, "league"),
					["test", "..", "--coverage", "--quiet"],
					{ GITHUB_WORKSPACE: directory },
				)

				expect(summary).toStartWith(
					"### ❌ Tests failed · <code>essence test &#46;&#46; --coverage --quiet</code> in <code>league</code>\n",
				)
				expect(summary).toContain(
					"| Passed | Failed | Skipped | Files not compiled | Time |\n",
				)
				expect(summary).toMatch(/^\| 1 \| 1 \| 0 \| 1 \| .* ms \|$/m)
				expect(summary).toContain(
					"| <code>Broken&#46;tests&#46;es</code> | <code>&#39;missing&#39; is not declared</code> |",
				)
				expect(summary).toContain(
					"| <code>&#35;&#35;&#91;error&#93;math › adds</code> | <code>Loud&#46;tests&#46;es</code> |\n",
				)
				expect(summary).toContain("#### Slowest tests")
				expect(summary).toMatch(/^\| \*\*All files\*\* \| \d+% \(/m)
			},
		)
	})

	it("says what was replayed, and appends to what is there", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			let file = path.join(directory, "page.md")

			writeFileSync(file, "a line without its end")
			await step(directory, ["test"], { GITHUB_STEP_SUMMARY: file })
			await step(directory, ["test"], { GITHUB_STEP_SUMMARY: file })

			let page = readFileSync(file, "utf8")

			expect(page).toStartWith(
				"a line without its end\n\n### ✅ Tests passed",
			)
			expect(page.match(/^### /gm)).toHaveLength(2)
			expect(page).toContain(
				"1 of 1 file did not change, so the results are those of an earlier run.",
			)
		})
	})

	it("leaves the run as it is where the file can not be written", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			let { code, stderr } = await step(directory, ["test"], {
				GITHUB_STEP_SUMMARY: path.join(directory, "gone", "page.md"),
			})

			expect(code).toBe(0)
			expect(stderr).toContain("no job summary was written: ")
		})
	})

	it("has the score of a mutation run, or why there is none", async () => {
		let graded = [
			"implementation {",
			"\tfunction passes(_ score: Integer) -> Boolean {",
			"\t\t<- score::isGreaterThan(50)",
			"\t}",
			"}",
			"",
			"tests {",
			'\ttest "passes a good score" {',
			"\t\texpect passes(90)",
			"\t}",
			"}",
			"",
		].join("\n")

		await withFiles({ "Grading.es": graded }, async (directory) => {
			let judged = await step(directory, ["test", "--mutate"])

			expect(judged.summary).toMatch(
				/^### ⚠️ \d+% caught · <code>essence test --mutate<\/code>/,
			)
			expect(judged.summary).toContain("| Killed | Hung | Survived |")

			writeFileSync(
				path.join(directory, "Grading.es"),
				graded.replace("passes(90)", "passes(10)"),
			)

			let refused = await step(directory, ["test", "--mutate"])

			expect(refused.summary).toContain("### ❌ No mutants ran")
			expect(refused.summary).toContain("Some tests fail already")
			expect(refused.commands).toContainEqual(
				expect.stringContaining("title=test-failed::"),
			)
		})
	})

	it("shows a name as it is written", () => {
		expect(codeSpan("a|b </code> `c` *d* @e #f [g](h)")).toBe(
			"<code>a&#124;b &#60;/code&#62; &#96;c&#96; &#42;d&#42; &#64;e &#35;f &#91;g&#93;&#40;h&#41;</code>",
		)
		expect(codeSpan("a\nb\ud800")).toBe(
			"<code>a&#92;u&#123;A&#125;b\ufffd</code>",
		)
		expect(codeSpan("ü".repeat(300))).toBe(
			`<code>${"ü".repeat(199)}…</code>`,
		)
	})

	it("never grows past what GitHub takes", async () => {
		await withFiles({}, async (directory) => {
			let file = path.join(directory, "page.md")
			let context = createContext({ ...emptyOptions, color: "never" })
			let said = ""
			let summarise = () =>
				summariseTests(
					{
						...context,
						terminal: {
							...context.terminal,
							err: (text: string) => {
								said += text
							},
						},
						capabilities: {
							...context.capabilities,
							jobSummary: file,
						},
					},
					{
						...emptyRun,
						tests: Array.from(
							{ length: 40 },
							(_, index) =>
								({
									name: `${index} ${"!".repeat(150)}`,
									suitePath: [],
									row: null,
									module: null,
									state: "failed",
									benchmark: null,
									duration: 1,
								}) as unknown as TestRecord,
						),
					},
					{
						verdict: "failed",
						words: verdicts.test,
						notCompiled: [],
						entries: 1,
						coverage: null,
					},
				)

			// Room for the heading and a part of the table.
			writeFileSync(file, " ".repeat(LARGEST_SUMMARY - 10_000))
			await summarise()

			let page = readFileSync(file)

			expect(page.length).toBeLessThanOrEqual(LARGEST_SUMMARY)
			expect(page.toString()).toMatch(
				/\n\d+ more failed tests left out\.\n/,
			)

			writeFileSync(file, " ".repeat(LARGEST_SUMMARY - 100))
			await summarise()

			expect(readFileSync(file)).toHaveLength(LARGEST_SUMMARY - 100)
			expect(said).toContain("the step has filled its page already")
		})
	})
})
