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

import type { NotificationProtocol } from "../capabilities"
import { createNotifier, notificationSequence } from "../notifications"
import {
	attributeDiagnostics,
	type CompileOutcome,
	compileFile,
	foldFollowOnErrors,
} from "../pipeline"
import { createTabTitle, watchTitle } from "../tabTitle"
import { clearScreen } from "../terminal"
import { createTheme } from "../theme"
import { createSessionRecord } from "../watchState"
import { emulateTerminal, onTerminal, type Screen, withFiles } from "./harness"

// Which stream a watching command writes to, and where it clears the screen. A
// session is a child process, and every wait is for its output.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-watch-streams-"))

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

const CLEAR = "\x1b[2J"
const FOOTER = "watching for changes"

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
	// Waits for the session to say, for the given time, that it is watching.
	waiting: (count: number) => Promise<void>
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
			[process.execPath, binary, ...commandLine, "--color", "never"],
			{
				cwd: directory,
				env: { ...environment(), ...variables },
				stdin: "ignore",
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
				waiting: (count) =>
					until(
						() => countOf(stdout + stderr, FOOTER) >= count,
						`build ${count} of \`${commandLine.join(" ")}\``,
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
		async ({ directory, stdout, stderr, waiting, end }) => {
			let built = async (count: number, line: string) => {
				await waiting(count)
				await until(
					() => !executes || stdout().includes(line),
					`the line "${line}"`,
				)
			}

			await built(1, "first")
			save(directory, program("the second"))
			await built(2, "the second")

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
		// A save stops the running program, so its line is waited for as well.
		let answered = (count: number, line: string) =>
			until(
				() =>
					countOf(screen + piped(), FOOTER) >= count &&
					(!commandLine.includes("--execute") ||
						(screen + piped()).includes(line)),
				`footer ${count} of \`${commandLine.join(" ")}\``,
			)

		try {
			await answered(1, "first")
			save(directory, program("the second"))
			await answered(2, "the second")
			child.terminal!.write("c")
			await answered(3, "the second")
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
			expect(countOf(stderr, FOOTER)).toBe(2)
			expect(code).toBe(0)
		})
	}

	it("keeps the log of a plain watch on stdout", async () => {
		let { stdout, stderr, code } = await pipedSession(["watch"], false)

		expect(countOf(stdout, "Main.es → Main.js")).toBe(2)
		expect(countOf(stdout, FOOTER)).toBe(2)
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
			async ({ directory, stdout, stderr, waiting, end }) => {
				await waiting(1)
				save(directory, table("missing"), "Table.es")
				await waiting(2)
				save(directory, table("2"), "Table.es")
				await waiting(3)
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
				async ({ stdout, stderr, waiting, end }) => {
					await waiting(1)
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
			async ({ directory, stdout, waiting, end }) => {
				await waiting(1)
				expect(stdout()).not.toContain("changed →")

				save(directory, table("2"), "Table.es")
				await waiting(2)
				save(directory, `${files["Other.es"]}\n`, "Other.es")
				await waiting(3)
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
			async ({ directory, stdout, waiting, end }) => {
				await waiting(1)
				save(directory, table("2"), "Table.es")
				await until(
					() => stdout().includes("Table.es changed"),
					"the first change",
				)
				save(directory, `${files["Other.es"]}\n`, "Other.es")
				await waiting(3)
				await end()

				expect(stdout()).toMatch(/✎ Other\.es changed\n/)
			},
		)
	})

	it("says nothing about it under `--quiet`", async () => {
		await inPipes(
			files,
			["watch", "Main.es", "--quiet"],
			async ({ directory, stdout, waiting, end }) => {
				await waiting(1)
				save(directory, table("2"), "Table.es")
				await waiting(2)
				await end()

				expect(stdout()).not.toContain("✎")
			},
		)
	})
})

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

	const watching = [process.execPath, binary, "watch", "--color", "never"]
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
							await screen.until(FOOTER)
							save(directory, table("1"), "Table.es")
							await screen.until(FOOTER)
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
			async ({ stdout, stderr, waiting, end }) => {
				await waiting(1)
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
			watchTitle({ verdict, errors, warnings }, {
				configuration: { root: "/work/league" },
				programName: "essence",
				theme: createTheme(false, unicode),
			} as Parameters<typeof watchTitle>[1])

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
				[process.execPath, binary, "watch", "Main.es", ...flags],
				{
					cwd: directory,
					columns: 120,
					env: {
						ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
						TERM_PROGRAM: "WezTerm",
					},
				},
				async (screen) => {
					await screen.until(FOOTER)

					for (let rows of ["missing", "absent", "2", "3"]) {
						save(directory, table(rows), "Table.es")
						await screen.until(FOOTER)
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
			async ({ directory, stdout, stderr, waiting, end }) => {
				await waiting(1)
				save(directory, table("missing"), "Table.es")
				await waiting(2)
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
			let notify = createNotifier({
				capabilities: { notifications: "bell" },
				configuration: { root: "/work/league" },
				options: { notify: true },
				programName: "essence",
				terminal: { stderr: { write: () => (count += 1) } },
				theme: createTheme(false, true),
			} as unknown as Parameters<typeof createNotifier>[0])

			return verdicts.map((verdict, index) => {
				let before = count

				// Another number of errors is still the same result.
				notify({ verdict, errors: index, warnings: 0 })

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

			expect(countOf(piped, FOOTER)).toBe(3)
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

	// The screen at the end of the first cycle, and after each save's cycle.
	async function screens(
		files: Record<string, string>,
		saves: Array<[fileName: string, source: string]>,
	): Promise<Array<string>> {
		return withFiles(files, async (directory) => {
			let output = ""
			let shown: Array<string> = []
			let decoder = new TextDecoder()
			let child = Bun.spawn(
				[
					process.execPath,
					binary,
					"test",
					"--watch",
					"--color",
					"never",
				],
				{
					cwd: directory,
					env: environment(),
					terminal: {
						cols: COLUMNS,
						rows: ROWS,
						data: (_terminal, data) => {
							output += decoder.decode(data, { stream: true })
						},
					},
				},
			)
			let cycle = async (count: number): Promise<void> => {
				await until(
					() => countOf(output, FOOTER) >= count,
					`cycle ${count} of \`test --watch\``,
				)
				shown.push(screenOf(output))
			}

			try {
				await cycle(1)

				for (let [index, [fileName, source]] of saves.entries()) {
					save(directory, source, fileName)
					await cycle(index + 2)
				}

				child.terminal!.write("q")
				await child.exited

				return shown
			} finally {
				child.kill("SIGKILL")
				await child.exited
				child.terminal!.close()
			}
		})
	}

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
		expect(broke).toContain("is untouched")
		expect(countOf(broke!, "essence test")).toBe(1)

		expect(fixed).toContain("is fixed")
		expect(fixed).not.toContain("is not declared")
		expect(fixed).not.toContain("did not compile")
		expect(countOf(fixed!, "essence test")).toBe(1)
	})

	it("shows it from the first cycle when every file is broken", async () => {
		let [first, fixed] = await screens({ "Main.tests.es": broken }, [
			["Main.tests.es", holds("is fixed")],
		])

		expect(first).toContain("'missing' is not declared")
		expect(first).toContain("Main.tests.es did not compile")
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
