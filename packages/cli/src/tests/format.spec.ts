import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { EXIT_FAILURE, EXIT_SUCCESS, EXIT_USAGE } from "../actions"
import { run } from "../index"
import { stripAnsi } from "../theme"
import { capture, within, withFiles } from "./harness"

const MESSY = 'implementation {\n  Terminal.inspect("hi")\n}\n'
const FORMATTED = 'implementation {\n\tTerminal.inspect("hi")\n}\n'
const BROKEN = "implementation {\n\tconstant = = =\n}\n"

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))

// Nothing about the colours comes from whoever runs the suite.
function environment(
	variables: Record<string, string> = {},
): Record<string, string | undefined> {
	let { CI: _ci, FORCE_COLOR: _force, NO_COLOR: _no, ...own } = process.env

	return { ...own, ...variables }
}

async function formatIn(
	directory: string,
	argv: Array<string>,
): Promise<{ code: number; out: string; err: string }> {
	return within(directory, () =>
		capture(() => run(["format", ...argv], "essence")),
	)
}

// As a process of its own, which is what an editor or a script starts.
async function spawnFormat(
	argv: Array<string>,
	options: {
		cwd?: string
		input?: string
		variables?: Record<string, string>
	} = {},
) {
	return spawnAndWait([process.execPath, binary, "format", ...argv], {
		cwd: options.cwd,
		input: options.input,
		env: environment(options.variables),
	})
}

const isColoured = (text: string): boolean => stripAnsi(text) !== text

describe("essence format", () => {
	it("answers help the same way through help format and format --help", async () => {
		let viaHelp = await capture(() => run(["help", "format"], "essence"))
		let viaFlag = await capture(() => run(["format", "--help"], "essence"))

		expect(viaHelp.code).toBe(EXIT_SUCCESS)
		expect(viaFlag.code).toBe(EXIT_SUCCESS)
		expect(viaFlag.out).toBe(viaHelp.out)
		expect(viaHelp.out).toContain("essence format <files...> [options]")
		expect(viaHelp.out).toContain("--stdin-filepath <path>")
		expect(viaHelp.out).toContain("GLOBAL OPTIONS")
	})

	it("formats a source in place through the fmt alias", async () => {
		await withFiles({ "App.es": MESSY }, async (directory) => {
			let { code } = await within(directory, () =>
				capture(() => run(["fmt", "App.es"], "essence")),
			)

			expect(code).toBe(EXIT_SUCCESS)
			expect(readFileSync(path.join(directory, "App.es"), "utf8")).toBe(
				FORMATTED,
			)
		})
	})

	it("writes nothing under --check", async () => {
		await withFiles({ "App.es": MESSY }, async (directory) => {
			let { code, out, err } = await formatIn(directory, [
				"--check",
				"App.es",
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(out + err).toContain("App.es")
			expect(readFileSync(path.join(directory, "App.es"), "utf8")).toBe(
				MESSY,
			)
		})
	})

	it("takes a file whose name starts with a dash after --", async () => {
		await withFiles({ "-odd.es": MESSY }, async (directory) => {
			let { code } = await formatIn(directory, ["--", "-odd.es"])

			expect(code).toBe(EXIT_SUCCESS)
			expect(readFileSync(path.join(directory, "-odd.es"), "utf8")).toBe(
				FORMATTED,
			)
		})
	})
})

describe("the colour of essence format", () => {
	let files = { "src/App.es": MESSY, "src/Broken.es": BROKEN }

	for (let [name, argv, variables, coloured] of [
		["a pipe", [], {}, false],
		["--color always", ["--color", "always"], { NO_COLOR: "1" }, true],
		["--color never", ["--color", "never"], { FORCE_COLOR: "1" }, false],
		["FORCE_COLOR", [], { FORCE_COLOR: "1" }, true],
		["NO_COLOR", [], { NO_COLOR: "1", FORCE_COLOR: "1" }, false],
	] as Array<[string, Array<string>, Record<string, string>, boolean]>) {
		it(`follows ${name}`, async () => {
			await withFiles(files, async (cwd) => {
				let { code, stdout, stderr } = await spawnFormat(
					["--check", "src", ...argv],
					{ cwd, variables },
				)

				expect(code).toBe(EXIT_FAILURE)
				expect(isColoured(stdout + stderr)).toBe(coloured)
			})
		})
	}
})

describe("essence format --json", () => {
	it("writes one document that counts every file", async () => {
		await withFiles(
			{ "App.es": MESSY, "Broken.es": BROKEN, "Done.es": FORMATTED },
			async (directory) => {
				let { code, out, err } = await formatIn(directory, [
					"--json",
					".",
				])
				let report = JSON.parse(out)

				expect(code).toBe(EXIT_FAILURE)
				expect(err).toBe("")
				expect(report).toMatchObject({
					command: "format",
					ok: false,
					errors: 1,
					warnings: 0,
					files: [
						{
							input: "App.es",
							ok: true,
							changed: true,
							written: true,
							diagnostics: [],
						},
						{
							input: "Broken.es",
							ok: false,
							changed: false,
							written: false,
							diagnostics: [
								{ file: "Broken.es", line: 2, column: 11 },
							],
						},
						{
							input: "Done.es",
							ok: true,
							changed: false,
							written: false,
						},
					],
				})
			},
		)
	})

	it("says what a check would change, and writes nothing", async () => {
		await withFiles({ "App.es": MESSY }, async (directory) => {
			let { code, out } = await formatIn(directory, [
				"--check",
				"--json",
				"App.es",
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(JSON.parse(out)).toMatchObject({
				ok: false,
				errors: 0,
				files: [{ ok: false, changed: true, written: false }],
			})
			expect(readFileSync(path.join(directory, "App.es"), "utf8")).toBe(
				MESSY,
			)
		})
	})
})

describe("essence format --stdin", () => {
	it("writes the formatted source and nothing else", async () => {
		for (let argv of [[], ["--color", "always"], ["--verbose"]]) {
			let { code, stdout, stderr } = await spawnFormat(
				["--stdin", ...argv],
				{ input: MESSY },
			)

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toBe(FORMATTED)
			expect(stderr).toBe("")
		}
	})

	it("keeps standard output empty when the source does not parse", async () => {
		let { code, stdout, stderr } = await spawnFormat(
			["--stdin", "--stdin-filepath", "src/App.es"],
			{ input: BROKEN },
		)

		expect(code).toBe(EXIT_FAILURE)
		expect(stdout).toBe("")
		expect(stderr).toContain("src/App.es:2:11")
	})

	it("reports a check on standard error alone", async () => {
		let unformatted = await spawnFormat(["--stdin", "--check"], {
			input: MESSY,
		})
		let formatted = await spawnFormat(["--stdin", "--check"], {
			input: FORMATTED,
		})

		expect(unformatted.code).toBe(EXIT_FAILURE)
		expect(unformatted.stdout).toBe("")
		expect(unformatted.stderr).not.toBe("")
		expect(formatted.code).toBe(EXIT_SUCCESS)
		expect(formatted.stdout).toBe("")
	})
})

describe("a usage error of essence format", () => {
	for (let [argv, message] of [
		[[], "needs at least one file or directory"],
		[["--nonsense"], 'Unknown option "--nonsense"'],
		[["--stdin", "App.es"], "--stdin formats standard input"],
		[["--stdin", "--json"], "--stdin and --json both write"],
		[["--stdin-filepath", "App.es"], "--stdin-filepath needs --stdin"],
		[["--json", "--diagnostics", "short", "App.es"], "contradict"],
		[["none/*.es"], 'No files match "none/*.es"'],
	] as Array<[Array<string>, string]>) {
		it(`refuses ${["format", ...argv].join(" ")}`, async () => {
			let { code, out, err } = await capture(() =>
				run(["format", ...argv], "essence"),
			)

			expect(code).toBe(EXIT_USAGE)
			// `--json` puts it into the document.
			expect(out + err).toContain(message)
		})
	}
})
