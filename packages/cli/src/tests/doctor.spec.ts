import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { hostname, tmpdir, userInfo } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { defaultConfiguration } from "@essence-lang/compiler/configuration"
import { type Finished, spawnAndWait } from "@essence-lang/fixtures/spawn"

import { emptyOptions } from "../args"
import { createContext } from "../context"
import { checkRuntime, extensionVersion, settle } from "../doctor"
import { onTerminal } from "./harness"

// `essence doctor`. Each test has a home directory, caches and a project of its own.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const isWindows = process.platform === "win32"

// Built once, since a new computer takes seconds for it.
const library = mkdtempSync(path.join(tmpdir(), "essence-doctor-library-"))

let root: string
let project: string

afterAll(() => {
	rmSync(library, { recursive: true, force: true })
})

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "essence-doctor-")))
	project = path.join(root, "project")
	write("essence.json", "{}\n")
	write("Main.es", source("Total"))
})

afterEach(() => {
	rmSync(root, { recursive: true, force: true })
})

function source(name: string): string {
	return `implementation {\n\tconstant total = 1::add(2)\n}\n\ntests {\n\ttest "${name}" {\n\t\texpect total::is(3)\n\t}\n}\n`
}

// Writes a file of the project, or one beside it as `../name`.
function write(name: string, text: string): void {
	let file = path.join(project, name)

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
		ESSENCE_COMPILER_CACHE: library,
		ESSENCE_UNICODE: "1",
		COLUMNS: "80",
		// Bun keeps a cache of its own in the same place.
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
		...overrides,
	}
}

function doctor(
	argv: Array<string> = [],
	env: Record<string, string> = {},
): Promise<Finished> {
	return spawnAndWait([process.execPath, binary, "doctor", ...argv], {
		cwd: project,
		env: environment(env),
	})
}

async function json(env: Record<string, string> = {}): Promise<any> {
	return JSON.parse((await doctor(["--json"], env)).stdout)
}

// An esbuild that ends at once. One that does not exist is passed over.
function brokenBundler(folder: string): string {
	let file = path.join(folder, "esbuild")

	mkdirSync(folder, { recursive: true })
	writeFileSync(file, "#!/bin/sh\nexit 1\n", { mode: 0o755 })

	return file
}

const unwrapped = (text: string): string => text.replace(/\s+/g, " ")

describe("essence doctor", () => {
	it("finds nothing wrong with a project that works", async () => {
		write(
			"../.vscode/extensions/extensions.json",
			JSON.stringify([
				{ identifier: { id: "other.one" }, version: "9.9.9" },
				{
					identifier: { id: "essence.essence-language" },
					version: "0.7.0",
				},
			]),
		)

		let { code, stderr, stdout } = await doctor()

		expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		expect(stdout).toMatch(/✔ essence +\d+\.\d+\.\d+ on Bun \d/)
		expect(stdout).toMatch(/✔ extension +0\.7\.0 in VS Code\n/)
		expect(stdout).toMatch(/✔ project +essence\.json\n/)
		expect(stdout).toMatch(/✔ sources +1 source · 1 with tests · 1 test\n/)
		expect(stdout).toMatch(/✔ caches +\d\S* [kM]?B in all/)
		expect(stdout).toMatch(/✔ compiler +built a test program in /)
		expect(stdout).toEndWith("\n  READY TO BUILD\n\n")
		expect(await json()).toMatchObject({
			command: "doctor",
			ok: true,
			verdict: "ready",
			checks: {
				extension: {
					extensions: [{ editor: "VS Code", version: "0.7.0" }],
				},
				sources: { sources: 1, filesWithTests: 1, tests: 1 },
				compiler: { works: true },
			},
		})
	})

	it("counts nothing that is merely absent as a problem", async () => {
		rmSync(project, { recursive: true })
		mkdirSync(project)

		let { code, stdout } = await doctor()

		expect(code).toBe(0)
		expect(stdout).toMatch(/– extension +not found/)
		expect(stdout).toMatch(/– project +No essence\.json applies here/)
		expect(stdout).toMatch(/– sources +none here yet/)
		expect(stdout).toEndWith("\n  READY TO BUILD\n\n")
	})

	it("warns of a setting that can not be read, and says where", async () => {
		write(
			"essence.json",
			'{\n\t"exclud": [],\n\t"test": { "cases": "many" }\n}\n',
		)

		let { code, stderr, stdout } = await doctor()

		expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
		expect(stdout).toMatch(/⚠ project +essence\.json\n/)
		expect(stdout).toContain("essence.json:2:2 ")
		expect(stdout).toContain("essence.json:3:")
		expect(
			unwrapped(stdout).split("A setting that can not be read keeps its"),
		).toHaveLength(2)
		expect(stdout).toEndWith("\n  READY TO BUILD  2 warnings\n\n")

		let { checks, ok, verdict } = await json()

		expect({ ok, verdict }).toEqual({
			ok: true,
			verdict: "ready-with-warnings",
		})
		expect(checks.project.problems[0]).toEqual({
			id: "unknown-setting",
			severity: "warning",
			line: 2,
			column: 2,
		})
	})

	it("fails where nothing could be built", async () => {
		write("taken", "a file")
		write("essence.json", '{ "build": { "out": "taken" } }\n')

		let { code, stderr, stdout } = await doctor()

		expect({ code, stdout }).toEqual({ code: 1, stdout: "" })
		expect(unwrapped(stderr)).toContain(
			'✖ project essence.json Nothing can be written into taken, which "build.out" names. Check the permissions',
		)
		expect(stderr).toEndWith("\n  NOT READY TO BUILD  1 error\n\n")
		expect(await json()).toMatchObject({ ok: false, verdict: "not-ready" })
	})

	it.skipIf(isWindows)(
		"fails where a part of the compiler is broken",
		async () => {
			let env = { ESBUILD_BINARY_PATH: brokenBundler(root) }
			let { code, stderr } = await doctor([], env)

			expect(code).toBe(1)
			expect(unwrapped(stderr)).toMatch(
				/✖ compiler The compiler can not build a test program: .+ Install @essence-lang\/cli again/,
			)
			expect(stderr).toContain("NOT READY TO BUILD  1 error")
			expect((await json(env)).checks.compiler).toMatchObject({
				works: false,
				problems: [{ id: "compiler-failed", severity: "error" }],
			})
		},
	)

	it("warns of sources whose tests can not run", async () => {
		write("Broken.tests.es", "implementation {\n")

		let { code, stdout } = await doctor()

		expect(code).toBe(0)
		expect(unwrapped(stdout)).toContain(
			"Broken.tests.es does not parse, so its tests can not run. essence check says why.",
		)
	})

	it("warns of a cache that can not be written to", async () => {
		write("../file", "")

		let { code, stdout } = await doctor([], {
			ESSENCE_CLI_CACHE: path.join(root, "file"),
			ESSENCE_RESULTS_CACHE: "off",
		})

		expect(code).toBe(0)
		expect(unwrapped(stdout)).toContain(
			"The cache ~/file can not be written to. essence run and essence test need it.",
		)
		expect(stdout).toContain("ESSENCE_RESULTS_CACHE turns results off")
		expect(stdout).toContain("READY TO BUILD  1 warning\n")
	})

	it("says why the terminal does not do something, without a warning", async () => {
		let { stdout } = await doctor([], { ESSENCE_UNICODE: "off" })

		expect(unwrapped(stdout)).toContain(
			"off: Unicode (ESSENCE_UNICODE turns it off)",
		)
		expect(unwrapped(stdout)).toMatch(
			/off: colour, links, [a-z, ]+ \(stderr is not a terminal\)/,
		)
		expect(stdout).toContain("\n  READY TO BUILD\n")

		await onTerminal(
			[process.execPath, binary, "doctor"],
			{
				cwd: project,
				env: environment({ NO_COLOR: "1", TERM_PROGRAM: "WezTerm" }),
			},
			async (screen) => {
				expect(await screen.exitCode).toBe(0)
				expect(unwrapped(screen.text())).toContain(
					"on: Unicode, links, tab title, notifications (osc9), pager, keys, live progress",
				)
				expect(unwrapped(screen.text())).toContain(
					"off: colour (NO_COLOR is set)",
				)
			},
		)
	})

	it("reads well in a narrow window without Unicode", async () => {
		write("essence.json", '{ "exclud": [] }\n')

		let { stdout } = await doctor([], {
			COLUMNS: "60",
			ESSENCE_UNICODE: "0",
		})
		let own = path.dirname(path.dirname(binary))
		// They stay whole, so that they can be copied.
		let isWhole = (line: string): boolean =>
			line.includes(own) || line.includes("https://")

		expect(stdout).toMatch(/^[\n\x20-\x7e]*$/)
		expect(
			stdout
				.split("\n")
				.filter((line) => line.length > 60 && !isWhole(line)),
		).toEqual([])
	})

	it("prints only the problems and the verdict under --quiet", async () => {
		expect((await doctor(["--quiet"])).stdout).toBe("  READY TO BUILD\n")

		write("essence.json", '{ "exclud": [] }\n')

		let { stdout } = await doctor(["--quiet"])

		expect(stdout).toStartWith("  ⚠ project")
		expect(stdout).not.toContain("compiler")
	})

	it("takes no names", async () => {
		expect((await doctor(["Main.es"])).code).toBe(2)
	})
})

describe("a check that does not end", () => {
	let context = createContext(emptyOptions)
	let shared = { configuration: defaultConfiguration() }
	let never = new Promise<never>(() => {})

	it("is given up, as is one that throws", async () => {
		let settled = async (run: () => Promise<never>, patience: number) =>
			(await settle({ name: "spec", patience, run }, context, shared))
				.checked.problems
		let [late] = await settled(() => never, 1)
		let [thrown] = await settled(async () => {
			throw new Error("no luck")
		}, 10_000)

		expect(late).toMatchObject({ id: "check-too-slow" })
		expect(thrown).toMatchObject({
			id: "check-failed",
			message: "This could not be checked: no luck",
		})
	})

	// Reading a pipe waits until somebody writes into it.
	it.skipIf(isWindows)(
		"takes no other with it, nor the process",
		async () => {
			await spawnAndWait(["mkfifo", path.join(project, "Pipe.es")])

			let { checks, ok } = await json()

			expect(ok).toBe(true)
			expect(checks.sources.problems).toMatchObject([
				{ id: "check-too-slow" },
			])
			expect(checks.caches.problems).toEqual([])
			expect(checks.compiler.works).toBe(true)
		},
	)

	it.skipIf(isWindows)(
		"is not started for a pipe as a project file",
		async () => {
			rmSync(path.join(project, "essence.json"))
			await spawnAndWait(["mkfifo", path.join(project, "essence.json")])

			let { code, stderr } = await doctor()

			expect(code).toBe(1)
			expect(unwrapped(stderr)).toContain(
				"essence.json is a pipe, and every command waits for it.",
			)
		},
	)
})

describe("the JSON of essence doctor", () => {
	it("holds nothing of the user, the project or the variables", async () => {
		let word = "Zebrafish"
		let folder = path.join(root, `${word}Home`, `${word}Project`)
		let secret = `${word}-secret`
		let home = path.join(root, `${word}Home`)
		let put = (file: string, text: string): void => {
			mkdirSync(path.dirname(file), { recursive: true })
			writeFileSync(file, text)
		}
		// Every check fails in its own way, since a failure says the most.
		let projectFiles = [
			`{ "${word}": "${secret}", "exclude": ["${word}"], "test": { "cases": "${word}", "skipTags": [7] }, "build": { "out": "${word}.es", "withoutOptimisations": ["${word}"] } }`,
			`{ "${word}": ${word}`,
		]
		let env = {
			HOME: home,
			USER: word,
			LOGNAME: word,
			XDG_CACHE_HOME: path.join(home, word),
			ESSENCE_CLI_CACHE: path.join(folder, `${word}.es`),
			ESSENCE_RESULTS_CACHE: path.join(folder, word),
			ESSENCE_EDITOR: `${word}://{path}`,
			ESSENCE_PAGER: `less --${word}`,
			ESSENCE_NOTIFICATIONS: word,
			ESBUILD_BINARY_PATH: brokenBundler(path.join(home, word)),
			TERM_PROGRAM: word,
			TERM: word,
			LANG: word,
			NO_COLOR: word,
			GITHUB_TOKEN: secret,
			ESSENCE_UNICODE: "",
		}

		for (let file of [".vscode", ".cursor"]) {
			put(
				path.join(home, file, "extensions", "extensions.json"),
				JSON.stringify([
					{
						identifier: { id: "essence.essence-language" },
						version: file === ".cursor" ? "1.2.3" : `1.2.3-${word}`,
						location: { path: path.join(home, word) },
					},
				]),
			)
		}

		put(path.join(folder, `${word}.es`), `implementation { ${word}`)
		put(path.join(folder, `${word}.tests.es`), `tests { ${word}`)
		put(
			path.join(folder, "package.json"),
			`{ "essence": { "${word}": 1 } }`,
		)

		for (let text of projectFiles) {
			put(path.join(folder, "essence.json"), text)

			let run = (argv: Array<string>) =>
				spawnAndWait([process.execPath, binary, "doctor", ...argv], {
					cwd: folder,
					env: environment(env),
				})
			let { stderr, stdout } = await run(["--json"])
			let { checks } = JSON.parse(stdout)

			expect(stderr).toBe("")
			expect(checks.project.problems.length).toBeGreaterThan(0)
			expect(checks.sources.problems).toHaveLength(1)
			expect(checks.caches.problems).not.toEqual([])
			expect(checks.compiler.problems).toHaveLength(1)
			expect(checks.extension.extensions).toEqual([
				{ editor: "Cursor", version: "1.2.3" },
			])
			expect(checks.terminal.variables).toContain("ESSENCE_EDITOR")

			// The planted words do reach a person, so they were there to be taken.
			expect((await run([])).stderr).toContain(word)

			for (let planted of [
				word,
				root,
				tmpdir(),
				hostname(),
				`/${userInfo().username}`,
				path.dirname(path.dirname(binary)),
				process.execPath,
			]) {
				expect(stdout.toLowerCase()).not.toContain(
					planted.toLowerCase(),
				)
			}

			// No absolute path at all, whoever's it is.
			expect(stdout).not.toMatch(/"(?:\/|[A-Za-z]:\\|~)/)
			expect(stdout).not.toMatch(/\/(?:home|Users|private|tmp|var)\//)
		}
	})

	it("takes only a plain version from the list of an editor", () => {
		let list = (version: unknown, id = "essence.essence-language") =>
			JSON.stringify([null, {}, { identifier: { id }, version }])

		expect(extensionVersion(list("0.7.0"))).toBe("0.7.0")
		expect(
			extensionVersion(list("0.7.0", "Essence.essence-language")),
		).toBe("0.7.0")
		expect(extensionVersion(list("0.7.0", "other.extension"))).toBe(null)
		expect(extensionVersion(list("/home/me/0.7.0"))).toBe(null)
		expect(extensionVersion(list(7))).toBe(null)
		expect(extensionVersion("{}")).toBe(null)
		expect(extensionVersion("not JSON")).toBe(null)
	})
})

describe("the runtime", () => {
	it("is too old only below Node 22", () => {
		expect(checkRuntime({ node: "20.11.1" }).problems).toMatchObject([
			{ id: "old-runtime", keepsFromBuilding: true },
		])
		expect(checkRuntime({ node: "22.0.0" }).problems).toEqual([])
		// Bun names a Node version that it stands in for.
		expect(checkRuntime({ node: "20.0.0", bun: "1.4.5" })).toEqual({
			name: "Bun 1.4.5",
			problems: [],
		})
	})
})
