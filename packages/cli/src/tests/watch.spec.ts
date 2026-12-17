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

import { clearScreen } from "../terminal"
import { withFiles } from "./harness"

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

// One session with both streams piped: it builds, rebuilds once after a save,
// and is ended by Ctrl+C's signal.
async function pipedSession(
	commandLine: Array<string>,
	executes: boolean,
): Promise<{ stdout: string; stderr: string; code: number }> {
	return withFiles({ "Main.es": program("first") }, async (directory) => {
		let stdout = ""
		let stderr = ""
		let child = Bun.spawn(
			[
				process.execPath,
				binary,
				...commandLine,
				"Main.es",
				"--color",
				"never",
			],
			{
				cwd: directory,
				env: environment(),
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
			},
		)
		let read = Promise.all([
			collect(child.stdout, (text) => (stdout += text)),
			collect(child.stderr, (text) => (stderr += text)),
		])
		let built = (count: number, line: string) =>
			until(
				() =>
					countOf(stdout + stderr, FOOTER) >= count &&
					(!executes || stdout.includes(line)),
				`build ${count} of \`${commandLine.join(" ")}\``,
			)

		try {
			await built(1, "first")
			save(directory, program("the second"))
			await built(2, "the second")
			child.kill("SIGINT")

			let code = await child.exited

			await read

			return { stdout, stderr, code }
		} finally {
			child.kill("SIGKILL")
			await child.exited
		}
	})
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
	let lines = Array.from({ length: ROWS }, () => "")
	let row = 0
	let column = 0
	let put = (character: string): void => {
		if (column === COLUMNS) {
			breakLine()
			column = 0
		}

		let line = lines[row]!.padEnd(column)

		lines[row] = line.slice(0, column) + character + line.slice(column + 1)
		column += 1
	}
	let breakLine = (): void => {
		if (row === ROWS - 1) {
			lines.push("")
			lines.shift()
		} else {
			row += 1
		}
	}
	let apply: Record<string, () => void> = {
		"[2J": () => lines.fill(""),
		"[H": () => {
			row = 0
			column = 0
		},
		"[2K": () => {
			lines[row] = ""
		},
		"[1A": () => {
			row = Math.max(0, row - 1)
		},
		"[G": () => {
			column = 0
		},
		"[?25l": () => {},
		"[?25h": () => {},
	}

	for (let [text, code] of output.matchAll(
		// oxlint-disable-next-line no-control-regex
		/\x1b(\[[?0-9;]*[A-Za-z])|[^]/gu,
	)) {
		if (code !== undefined) {
			let change = apply[code]

			if (change === undefined) {
				throw new Error(`the screen does not know ${code}`)
			}

			change()
		} else if (text === "\n") {
			breakLine()
		} else if (text === "\r") {
			column = 0
		} else {
			put(text)
		}
	}

	return lines.map((line) => line.trimEnd()).join("\n")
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
