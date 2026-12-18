import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { EXIT_SUCCESS, runRun } from "../actions"
import { parseArguments } from "../args"
import { holdBundle, KEPT_BUNDLES, readBundle, writeBundle } from "../cache"
import { createContext } from "../context"
import { run } from "../index"
import { createTerminal } from "../terminal"
import { capture, withFiles } from "./harness"

// Another process can evict any bundle at any time. So a run must never need a cached
// file again once it has compiled.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))

let root = realpathSync(
	mkdtempSync(path.join(tmpdir(), "essence-bundle-cache-")),
)
let cache = path.join(root, "bundles")
let results = path.join(root, "results")
let temporary = path.join(root, "temporary")
let previous: Record<string, string | undefined> = {}

beforeAll(() => {
	for (let [name, value] of [
		["ESSENCE_CLI_CACHE", cache],
		["ESSENCE_RESULTS_CACHE", results],
		["TMPDIR", temporary],
	] as const) {
		previous[name] = process.env[name]
		process.env[name] = value
	}
})

beforeEach(() => {
	rmSync(root, { recursive: true, force: true })
	mkdirSync(cache, { recursive: true })
	mkdirSync(results)
	mkdirSync(temporary)
})

afterAll(() => {
	for (let [name, value] of Object.entries(previous)) {
		if (value === undefined) {
			delete process.env[name]
		} else {
			process.env[name] = value
		}
	}

	rmSync(root, { recursive: true, force: true })
})

// Fills the cache with bundles that are newer than any a run writes. Each write then
// evicts the bundle before it, as a second process does to a full cache.
function crowd(): void {
	let future = new Date(Date.now() + 3_600_000)

	for (let index = 0; index < KEPT_BUNDLES - 1; index += 1) {
		let file = path.join(cache, `crowd-${index}.mjs`)

		writeFileSync(file, "")
		utimesSync(file, future, future)
	}
}

function ownBundles(): Array<string> {
	return readdirSync(cache).filter(
		(name) => name.endsWith(".mjs") && !name.startsWith("crowd-"),
	)
}

function testing(name: string): string {
	return [
		"tests {",
		`\ttest "${name}" {`,
		"\t\texpect 2::add(2)::is(4)",
		"\t}",
		"}",
		"",
	].join("\n")
}

const project = {
	"First.tests.es": testing("the first"),
	"Second.tests.es": testing("the second"),
}

function essence(
	...commandLine: Array<string>
): Promise<{ code: number; out: string; err: string }> {
	return capture(() =>
		run([...commandLine, "--jobs", "1", "--color", "never"], "essence"),
	)
}

describe("a bundle evicted while its run goes on", () => {
	it("does not stop `test`, which still remembers the result", async () => {
		crowd()

		await withFiles(project, async (directory) => {
			let { code, out, err } = await essence("test", directory)

			expect(err).toBe("")
			expect(out).toContain("2 passed")
			expect(code).toBe(EXIT_SUCCESS)
			// Writes at the same time may evict each other's bundle.
			expect(ownBundles().length).toBeLessThan(2)
			// The names of the tests are in a folder beside the records.
			expect(
				readdirSync(results).filter((name) => name.endsWith(".json")),
			).toHaveLength(2)
		})
	})

	it("does not stop `test --mutate`", async () => {
		crowd()

		await withFiles(project, async (directory) => {
			let { code, err } = await essence("test", directory, "--mutate")

			expect(err).toBe("")
			expect(code).toBe(EXIT_SUCCESS)
		})
	})

	// The report of the compile stands between it and the start of the program, so the
	// eviction is done from there.
	it.each([["reused"], ["written"]])(
		"does not stop `run` with a bundle it has %s",
		async (how) => {
			await withFiles(
				{ "Silent.es": "implementation {\n\tconstant x = 38\n}\n" },
				async (directory) => {
					let source = path.join(directory, "Silent.es")
					let { command, files, options } = parseArguments(
						["run", source, "--color", "never"],
						"essence",
					)
					let evicted = 0
					let runOnce = (evicts: boolean): Promise<number> => {
						let context = createContext(options, "essence", {
							...createTerminal(),
							err: () => {
								for (let name of evicts ? ownBundles() : []) {
									rmSync(path.join(cache, name))
									evicted += 1
								}
							},
						})

						return runRun(context, command, files, [])
					}

					if (how === "reused") {
						expect(await runOnce(false)).toBe(EXIT_SUCCESS)
					}

					expect(await runOnce(true)).toBe(EXIT_SUCCESS)
					expect(evicted).toBe(1)
				},
			)
		},
	)
})

// The command as a child, until its output holds the text. A signal then ends it.
async function stopAfter(
	commandLine: Array<string>,
	text: string,
): Promise<{ out: string; err: string; signal: NodeJS.Signals | null }> {
	let child = spawn(
		process.execPath,
		[binary, ...commandLine, "--color", "never"],
		{
			env: { ...process.env },
			stdio: ["ignore", "pipe", "pipe"],
			// Only a session that goes wrong is still there by then.
			timeout: 30_000,
			killSignal: "SIGKILL",
		},
	)
	let out = ""
	let err = ""
	let isStopped = false

	child.stderr.on("data", (chunk) => (err += chunk))
	child.stdout.on("data", (chunk) => {
		out += chunk

		if (!isStopped && out.includes(text)) {
			isStopped = true
			child.kill("SIGTERM")
		}
	})

	let [, signal] = await once(child, "close")

	return { out, err, signal }
}

describe("the bundle that a run holds", () => {
	const contents = new TextEncoder().encode("1\n")

	it("is written where the cached one is gone already", async () => {
		let gone = path.join(cache, "gone.mjs")
		let held = await holdBundle(temporary, gone, contents)

		expect(held).toBe(path.join(temporary, "gone.mjs"))
		expect(readFileSync(held, "utf8")).toBe("1\n")
	})

	// Both names then lead to one file, so a second write would change the cache.
	it("never writes through its link into the cache", async () => {
		let file = await writeBundle(cache, "shared", { contents, map: null })
		let held = await holdBundle(temporary, file, contents)
		let other = new TextEncoder().encode("2\n")

		expect(statSync(held).ino).toBe(statSync(file).ino)
		expect(await holdBundle(temporary, file, other)).toBe(held)
		expect(readFileSync(file, "utf8")).toBe("1\n")
	})
})

describe("a session or a program that a signal ends", () => {
	it("does not need a bundle evicted under `test --watch`", async () => {
		crowd()

		await withFiles(project, async (directory) => {
			let { out, err } = await stopAfter(
				["test", directory, "--watch", "--json", "--jobs", "1"],
				'"kind":"run-end"',
			)

			expect(err).toBe("")
			expect(out).toContain('"passed":2')
		})
	})

	it.skipIf(process.platform === "win32")(
		"leaves no bundle of `run` behind",
		async () => {
			await withFiles(
				{
					// It ends by itself, so that it never outlives its test for long.
					"Stay.js":
						"export function stay() { setTimeout(() => {}, 30000); return process.argv[1] }\n",
					"Main.es": [
						"import {",
						"\tfrom host { terminal }",
						'\tfrom javascript "./Stay.js" { stay() -> String }',
						"}",
						"",
						"implementation {",
						'\tterminal::print("from {stay()}.")',
						"}",
						"",
					].join("\n"),
				},
				async (directory) => {
					let { out, signal } = await stopAfter(
						["run", path.join(directory, "Main.es")],
						".mjs.",
					)

					expect(out).toContain(path.join(temporary, "essence-run-"))
					expect(signal).toBe("SIGTERM")
					expect(
						readdirSync(temporary).filter((name) =>
							name.startsWith("essence-run-"),
						),
					).toEqual([])
				},
			)
		},
	)
})

describe("the order of eviction", () => {
	const bundle = { contents: new TextEncoder().encode("1\n"), map: null }

	it("counts a reused bundle as new, with its map", async () => {
		let past = new Date(Date.now() - 3_600_000)
		let linked = { ...bundle, map: bundle.contents }
		let reused = await writeBundle(cache, "reused", linked)
		let unused = await writeBundle(cache, "unused", linked)

		utimesSync(reused, past, past)
		utimesSync(unused, past, past)

		expect(await readBundle(cache, "reused", true)).not.toBeNull()
		expect(statSync(reused).mtimeMs).toBeGreaterThan(past.getTime())

		// With the next write, the cache holds one bundle more than it may.
		for (let index = 0; index < KEPT_BUNDLES - 2; index += 1) {
			writeFileSync(path.join(cache, `newer-${index}.mjs`), "")
		}

		await writeBundle(cache, "last", bundle)

		expect(existsSync(reused)).toBe(true)
		expect(existsSync(`${reused}.map`)).toBe(true)
		expect(existsSync(unused)).toBe(false)
		expect(existsSync(`${unused}.map`)).toBe(false)
		expect(
			readdirSync(cache).filter((name) => name.endsWith(".mjs")),
		).toHaveLength(KEPT_BUNDLES)
	})
})
