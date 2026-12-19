import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { type Finished, spawnAndWait } from "@essence-lang/fixtures/spawn"

import { cacheNames } from "../commands"
import { onTerminal } from "./harness"

// `essence cache` and `essence cache clean`. Each test has a home directory and caches
// of its own, and never reads the ones of whoever runs the suite.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const client = fileURLToPath(
	import.meta.resolve("../../../client/src/index.ts"),
)
const HASH = "0123456789abcdef".repeat(4)
const OTHER = "fedcba9876543210".repeat(4)
const TEMPORARY = ".4242.0123456789ab"

let root: string
let project: string
let caches: string

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "essence-caches-")))
	project = path.join(root, "project")
	caches = path.join(root, "caches", "essence")
	mkdirSync(project)
	write(path.join(project, "essence.json"), "{}\n")
	write(path.join(project, "Main.es"), source(3))
})

afterEach(() => {
	rmSync(root, { recursive: true, force: true })
})

function source(sum: number): string {
	return `implementation {\n\tconstant total = 1::add(${sum - 1})\n}\n\nexport { total }\n\ntests {\n\ttest "adds" {\n\t\texpect total::is(${sum})\n\t}\n}\n`
}

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true })
	writeFileSync(file, text)
}

function environment(
	overrides: Record<string, string> = {},
): Record<string, string> {
	return {
		PATH: process.env.PATH!,
		HOME: root,
		XDG_CACHE_HOME: path.join(root, "caches"),
		ESSENCE_UNICODE: "1",
		COLUMNS: "80",
		// Bun keeps a cache of its own in the same place.
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
		...overrides,
	}
}

function essence(
	argv: Array<string>,
	env: Record<string, string> = {},
): Promise<Finished> {
	return spawnAndWait([process.execPath, binary, ...argv], {
		cwd: project,
		env: environment(env),
	})
}

async function json(
	argv: Array<string>,
	env: Record<string, string> = {},
): Promise<any> {
	return JSON.parse((await essence([...argv, "--json"], env)).stdout)
}

// Every file under a folder, with its text. Links are named and not followed.
function contents(folder: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(folder, { recursive: true, withFileTypes: true })
			.filter((entry) => !entry.isDirectory())
			.map((entry) => path.join(entry.parentPath, entry.name))
			.sort()
			.map((file) => [
				path.relative(folder, file),
				lstatSync(file).isFile() ? readFileSync(file, "utf8") : "link",
			]),
	)
}

// Fills every cache through the commands that write it.
async function fill(): Promise<void> {
	for (let argv of [
		["build", "Main.es", "--sourcemap"],
		["build", "Main.es", "--minify"],
		["run", "Main.es"],
		["test"],
		["test", "--list"],
	]) {
		expect(await essence(argv)).toMatchObject({ code: 0 })
	}

	// Each host gets a copy of the bundle, with a number in its name.
	expect(
		await spawnAndWait(
			[
				process.execPath,
				"-e",
				`let { loadModule } = await import(${JSON.stringify(client)})
				await loadModule("Main.es", { host: {} })
				await loadModule("Main.es", { host: {} })`,
			],
			{ cwd: project, env: environment() },
		),
	).toMatchObject({ code: 0 })

	write(
		path.join(caches, "cli", "crashes", "crash-01234567.txt"),
		"Essence crash report\n",
	)
}

describe("essence cache", () => {
	it("knows every file that the toolchain writes", async () => {
		await fill()

		let listed = await json(["cache"])
		let files = Object.keys(contents(caches))

		expect(listed).toMatchObject({ command: "cache", ok: true })
		expect(listed.caches.map(({ name }: any) => name)).toEqual([
			...cacheNames,
		])

		for (let cache of listed.caches) {
			expect(cache.files).toBeGreaterThan(0)
			expect(cache).toMatchObject({ enabled: true, problem: null })
		}

		let counted = listed.caches.reduce(
			(sum: number, cache: any) => sum + cache.files,
			0,
		)

		expect(counted).toBe(files.length)
		expect(files).toContainEqual(
			expect.stringMatching(/^client\/[0-9a-f]{64}\.1\.mjs$/),
		)

		// The checks of a file's text know each of them too.
		let moved = Object.fromEntries(
			["cli", "compiler", "results", "client"].map((area) => [
				`ESSENCE_${area.toUpperCase()}_CACHE`,
				path.join(caches, area),
			]),
		)

		expect((await json(["cache"], moved)).bytes).toBe(listed.bytes)

		let { caches: cleaned } = await json(["cache", "clean"], moved)

		expect(cleaned.flatMap(({ others }: any) => others)).toEqual([])
		expect(Object.keys(contents(caches))).toEqual([
			"cli/crashes/crash-01234567.txt",
		])
	})

	it("shows the size, the purpose and the folder of each", async () => {
		write(path.join(caches, "results", `${HASH}.json`), "x".repeat(1500))

		let { code, stderr, stdout } = await essence(["cache"])

		expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		expect(stdout).toContain(
			[
				"  results    1.5 kB   results and lists of tests whose files have not changed",
				"                      ~/caches/essence/results",
			].join("\n"),
		)
		expect(stdout).toContain("\n  total      1.5 kB\n")
		expect(stdout).toContain("essence cache clean empties them")
	})

	it("says what a variable does to a cache", async () => {
		let { stdout } = await essence(["cache"], {
			ESSENCE_CLI_CACHE: "off",
			ESSENCE_RESULTS_CACHE: path.join(root, "elsewhere"),
			// This one has no switch.
			ESSENCE_CLIENT_CACHE: "off",
		})

		expect(stdout).toContain("turned off by ESSENCE_CLI_CACHE")
		expect(stdout).not.toContain("turned off by ESSENCE_CLIENT_CACHE")
		expect(stdout).toMatch(/~\/elsewhere\n +moved by ESSENCE_RESULTS_CACHE/)
		expect(stdout).toContain("moved by XDG_CACHE_HOME")
	})

	it("reads well in a narrow window without Unicode", async () => {
		await fill()

		for (let argv of [["cache"], ["cache", "clean"]]) {
			let { stdout } = await essence(argv, {
				COLUMNS: "60",
				ESSENCE_UNICODE: "0",
			})

			expect(stdout).toMatch(/^[\n\x20-\x7e]*$/)
			expect(
				stdout.split("\n").filter((line) => line.length > 60),
			).toEqual([])
		}
	})

	it("says why the folder of a cache can not be read", async () => {
		write(path.join(root, "file"), "")

		let env = { ESSENCE_CLI_CACHE: path.join(root, "file") }
		let listed = await essence(["cache"], env)
		let cleaned = await essence(["cache", "clean"], env)

		expect(listed.code).toBe(0)
		expect(listed.stdout).toContain("⚠ Could not read")
		expect(cleaned).toMatchObject({ code: 1, stdout: "" })
		expect(cleaned.stderr).toContain("CACHE NOT CLEANED")
	})
})

describe("essence cache clean", () => {
	it("empties every cache, and keeps the crash reports", async () => {
		await fill()

		let { bytes } = await json(["cache"])
		let { code, stderr, stdout } = await essence(["cache", "clean"])

		expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		expect(stdout).toMatch(/CACHE CLEANED {2}\d+\.\d+ MB freed\n/)
		expect(stdout).toMatch(/The last size of each output is forgotten/)
		expect(stdout).toContain(
			"Kept 1 crash report. essence cache clean crashes deletes it.",
		)
		expect(bytes).toBeGreaterThan(1_000_000)
		expect(Object.keys(contents(caches))).toEqual([
			"cli/crashes/crash-01234567.txt",
		])
		// Another run may be about to write into one.
		expect(readdirSync(caches).sort()).toEqual([
			"cli",
			"client",
			"compiler",
			"results",
		])

		expect((await essence(["cache", "clean"])).stdout).toContain(
			"CACHE CLEANED  there was nothing to delete",
		)
		expect((await essence(["cache", "clean", "crashes"])).code).toBe(0)
		expect(contents(caches)).toEqual({})
	})

	it("empties only the caches that are named", async () => {
		for (let area of ["cli", "client"]) {
			write(path.join(caches, area, `${HASH}.mjs`), "")
		}

		write(path.join(caches, "results", `${HASH}.json`), "")

		await essence(["cache", "clean", "results", "client"])

		expect(Object.keys(contents(caches))).toEqual([`cli/${HASH}.mjs`])
	})

	it("leaves what the toolchain did not write, and says so", async () => {
		let cli = path.join(caches, "cli")

		write(path.join(root, "treasure", `${HASH}.json`), "precious")
		write(path.join(cli, `${HASH}.mjs`), "")

		for (let name of [
			"notes.txt",
			`${HASH}.mjs.bak`,
			`${HASH.slice(1)}.mjs`,
			`${HASH.toUpperCase()}.mjs.txt`,
			`deeper/${HASH}.mjs`,
			`crashes/crash-01234567.txt/inside.txt`,
		]) {
			write(path.join(cli, name), "mine")
		}

		mkdirSync(path.join(cli, `${OTHER}.mjs`))
		symlinkSync(path.join(root, "treasure"), path.join(cli, "sizes"))
		symlinkSync(
			path.join(root, "treasure", `${HASH}.json`),
			path.join(cli, `${OTHER}.run.mjs`),
		)

		let before = contents(root)
		let { code, stdout } = await essence(["cache", "clean"])

		delete before[path.join("caches", "essence", "cli", `${HASH}.mjs`)]

		expect(code).toBe(0)
		expect(stdout).toMatch(/Left \d+ other files and folders in/)
		expect(contents(root)).toEqual(before)
		expect(existsSync(path.join(cli, `${OTHER}.mjs`))).toBe(true)

		await essence(["cache", "clean", "crashes"])

		expect(contents(root)).toEqual(before)
	})

	it("costs a home directory nothing else, even under names it uses", async () => {
		for (let name of [
			`${HASH}.mjs`,
			`${HASH}.run.mjs`,
			`${HASH}.1.mjs`,
			`${HASH}.mjs.map`,
			`${HASH}.json`,
			`sizes/${HASH}.json`,
			"crashes/crash-01234567.txt",
			".profile",
			"documents/letter.txt",
		]) {
			write(path.join(root, name), '{ "mine": true }')
		}

		let before = contents(root)
		let env = Object.fromEntries(
			["CLI", "COMPILER", "RESULTS", "CLIENT"].map((area) => [
				`ESSENCE_${area}_CACHE`,
				root,
			]),
		)

		expect((await essence(["test"], env)).code).toBe(0)
		expect(Object.keys(contents(root)).length).toBeGreaterThan(
			Object.keys(before).length,
		)

		for (let names of [[], [...cacheNames]]) {
			let { code } = await essence(["cache", "clean", ...names], env)

			expect(code).toBe(0)
			expect(contents(root)).toEqual(before)
		}
	})

	it("follows the folder of a cache that is itself a link", async () => {
		write(path.join(root, "disk", `${HASH}.mjs`), "")
		mkdirSync(caches, { recursive: true })
		symlinkSync(path.join(root, "disk"), path.join(caches, "cli"))

		await essence(["cache", "clean"])

		expect(readdirSync(path.join(root, "disk"))).toEqual([])
		expect(lstatSync(path.join(caches, "cli")).isSymbolicLink()).toBe(true)
	})

	it("deletes a temporary file only once its run must have ended", async () => {
		let left = path.join(caches, "cli", `${HASH}.mjs${TEMPORARY}`)
		let fresh = path.join(caches, "cli", `${OTHER}.mjs${TEMPORARY}`)
		let old = new Date(Date.now() - 10 * 60_000)

		write(left, "")
		write(fresh, "")
		utimesSync(left, old, old)

		let { stdout } = await essence(["cache", "clean"])

		expect(stdout).toContain("Left 1 file that another run is writing.")
		expect(existsSync(left)).toBe(false)
		expect(existsSync(fresh)).toBe(true)
	})

	// Root may delete anything, and Windows has no such permission.
	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"says what could not be deleted, and fails",
		async () => {
			let cli = path.join(caches, "cli")

			write(path.join(cli, `${HASH}.mjs`), "12345")
			write(path.join(cli, `${OTHER}.mjs`), "12345")
			write(path.join(caches, "results", `${HASH}.json`), "123")
			chmodSync(cli, 0o500)

			try {
				let { code, stderr, stdout } = await essence(["cache", "clean"])

				expect({ code, stdout }).toEqual({ code: 1, stdout: "" })
				expect(stderr).toContain("CACHE NOT CLEANED  3 B freed")
				expect(stderr.replace(/\s+/g, " ")).toMatch(
					/✖ Could not remove \S+\.mjs: permission denied, and 1 more file/,
				)

				let document = await json(["cache", "clean"])

				expect(document.ok).toBe(false)
				expect(document.caches[0].failed).toHaveLength(2)
			} finally {
				chmodSync(cli, 0o700)
			}
		},
	)

	it("refuses a word it does not know, and offers no command", async () => {
		for (let [argv, suggestion] of [
			[["claen"], 'Did you mean "clean"?'],
			[["cli"], 'Did you mean "clean cli"?'],
			[["clean", "cli", "reslts"], 'Did you mean "results"?'],
			[["clean", "everything"], "They are cli, compiler, results"],
		] as const) {
			let { code, stderr } = await essence(["cache", ...argv])

			expect(code).toBe(2)
			expect(stderr).toContain(suggestion)
			expect(stderr).not.toContain("Run:")
		}
	})
})

// A `clean` in a loop for as long as another command runs, so that it comes between
// any two of its steps.
async function cleaningDuring<Value>(work: Promise<Value>): Promise<Value> {
	let isDone = false
	let ended = work.finally(() => {
		isDone = true
	})
	let clean = async (): Promise<void> => {
		while (!isDone) {
			let { code, stderr } = await essence(["cache", "clean"])

			expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		}
	}
	let [value] = await Promise.all([ended, clean()])

	return value
}

describe("a clean beside another run", () => {
	it("breaks neither build, run nor test", async () => {
		for (let index of Array(12).keys()) {
			write(path.join(project, `Part${index}.es`), source(index + 2))
		}

		await cleaningDuring(
			(async () => {
				for (let argv of [
					["test"],
					["run", "Main.es"],
					["build", "Main.es", "Part1.es", "--sourcemap"],
					["test"],
				]) {
					let { code, stderr } = await essence(argv)

					expect({
						argv,
						code,
						stderr: code === 0 ? "" : stderr,
					}).toEqual({ argv, code: 0, stderr: "" })
				}
			})(),
		)
	}, 60_000)

	it("leaves a watch session going", async () => {
		await onTerminal(
			[process.execPath, binary, "test", "--watch"],
			{ cwd: project, env: environment() },
			async (screen) => {
				await screen.until("1 passed")
				await screen.until("quit")
				expect((await essence(["cache", "clean"])).code).toBe(0)
				write(path.join(project, "Main.es"), source(4))
				await screen.until("1 passed")
				await screen.until("quit")
				screen.type("q")
				expect(await screen.exitCode).toBe(0)
			},
		)
	})
})
