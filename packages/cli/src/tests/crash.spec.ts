import { afterAll, beforeEach, describe, expect, it } from "bun:test"
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { stripAnsi } from "@essence-lang/ariadne"
import { type Finished, spawnAndWait } from "@essence-lang/fixtures/spawn"

import { emptyOptions } from "../args"
import { createContext } from "../context"
import { type Crash, KEPT_REPORTS } from "../crash"
import {
	commandOutline,
	crashIssueAddress,
	LONGEST_ADDRESS,
} from "../crashIssue"
import {
	framesOf,
	headOf,
	isFromProject,
	packagePath,
	systemFailureOf,
	topFrame,
	withoutRuntimeFrames,
} from "../trace"
import { onTerminal, withFiles } from "./harness"

// What the command says when the toolchain itself throws. The throw is put in by
// `crashing.ts`, into a process of its own.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const crashing = fileURLToPath(import.meta.resolve("./crashing"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-crash-"))
const reports = path.join(caches, "crashes")

beforeEach(() => {
	rmSync(reports, { recursive: true, force: true })
})

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

const source = (name: string, expected = 3): string =>
	`implementation {\n\tconstant ${name} = 1::add(2)\n}\n\ntests {\n\ttest "adds" {\n\t\texpect ${name}::is(${expected})\n\t}\n}\n`
const FINE = source("total")
const CRASH = source("crashHere")

type Place =
	| "generate"
	| "enrich"
	| "validate"
	| "mutant"
	| "format"
	| "command"
	| "rejection"
	| "workerEnds"
	| "workerThrows"

const command = [process.execPath, "--preload", crashing, binary]

function environment(place: Place | null): Record<string, string> {
	// A session draws nothing live under CI.
	let {
		CI: _ci,
		NO_COLOR: _noColor,
		FORCE_COLOR: _forceColor,
		...inherited
	} = process.env

	return {
		...(inherited as Record<string, string>),
		ESSENCE_CLI_CACHE: caches,
		ESSENCE_RESULTS_CACHE: "off",
		ESSENCE_UNICODE: "1",
		COLUMNS: "200",
		...(place === null ? {} : { ESSENCE_SPEC_CRASH: place }),
	}
}

function crash(
	place: Place | null,
	files: Record<string, string>,
	argv: Array<string>,
	env: Record<string, string> = {},
): Promise<Finished> {
	return withFiles({ "essence.json": "{}\n", ...files }, (directory) =>
		spawnAndWait([...command, ...argv], {
			cwd: directory,
			env: { ...environment(place), ...env },
		}),
	)
}

const BADGE = "COMPILER CRASHED"
const count = (text: string, part: string): number =>
	text.split(part).length - 1
const reportIn = (text: string): string =>
	readFileSync(/\S+crash-[0-9a-f]{8}\.txt/.exec(text)![0], "utf8")

describe("a crash of the compiler", () => {
	it("is named by its stage, its file and its first frame", async () => {
		let { code, stderr, stdout } = await crash(
			"generate",
			{ "Crash.es": CRASH },
			["build", "Crash.es"],
		)

		expect(code).toBe(1)
		expect(stdout).toBe("")
		expect(stderr).toMatch(
			/\n {2}COMPILER CRASHED {2}while generating JavaScript for Crash\.es\n {4}at compiler\/src\/embed\/emit\.ts:\d+:\d+\n {4}full report {2}\S+crash-[0-9a-f]{8}\.txt\n\n {4}To report it, .*\n\nhttps:\S+\n$/,
		)
		expect(stderr).not.toContain("    at async")

		let report = reportIn(stderr)

		expect(report).toContain("command   essence build Crash.es\n")
		expect(report).toMatch(/while generating JavaScript for \/.*Crash\.es/)
		expect(report).toContain("TypeError: no such kind\n    at ")
		expect(report).toContain("Caused by: Error: the cause\n    at ")
	})

	for (let [place, words] of [
		["enrich", "while inferring types in Main.es"],
		["validate", "while validating Main.es"],
	] as const) {
		it(`says it was ${words.replace(" Main.es", "")}`, async () => {
			let { code, stderr } = await crash(place, { "Main.es": FINE }, [
				"check",
				"Main.es",
			])

			expect(code).toBe(1)
			expect(stderr).toContain(`  ${BADGE}  ${words}\n`)
			expect(count(stderr, BADGE)).toBe(1)
		})
	}

	it("prints the whole trace under --verbose", async () => {
		let { stderr } = await crash("generate", { "Crash.es": CRASH }, [
			"build",
			"Crash.es",
			"--verbose",
		])

		expect(stderr).toMatch(/\n {8}at async compileFile \(\//)
		expect(stderr).toContain("Caused by: Error: the cause")
	})

	it("ends `run`, which has no other badge", async () => {
		let { code, stderr, stdout } = await crash(
			"generate",
			{ "Crash.es": CRASH },
			["run", "Crash.es"],
		)

		expect(code).toBe(1)
		expect(stdout).toBe("")
		expect(stderr).toContain(`  ${BADGE}  while generating JavaScript`)
	})

	it("stands beside the mistakes in other files of a batch", async () => {
		let { code, stderr } = await crash(
			"generate",
			{
				"Crash.es": CRASH,
				"Fine.es": FINE,
				"Wrong.es": FINE.replace("1::add", "missing::add"),
			},
			["build", "Crash.es", "Fine.es", "Wrong.es", "--jobs", "1"],
		)

		expect(code).toBe(1)
		expect(stderr).toMatch(/✖ Crash\.es +compiler crashed\n/)
		expect(stderr).toMatch(/✔ Fine\.es +→ Fine\.js/)
		expect(stderr).toMatch(/✖ Wrong\.es +\d errors?\n/)
		expect(stderr).toMatch(
			/ {2}COMPILER CRASHED {2}while generating JavaScript for Crash\.es · \d errors? in 1 of 3 files · /,
		)
		expect(stderr).not.toContain("BUILD FAILED")
	})

	it("names the files that one cause crashed", async () => {
		let { stderr } = await crash(
			"validate",
			{ "One.es": FINE, "Two.es": FINE },
			["check", "One.es", "Two.es"],
		)

		expect(stderr).toMatch(
			/ {2}COMPILER CRASHED {2}in 2 of 2 files · .*\n {4}while validating One\.es and Two\.es\n {4}at validateGuarded \(compiler\/src\/analysis\.ts:\d+:\d+\)\n {4}full report /,
		)
	})

	for (let [place, words] of [
		["generate", "while generating JavaScript for Crash.es"],
		["workerThrows", "while compiling Crash.es"],
		["workerEnds", "while compiling Crash.es"],
	] as const) {
		it(`in a worker keeps its trace: ${place}`, async () => {
			let { code, stderr } = await crash(
				place,
				{ "Crash.es": CRASH, "Fine.es": FINE },
				["build", "Crash.es", "Fine.es", "--jobs", "2"],
			)

			expect(code).toBe(1)
			expect(stderr).toContain(`  ${BADGE}  ${words}`)
			expect(stderr).toMatch(/✔ Fine\.es +→ Fine\.js/)
			expect(stderr).toMatch(/\n {4}at \S*(?:compiler|cli)\/src\//)
			expect(reportIn(stderr)).toContain(
				place === "workerEnds"
					? "A compile worker ended with exit code 7"
					: "TypeError: no such kind\n    at ",
			)
		})
	}

	it("fails the tests of its file, and the others still run", async () => {
		let { code, stderr } = await crash(
			"generate",
			{ "Crash.es": CRASH, "Fine.es": FINE },
			["test"],
		)

		expect(code).toBe(1)
		expect(stderr).toContain("the compiler crashed on ")
		expect(stderr).toMatch(
			/ {2}COMPILER CRASHED {2}1 passed · 1 file did not compile · .*\n {4}while generating JavaScript for \S*Crash\.es\n/,
		)
		expect(stderr).not.toContain("TESTS FAILED")
	})

	it("on a mutant is shown, and leaves the mutant invalid", async () => {
		let files = {
			"Main.es":
				'implementation {\n\tfunction next(_ value: Integer) -> Integer {\n\t\t<- value::add(1)\n\t}\n}\n\ntests {\n\ttest "adds" {\n\t\texpect next(1)::is(2)\n\t}\n}\n',
		}
		let { code, stderr } = await crash("mutant", files, [
			"test",
			"--mutate",
		])

		expect(code).toBe(0)
		expect(stderr).toMatch(/ {2}⚠ the compiler crashed on \d+ mutants?\n/)
		expect(stderr).toContain("full report")
	})
})

describe("a crash of the formatter", () => {
	it("reports the files it left as they were", async () => {
		let { code, stderr, stdout } = await crash(
			"format",
			{ "Main.es": FINE, "Other.es": FINE },
			["format", "Main.es", "Other.es"],
		)

		expect(code).toBe(1)
		expect(stdout).toBe("")
		expect(stderr).toContain("This is a bug in the formatter")
		expect(stderr).toMatch(
			/\n {2}COMPILER CRASHED {2}.*\n {4}while formatting Main\.es and Other\.es\n {4}at .*formatter\/src\/index\.ts:\d+:\d+\)\n {4}full report {2}\S+\n/,
		)
		expect(reportIn(stderr)).toContain("TypeError: no such kind")
		expect(stderr).not.toContain("FORMAT FAILED")
		expect(stderr).toContain(
			"title=Compiler+crash+while+formatting:+TypeError",
		)
	})

	it("is a part of the document under --json", async () => {
		let { code, stdout } = await crash("format", { "Main.es": FINE }, [
			"format",
			"Main.es",
			"--check",
			"--json",
		])
		let { crash: crashed, files, ok } = JSON.parse(stdout)

		expect(code).toBe(1)
		expect(ok).toBe(false)
		expect(files[0].diagnostics[0].code).toBe("internal-error")
		expect(crashed.places).toEqual([
			{
				file: "Main.es",
				stage: "format",
				message: "TypeError: no such kind",
				frame: expect.stringMatching(
					/^at .*formatter\/src\/index\.ts:\d+:\d+\)$/,
				),
			},
		])
	})
})

describe("a crash outside of a compile", () => {
	for (let place of ["command", "rejection"] as const) {
		it(`says what was running: ${place}`, async () => {
			let { code, stderr, stdout } = await crash(
				place,
				{ "Main.es": FINE },
				["check", "Main.es"],
			)

			expect(code).toBe(1)
			expect(stdout).toBe("")
			expect(stderr).toMatch(
				/^\n {2}COMPILER CRASHED {2}while running essence check\n {4}TypeError: no such kind\n {4}at .*cli\/src\/compile\.ts:\d+:\d+\)?\n {4}full report {2}\S+\n\n {4}To report it, .*\n\nhttps:\S+\n\n$/,
			)
		})
	}
})

describe("a crash under --json", () => {
	it("is a part of the document", async () => {
		let { code, stderr, stdout } = await crash(
			"generate",
			{ "Crash.es": CRASH },
			["build", "Crash.es", "--json"],
		)
		let document = JSON.parse(stdout)

		expect(code).toBe(1)
		expect(stderr).toBe("")
		expect(document.ok).toBe(false)
		expect(document.files[0].diagnostics[0].code).toBe("internal-error")
		expect(document.crash.places).toEqual([
			{
				file: "Crash.es",
				stage: "generate",
				message: "TypeError: no such kind",
				frame: expect.stringMatching(
					/^at compiler\/src\/embed\/emit\.ts:\d+:\d+$/,
				),
			},
		])
		expect(readFileSync(document.crash.report, "utf8")).toContain(
			"no such kind",
		)
	})

	it("is a document of its own where nothing compiled", async () => {
		let { code, stderr, stdout } = await crash(
			"command",
			{ "Main.es": FINE },
			["check", "Main.es", "--json"],
		)
		let document = JSON.parse(stdout)

		expect(code).toBe(1)
		expect(stderr).toBe("")
		expect(document).toMatchObject({
			command: "check",
			ok: false,
			files: [],
			error: "TypeError: no such kind",
		})
		expect(document.crash.places).toHaveLength(1)
	})

	for (let [place, file] of [
		["generate", CRASH],
		["command", FINE],
	] as const) {
		it(`is an event of \`test\`: ${place}`, async () => {
			let { code, stdout } = await crash(place, { "Main.es": file }, [
				"test",
				"--json",
			])
			let events = stdout
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line))

			expect(code).toBe(1)
			expect(events.filter(({ kind }) => kind === "crash")).toHaveLength(
				1,
			)
		})
	}

	it("is in a clean run neither", async () => {
		let { stdout } = await crash(null, { "Main.es": FINE }, [
			"check",
			"Main.es",
			"--json",
		])

		expect("crash" in JSON.parse(stdout)).toBe(false)
	})
})

describe("a crash in a session", () => {
	for (let [argv, crashed, mended] of [
		[["watch", "Main.es"], "compiler crashed", "BUILD SUCCESSFUL"],
		[["test", "--watch"], "compiler crashed on", "TESTS PASSED"],
	] as const) {
		it(`leaves \`${argv.join(" ")}\` up`, async () => {
			await withFiles(
				{ "essence.json": "{}\n", "Main.es": CRASH },
				(directory) =>
					onTerminal(
						[...command, ...argv, "--color", "never"],
						{
							cwd: directory,
							columns: 160,
							rows: 50,
							env: environment("generate"),
						},
						async (screen) => {
							await screen.until(crashed)
							await screen.until("full report")
							// The badge of the session is in its status line.
							await screen.until("quit")
							expect(screen.text()).toContain(BADGE)

							writeFileSync(path.join(directory, "Main.es"), FINE)
							await screen.until(mended)
							screen.type("q")

							expect(await screen.exitCode).toBe(0)
						},
					),
			)
		})
	}

	it("gives the terminal back when the session itself crashes", async () => {
		await withFiles({ "Main.es": FINE }, (directory) =>
			onTerminal(
				[...command, "watch", "Main.es", "--color", "never"],
				{ cwd: directory, env: environment("rejection") },
				async (screen) => {
					expect(await screen.exitCode).toBe(1)
					expect(screen.text()).toContain(
						"while running essence watch",
					)
				},
			),
		)
	})
})

describe("the report file", () => {
	it("is one for the same crash", async () => {
		let files = { "Crash.es": CRASH }

		await withFiles(files, async (directory) => {
			for (let _ of [1, 2]) {
				await spawnAndWait([...command, "build", "Crash.es"], {
					cwd: directory,
					env: environment("generate"),
				})
			}
		})

		expect(readdirSync(reports)).toHaveLength(1)
	})

	it("takes the place of the oldest", async () => {
		mkdirSync(reports, { recursive: true })

		for (let index = 0; index < KEPT_REPORTS; index += 1) {
			let file = path.join(reports, `crash-${index}.txt`)

			writeFileSync(file, "")
			utimesSync(file, 1000 + index, 1000 + index)
		}

		await crash("generate", { "Crash.es": CRASH }, ["build", "Crash.es"])

		let kept = readdirSync(reports)

		expect(kept).toHaveLength(KEPT_REPORTS)
		expect(kept).not.toContain("crash-0.txt")
		expect(kept).toContain("crash-1.txt")
	})

	it("leaves out the arguments of the program", async () => {
		let { stderr } = await crash("generate", { "Crash.es": CRASH }, [
			"run",
			"Crash.es",
			"--",
			"--token",
			"secret",
		])

		expect(reportIn(stderr)).toContain(
			"command   essence run Crash.es -- (2 more)\n",
		)
	})

	it("is on the screen where it can not be written", async () => {
		await withFiles(
			{ taken: "a file, so no folder" },
			async (directory) => {
				let env = { ESSENCE_CLI_CACHE: path.join(directory, "taken") }
				let files = { "Crash.es": CRASH }
				let { code, stderr } = await crash(
					"generate",
					files,
					["build", "Crash.es"],
					env,
				)

				expect(code).toBe(1)
				expect(stderr).toContain(`  ${BADGE}  while generating`)
				expect(stderr).toContain("The report was not saved. Could not")
				expect(stderr).toContain("        at async compileFile (")

				let told = await crash(
					"generate",
					files,
					["build", "Crash.es", "--json"],
					env,
				)

				expect(JSON.parse(told.stdout).crash.report).toBe(null)
				expect(told.stderr).toContain(
					"TypeError: no such kind\n    at ",
				)
			},
		)
	})
})

describe("the address of a new issue", () => {
	const PAGE = "https://github.com/alexandertrefz/essence/issues/new"
	let contextOf = (...argv: Array<string>) =>
		createContext(emptyOptions, "essence", undefined, undefined, argv)
	let read = (address: URL) => ({
		page: address.origin + address.pathname,
		title: address.searchParams.get("title")!,
		body: address.searchParams.get("body")!,
	})
	let here = fileURLToPath(import.meta.resolve("../crash.ts"))
	let crashWith = (trace: string): Crash => ({
		stage: "enrich",
		fileName: "Main.es",
		trace,
	})

	it("is filled in with what a bug needs", async () => {
		let { stdout } = await crash("generate", { "Crash.es": CRASH }, [
			"build",
			"Crash.es",
			"--minify",
			"--json",
		])
		let { page, title, body } = read(
			new URL(JSON.parse(stdout).crash.issue),
		)

		expect(page).toBe(PAGE)
		expect(title).toBe("Compiler crash while generating: TypeError")
		expect(body).toStartWith("```\nversion: ")
		expect(body).toContain("\ncommand: essence build --minify --json\n")
		expect(body).toContain(`\nplatform: ${process.platform} `)
		expect(body).toMatch(
			/\n\nTypeError\nat compiler\/src\/embed\/emit\.ts:\d+:\d+\n(?:at .+\n){2,5}```\n/,
		)
		expect(body).toContain("left out, since they can be private")
	})

	// Every way that something of the reader's could get in, with a word of its own.
	it("holds nothing of the reader's", async () => {
		await withFiles(
			{ "essence.json": "{}\n", "secretFolder/secretFile.es": CRASH },
			async (directory) => {
				let { stderr } = await spawnAndWait(
					[
						...command,
						"run",
						"secretFolder/secretFile.es",
						"--out=secretOutput.js",
						"--",
						"--secretFlag",
						"secretArgument",
					],
					{
						cwd: directory,
						env: {
							...environment("generate"),
							SECRET: "secretVariable",
						},
					},
				)
				let address = /^https:\S+$/m.exec(stderr)![0]
				let { title, body } = read(new URL(address))
				let text = `${title}\n${body}`

				expect(text).toContain("command: essence run --out\n")
				expect(text).not.toMatch(/secret/i)
				expect(text).not.toContain("crashHere")
				// The message of the error, which can quote the source.
				expect(text).not.toContain("no such kind")
				expect(text).not.toContain("the cause")
				expect(text).not.toContain(directory)
				expect(text).not.toContain(userInfo().username)
				expect(text).not.toContain(homedir())
				// No path but those of the toolchain.
				expect(text).not.toMatch(/(?:^|[\s(])(?:\/|~|[A-Z]:\\)/m)
			},
		)
	})

	it("takes nothing from a trace but the toolchain's own", () => {
		let { title, body } = read(
			crashIssueAddress(contextOf("check", "Main.es"), "Bun 1", [
				crashWith(
					[
						"SecretError: quoted from secretSource",
						"    at secretProgram (/home/secret/app.mjs:1:2)",
						`    at secretName (${here}:3:4)`,
						`    at Object.reportText [as secretKey] (${here}:4:5)`,
						`    at async reportText (${here}:5:6)`,
						`Caused by: Error: secretCause\n    at reportText (${here}:6:7)`,
					].join("\n"),
				),
			]),
		)

		expect(title).toBe("Compiler crash while inferring types: Error")
		expect(body).not.toMatch(/secret/i)
		expect(body).toContain(
			"\nError\nat cli/src/crash.ts:3:4\nat cli/src/crash.ts:4:5\nat reportText (cli/src/crash.ts:5:6)\n```",
		)
	})

	it("names the options of a command, and none of their values", () => {
		for (let [argv, outline] of [
			[["Secret.es"], "essence build"],
			[["check", "Secret.es"], "essence check"],
			[
				["build", "-o", "secret", "--minify", "a.es", "--minify"],
				"essence build --out --minify",
			],
			[
				["test", "-fsecret", "--tag=secret"],
				"essence test --filter --tag",
			],
			[["test", "--secret", "-qw"], "essence test --quiet --watch"],
			[["run", "a.es", "--", "--minify"], "essence run"],
			[
				["format", "--stdin", "--stdin-filepath", "secret.es"],
				"essence format --stdin --stdin-filepath",
			],
		] as const) {
			expect(
				commandOutline({ argv: [...argv], programName: "essence" }),
			).toBe(outline)
		}
	})

	it("stays short enough to open, and is always whole", () => {
		let deep = `/${"deep/".repeat(80)}`
		let trace = [
			"RangeError: too deep",
			...Array.from(
				{ length: 10 },
				(_, index) =>
					`    at /node_modules/@essence-lang/compiler${deep}${index}&#+%é.js:1:${index}`,
			),
		].join("\n")
		let address = crashIssueAddress(contextOf("check"), "Bun 1", [
			crashWith(trace),
		])
		let { body } = read(address)

		expect(address.href.length).toBeLessThanOrEqual(LONGEST_ADDRESS)
		expect(address.href).toMatch(/^[!-~]+$/)
		expect(body).toContain(`at compiler${deep}0&#+%é.js:1:0\n`)
		expect(body).toEndWith("add what you may share.")
	})

	it("can be copied where the terminal draws no link", async () => {
		let { stderr } = await crash(
			"generate",
			{ "Crash.es": CRASH },
			["build", "Crash.es"],
			{ COLUMNS: "60" },
		)
		let [address, ...rest] = stderr
			.split("\n")
			.filter((line) => line.includes("https:"))

		expect(rest).toEqual([])
		expect(address).toStartWith(`${PAGE}?title=`)
		expect(stderr).not.toContain("\x1b")
		expect(stderr.replace(/\s+/g, " ")).toContain(
			"To report it, open this address in a browser. Nothing is sent by itself. Look through the text before you post it.",
		)

		for (let line of stderr.split("\n")) {
			if (!/^https:|crash-\w+\.txt$|^error\[/.test(line)) {
				expect(line.length).toBeLessThanOrEqual(60)
			}
		}
	})

	it("is behind a few words where the terminal draws links", async () => {
		let { stderr } = await crash(
			"generate",
			{ "Crash.es": CRASH },
			["build", "Crash.es"],
			{ FORCE_HYPERLINK: "1" },
		)
		let linked =
			// oxlint-disable-next-line no-control-regex
			/\x1b\]8;;(https:[^\x1b]+)\x1b\\Open a new issue on GitHub\x1b\]8;;\x1b\\/.exec(
				stderr,
			)

		expect(read(new URL(linked![1]!)).page).toBe(PAGE)
		expect(stripAnsi(stderr)).not.toContain("https://github.com")
		expect(stderr).toContain("Nothing is sent by itself.")
	})

	it("is in the report file too", async () => {
		let { stderr } = await crash("generate", { "Crash.es": CRASH }, [
			"build",
			"Crash.es",
		])
		let report = reportIn(stderr)

		expect(report).toContain("Look through it before you share")
		expect(report).toContain(/^https:\S+$/m.exec(stderr)![0])
	})
})

describe("what is no crash", () => {
	let expectNone = ({ code, stdout, stderr }: Finished): void => {
		expect(code).toBe(1)
		expect(stdout + stderr).not.toContain(BADGE)
		expect(stdout + stderr).not.toContain("Internal Compiler Error")
	}

	it("a mistake in the program", async () => {
		expectNone(
			await crash(null, { "Main.es": "implementation {\n\tx\n}\n" }, [
				"check",
				"Main.es",
			]),
		)
	})

	it("a test that fails", async () => {
		expectNone(
			await crash(null, { "Main.es": source("total", 4) }, ["test"]),
		)
	})

	// An administrator may write anywhere.
	it.skipIf(process.getuid?.() === 0)(
		"a folder that can not be written to",
		async () => {
			await withFiles({ "Main.es": FINE }, async (directory) => {
				let locked = path.join(directory, "locked")

				mkdirSync(locked)
				chmodSync(locked, 0o555)

				let ended = await spawnAndWait(
					[...command, "build", "Main.es", "--out", "locked/Main.js"],
					{ cwd: directory, env: environment(null) },
				)

				chmodSync(locked, 0o755)
				expectNone(ended)
				expect(ended.stderr).toContain(
					"error[file-system-error]: Could not open locked/Main.js: permission denied",
				)
				expect(ended.stderr).toContain(
					"stopped while writing the output",
				)
			})
		},
	)

	it("a temporary folder that is missing", async () => {
		let ended = await crash(null, { "Main.es": FINE }, ["run", "Main.es"], {
			TMPDIR: path.join(caches, "missing"),
		})

		expectNone(ended)
		expect(ended.stderr).toContain("✖ Could not create ")
	})

	for (let [name, body] of [
		["throws as it loads", 'throw new Error("mine")'],
		["throws later", 'setTimeout(() => { throw new Error("mine") })'],
		["rejects with a text", 'Promise.reject("mine")'],
	] as const) {
		it(`code of the project that ${name}`, async () => {
			let ended = await crash(
				null,
				{
					"own.js": `export function own() {\n\t${body}\n\treturn 1\n}\n`,
					"Main.es":
						'import {\n\tfrom javascript "./own.js" {\n\t\town() -> Integer\n\t}\n}\n\nimplementation {\n\tconstant value = own()\n}\n\ntests {\n\ttest "holds" {\n\t\texpect value::is(1)\n\t}\n}\n',
				},
				["test"],
			)

			expectNone(ended)
			expect(ended.stderr).toContain(
				"✖ The project's code threw an error that nothing caught.",
			)
			expect(ended.stderr).toContain("mine")
		})
	}
})

describe("a trace", () => {
	let trace = [
		"TypeError: two",
		"lines",
		"    at Array.map (native)",
		"    at inner (/home/me/app/node_modules/esbuild/lib/main.js:1:2)",
		"    at async enrichNode (file:///home/me/app/node_modules/@essence-lang/compiler/dist/enricher/enrich.js:12:3)",
		"    at /home/me/app/node_modules/@essence-lang/cli/dist/pipeline.js:4:5",
	].join("\n")

	it("is the same with the runtime's own frames left out", () => {
		let calls = (runtime: string) =>
			`Error: mine\n    at own (/a/own.js:1:2)\n    at processTicksAndRejections (${runtime}:7:39)\nCaused by: Error: why\n    at own (/a/own.js:3:4)`

		expect(withoutRuntimeFrames(calls("native"))).toBe(
			"Error: mine\n    at own (/a/own.js:1:2)\nCaused by: Error: why\n    at own (/a/own.js:3:4)",
		)
		expect(withoutRuntimeFrames(calls("unknown"))).toBe(
			withoutRuntimeFrames(calls("native")),
		)
	})

	it("is read line by line", () => {
		expect(headOf(trace)).toBe("TypeError: two\nlines")
		expect(framesOf(trace).map(({ name, place }) => [name, place])).toEqual(
			[
				["inner", "1:2"],
				["enrichNode", "12:3"],
				[null, "4:5"],
			],
		)
		expect(topFrame(trace)?.name).toBe("enrichNode")
	})

	it("names a file of an installed package from the package on", () => {
		for (let fileName of [
			"/a/node_modules/@essence-lang/compiler/dist/x.js",
			"/a/node_modules/.pnpm/@essence-lang+compiler@1/node_modules/@essence-lang/compiler/dist/x.js",
			"C:\\a\\node_modules\\@essence-lang\\compiler\\dist\\x.js",
		]) {
			expect(packagePath(fileName)).toBe("compiler/dist/x.js")
		}

		expect(packagePath("/a/packages/compiler/src/x.ts")).toBe(null)
		expect(
			packagePath("/a/packages/compiler/src/x.ts", "/a/packages"),
		).toBe("compiler/src/x.ts")
	})

	it("is the project's where a bundle threw", () => {
		expect(isFromProject(trace)).toBe(false)
		expect(
			isFromProject(`Error: x\n    at a (/tmp/run/1.mjs:1:2)\n${trace}`),
		).toBe(true)
		expect(isFromProject(`${trace}\n    at a (/tmp/run/1.mjs:1:2)`)).toBe(
			false,
		)
	})

	it("is no crash where the machine refused", () => {
		let refusal = (code: string, file?: string, syscall = "open") =>
			systemFailureOf(
				Object.assign(new Error(code), { code, path: file, syscall }),
			)?.message

		expect(refusal("ENOSPC", "/elsewhere/a.js")).toBe(
			"Could not open /elsewhere/a.js: the disk is full",
		)
		expect(refusal("EMFILE")).toBe(
			"The command could not go on: too many files are open",
		)
		expect(refusal("ENOENT", "/elsewhere/a.js", "mkdir")).toBe(
			"Could not create /elsewhere/a.js: no such file or folder",
		)
		// A file of the toolchain that is missing is a bug in how it was installed.
		expect(refusal("ENOENT", "bundler/index.d.ts")).toBeUndefined()
		expect(refusal("ENOENT", binary)).toBeUndefined()
		expect(systemFailureOf(new TypeError("no such kind"))).toBe(null)
	})
})
