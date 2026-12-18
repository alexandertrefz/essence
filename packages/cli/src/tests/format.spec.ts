import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { EXIT_FAILURE, EXIT_SUCCESS, EXIT_USAGE } from "../actions"
import { run } from "../index"
import { createPalette, createTheme, stripAnsi } from "../theme"
import { capture, onTerminal, within, withFiles } from "./harness"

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

// The time is the one part of a report that differs between two runs.
function withoutTimes(text: string): string {
	return text.replace(/ [·*] [\d.]+ m?s$/gm, "")
}

describe("essence format --check", () => {
	let files = {
		"src/App.es": MESSY,
		"src/Broken.es": BROKEN,
		"src/Done.es": FORMATTED,
		"src/Other.es": FORMATTED,
	}

	it("gives each file a verdict, and counts them all", async () => {
		await withFiles(files, async (directory) => {
			let { code, out, err } = await formatIn(directory, [
				"--check",
				"--color=never",
				"src",
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(out).toBe("")
			expect(withoutTimes(stripAnsi(err))).toBe(
				[
					"  essence format --check · 4 files",
					"",
					"    ✎ would change    src/App.es · 1 line re-indented",
					"    ✖ does not parse  src/Broken.es",
					"    ✔ formatted       2 files",
					"",
					"error[syntax-error]: Expected an Identifier but found '='.",
					"   ╭─┤ src/Broken.es:2:11 │",
					"   │",
					" 2 │     constant = = =",
					"   │              ▲  ",
					"   │              ╰── here",
					"───╯",
					"",
					"  FORMAT CHECK FAILED  1 of 4 files would change · 1 does not parse · 2 formatted",
					"",
				].join("\n"),
			)
		})
	})

	it("says how many do not parse where none would change", async () => {
		await withFiles(
			{ "A.es": BROKEN, "B.es": BROKEN, "C.es": FORMATTED },
			async (directory) => {
				let { err } = await formatIn(directory, ["--check", "."])

				expect(stripAnsi(err)).toContain(
					"2 of 3 files do not parse · 1 formatted",
				)
				// One formatted file is named, since a count says less.
				expect(stripAnsi(err)).toContain("✔ formatted       C.es")
			},
		)
	})

	it("counts a file it can not read", async () => {
		await withFiles(files, async (directory) => {
			let { code, err } = await formatIn(directory, [
				"--check",
				"src/Done.es",
				"src/Gone.es",
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(stripAnsi(err)).toContain(
				"1 of 2 files could not be read · 1 formatted",
			)
		})
	})

	it("prints one line however many files are formatted", async () => {
		let many = Object.fromEntries(
			Array.from({ length: 100 }, (_, index) => [
				`File${index}.es`,
				FORMATTED,
			]),
		)

		await withFiles(many, async (directory) => {
			let { code, out, err } = await formatIn(directory, ["--check", "."])

			expect(code).toBe(EXIT_SUCCESS)
			expect(err).toBe("")
			expect(withoutTimes(stripAnsi(out))).toBe(
				"  FORMAT CHECK PASSED  100 files\n",
			)
		})
	})

	it("names every file under --verbose, and none under --quiet", async () => {
		await withFiles(files, async (directory) => {
			let verbose = await formatIn(directory, [
				"--check",
				"--verbose",
				"src",
			])
			let quiet = await formatIn(directory, ["--check", "-q", "src"])

			expect(stripAnsi(verbose.err)).toContain(
				"✔ formatted       src/Other.es",
			)
			expect(stripAnsi(quiet.err)).not.toContain("src/App.es")
			expect(stripAnsi(quiet.err)).toContain("src/Broken.es:2:11")
			expect(stripAnsi(quiet.err)).toContain("FORMAT CHECK FAILED")
		})
	})

	it("closes the check of one file with its name", async () => {
		await withFiles(files, async (directory) => {
			for (let [fileName, closing] of [
				[
					"src/App.es",
					"FORMAT CHECK FAILED  src/App.es would change · 1 line re-indented",
				],
				[
					"src/Broken.es",
					"FORMAT CHECK FAILED  src/Broken.es does not parse",
				],
				["src/Done.es", "FORMAT CHECK PASSED  src/Done.es"],
			] as Array<[string, string]>) {
				let { out, err } = await formatIn(directory, [
					"--check",
					fileName,
				])

				expect(
					withoutTimes(stripAnsi(out + err))
						.trimEnd()
						.split("\n")
						.at(-1),
				).toBe(`  ${closing}`)
			}
		})
	})

	it("reads without Unicode", async () => {
		await withFiles(files, async (cwd) => {
			// The frame of a full report is drawn in Unicode everywhere.
			let { stderr } = await spawnFormat(
				["--check", "--diagnostics=short", "src"],
				{ cwd, variables: { ESSENCE_UNICODE: "0" } },
			)

			// oxlint-disable-next-line no-control-regex
			expect(stderr).toMatch(/^[\x00-\x7f]*$/)
			expect(stderr).toContain("~ would change")
			expect(stderr).toContain("x does not parse")
			expect(stderr).toContain("+ formatted")
		})
	})
})

describe("essence format without --check", () => {
	let files = {
		"src/App.es": MESSY,
		"src/Done.es": FORMATTED,
		"src/Other.es": FORMATTED,
	}

	it("says what it wrote, and that the rest was formatted", async () => {
		await withFiles(files, async (directory) => {
			let first = await formatIn(directory, ["src"])
			let second = await formatIn(directory, ["src"])

			expect(first.code).toBe(EXIT_SUCCESS)
			expect(first.err).toBe("")
			expect(withoutTimes(stripAnsi(first.out))).toBe(
				[
					"  essence format · 3 files",
					"",
					"    ✎ formatted  src/App.es · 1 line re-indented",
					"",
					"  FORMAT SUCCESSFUL  1 of 3 files formatted · 2 already were",
					"",
				].join("\n"),
			)
			expect(withoutTimes(stripAnsi(second.out))).toBe(
				"  FORMAT SUCCESSFUL  3 files already formatted\n",
			)
		})
	})

	it("closes one file with what it did to it", async () => {
		await withFiles(files, async (directory) => {
			let first = await formatIn(directory, ["src/App.es"])
			let second = await formatIn(directory, ["src/App.es"])

			expect(withoutTimes(stripAnsi(first.out))).toBe(
				"  FORMAT SUCCESSFUL  src/App.es · 1 line re-indented\n",
			)
			expect(withoutTimes(stripAnsi(second.out))).toBe(
				"  FORMAT SUCCESSFUL  src/App.es already formatted\n",
			)
		})
	})

	it("goes on below a path where the window is narrow", async () => {
		let messy =
			"implementation {\n  constant a = 1\n  constant bcd=2\n\n\n  constant c = 3\n}\n"

		await withFiles(
			{ "A.es": messy, "B.es": FORMATTED },
			async (directory) => {
				await onTerminal(
					[process.execPath, binary, "format", "."],
					{ columns: 50, cwd: directory, env: { NO_COLOR: "1" } },
					async (screen) => {
						await screen.until("already was")

						expect(screen.text()).toContain(
							[
								"    ✎ formatted  A.es · 3 lines re-indented",
								"      2 lines re-spaced · 1 blank line removed",
								"",
							].join("\r\n"),
						)
					},
				)
			},
		)
	})

	it("counts what it wrote beside a file that failed", async () => {
		await withFiles(
			{ ...files, "src/Broken.es": BROKEN },
			async (directory) => {
				let { code, out, err } = await formatIn(directory, ["src"])
				let report = stripAnsi(err)

				expect(code).toBe(EXIT_FAILURE)
				expect(out).toBe("")
				expect(report).toContain("✖ does not parse  src/Broken.es")
				expect(report).toContain("✎ formatted       src/App.es")
				expect(report).toContain(
					"FORMAT FAILED  1 of 4 files does not parse · 1 formatted · 2 already were",
				)
				expect(
					readFileSync(path.join(directory, "src/App.es"), "utf8"),
				).toBe(FORMATTED)
			},
		)
	})
})

describe("a file that essence format refuses", () => {
	let reports = (text: string): string =>
		text.slice(0, text.lastIndexOf("\n\n"))

	// `return` has a fix to preview, and `=` has none.
	let returning =
		"implementation {\n\tfunction greet(_ name: String) -> String {\n\t\treturn name\n\t}\n}\n"

	it("looks as it does in essence check", async () => {
		await withFiles(
			{ "Broken.es": BROKEN, "Return.es": returning },
			async (directory) => {
				for (let argv of [
					["Broken.es"],
					["Return.es"],
					["Return.es", "--color", "always"],
				]) {
					let viaCheck = await within(directory, () =>
						capture(() => run(["check", ...argv], "essence")),
					)
					let viaFormat = await formatIn(directory, [
						"--check",
						...argv,
					])

					expect(viaCheck.err).toContain("error")
					expect(reports(viaFormat.err)).toBe(reports(viaCheck.err))
				}
			},
		)
	})

	it("follows --diagnostics short and github", async () => {
		await withFiles({ "Broken.es": BROKEN }, async (directory) => {
			let short = await formatIn(directory, [
				"--check",
				"--diagnostics=short",
				"Broken.es",
			])
			// On a runner of GitHub the path is the one from its workspace.
			let github = await spawnFormat(
				["--check", "--diagnostics=github", "Broken.es"],
				{ cwd: directory, variables: { GITHUB_WORKSPACE: "" } },
			)

			expect(stripAnsi(short.err).split("\n")[0]).toBe(
				"Broken.es:2:11: error[syntax-error]: Expected an Identifier but found '='.",
			)
			expect(github.stderr).toStartWith("::group::Broken.es · 1 error\n")
			expect(github.stderr).toContain(
				"\n::endgroup::\n::error file=Broken.es,line=2,endLine=2,col=11,endColumn=12,title=syntax-error::",
			)
		})
	})

	it("says why a Comment stops it", async () => {
		await withFiles(
			{
				"Prices.es":
					"implementation {\n\tconstant price = /* cents */ 12\n}\n",
			},
			async (directory) => {
				let { code, err } = await formatIn(directory, ["Prices.es"])

				expect(code).toBe(EXIT_FAILURE)
				expect(stripAnsi(err)).toContain("error[comment-before-code]")
				expect(stripAnsi(err)).toContain("Prices.es:2:19")
			},
		)
	})

	it("suggests the file that a misspelt name is close to", async () => {
		await withFiles({ "Prices.es": FORMATTED }, async (directory) => {
			let { code, err } = await formatIn(directory, ["Price.es"])

			expect(code).toBe(EXIT_FAILURE)
			expect(stripAnsi(err)).toContain("No such file: Price.es")
			expect(stripAnsi(err)).toContain("Did you mean 'Prices.es'?")
		})
	})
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
							changes: ["1 line re-indented"],
							written: true,
							diagnostics: [],
						},
						{
							input: "Broken.es",
							ok: false,
							changed: false,
							written: false,
							diagnostics: [
								{
									file: "Broken.es",
									code: "syntax-error",
									line: 2,
									column: 11,
								},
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

describe("essence format --diff", () => {
	let files = {
		"src/App.es": MESSY,
		"src/Done.es": FORMATTED,
	}
	let patch = [
		"--- a/src/App.es",
		"+++ b/src/App.es",
		"@@ -1,3 +1,3 @@",
		" implementation {",
		'-  Terminal.inspect("hi")',
		'+\tTerminal.inspect("hi")',
		" }",
		"",
	].join("\n")

	it("writes a patch and nothing else to a pipe, whatever the colour", async () => {
		await withFiles(files, async (cwd) => {
			for (let argv of [[], ["--color", "always"]]) {
				let { code, stdout, stderr } = await spawnFormat(
					["--diff", "src", ...argv],
					{ cwd },
				)

				expect(code).toBe(EXIT_SUCCESS)
				expect(stdout).toBe(patch)
				expect(stripAnsi(stderr)).toContain(
					"1 of 2 files would change · 1 formatted",
				)
			}

			expect(readFileSync(path.join(cwd, "src/App.es"), "utf8")).toBe(
				MESSY,
			)
		})
	})

	it("fails with --check, which shows the same patch", async () => {
		await withFiles(files, async (cwd) => {
			let { code, stdout, stderr } = await spawnFormat(
				["--check", "--diff", "src"],
				{ cwd },
			)

			expect(code).toBe(EXIT_FAILURE)
			expect(stdout).toBe(patch)
			expect(stderr).toContain("FORMAT CHECK FAILED")
		})
	})

	it("holds the patch in the document of --json", async () => {
		await withFiles(files, async (directory) => {
			let { code, out, err } = await formatIn(directory, [
				"--diff",
				"--json",
				"src",
			])

			expect(code).toBe(EXIT_SUCCESS)
			expect(err).toBe("")
			expect(JSON.parse(out).files).toMatchObject([
				{ input: "src/App.es", ok: true, written: false, diff: patch },
				{ input: "src/Done.es", ok: true, written: false, diff: null },
			])
		})
	})

	it("shows what it would make of standard input", async () => {
		let { code, stdout, stderr } = await spawnFormat(
			["--stdin", "--stdin-filepath", "src/App.es", "--diff"],
			{ input: MESSY },
		)

		expect(code).toBe(EXIT_SUCCESS)
		expect(stdout).toBe(patch)
		expect(stderr).toContain("NOT FORMATTED  src/App.es would change")
	})

	it("writes nothing to stdout where nothing would change", async () => {
		await withFiles(files, async (cwd) => {
			let { code, stdout, stderr } = await spawnFormat(
				["--diff", "src/Done.es"],
				{ cwd },
			)

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toBe("")
			expect(stderr).toContain("ALREADY FORMATTED  src/Done.es")
		})
	})

	it("draws the whitespace in a terminal, red and green", async () => {
		await withFiles(files, async (cwd) => {
			await onTerminal(
				[process.execPath, binary, "format", "--diff", "src"],
				{ cwd, env: { ESSENCE_PAGER: "" } },
				async (screen) => {
					await screen.until("would change")

					let { failed, worked } = createPalette(
						createTheme(true, true),
					)

					expect(screen.text()).toContain(
						failed('- ··Terminal.inspect("hi")'),
					)
					expect(screen.text()).toContain(
						worked('+ →   Terminal.inspect("hi")'),
					)
					expect(stripAnsi(screen.text())).toContain(
						"A space is drawn as · and a tab as →",
					)
				},
			)
		})
	})

	it("reads without Unicode", async () => {
		await withFiles(files, async (cwd) => {
			await onTerminal(
				[process.execPath, binary, "format", "--diff", "src"],
				{ cwd, env: { ESSENCE_PAGER: "", ESSENCE_UNICODE: "0" } },
				async (screen) => {
					await screen.until("would change")

					let shown = stripAnsi(screen.text())

					expect(shown).toContain('- ~~Terminal.inspect("hi")')
					expect(shown).toContain('+ >   Terminal.inspect("hi")')
				},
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
