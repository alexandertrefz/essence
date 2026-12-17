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
function save(directory: string, line: string): void {
	let written = path.join(directory, "Main.es.saving")

	writeFileSync(written, program(line))
	renameSync(written, path.join(directory, "Main.es"))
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
			save(directory, "the second")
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
			save(directory, "the second")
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

			// The report of `test --watch` clears for its first run too.
			expect(countOf(screen, CLEAR)).toBe(
				name === "watch --clear" ? 2 : 3,
			)
		})
	}
})
