import { afterAll, describe, expect, it } from "bun:test"
import {
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { modeOf } from "@essence-lang/compiler/compileMode"

import { emptyOptions } from "../args"
import type { NotificationProtocol } from "../capabilities"
import { runCompilation } from "../compile"
import { createContext } from "../context"
import { createNotifier, notificationSequence } from "../notifications"
import {
	attributeDiagnostics,
	type CompileOutcome,
	compileFile,
	foldFollowOnErrors,
} from "../pipeline"
import {
	type ReportContext,
	renderWatchStatus,
	type VerdictWords,
	verdicts,
} from "../report"
import { createTabTitle, watchTitle } from "../tabTitle"
import { clearScreen, createTerminal } from "../terminal"
import { createPalette, createTheme } from "../theme"
import { buildResult, createSessionRecord, testResult } from "../watchState"
import {
	emulateTerminal,
	onTerminal,
	type Screen,
	wholeFrames,
	withFiles,
} from "./harness"

// Which stream a watching command writes to, and where it clears the screen. A
// session is a child process, and every wait is for its output.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const endWithRunner = fileURLToPath(import.meta.resolve("./endWithRunner"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-watch-streams-"))

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

const CLEAR = "\x1b[2J"
// What a log that is not on a terminal says once a save is seen, and what
// `test --watch` ends every cycle with.
const FOOTER = "watching for changes"
// The end of the status line, which a terminal shows once a save is seen.
const KEYS = "q quit"
// The header that opens every run of `test --watch`.
const RUN = /essence test · \d+ files? {2}\d/g
// How the line of a rebuild names its file. Every other line has one space there.
const REBUILT = "  Main.es"

// Under the per-test budget, so a session that never answers names what it owed.
const DEADLINE = 40_000

function countOf(text: string, part: string): number {
	return text.split(part).length - 1
}

// Runs to its end by itself, so no Program outlives its session.
function program(line: string): string {
	return [
		"import {",
		"\tfrom host { terminal }",
		"}",
		"",
		"implementation {",
		`\tterminal::print("${line}")`,
		"}",
		"",
		"tests {",
		'\ttest "holds" {',
		"\t\texpect 1::is(1)",
		"\t}",
		"}",
		"",
	].join("\n")
}

// Renamed into place, so a rebuild never reads a half-written file.
function save(directory: string, source: string, fileName = "Main.es"): void {
	let written = path.join(directory, `${fileName}.saving`)

	writeFileSync(written, source)
	renameSync(written, path.join(directory, fileName))
}

// A CI variable would turn the clearing off, and the children stand for a
// developer's terminal.
function environment(): Record<string, string | undefined> {
	return {
		...process.env,
		CI: undefined,
		ESSENCE_KEYS: undefined,
		TERM: "xterm-256color",
		ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
		ESSENCE_RESULTS_CACHE: path.join(caches, "results"),
	}
}

async function until(holds: () => boolean, what: string): Promise<void> {
	let deadline = Date.now() + DEADLINE

	while (!holds()) {
		if (Date.now() > deadline) {
			throw new Error(`${what} did not arrive within ${DEADLINE} ms`)
		}

		await new Promise((resolve) => setTimeout(resolve, 20))
	}
}

async function collect(
	stream: ReadableStream<Uint8Array>,
	add: (text: string) => void,
): Promise<void> {
	let decoder = new TextDecoder()

	for await (let chunk of stream) {
		add(decoder.decode(chunk, { stream: true }))
	}
}

type PipedSession = {
	directory: string
	stdout: () => string
	stderr: () => string
	ready: () => Promise<void>
	// Waits until the log has that many lines of rebuilt entries.
	rebuilt: (count: number) => Promise<void>
	// Ends the session with a signal, and answers with its exit code.
	signal: (name: NodeJS.Signals) => Promise<number>
	// Ends the session with Ctrl+C's signal and reads both streams to their end.
	end: () => Promise<number>
}

// A session with both streams piped, over the files it is given.
async function inPipes<Value>(
	files: Record<string, string>,
	commandLine: Array<string>,
	body: (session: PipedSession) => Promise<Value>,
	variables: Record<string, string> = {},
): Promise<Value> {
	return withFiles(files, async (directory) => {
		let stdout = ""
		let stderr = ""
		let child = Bun.spawn(
			[
				process.execPath,
				"--preload",
				endWithRunner,
				binary,
				...commandLine,
				"--color",
				"never",
			],
			{
				cwd: directory,
				env: { ...environment(), ...variables },
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			},
		)
		let read = Promise.all([
			collect(child.stdout, (text) => (stdout += text)),
			collect(child.stderr, (text) => (stderr += text)),
		])

		try {
			return await body({
				directory,
				stdout: () => stdout,
				stderr: () => stderr,
				ready: () =>
					until(
						() => (stdout + stderr).includes(FOOTER),
						`the first build of \`${commandLine.join(" ")}\``,
					),
				rebuilt: (count) =>
					until(
						() =>
							(stdout + stderr).split(
								/\d\d:\d\d:\d\d {2}\S+\.es.*\n/,
							).length > count,
						`rebuild ${count} of \`${commandLine.join(" ")}\``,
					),
				signal: (name) => {
					child.kill(name)

					return child.exited
				},
				end: async () => {
					child.kill("SIGINT")

					let code = await child.exited

					await read

					return code
				},
			})
		} finally {
			child.kill("SIGKILL")
			await child.exited
		}
	})
}

// It builds, rebuilds once after a save, and is ended.
async function pipedSession(
	commandLine: Array<string>,
	executes: boolean,
): Promise<{ stdout: string; stderr: string; code: number }> {
	return inPipes(
		{ "Main.es": program("first") },
		[...commandLine, "Main.es"],
		async ({ directory, stdout, stderr, ready, rebuilt, end }) => {
			let said = (line: string) =>
				until(
					() => !executes || stdout().includes(line),
					`the line "${line}"`,
				)

			await ready()
			await said("first")
			save(directory, program("the second"))
			await rebuilt(1)
			await said("the second")

			let code = await end()

			return { stdout: stdout(), stderr: stderr(), code }
		},
	)
}

// One session on a pseudo-terminal: it builds, rebuilds after a save, clears on
// `c` and quits on `q`. `pipedStdout` sends stdout elsewhere, as `| jq` would.
async function terminalSession(
	commandLine: Array<string>,
	{ pipedStdout }: { pipedStdout: boolean },
): Promise<{ screen: string; piped: string }> {
	return withFiles({ "Main.es": program("first") }, async (directory) => {
		let screen = ""
		let decoder = new TextDecoder()
		let pipe = path.join(directory, "stdout.txt")

		// Read from the first wait on, which may come before the shell opens it.
		writeFileSync(pipe, "")

		let command = [
			process.execPath,
			binary,
			...commandLine,
			"Main.es",
			"--color",
			"never",
		]
		let child = Bun.spawn(
			pipedStdout
				? ["/bin/sh", "-c", 'exec "$@" > stdout.txt', "sh", ...command]
				: command,
			{
				cwd: directory,
				env: environment(),
				terminal: {
					cols: 100,
					rows: 40,
					data: (_terminal, data) => {
						screen += decoder.decode(data, { stream: true })
					},
				},
			},
		)
		let piped = () => (pipedStdout ? readFileSync(pipe, "utf8") : "")
		let isWatch = commandLine[0] === "watch"
		// A save stops the running program, so its line is waited for as well.
		let built = (count: number, line: string) =>
			until(
				() =>
					(isWatch
						? screen.includes(KEYS) &&
							countOf(screen + piped(), "Main.es → Main.js") >=
								count
						: ((screen + piped()).match(RUN) ?? []).length >=
								count &&
							screen.trimEnd().length > 0 &&
							screen.lastIndexOf(KEYS) >
								screen.lastIndexOf("[2J")) &&
					(!commandLine.includes("--execute") ||
						(screen + piped()).includes(line)),
				`build ${count} of \`${commandLine.join(" ")}\``,
			)

		try {
			await built(1, "first")
			save(directory, program("the second"))
			await built(2, "the second")

			let before = screen.length

			child.terminal!.write("c")
			// A log in a pipe is not cleared, and only the status line is drawn again.
			await until(
				() =>
					pipedStdout && !commandLine.includes("--execute")
						? screen.length > before
						: countOf(screen, CLEAR) >= 2,
				"the answer to `c`",
			)
			child.terminal!.write("q")
			await child.exited

			return { screen, piped: piped() }
		} finally {
			child.kill("SIGKILL")
			await child.exited
			child.terminal!.close()
		}
	})
}

describe("the streams of a watching command", () => {
	for (let commandLine of [
		["watch", "--execute"],
		["build", "--watch", "--execute"],
	]) {
		it(`keeps stdout to the program under \`${commandLine.join(" ")}\``, async () => {
			let { stdout, stderr, code } = await pipedSession(commandLine, true)

			expect(stdout).toBe("first\nthe second\n")
			expect(stderr).toContain("essence watch")
			expect(countOf(stderr, "Main.es → Main.js")).toBe(2)
			expect(countOf(stderr, FOOTER)).toBe(1)
			expect(code).toBe(0)
		})
	}

	it("keeps the log of a plain watch on stdout", async () => {
		let { stdout, stderr, code } = await pipedSession(["watch"], false)

		expect(countOf(stdout, "Main.es → Main.js")).toBe(2)
		expect(countOf(stdout, FOOTER)).toBe(1)
		expect(stderr).toBe("")
		expect(code).toBe(0)
	})
})

// `Other.es` imports `Main.es`, which imports `Table.es`.
const table = (rows: string): string =>
	`implementation {\n\tconstant rows = ${rows}\n}\n\nexport {\n\trows\n}\n`
const reader = (from: string, name: string, exported: string): string =>
	[
		"import {",
		`\tfrom "./${from}" { ${name} }`,
		"}",
		"",
		"implementation {",
		`\tconstant ${exported} = ${name}`,
		"}",
		"",
		"export {",
		`\t${exported}`,
		"}",
		"",
	].join("\n")
const files = {
	"Table.es": table("1"),
	"Main.es": reader("Table.es", "rows", "main"),
	"Other.es": reader("Main.es", "main", "other"),
}

describe("errors that follow from a broken import", () => {
	it("counts the mistake once, and says what stopped every other file", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "Other.es"],
			async ({ directory, stdout, stderr, ready, rebuilt, end }) => {
				await ready()
				save(directory, table("missing"), "Table.es")
				await rebuilt(2)
				save(directory, table("2"), "Table.es")
				await rebuilt(4)
				await end()

				expect(stdout()).toMatch(
					/✖ \S+ {2}Main\.es {2}1 error · Table\.es did not compile\n/,
				)
				expect(stdout()).toMatch(
					/✖ \S+ {2}Other\.es {2}not built · Table\.es did not compile\n/,
				)
				expect(countOf(stderr(), "'missing' is not declared")).toBe(1)
				expect(stderr()).not.toContain("dependency-has-errors")
				expect(countOf(stdout(), "did not compile")).toBe(2)
			},
		)
	})

	for (let entries of [["Main.es"], ["Main.es", "Other.es"]]) {
		it(`folds them in the first build of ${entries.join(" and ")}`, async () => {
			await inPipes(
				{ ...files, "Table.es": table("missing") },
				["watch", ...entries],
				async ({ stdout, stderr, ready, end }) => {
					await ready()
					await end()

					expect(stdout()).toContain(
						"1 error · Table.es did not compile",
					)
					expect(countOf(stdout(), "not built")).toBe(
						entries.length - 1,
					)
					expect(stderr()).toContain("'missing' is not declared")
					expect(stderr()).not.toContain("dependency-has-errors")
				},
			)
		})
	}

	// The whole list, since an error dropped by mistake would leave no trace.
	it("keeps every error but the ones it folds", async () => {
		await withFiles(
			{
				...files,
				"Table.es": table("missing"),
				"Main.es": reader("Table.es", "rows", "main").replace(
					"= rows",
					"= absent",
				),
			},
			async (directory) => {
				let outcomes = await Promise.all(
					["Main.es", "Other.es"].map((fileName) =>
						compileFile({
							inputFileName: path.join(directory, fileName),
							outputFileName: null,
							minify: false,
							sourcemap: false,
						}),
					),
				)
				let [main, other] = foldFollowOnErrors(
					attributeDiagnostics(outcomes),
				)
				let errors = (folded: CompileOutcome) =>
					folded.diagnostics
						.filter(({ severity }) => severity === "error")
						.map(({ message }) => message)
				let names = (folded: CompileOutcome) =>
					folded.brokenBy?.map((fileName) => path.basename(fileName))

				expect(errors(main!)).toEqual([
					"'missing' is not declared",
					"'absent' is not declared",
				])
				expect(names(main!)).toEqual(["Table.es"])
				expect(errors(other!)).toEqual([])
				expect(names(other!)).toEqual(["Table.es", "Main.es"])
				expect(other!.ok).toBe(false)
			},
		)
	})

	it("keeps an error whose cause it can not find", async () => {
		await withFiles(
			{ ...files, "Table.es": table("missing") },
			async (directory) => {
				let outcome = await compileFile({
					inputFileName: path.join(directory, "Main.es"),
					outputFileName: null,
					minify: false,
					sourcemap: false,
				})
				let alone = {
					...outcome,
					modules: outcome.modules.slice(-1),
					diagnostics: outcome.modules.at(-1)!.diagnostics,
				}

				expect(foldFollowOnErrors([alone])).toEqual([alone])
			},
		)
	})
})

describe("why a rebuild starts", () => {
	it("names the saved file before the builds it causes", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "Other.es"],
			async ({ directory, stdout, ready, rebuilt, end }) => {
				await ready()
				expect(stdout()).not.toContain("changed →")

				save(directory, table("2"), "Table.es")
				await rebuilt(2)
				save(directory, `${files["Other.es"]}\n`, "Other.es")
				await rebuilt(3)
				await end()

				expect(stdout()).toMatch(
					/✎ Table\.es changed → rebuilding Main\.es and Other\.es\n {2}✔ \S+ {2}Main\.es/,
				)
				expect(stdout()).toMatch(
					/✎ Other\.es changed\n {2}✔ \S+ {2}Other\.es/,
				)
			},
		)
	})

	// The second save lands while the first one builds, or right after it.
	it("names a file that is saved during a build", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "Other.es"],
			async ({ directory, stdout, ready, rebuilt, end }) => {
				await ready()
				save(directory, table("2"), "Table.es")
				await until(
					() => stdout().includes("Table.es changed"),
					"the first change",
				)
				save(directory, `${files["Other.es"]}\n`, "Other.es")
				await rebuilt(3)
				await end()

				expect(stdout()).toMatch(/✎ Other\.es changed\n/)
			},
		)
	})

	it("says nothing about it under `--quiet`", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "--quiet"],
			async ({ directory, stdout, ready, rebuilt, end }) => {
				await ready()
				save(directory, table("2"), "Table.es")
				await rebuilt(1)
				await end()

				expect(stdout()).not.toContain("✎")
			},
		)
	})
})

const watching = [process.execPath, binary, "watch", "--color", "never"]

describe("the verdict in the tab's title", () => {
	// Every title a tab was given, and the one it is left with. The tab starts out
	// as the shell's.
	function titlesIn(output: string): { given: Array<string>; last: string } {
		let given: Array<string> = []
		let saved: Array<string> = []
		let last = "zsh"

		for (let [sequence, title] of output.matchAll(
			// oxlint-disable-next-line no-control-regex
			/\x1b\[2[23];0t|\x1b\]2;(.*?)\x1b\\/g,
		)) {
			if (title !== undefined) {
				given.push(title)
				last = title
			} else if (sequence === "\x1b[22;0t") {
				saved.push(last)
			} else {
				last = saved.pop() ?? last
			}
		}

		return { given, last }
	}

	const env = { ESSENCE_CLI_CACHE: path.join(caches, "bundles") }

	for (let [name, leave, status] of [
		["q", ({ type }) => type("q"), 0],
		["Ctrl+C", ({ type }) => type("\x03"), 0],
		["SIGINT", ({ signal }) => signal("SIGINT"), 0],
		["SIGTERM", ({ signal }) => signal("SIGTERM"), 143],
	] as Array<[string, (screen: Screen) => void, number]>) {
		it(`follows the builds, and ${name} gives the old one back`, async () => {
			await withFiles(
				{ ...files, "Table.es": table("missing") },
				async (directory) => {
					await onTerminal(
						[...watching, "Main.es"],
						{ cwd: directory, columns: 120, env },
						async (screen) => {
							await screen.until(KEYS)
							save(directory, table("1"), "Table.es")
							await screen.until(REBUILT)
							leave(screen)

							expect(await screen.exitCode).toBe(status)
							expect(titlesIn(screen.text())).toEqual({
								given: [
									`✖ 1 error · essence watch · ${path.basename(directory)}`,
									`✔ essence watch · ${path.basename(directory)}`,
									"",
								],
								last: "zsh",
							})
						},
					)
				},
			)
		})
	}

	it("gives the old one back after a crash", async () => {
		let script = [
			`import { createTabTitle } from ${JSON.stringify(
				fileURLToPath(import.meta.resolve("../tabTitle")),
			)}`,
			"let title = createTabTitle({",
			"	capabilities: { tabTitle: true },",
			"	terminal: { stderr: process.stderr },",
			"})",
			'title.set("one")',
			'throw new Error("a crash")',
		].join("\n")

		await onTerminal(
			[process.execPath, "-e", script],
			{},
			async ({ exitCode, text }) => {
				expect(await exitCode).toBe(1)
				expect(text()).toContain("a crash")
				expect(titlesIn(text())).toEqual({
					given: ["one", ""],
					last: "zsh",
				})
			},
		)
	})

	it("sends none into a pipe, even when it is asked for", async () => {
		await inPipes(
			files,
			["watch", "Main.es"],
			async ({ stdout, stderr, ready, end }) => {
				await ready()
				await end()

				expect(stdout() + stderr()).not.toContain("\x1b")
			},
			{ ESSENCE_TAB_TITLE: "1" },
		)
	})

	it("stays the shell's once it is given back", () => {
		let written = ""
		let title = createTabTitle({
			capabilities: { tabTitle: true },
			terminal: {
				stderr: { write: (text: string) => (written += text) },
			},
		} as unknown as Parameters<typeof createTabTitle>[0])

		title.set("one")
		title.restore()
		title.set("two")
		title.restore()

		expect(titlesIn(written)).toEqual({ given: ["one", ""], last: "zsh" })
	})

	it("drops the control characters of a folder's name", () => {
		let written = ""
		let title = createTabTitle({
			capabilities: { tabTitle: true },
			terminal: {
				stderr: { write: (text: string) => (written += text) },
			},
		} as unknown as Parameters<typeof createTabTitle>[0])

		title.set("a\x1b\\b\x07c")
		title.restore()

		expect(titlesIn(written).given[0]).toBe("a\\bc")
	})

	it("says what each verdict needs a reader to know", () => {
		let titleOf = (
			verdict: "worked" | "failed" | "lookHere",
			errors: number,
			warnings: number,
			unicode = true,
		) =>
			watchTitle(buildResult({ verdict, errors, warnings }), "watch", {
				configuration: { root: "/work/league" },
				programName: "essence",
				theme: createTheme(false, unicode),
			} as Parameters<typeof watchTitle>[2])

		expect(titleOf("worked", 0, 0)).toBe("✔ essence watch · league")
		expect(titleOf("failed", 2, 1)).toBe(
			"✖ 2 errors · essence watch · league",
		)
		expect(titleOf("lookHere", 0, 1)).toBe(
			"⚠ 1 warning · essence watch · league",
		)
		expect(titleOf("worked", 0, 0, false)).toBe("+ essence watch * league")
	})
})

describe("desktop notifications", () => {
	// The texts of every OSC 9 that is not the progress bar's.
	function notificationsIn(output: string): Array<string> {
		return [
			...output.matchAll(
				// oxlint-disable-next-line no-control-regex
				/\x1b\]9;(?!4;)(.*?)\x1b\\/g,
			),
		].map((match) => match[1]!)
	}

	// Breaks a working build twice over, repairs it twice over, and quits.
	async function session(flags: Array<string>): Promise<{
		output: string
		project: string
	}> {
		return withFiles(files, (directory) =>
			onTerminal(
				[...watching, "Main.es", ...flags],
				{
					cwd: directory,
					columns: 120,
					env: {
						ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
						TERM_PROGRAM: "WezTerm",
					},
				},
				async (screen) => {
					await screen.until(KEYS)

					for (let rows of ["missing", "absent", "2", "3"]) {
						save(directory, table(rows), "Table.es")
						await screen.until(REBUILT)
					}

					screen.type("q")
					await screen.exitCode

					return {
						output: screen.text(),
						project: path.basename(directory),
					}
				},
			),
		)
	}

	it("sends one when the build breaks and one when it works again", async () => {
		let { output, project } = await session(["--notify"])

		expect(notificationsIn(output)).toEqual([
			`essence watch · ${project}: Build failed, 1 error`,
			`essence watch · ${project}: Build successful`,
		])
	})

	it("sends none unless it is asked to", async () => {
		expect(notificationsIn((await session([])).output)).toEqual([])
	})

	it("sends none into a pipe, even when it is asked to", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "--notify"],
			async ({ directory, stdout, stderr, ready, rebuilt, end }) => {
				await ready()
				save(directory, table("missing"), "Table.es")
				await rebuilt(1)
				await end()

				expect(stdout() + stderr()).not.toMatch(
					// oxlint-disable-next-line no-control-regex
					/[\x07\x1b]/,
				)
			},
			{ ESSENCE_NOTIFICATIONS: "bell" },
		)
	})

	it("stays silent while the result repeats, and after the first build", () => {
		let sent = (verdicts: Array<"worked" | "failed" | "lookHere">) => {
			let count = 0
			let notify = createNotifier(
				{
					capabilities: { notifications: "bell" },
					configuration: { root: "/work/league" },
					options: { notify: true },
					programName: "essence",
					terminal: { stderr: { write: () => (count += 1) } },
					theme: createTheme(false, true),
				} as unknown as Parameters<typeof createNotifier>[0],
				"watch",
			)

			return verdicts.map((verdict, index) => {
				let before = count

				// Another number of errors is still the same result.
				notify(buildResult({ verdict, errors: index, warnings: 0 }))

				return count - before
			})
		}

		expect(sent(["failed", "failed", "worked", "worked"])).toEqual([
			0, 0, 1, 0,
		])
		expect(sent(["worked", "lookHere", "failed", "lookHere"])).toEqual([
			0, 0, 1, 1,
		])
	})

	it("keeps a folder's name from breaking a sequence", () => {
		let sequence = (protocol: NotificationProtocol) =>
			notificationSequence(protocol, {
				title: "watch · a;b\x07\x1b",
				body: "Build failed",
			})

		expect(sequence("osc9")).toBe("\x1b]9;watch · a;b: Build failed\x1b\\")
		expect(sequence("osc777")).toBe(
			"\x1b]777;notify;watch · a,b;Build failed\x1b\\",
		)
		expect(sequence("bell")).toBe("\x07")
	})
})

describe("how a whole session stands", () => {
	const compile = (directory: string, fileName: string) =>
		compileFile({
			inputFileName: path.join(directory, fileName),
			outputFileName: null,
			minify: false,
			sourcemap: false,
		})

	it("counts a shared file once, whenever its entries were built", async () => {
		await withFiles(
			{ ...files, "Table.es": table("missing") },
			async (directory) => {
				let session = createSessionRecord()

				for (let fileName of ["Main.es", "Other.es"]) {
					session.record(
						foldFollowOnErrors([
							await compile(directory, fileName),
						]),
					)
				}

				expect(session.state()).toEqual({
					verdict: "failed",
					errors: 1,
					warnings: 0,
				})
			},
		)
	})

	it("stays failed while one entry is, whatever else builds", async () => {
		await withFiles(
			{ "Broken.es": table("missing"), "Fine.es": table("1") },
			async (directory) => {
				let session = createSessionRecord()

				session.record([await compile(directory, "Broken.es")])
				session.record([await compile(directory, "Fine.es")])
				expect(session.state().verdict).toBe("failed")

				save(directory, table("1"), "Broken.es")
				session.record([await compile(directory, "Broken.es")])
				expect(session.state()).toEqual({
					verdict: "worked",
					errors: 0,
					warnings: 0,
				})
			},
		)
	})
})

describe("ending a session with SIGTERM", () => {
	function isRunning(id: number): boolean {
		try {
			return process.kill(id, 0)
		} catch {
			return false
		}
	}

	// In pipes, since a terminal that closes ends the program by itself.
	it("stops the program it runs", async () => {
		await inPipes(
			{
				"forever.js":
					"export function stay() { setInterval(() => {}, 1000); return String(process.pid) }\n",
				"Main.es": program("id {stay()}.").replace(
					"\tfrom host { terminal }\n",
					'\tfrom host { terminal }\n\tfrom javascript "./forever.js" {\n\t\tstay() -> String\n\t}\n',
				),
			},
			["watch", "--execute", "Main.es"],
			async ({ stdout, signal }) => {
				await until(() => /id \d+\./.test(stdout()), "the program's id")

				let id = Number(/id (\d+)\./.exec(stdout())![1])

				try {
					expect(await signal("SIGTERM")).toBe(143)
					await until(() => !isRunning(id), "the program's end")
				} finally {
					if (isRunning(id)) {
						process.kill(id, "SIGKILL")
					}
				}
			},
		)
	})
})

describe("the status line", () => {
	const SIZE = { rows: 24, columns: 90 }
	const WORKED = "BUILD SUCCESSFUL"
	const FAILED = "BUILD FAILED"

	type Session = Screen & {
		directory: string
		// What a terminal shows of all that was written.
		lines: () => Array<string>
		window: () => Array<string>
		// Resizes the window and the terminal that shows it.
		turn: (size: typeof SIZE) => Promise<void>
		// Resolves once the status says these words.
		shows: (words: string) => Promise<void>
	}

	async function session<Value>(
		sources: Record<string, string>,
		commandLine: Array<string>,
		body: (session: Session) => Promise<Value>,
		size = SIZE,
		variables: Record<string, string> = {},
	): Promise<Value> {
		return withFiles(sources, (directory) =>
			onTerminal(
				[process.execPath, binary, ...commandLine, "--color", "never"],
				{
					...size,
					cwd: directory,
					env: {
						ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
						ESSENCE_RESULTS_CACHE: path.join(caches, "results"),
						...variables,
					},
				},
				(screen) => {
					let resized: { at: number; to: typeof SIZE } | null = null
					let shown = () => {
						let terminal = emulateTerminal(size)
						let text = screen.text()

						terminal.write(text.slice(0, resized?.at))

						if (resized !== null) {
							terminal.resize(resized.to)
							terminal.write(text.slice(resized.at))
						}

						return terminal
					}

					return body({
						...screen,
						directory,
						lines: () => shown().lines(),
						window: () => shown().window(),
						turn: async (to) => {
							let at = screen.text().length

							resized = { at, to }
							screen.resize(to)
							await screen.when(() =>
								screen.text().slice(at).includes("\x1b[?2026l"),
							)
						},
						shows: (words) =>
							screen.when(() =>
								statusIn(shown().lines()).includes(words),
							),
					})
				},
			),
		)
	}

	// The lines that stand at the bottom, under the blank one.
	const statusIn = (lines: Array<string>): string =>
		lines.slice(lines.lastIndexOf("") + 1).join("\n")

	const badges = (lines: Array<string>): Array<string> =>
		lines.filter((line) =>
			/BUILD (SUCCESSFUL|FAILED)|TESTS (PASSED|FAILED)/.test(line),
		)

	it("says how the session stands, when it built, and the keys", () => {
		let status = (
			verdict: "worked" | "failed" | "lookHere",
			keys: boolean,
			unicode = true,
			words: VerdictWords = verdicts.build,
		) => {
			let theme = createTheme(false, unicode)

			return renderWatchStatus(
				{ verdict, ranAt: "10:43:35" },
				{ words, again: "rebuild" },
				{ theme, palette: createPalette(theme) } as ReportContext,
				keys,
			)
		}

		expect(status("worked", true)).toBe(
			"  BUILD SUCCESSFUL  10:43:35  r rebuild · c clear · q quit",
		)
		expect(status("lookHere", false)).toBe("  BUILD SUCCESSFUL  10:43:35")
		expect(status("lookHere", false, true, verdicts.test)).toBe(
			"  NO TESTS RAN  10:43:35",
		)
		expect(status("failed", true, false)).toBe(
			"  BUILD FAILED  10:43:35  r rebuild * c clear * q quit",
		)
	})

	it("stays one line under the log, and leaves the log behind", async () => {
		await session(files, ["watch", "Main.es"], async (shown) => {
			await shown.shows(WORKED)
			expect(shown.lines().at(-1)).toMatch(
				/^ +BUILD SUCCESSFUL +\d\d:\d\d:\d\d {2}r rebuild · c clear · q quit$/,
			)
			expect(shown.lines().at(-2)).toBe("")

			save(shown.directory, table("missing"), "Table.es")
			await shown.shows(FAILED)
			save(shown.directory, table("2"), "Table.es")
			await shown.shows(WORKED)

			let lines = shown.lines()

			expect(badges(lines)).toHaveLength(1)
			expect(lines.join("\n")).not.toContain(FOOTER)
			expect(lines.join("\n")).toMatch(
				/✖ \S+ {2}Main\.es {2}1 error · Table\.es did not compile\n {2}✎ Table\.es changed → rebuilding Main\.es\n {2}✔ \S+ {2}Main\.es → Main\.js .*\n\n +BUILD SUCCESSFUL/,
			)

			shown.type("q")
			expect(await shown.exitCode).toBe(0)
			expect(badges(shown.lines())).toEqual([])
			expect(shown.lines().at(-1)).toContain("Main.es → Main.js")
		})
	})

	it("fits a window that is resized, and takes no line of the log", async () => {
		await session(files, ["watch", "Main.es"], async (shown) => {
			await shown.shows(WORKED)

			let log = shown.lines().slice(0, 3).join("")

			await shown.turn({ rows: 24, columns: 40 })

			let lines = shown.lines()

			expect(badges(lines)).toHaveLength(1)
			expect(lines.at(-1)!.length).toBe(40)
			expect(lines.at(-1)).toEndWith("…")
			expect(lines.slice(0, -2).join("")).toBe(log)

			save(shown.directory, table("missing"), "Table.es")
			await shown.shows(FAILED)
			expect(badges(shown.lines())).toHaveLength(1)
		})
	})

	it("stays whole under a report taller than the screen", async () => {
		await session(
			files,
			["watch", "Main.es"],
			async (shown) => {
				await shown.shows(WORKED)
				save(
					shown.directory,
					table("[one, two, three, four]"),
					"Table.es",
				)
				await shown.shows(FAILED)

				let lines = shown.lines()

				expect(badges(lines)).toHaveLength(1)
				expect(shown.window()).toHaveLength(8)

				for (let name of ["one", "two", "three", "four"]) {
					expect(
						countOf(lines.join("\n"), `'${name}' is not declared`),
					).toBe(1)
				}
			},
			{ rows: 8, columns: 90 },
		)
	})

	it("comes back after a clear", async () => {
		await session(files, ["watch", "--clear", "Main.es"], async (shown) => {
			await shown.shows(WORKED)
			save(shown.directory, table("missing"), "Table.es")
			await shown.shows(FAILED)
			expect(shown.window().join("\n")).not.toContain("essence watch")
			expect(badges(shown.window())).toHaveLength(1)

			// The log goes, and the status line is all that is left.
			shown.type("c")
			await shown.when(
				() => shown.window().filter((line) => line !== "").length === 1,
			)
			expect(badges(shown.window())).toHaveLength(1)
		})
	})

	// A program that writes without ending its line, until a signal ends it.
	const staying = {
		"forever.js":
			"export function stay() { setInterval(() => {}, 1000); process.stdout.write(`id ${process.pid}.`); return 0 }\n",
		"Main.es": [
			"import {",
			'\tfrom javascript "./forever.js" {',
			"\t\tstay() -> Integer",
			"\t}",
			"}",
			"",
			"implementation {",
			"\tconstant started = stay()",
			"}",
			"",
			"export {",
			"\tstarted",
			"}",
			"",
		].join("\n"),
	}

	it("is a line of the log while a program runs, and then comes back", async () => {
		await session(staying, ["watch", "-e", "Main.es"], async (shown) => {
			let running = /^id (\d+)\.$/
			let runs = () => running.test(shown.lines().at(-1) ?? "")

			await shown.when(runs)

			let lines = shown.lines()

			// The badge, a blank line, and the output of the program.
			expect(lines.at(-3)).toContain(WORKED)
			expect(lines.at(-2)).toBe("")
			expect(badges(lines)).toHaveLength(1)

			// The program goes on when a build fails, so the status is no fixed line.
			save(shown.directory, `${staying["Main.es"]}broken\n`)
			await shown.shows(FAILED)
			save(shown.directory, staying["Main.es"])
			await shown.when(runs)
			expect(badges(shown.lines())).toHaveLength(3)

			let id = Number(running.exec(shown.lines().at(-1)!)![1])

			process.kill(id, "SIGTERM")
			await shown.shows(WORKED)
			// Only the last program ended by itself. The save stopped the first one.
			expect(shown.lines().join("\n")).toMatch(
				new RegExp(
					`\nid ${id}\\.\n  ✖ stopped by SIGTERM after \\S+ m?s\n\n +BUILD SUCCESSFUL`,
				),
			)
			expect(countOf(shown.lines().join("\n"), "stopped by")).toBe(1)
			expect(badges(shown.lines())).toHaveLength(4)

			shown.type("q")
			expect(await shown.exitCode).toBe(0)
			expect(badges(shown.lines())).toHaveLength(3)
		})
	})

	// A runtime that ends puts back the terminal mode it started in, which is the raw
	// mode of the session. This one takes a moment, so it could end after `watch`.
	it("leaves the shell a terminal that reads lines after SIGTERM", async () => {
		let sources = {
			...staying,
			"forever.js": staying["forever.js"].replace(
				"setInterval(() => {}, 1000);",
				'setInterval(() => {}, 1000); process.on("SIGTERM", () => setTimeout(() => process.exit(), 300));',
			),
		}

		await withFiles(sources, (directory) =>
			onTerminal(
				[
					"/bin/sh",
					"-c",
					// The mode is read once the program is gone.
					'"$@"; while kill -0 "$(cat program.txt)" 2>/dev/null; do sleep 0.05; done; stty -a',
					"sh",
					...watching,
					"-e",
					"Main.es",
				],
				{
					...SIZE,
					cwd: directory,
					env: { ESSENCE_CLI_CACHE: path.join(caches, "bundles") },
				},
				async (screen) => {
					let running = () => /id (\d+)\./.exec(screen.text())

					await screen.when(() => running() !== null)

					let id = running()![1]!
					// The shell started `watch`, so its id is known only to its program.
					let parent = Bun.spawnSync(["ps", "-o", "ppid=", "-p", id])

					writeFileSync(path.join(directory, "program.txt"), id)
					process.kill(Number(parent.stdout.toString()), "SIGTERM")
					await screen.exitCode

					expect(screen.text()).toMatch(/\sicanon\b/)
					expect(screen.text()).not.toContain("-icanon")
				},
			),
		)
	})

	it("says how a program ended, in the words of `run`", async () => {
		const ends = (line: string): Record<string, string> => ({
			"end.js": `export function end() { ${line}; return 0 }\n`,
			"Main.es": staying["Main.es"]
				.replaceAll("stay()", "end()")
				.replace("./forever.js", "./end.js"),
		})

		for (let [line, said] of [
			["", "✔ exited 0 after"],
			["process.exit(3)", "✖ exited 3 after"],
		] as const) {
			await inPipes(
				ends(line),
				["watch", "-e", "Main.es"],
				async ({ stdout, stderr, end }) => {
					await until(() => stderr().includes(said), said)
					await end()

					expect(countOf(stderr(), " after ")).toBe(1)
					expect(stdout()).toBe("")
				},
			)
		}

		await inPipes(
			ends("process.stdout.write('ran')"),
			["watch", "-e", "Main.es", "--quiet"],
			async ({ stdout, stderr, end }) => {
				await until(() => stdout() === "ran", "the program")
				await end()

				expect(stderr()).not.toContain(" after ")
			},
		)
	})

	it("is not in a pipe, which gets the log alone", async () => {
		await inPipes(
			files,
			["watch", "Main.es"],
			async ({ directory, stdout, stderr, ready, rebuilt, end }) => {
				await ready()
				save(directory, table("2"), "Table.es")
				await rebuilt(1)
				await end()

				expect(stderr()).toBe("")
				expect(
					stdout()
						.replace(/\d\d:\d\d:\d\d/, "TIME")
						.replace(/(→ Main\.js).*/g, "$1"),
				).toBe(
					[
						"",
						"  essence watch · Main.es",
						"  ✔ Main.es → Main.js",
						"  · watching for changes",
						"  ✎ Table.es changed → rebuilding Main.es",
						"  ✔ TIME  Main.es → Main.js",
						"",
					].join("\n"),
				)
			},
		)
	})

	describe("of `test --watch`", () => {
		const PASSED = "TESTS PASSED"
		const TESTS_FAILED = "TESTS FAILED"
		const tests = (name: string, value: number): string =>
			`import {\n\tfrom "./Table.es" { rows }\n}\n\ntests {\n\ttest "${name}" {\n\t\texpect rows::is(${value})\n\t}\n}\n`
		const project = {
			"Table.es": table("1"),
			"Main.tests.es": tests("main", 1),
			"Other.tests.es": tests("other", 1),
		}
		// The text of the sequences that match, in order.
		const given = (output: string, pattern: RegExp): Array<string> =>
			[...output.matchAll(pattern)].map((match) => match[1]!)

		it("follows the tests in the line, the title and the notifications", async () => {
			await session(
				project,
				["test", "--watch", "--notify"],
				async (shown) => {
					let folder = path.basename(shown.directory)

					await shown.shows(PASSED)
					expect(shown.lines().at(-2)).toMatch(
						/^ +TESTS PASSED +ran 2 files · \d\d:\d\d:\d\d$/,
					)
					expect(shown.lines().at(-1)).toBe(
						"  t test · p file · r re-run · c clear · q quit",
					)
					expect(shown.lines().at(-3)).toBe("")
					expect(shown.lines().join("\n")).not.toContain("✎")

					// Both tests fail, then neither file compiles, then all is well.
					save(shown.directory, table("2"), "Table.es")
					await shown.shows(TESTS_FAILED)
					expect(shown.lines().join("\n")).toContain(
						"✎ Table.es changed → re-running Main.tests.es and Other.tests.es",
					)

					let before = shown.text().length

					save(shown.directory, table("missing"), "Table.es")
					await shown.when(
						() =>
							shown.text().slice(before).includes("1 error") &&
							statusIn(shown.lines()).includes(TESTS_FAILED),
					)

					let broken = shown.window().join("\n")

					expect(countOf(broken, "'missing' is not declared")).toBe(1)
					expect(broken).not.toContain("dependency-has-errors")
					expect(broken).toMatch(
						/^ {2}2 failed · 2 from an earlier run · 2 files did not compile · \d/m,
					)
					expect(broken).toContain(
						"Main.tests.es did not compile, because of Table.es — showing the last run",
					)
					expect(broken).toContain(
						"Other.tests.es did not compile, because of Table.es",
					)

					save(shown.directory, table("1"), "Table.es")
					await shown.shows(PASSED)
					expect(badges(shown.window())).toHaveLength(1)

					shown.type("q")
					expect(await shown.exitCode).toBe(0)
					expect(badges(shown.lines())).toEqual([])
					expect(
						given(
							shown.text(),
							// oxlint-disable-next-line no-control-regex
							/\x1b\]2;(.*?)\x1b\\/g,
						),
					).toEqual([
						`✔ essence test · ${folder}`,
						`✖ 2 failed · essence test · ${folder}`,
						// The two failures are from before, so only the error counts.
						`✖ 1 error · essence test · ${folder}`,
						`✔ essence test · ${folder}`,
						"",
					])
					expect(shown.text()).toContain("\x1b[23;0t")
					expect(
						given(
							shown.text(),
							// oxlint-disable-next-line no-control-regex
							/\x1b\]9;(?!4;)(.*?)\x1b\\/g,
						),
					).toEqual([
						`essence test · ${folder}: 2 tests failed`,
						`essence test · ${folder}: Tests passed`,
					])
				},
				{ rows: 60, columns: 110 },
				{ TERM_PROGRAM: "WezTerm" },
			)
		})

		it("stays failed while another file does not compile", async () => {
			await session(
				{
					...project,
					"Other.tests.es": tests("other", 1).replace(
						"rows::",
						"absent::",
					),
				},
				["test", "--watch"],
				async (shown) => {
					await shown.shows(TESTS_FAILED)
					save(
						shown.directory,
						`${project["Main.tests.es"]}\n`,
						"Main.tests.es",
					)
					await shown.when(
						() =>
							shown
								.lines()
								.join("\n")
								.includes("Main.tests.es changed") &&
							statusIn(shown.lines()).includes(TESTS_FAILED),
					)

					// A file that is gone no longer counts.
					rmSync(path.join(shown.directory, "Other.tests.es"))
					await shown.shows(PASSED)
				},
			)
		})

		it("keeps what a test left running off the line", async () => {
			const late = [
				'console.log("late log")',
				'process.stdout.write("late out")',
				'process.stderr.write("late err\\n")',
				'console.error("late error")',
			]

			await session(
				{
					"late.js": `export function start() {\n\tprocess.stdout.write("loading")\n\tsetTimeout(() => { ${late.join("; ")} }, 300)\n\treturn 1\n}\n`,
					"Main.tests.es": [
						"import {",
						'\tfrom javascript "./late.js" {',
						"\t\tstart() -> Integer",
						"\t}",
						"}",
						"",
						"implementation {",
						"\tconstant started = start()",
						"}",
						"",
						'tests {\n\ttest "starts" {\n\t\texpect started::is(1)\n\t}\n}',
						"",
					].join("\n"),
				},
				["test", "--watch"],
				async (shown) => {
					await shown.shows(PASSED)
					await shown.when(() => shown.lines().includes("late error"))

					let lines = shown.lines()

					expect(lines).toContain("loading")
					expect(
						lines.filter((line) => line.startsWith("late")),
					).toEqual([
						"late log",
						"late out",
						"late err",
						"late error",
					])
					expect(statusIn(lines)).toContain(PASSED)
					expect(badges(lines)).toHaveLength(1)
				},
			)
		})

		for (let [name, leave, status] of [
			["Ctrl+C", (shown) => shown.type("\x03"), 0],
			["SIGTERM", (shown) => shown.signal("SIGTERM"), 143],
		] as Array<[string, (shown: Session) => void, number]>) {
			it(`goes on ${name}, and the title with it`, async () => {
				await session(project, ["test", "--watch"], async (shown) => {
					await shown.shows(PASSED)
					leave(shown)

					expect(await shown.exitCode).toBe(status)
					expect(badges(shown.lines())).toEqual([])
					expect(shown.text()).toEndWith("\x1b[23;0t")
				})
			})
		}

		it("is not in a pipe, which gets the log alone", async () => {
			await inPipes(
				project,
				["test", "--watch"],
				async ({ directory, stdout, stderr, ready, end }) => {
					await ready()
					save(directory, table("2"), "Table.es")
					await until(
						() => /0 passed|2 failed/.test(stdout()),
						"the second run",
					)
					await end()

					expect(countOf(stdout(), FOOTER)).toBe(1)
					expect(stdout()).toContain(
						"✎ Table.es changed → re-running Main.tests.es and Other.tests.es",
					)
					// No status line holds the badge here, so each run ends with its own.
					expect(
						badges(stdout().split("\n")).map((line) =>
							line.replace(/ · .*/, ""),
						),
					).toEqual([
						"  TESTS PASSED  2 passed",
						"  TESTS FAILED  2 failed",
					])
					expect(stdout() + stderr()).not.toContain("\x1b")
				},
			)
		})

		it("is not beside the events of `--json`, and nor is a sequence", async () => {
			await session(
				project,
				["test", "--watch", "--json", "--notify"],
				async (shown) => {
					await shown.until('"run-end"')
					save(shown.directory, table("missing"), "Table.es")
					await shown.until('"run-end"')
					shown.type("q")
					await shown.exitCode

					// Every error is there for a tool, in the events and on stderr, which
					// this terminal shows together.
					expect(countOf(shown.text(), "dependency-has-errors")).toBe(
						4,
					)
					expect(badges(shown.text().split("\n"))).toEqual([])
					expect(shown.text()).not.toMatch(
						// oxlint-disable-next-line no-control-regex
						/[\x07\x1b]/,
					)
				},
				{ rows: 40, columns: 400 },
			)
		})

		it("says that no test ran, until one does", async () => {
			await session(
				project,
				["test", "--watch", "--filter", "later"],
				async (shown) => {
					await shown.shows("NO TESTS RAN")
					expect(shown.lines().join("\n")).not.toContain(PASSED)
					expect(shown.text()).toContain(
						"⚠ no tests ran · essence test ·",
					)

					save(shown.directory, tests("later", 1), "Main.tests.es")
					await shown.shows(PASSED)
				},
			)
		})

		it("starts without tests, and runs the first one that appears", async () => {
			await session({}, ["test", "--watch"], async (shown) => {
				await shown.shows("NO TESTS RAN")
				expect(shown.lines().join("\n")).toContain(
					"\n  no tests yet under the working directory",
				)
				expect(shown.lines().join("\n")).not.toContain("0 passed")

				// Its import goes first, so no run sees the one without the other.
				save(shown.directory, table("1"), "Table.es")
				save(shown.directory, tests("first", 1), "First.tests.es")
				await shown.shows(PASSED)

				rmSync(path.join(shown.directory, "First.tests.es"))
				await shown.shows("NO TESTS RAN")
				shown.type("q")
				expect(await shown.exitCode).toBe(0)
			})
		})

		// A baseline of a nanosecond is never held, and one of ten seconds always is.
		it("says what the benchmarks came to", async () => {
			let baseline = (nanoseconds: number) =>
				`benchmark "reads"\n\t${nanoseconds} ns\n`
			let stored = "__benchmarks__/Reads.tests.es.bench"

			await session(
				{
					"Reads.tests.es":
						'tests {\n\tbenchmark "reads" {\n\t\texpect 2::is(2)\n\t}\n}\n',
					[stored]: baseline(1),
				},
				["test", "--watch", "--bench"],
				async (shown) => {
					await shown.shows("BENCHMARKS FAILED")
					save(shown.directory, baseline(10_000_000_000), stored)
					shown.type("r")
					await shown.shows("BENCHMARKS PASSED")
					shown.type("q")
					expect(await shown.exitCode).toBe(0)
				},
			)
		})

		it("waits for the first test in a pipe too", async () => {
			await inPipes(
				{ "src/Table.es": table("1") },
				["test", "--watch", "src"],
				async ({ directory, stdout, stderr, ready, end }) => {
					await ready()
					expect(stdout()).toContain(
						"NO TESTS RAN  no tests yet in src",
					)

					save(directory, tests("first", 1), "src/First.tests.es")
					await until(
						() => stdout().includes("1 passed"),
						"the first test",
					)
					await end()

					expect(stdout()).toContain("✎ src/First.tests.es")
					expect(stdout()).toContain("TESTS PASSED  1 passed")
					expect(stdout() + stderr()).not.toContain("\x1b")
				},
			)
		})

		it("says what failed, and that nothing ran", () => {
			const compiles = {
				verdict: "worked",
				errors: 0,
				warnings: 0,
			} as const
			const broken = {
				verdict: "failed",
				errors: 2,
				warnings: 0,
			} as const

			expect(testResult({ passed: 3, failed: 0 }, compiles)).toEqual({
				verdict: "worked",
				count: null,
				summary: "Tests passed",
			})
			expect(testResult({ passed: 3, failed: 1 }, compiles)).toEqual({
				verdict: "failed",
				count: "1 failed",
				summary: "1 test failed",
			})
			// The passes may be those of the last run that compiled.
			expect(testResult({ passed: 3, failed: 0 }, broken)).toEqual({
				verdict: "failed",
				count: "2 errors",
				summary: "Tests failed, 2 errors",
			})
			expect(testResult({ passed: 0, failed: 2 }, broken)).toEqual({
				verdict: "failed",
				count: "2 failed, 2 errors",
				summary: "2 tests failed, 2 errors",
			})
			expect(testResult({ passed: 0, failed: 0 }, compiles)).toEqual({
				verdict: "lookHere",
				count: "no tests ran",
				summary: "No tests ran",
			})
			expect(
				testResult({ passed: 3, failed: 0 }, compiles, true),
			).toEqual({
				verdict: "failed",
				count: "coverage too low",
				summary: "Coverage too low",
				words: verdicts.coverage,
			})
			// A failed test is what there is to look at first.
			expect(
				testResult({ passed: 3, failed: 1 }, compiles, true),
			).toEqual(testResult({ passed: 3, failed: 1 }, compiles))
		})
	})
})

describe("giving up a build that runs in workers", () => {
	it("takes its progress off the screen and out of the tab", async () => {
		let screen = emulateTerminal({ rows: 24, columns: 80 })
		let written = ""
		let stream = {
			isTTY: true,
			rows: 24,
			columns: 80,
			write: (text: string) => {
				written += text
				screen.write(text)

				return true
			},
		} as unknown as NodeJS.WriteStream
		let context = createContext(
			{ ...emptyOptions, color: "never" },
			"essence",
			createTerminal(stream, stream, {}),
		)
		let session = new AbortController()
		let before = process.listenerCount("SIGTERM")

		// Workers that are gone never answer, so the run does not settle.
		void runCompilation(
			{
				...context,
				capabilities: { ...context.capabilities, tabProgress: true },
			},
			{
				...modeOf({}),
				inputFileNames: ["A.es", "B.es"],
				outputs: null,
				dispatcher: {
					begin: () => {},
					compile: () => new Promise(() => {}),
					dispose: async () => {},
					size: 2,
					groups: [["A.es"], ["B.es"]],
				},
			},
			{ signal: session.signal },
		)

		await until(() => screen.lines().length > 0, "the progress")
		expect(written).toContain("\x1b]9;4;1;0")
		expect(process.listenerCount("SIGTERM")).toBe(before + 1)

		session.abort()
		expect(screen.lines()).toEqual([])
		expect(written).toContain("\x1b]9;4;0;0")
		expect(process.listenerCount("SIGTERM")).toBe(before)
	})
})

describe("clearing the screen", () => {
	function streamOf(isTTY: boolean): {
		stream: NodeJS.WriteStream
		written: () => string
	} {
		let text = ""

		return {
			stream: {
				isTTY,
				write: (chunk: string) => {
					text += chunk

					return true
				},
			} as unknown as NodeJS.WriteStream,
			written: () => text,
		}
	}

	it("writes to a terminal, and never to a pipe or a CI log", () => {
		let terminal = streamOf(true)
		let pipe = streamOf(false)
		let log = streamOf(true)

		clearScreen(terminal.stream, {})
		clearScreen(pipe.stream, {})
		clearScreen(log.stream, { CI: "true" })

		expect(terminal.written()).toBe("\x1b[2J\x1b[H")
		expect(pipe.written()).toBe("")
		expect(log.written()).toBe("")
	})

	// The log and the codes are on the terminal, the program in the pipe. One clear
	// is the rebuild's, the other the key's.
	it("clears the terminal a running program's log is on", async () => {
		let { screen, piped } = await terminalSession(
			["watch", "--execute", "--clear"],
			{ pipedStdout: true },
		)

		expect(countOf(screen, CLEAR)).toBe(2)
		expect(piped).toBe("first\nthe second\n")
	})

	for (let commandLine of [
		["watch", "--clear"],
		["test", "--watch"],
	]) {
		let name = commandLine.join(" ")

		it(`sends no escape codes into the pipe under \`${name}\``, async () => {
			let { piped } = await terminalSession(commandLine, {
				pipedStdout: true,
			})

			// The status line is on the terminal.
			expect(countOf(piped, FOOTER)).toBe(0)
			expect(piped).not.toContain("\x1b")
		})

		it(`still clears a whole terminal under \`${name}\``, async () => {
			let { screen } = await terminalSession(commandLine, {
				pipedStdout: false,
			})

			expect(countOf(screen, CLEAR)).toBe(2)
		})
	}
})

const ROWS = 60
const COLUMNS = 120

// What a terminal shows once the escape codes are applied. It knows the codes
// the CLI writes without colour, and refuses any other.
function screenOf(output: string): string {
	let screen = emulateTerminal({ rows: ROWS, columns: COLUMNS })

	screen.write(output)

	return screen.window().join("\n")
}

describe("the screen of `essence test --watch`", () => {
	const holds = (name: string): string =>
		`tests {\n\ttest "${name}" {\n\t\texpect 1::is(1)\n\t}\n}\n`
	const broken =
		'tests {\n\ttest "broken" {\n\t\texpect missing::is(1)\n\t}\n}\n'
	const loud = [
		"import {",
		"\tfrom host { terminal }",
		"}",
		"",
		"implementation {",
		'\tterminal::print("the Module loads")',
		"}",
		"",
		holds("loads loudly"),
	].join("\n")

	// Whether the output holds that many runs, and the screen shows the end of one.
	const hasRun = (output: string, count: number): boolean =>
		(output.match(RUN) ?? []).length >= count &&
		(screenOf(output).trimEnd().split("\n").at(-1) ?? "").includes(KEYS)

	// The screen at the end of the first cycle, and after each save's cycle. `before` is
	// the output that the last save came after.
	async function watchSaves(
		files: Record<string, string>,
		saves: Array<[fileName: string, source: string]>,
	): Promise<{ shown: Array<string>; before: string; output: string }> {
		return withFiles(files, (directory) =>
			onTerminal(
				[
					process.execPath,
					binary,
					"test",
					"--watch",
					"--color",
					"never",
				],
				{
					rows: ROWS,
					columns: COLUMNS,
					cwd: directory,
					env: {
						ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
						ESSENCE_RESULTS_CACHE: path.join(caches, "results"),
					},
				},
				async ({ exitCode, text, type, when }) => {
					await when(() => hasRun(text(), 1))

					let before = text()
					let shown = [screenOf(before)]

					for (let [index, [fileName, source]] of saves.entries()) {
						before = text()
						save(directory, source, fileName)
						await when(() => hasRun(text(), index + 2))
						shown.push(screenOf(text()))
					}

					let output = text()

					type("q")
					await exitCode

					return { shown, before, output }
				},
			),
		)
	}

	const screens = async (
		...session: Parameters<typeof watchSaves>
	): Promise<Array<string>> => (await watchSaves(...session)).shown

	it("leaves out a frame that has not ended, with those inside it", () => {
		let [start, end] = ["\x1b[?2026h", "\x1b[?2026l"]
		let whole = `${start}one${end}two`

		expect(wholeFrames(whole)).toBe(whole)
		expect(wholeFrames(`${whole}${start}three`)).toBe(whole)
		expect(wholeFrames(`${whole}${start}three${start}four`)).toBe(whole)
		expect(wholeFrames(`${start}one`)).toBe("")
	})

	// A read can end anywhere, also inside a frame that the terminal does not show yet.
	// This one output stands for every way to cut it.
	it("is never read while a frame is still being written", async () => {
		let { before, output } = await watchSaves({ "Main.tests.es": broken }, [
			["Main.tests.es", holds("is fixed")],
		])
		let early = { raw: 0, whole: 0 }
		let isEarly = (part: string): boolean =>
			hasRun(part, 2) && !screenOf(part).includes("1 passed")

		for (let end = before.length; end <= output.length; end += 1) {
			let part = output.slice(0, end)

			early.raw += isEarly(part) ? 1 : 0
			early.whole += isEarly(wholeFrames(part)) ? 1 : 0
		}

		expect(early.whole).toBe(0)
		// Without an early cut in the raw output, this would prove nothing.
		expect(early.raw).toBeGreaterThan(0)
		expect(hasRun(wholeFrames(output), 2)).toBe(true)
	})

	it("shows why a file did not compile until a save fixes it", async () => {
		let [first, broke, fixed] = await screens(
			{
				"Main.tests.es": holds("stays"),
				"Other.tests.es": holds("is untouched"),
			},
			[
				["Main.tests.es", broken],
				["Main.tests.es", holds("is fixed")],
			],
		)

		expect(first).toContain("2 passed")
		expect(first).not.toContain("did not compile")

		expect(broke).toContain("'missing' is not declared")
		expect(broke).toContain("Main.tests.es did not compile")
		expect(broke).toContain(
			"Main.tests.es did not compile — showing the last run",
		)
		expect(broke).toContain("is untouched")
		expect(broke).toMatch(
			/ 2 passed · 1 from an earlier run · 1 file did not compile · \d/,
		)
		expect(countOf(broke!, "essence test")).toBe(1)

		expect(fixed).toContain("is fixed")
		expect(fixed).not.toContain("is not declared")
		expect(fixed).not.toContain("did not compile")
		expect(countOf(fixed!, "essence test")).toBe(1)
	})

	// Each run clears the screen, so a run that did not touch the file says it again.
	it("keeps showing it while other files are saved", async () => {
		let [, other] = await screens(
			{ "Main.tests.es": broken, "Other.tests.es": holds("is first") },
			[["Other.tests.es", holds("is second")]],
		)

		expect(other).toContain("is second")
		expect(countOf(other!, "'missing' is not declared")).toBe(1)
		expect(other).toContain(
			"Main.tests.es did not compile — its tests did not run",
		)
		expect(other).toMatch(/ 1 passed · 1 file did not compile · \d/)
	})

	it("shows it from the first cycle when every file is broken", async () => {
		let [first, fixed] = await screens({ "Main.tests.es": broken }, [
			["Main.tests.es", holds("is fixed")],
		])

		expect(first).toContain("'missing' is not declared")
		expect(first).toContain(
			"Main.tests.es did not compile — its tests did not run",
		)
		expect(first).toMatch(/^ {2}1 file did not compile · \d/m)
		expect(fixed).toContain("1 passed")
		expect(fixed).not.toContain("did not compile")
	})

	// The header is printed before the tests run, so a long run has no blank screen.
	it("keeps the settings report and what a Module prints as it loads", async () => {
		let [first, second] = await screens(
			{
				"essence.json": '{ "build": { "unknown": 1 } }\n',
				"Main.tests.es": loud,
			},
			[["Main.tests.es", `${loud}\n`]],
		)

		expect(first).toContain('"build.unknown" is not a setting')

		for (let screen of [first!, second!]) {
			expect(countOf(screen, "the Module loads")).toBe(1)
			expect(screen.indexOf("essence test")).toBeLessThan(
				screen.indexOf("the Module loads"),
			)
		}

		expect(second).not.toContain("is not a setting")
	})
})
