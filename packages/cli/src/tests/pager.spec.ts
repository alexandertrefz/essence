import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { EXIT_SUCCESS } from "../actions"
import { lessOptions, pagerWords } from "../pager"
import { onTerminal } from "./harness"

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const help = [process.execPath, binary, "help", "build"]

// The first and the last thing that `essence help build` prints and only once.
const START = "Compile Essence sources to JavaScript"
const END = "essence build App.es -o dist/app.js --embed"

let folder: string
let pager: string
let quitter: string
let interrupted: string

// Pagers in a folder with a space in its name, so a path has to be quoted.
beforeAll(() => {
	folder = mkdtempSync(path.join(tmpdir(), "essence pager "))

	let script = (name: string, source: string): string => {
		let file = path.join(folder, name)

		writeFileSync(file, source)

		return `"${process.execPath}" "${file}"`
	}

	pager = script(
		"pager.mjs",
		`let text = await Bun.stdin.text()
		console.log(\`paged \${text.length} \${process.argv.slice(2).join("|")}\`)
		process.exitCode = 3`,
	)
	quitter = script("quitter.mjs", `console.log("quit")`)
	interrupted = script(
		"interrupted.mjs",
		`let open = setInterval(() => {}, 1000)
		process.on("SIGINT", () => {
			clearInterval(open)
			console.log("interrupted")
		})
		await Bun.stdin.text()
		console.log("ready")`,
	)
})

afterAll(() => {
	rmSync(folder, { recursive: true, force: true })
})

describe("pagerWords", () => {
	it("splits at spaces and keeps what is quoted whole", () => {
		expect(pagerWords(" less  -R ")).toEqual(["less", "-R"])
		expect(pagerWords(`"C:\\Program Files\\less.exe" -P'a b'`)).toEqual([
			"C:\\Program Files\\less.exe",
			"-Pa b",
		])
		expect(pagerWords("it's $HOME;ls")).toEqual(["it's", "$HOME;ls"])
	})
})

describe("lessOptions", () => {
	it("escapes the title and puts the user's own options last", () => {
		let options = lessOptions("a.b $c 50%", "-i")

		expect(options).toStartWith("-FRX -M -PMa\\.b c 50\\%  ")
		expect(options).toEndWith("$ -i")
	})
})

describe("long help on a terminal", () => {
	it("opens in the pager ESSENCE_PAGER names, before PAGER", async () => {
		await onTerminal(
			help,
			{ env: { ESSENCE_PAGER: `${pager} 'a b' $HOME;`, PAGER: quitter } },
			async ({ exitCode, text }) => {
				// The pager fails with 3, and the help was still shown.
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).toMatch(/^paged \d{4,} a b\|\$HOME;\r\n$/)
			},
		)
	})

	it("opens in the pager PAGER names", async () => {
		await onTerminal(
			[process.execPath, binary, "build", "--help"],
			{ env: { PAGER: pager } },
			async ({ exitCode, text }) => {
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).toStartWith("paged ")
			},
		)
	})

	// Ctrl+C goes to every process on the terminal. A pager of our own answers it,
	// since `less` drops a key typed while it redraws after one.
	it("leaves Ctrl+C to the pager and waits for it", async () => {
		await onTerminal(
			help,
			{ env: { PAGER: interrupted } },
			async ({ exitCode, type, until }) => {
				await until("ready")
				type("\x03")
				await until("interrupted")
				expect(await exitCode).toBe(EXIT_SUCCESS)
			},
		)
	})

	it("is printed straight when it fits or no pager is wanted", async () => {
		let cases: Array<{
			flags?: Array<string>
			rows?: number
			env?: Record<string, string>
		}> = [
			{ rows: 500 },
			{ flags: ["--no-pager"] },
			{ flags: ["--json"] },
			{ env: { CI: "true" } },
			{ env: { TERM: "dumb" } },
		]

		await Promise.all(
			cases.map(({ flags = [], rows, env }) =>
				onTerminal(
					[...help, ...flags],
					{ rows, env: { PAGER: pager, ...env } },
					async ({ exitCode, text, until }) => {
						await until(END)
						expect(await exitCode).toBe(EXIT_SUCCESS)
						expect(text()).toContain(START)
						expect(text()).not.toContain("paged")
					},
				),
			),
		)
	})

	// Ten rows hold no command's options, and `-h` is printed all the same.
	it("is never paged for -h", async () => {
		await onTerminal(
			[process.execPath, binary, "test", "-h"],
			{ rows: 10, env: { PAGER: pager } },
			async ({ exitCode, text, until }) => {
				await until("for the manual.")
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).not.toContain("paged")
			},
		)
	})

	it("is printed straight when the pager does not start", async () => {
		await onTerminal(
			help,
			{ env: { PAGER: "no-such-pager -R" } },
			async ({ exitCode, text, until }) => {
				await until(END)
				await until(
					"PAGER names a pager that did not start: no-such-pager",
				)
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).toContain(START)
			},
		)
	})

	it("says nothing when there is no less and none was asked for", async () => {
		await onTerminal(
			help,
			{ env: { PATH: folder } },
			async ({ exitCode, text, until }) => {
				await until(END)
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).not.toContain("did not start")
			},
		)
	})

	// More text than a pipe holds, so the write is still going when the pager ends.
	it("ends quietly when the pager quits before it read everything", async () => {
		let script = `
			import { createContext } from ${JSON.stringify(import.meta.resolve("../context"))}
			import { emptyOptions } from ${JSON.stringify(import.meta.resolve("../args"))}
			import { printLong } from ${JSON.stringify(import.meta.resolve("../pager"))}

			await printLong(createContext(emptyOptions), "long", "line\\n".repeat(500_000))
			console.log("after")
		`

		await onTerminal(
			[process.execPath, "-e", script],
			{ env: { PAGER: quitter } },
			async ({ exitCode, text }) => {
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).toBe("quit\r\nafter\r\n")
			},
		)
	})
})

// `less` is missing on Windows and in some containers.
describe.skipIf(Bun.which("less") === null)("long help in less", () => {
	it("keeps its colours and names the page", async () => {
		await onTerminal(help, {}, async ({ exitCode, text, type, until }) => {
			await until("\x1b[36messence\x1b[39m \x1b[36mbuild\x1b[39m")
			await until("essence help build  lines 1-")
			expect(text()).toContain("—")

			type("G")
			await until(END)
			await until("(END)")

			type("q")
			expect(await exitCode).toBe(EXIT_SUCCESS)
		})
	})
})

describe("long help in a pipe", () => {
	it("is never paged", async () => {
		let { code, stdout } = await spawnAndWait(help, {
			env: { ...process.env, CI: undefined, PAGER: pager },
		})

		expect(code).toBe(EXIT_SUCCESS)
		expect(stdout).toContain(START)
		expect(stdout).toContain(END)
	})
})
