import { afterAll, afterEach, describe, expect, it } from "bun:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
	defaultConfiguration,
	parseProjectConfiguration,
	PROJECT_FILE_NAME,
	type ProjectConfiguration,
	readProjectConfiguration,
} from "@essence-lang/compiler/configuration"
import { renderDiagnostics } from "@essence-lang/compiler/diagnostics/render"
import { closestMatch } from "@essence-lang/compiler/helpers"
import { optimiserPassNames } from "@essence-lang/compiler/optimiser"
import { testDiagnostic } from "@essence-lang/compiler/tests/diagnosticFactory"
import { fixturePath } from "@essence-lang/fixtures"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"
import type { common } from "@essence-lang/interfaces"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import {
	EXIT_FAILURE,
	EXIT_SUCCESS,
	EXIT_USAGE,
	runCheck,
	runRun,
} from "../actions"
import {
	optimiserOptionsFor,
	type OptionValues,
	parseArguments,
	UsageError,
} from "../args"
import {
	commandGroups,
	commands,
	type CommandSpec,
	defaultCommand,
	findCommand,
	globalOptions,
	optionsFor,
	PROGRAM,
	PROJECT_FILE,
} from "../commands"
import { createContext, version } from "../context"
import { surveyTests, type TestSurvey } from "../discovery"
import { execute, renderEnding, runtimeArguments } from "../execute"
import {
	renderCommandHelp,
	renderOverview,
	renderUsageLine,
	wrap,
} from "../help"
import { debugAdapterCompile, run } from "../index"
import {
	projectFileTemplate,
	renderCreated,
	renderSurvey,
	runInit,
} from "../init"
import {
	defaultOutputFor,
	looksLikeGlob,
	resolveInputFiles,
	resolveOutputFiles,
} from "../inputs"
import { type JSONReport, toJSONReport } from "../json"
import { highlightJSON } from "../jsonHighlight"
import { visibleLength } from "../layout"
import { overviewSteps, projectSteps, renderNextSteps } from "../nextSteps"
import { shownPath } from "../paths"
import {
	type CompileOutcome,
	compileFile,
	type CompileRequest,
	descriptorFileName,
} from "../pipeline"
import {
	createWorkerPool,
	defaultWorkerCount,
	shouldUseWorkers,
	workerFileName,
} from "../pool"
import {
	readsProjectConfiguration,
	resolveProjectOptions,
} from "../projectOptions"
import {
	countDiagnostics,
	formatBytes,
	formatDuration,
	pluralise,
	renderBatchReport,
	renderChangeLine,
	renderDiagnosticsFor,
	renderSingleReport,
	renderWatchFooter,
	type VerdictWords,
	verdicts,
} from "../report"
import { createCompileSession, groupEntries } from "../session"
import { createTerminal, type Terminal } from "../terminal"
import {
	createPalette,
	createTheme,
	namedColorTable,
	stripAnsi,
	type Token,
} from "../theme"
import { within, withFiles } from "./harness"

// A bundle cache of this run's own, so specs neither read nor fill the user's.
// It is set before anything compiles, since the cache path is read on every use.
let bundleCache = mkdtempSync(path.join(tmpdir(), "essence-cli-cache-"))
// A result cache of its own too, for the same reason.
let resultCache = mkdtempSync(path.join(tmpdir(), "essence-cli-results-"))

// Help is taller than most windows, and a spec run from one must not open a pager.
process.env.ESSENCE_PAGER = ""
process.env.ESSENCE_CLI_CACHE = bundleCache
process.env.ESSENCE_RESULTS_CACHE = resultCache

afterAll(() => {
	rmSync(bundleCache, { recursive: true, force: true })
	rmSync(resultCache, { recursive: true, force: true })
})

// The originals of the globals `capture` and `runBundle` hijack. A test that
// times out mid-await never reaches its `finally`. So the `afterEach` restores
// them, and an abandoned hijack costs one test rather than the file.
const originalLog = console.log
const originalStandardOut = process.stdout.write
const originalStandardError = process.stderr.write

afterEach(() => {
	console.log = originalLog
	process.stdout.write = originalStandardOut
	process.stderr.write = originalStandardError
})

type Command = NonNullable<ReturnType<typeof findCommand>>

const buildCommand = findCommand("build") as Command
const runCommand = findCommand("run") as Command
const lspCommand = findCommand("lsp") as Command

// Everything the CLI writes, a delegate's output included, goes through
// `process.stdout` and `process.stderr`, so a spec holds both for the call.
async function capture(
	invoke: () => Promise<number>,
): Promise<{ code: number; out: string; err: string }> {
	let out = ""
	let err = ""
	let writeOut = process.stdout.write
	let writeErr = process.stderr.write

	process.stdout.write = ((chunk: string): boolean => {
		out += chunk

		return true
	}) as typeof process.stdout.write
	process.stderr.write = ((chunk: string): boolean => {
		err += chunk

		return true
	}) as typeof process.stderr.write

	try {
		return { code: await invoke(), out, err }
	} finally {
		process.stdout.write = writeOut
		process.stderr.write = writeErr
	}
}

function outcome(overrides: Partial<CompileOutcome> = {}): CompileOutcome {
	return {
		inputFileName: "Source.es",
		outputFileName: "Source.js",
		ok: true,
		sourceText: "",
		modules: [],
		diagnostics: [],
		timings: [{ name: "parse", duration: 1.5 }],
		duration: 12.25,
		bytes: 2048,
		gzipBytes: 512,
		failedStage: null,
		cached: false,
		...overrides,
	}
}

// `--version` must answer the manifest's version, not a fallback.
describe("esc --version", () => {
	it("reports the version the manifest declares", () => {
		let manifest = JSON.parse(
			readFileSync(
				fileURLToPath(import.meta.resolve("../../package.json")),
				"utf8",
			),
		) as { version: string }

		expect(version).toBe(manifest.version)
		expect(version).toMatch(/^\d+\.\d+\.\d+/)
	})
})

describe("CLI", () => {
	describe("parseArguments", () => {
		it("defaults to the build Command", () => {
			let invocation = parseArguments(["HelloWorld.es"])

			expect(invocation.command.name).toBe("build")
			expect(invocation.commandWasExplicit).toBe(false)
			expect(invocation.files).toEqual(["HelloWorld.es"])
		})

		it("recognises an explicit Command", () => {
			let invocation = parseArguments(["check", "HelloWorld.es"])

			expect(invocation.command.name).toBe("check")
			expect(invocation.commandWasExplicit).toBe(true)
			expect(invocation.files).toEqual(["HelloWorld.es"])
		})

		it("resolves Command aliases", () => {
			expect(parseArguments(["b", "a.es"]).command.name).toBe("build")
			expect(parseArguments(["w", "a.es"]).command.name).toBe("watch")
		})

		it("reads short and long Options", () => {
			let invocation = parseArguments([
				"build",
				"-o",
				"out.js",
				"--minify",
				"a.es",
			])

			expect(invocation.options.out).toBe("out.js")
			expect(invocation.options.minify).toBe(true)
			expect(invocation.files).toEqual(["a.es"])
		})

		// A path is never mistaken for a mistyped Command, however close it looks.
		it("treats a file name as a file rather than an unknown Command", () => {
			let invocation = parseArguments(["build.es"])

			expect(invocation.command.name).toBe("build")
			expect(invocation.files).toEqual(["build.es"])
		})

		it("suggests a Command for a near miss", () => {
			try {
				parseArguments(["buld", "a.es"])
				expect.unreachable()
			} catch (error) {
				expect(error).toBeInstanceOf(UsageError)
				expect((error as UsageError).suggestion).toBe(
					'Did you mean "build"?',
				)
			}
		})

		it("reports an unknown Option against the Command it was given to", () => {
			try {
				parseArguments(["build", "--nonsense", "a.es"])
				expect.unreachable()
			} catch (error) {
				expect(error).toBeInstanceOf(UsageError)
				expect((error as UsageError).command?.name).toBe("build")
				expect((error as UsageError).message).toContain("--nonsense")
			}
		})

		it("suggests a near-miss Option", () => {
			try {
				parseArguments(["build", "--minfy", "a.es"])
				expect.unreachable()
			} catch (error) {
				expect((error as UsageError).suggestion).toContain("--minify")
			}
		})

		it("reads the optimisation Options", () => {
			let invocation = parseArguments([
				"build",
				"--no-optimise",
				"--without-optimisation",
				"collapse-construction",
				"--without-optimisation",
				"collapse-combinations",
				"a.es",
			])

			expect(invocation.options.noOptimise).toBe(true)
			expect(invocation.options.withoutOptimisation).toEqual([
				"collapse-construction",
				"collapse-combinations",
			])
			expect(invocation.files).toEqual(["a.es"])
		})

		// `--embed` is on the two Commands that write an artifact, and on no other.
		it("reads --embed on the Commands that write a bundle", () => {
			expect(parseArguments(["build", "a.es"]).options.embed).toBe(false)
			expect(
				parseArguments(["build", "--embed", "a.es"]).options.embed,
			).toBe(true)
			expect(
				parseArguments(["watch", "--embed", "a.es"]).options.embed,
			).toBe(true)

			for (let command of ["run", "check"]) {
				expect(() =>
					parseArguments([command, "--embed", "a.es"]),
				).toThrow(UsageError)
			}
		})

		it("leaves every pass on when neither is given", () => {
			let options = parseArguments(["build", "a.es"]).options

			expect(options.noOptimise).toBe(false)
			expect(options.withoutOptimisation).toEqual([])
			expect(optimiserOptionsFor(options)).toEqual({
				enabled: true,
				disabledPasses: new Set(),
				coverage: false,
			})
		})

		// An unknown pass name must be reported, or the flag would silently do nothing.
		it("refuses an optimisation pass it does not have", () => {
			try {
				parseArguments([
					"build",
					"--without-optimisation",
					"collapse-nonsense",
					"a.es",
				])
				expect.unreachable()
			} catch (error) {
				expect(error).toBeInstanceOf(UsageError)
				expect((error as UsageError).command?.name).toBe("build")
				expect((error as UsageError).message).toContain(
					"collapse-nonsense",
				)
			}
		})

		it("names every pass when the misspelling is not a near miss", () => {
			try {
				parseArguments([
					"build",
					"--without-optimisation",
					"zzzzzzzzzz",
					"a.es",
				])
				expect.unreachable()
			} catch (error) {
				for (let name of optimiserPassNames) {
					expect((error as UsageError).suggestion).toContain(name)
				}
			}
		})

		it("suggests a near-miss pass name", () => {
			try {
				parseArguments([
					"build",
					"--without-optimisation",
					"collapse-constructions",
					"a.es",
				])
				expect.unreachable()
			} catch (error) {
				expect((error as UsageError).suggestion).toContain(
					"collapse-construction",
				)
			}
		})

		it("hands arguments after -- to the program", () => {
			let invocation = parseArguments([
				"run",
				"a.es",
				"--",
				"--port",
				"8080",
			])

			expect(invocation.files).toEqual(["a.es"])
			expect(invocation.programArguments).toEqual(["--port", "8080"])
		})

		it("refuses program arguments for Commands that run nothing", () => {
			expect(() => parseArguments(["build", "a.es", "--", "x"])).toThrow(
				UsageError,
			)
		})

		it("rejects a --jobs value that is not a positive whole number", () => {
			expect(() => parseArguments(["build", "-j", "0", "a.es"])).toThrow(
				UsageError,
			)
			expect(() =>
				parseArguments(["build", "-j", "two", "a.es"]),
			).toThrow(UsageError)
			expect(
				parseArguments(["build", "-j", "4", "a.es"]).options.jobs,
			).toBe(4)
		})

		it("tells -h from --help, and lets the longer one win", () => {
			let asked = (...argv: Array<string>) =>
				parseArguments(argv).options.help

			expect(asked("--help")).toBe("full")
			expect(asked("build", "--help")).toBe("full")
			expect(asked("-h")).toBe("short")
			expect(asked("b", "-qh")).toBe("short")
			expect(asked("build", "-h", "--help")).toBe("full")
			expect(asked("build", "a.es")).toBe(null)
		})

		it("names the invoked program in what it refuses", () => {
			try {
				parseArguments(["build", "--nonsense", "a.es"], "essence")
				expect.unreachable()
			} catch (error) {
				expect((error as UsageError).message).toContain("essence build")
			}

			expect(() =>
				parseArguments(["build", "a.es", "--", "x"], "essence"),
			).toThrow("essence build does not pass arguments")
		})

		// A delegate parses its own flags, so nothing after its name is read here, not
		// even a bare `--`.
		it("captures a passthrough Command's arguments verbatim", () => {
			let invocation = parseArguments(["lsp", "--stdio", "--", "odd.es"])

			expect(invocation.command.name).toBe("lsp")
			expect(invocation.commandWasExplicit).toBe(true)
			expect(invocation.rawArguments).toEqual(["--stdio", "--", "odd.es"])
			expect(invocation.files).toEqual([])
			expect(invocation.programArguments).toEqual([])
		})

		it("does not read a passthrough Command's flags as its own", () => {
			expect(() => parseArguments(["lsp", "--stdio"])).not.toThrow()
			expect(() => parseArguments(["dap", "--anything"])).not.toThrow()
		})

		// `--help` is answered from the Command table, so `essence lsp --help` starts no
		// Server.
		it("answers --help itself for a passthrough Command", () => {
			expect(parseArguments(["lsp", "--help"]).options.help).toBe("full")
			expect(parseArguments(["lsp", "-h"]).options.help).toBe("short")
			expect(parseArguments(["lsp", "--stdio"]).options.help).toBeNull()
		})

		it("reads what follows -- as files for format", () => {
			let invocation = parseArguments([
				"fmt",
				"--check",
				"a.es",
				"--",
				"--check.es",
			])

			expect(invocation.command.name).toBe("format")
			expect(invocation.options.check).toBe(true)
			expect(invocation.files).toEqual(["a.es", "--check.es"])
			expect(invocation.programArguments).toEqual([])
		})

		it("leaves rawArguments empty for every other Command", () => {
			expect(parseArguments(["check", "a.es"]).rawArguments).toEqual([])
			expect(
				parseArguments(["run", "a.es", "--", "-x"]).rawArguments,
			).toEqual([])
		})
	})

	describe("closestMatch", () => {
		it("finds a plausible correction", () => {
			expect(closestMatch("buld", ["build", "check"])).toBe("build")
		})

		it("offers nothing when there is no near match", () => {
			expect(closestMatch("xyzzy", ["build", "check"])).toBe(null)
		})
	})

	describe("Command table", () => {
		// Help comes from the Command table, so an undocumented Option would render
		// empty.
		it("documents every Option", () => {
			for (let command of commands) {
				for (let option of [...command.options, ...globalOptions]) {
					expect(option.summary.length).toBeGreaterThan(0)
				}
			}
		})

		it("gives every Command a usage line and a description", () => {
			for (let command of commands) {
				expect(command.usage.length).toBeGreaterThan(0)
				expect(command.description.length).toBeGreaterThan(0)
			}
		})

		it("keeps Command names and aliases unique", () => {
			let seen = new Set<string>()

			for (let command of commands) {
				for (let name of [command.name, ...command.aliases]) {
					expect(seen.has(name)).toBe(false)
					seen.add(name)
				}
			}
		})

		it("parses every documented example", () => {
			for (let command of commands) {
				for (let example of command.examples) {
					let argv = example.command.split(" ").slice(1)

					expect(() => parseArguments(argv)).not.toThrow()
				}
			}
		})
	})

	describe("help", () => {
		let context = {
			palette: createPalette(createTheme(false, true)),
			width: 80,
			version: "1.2.3",
			programName: "esc",
			projectFile: null,
		}

		// The lines of the overview that stand beside a label, under that label.
		let labelledLines = (overview: string): Map<string, Array<string>> => {
			let found = new Map<string, Array<string>>()
			let lines: Array<string> = []

			for (let line of overview.split("\n")) {
				let [, label = "", text] =
					/^ {2}([A-Z]{4,})? +(\S.*)$/.exec(line) ?? []

				if (label !== "") {
					lines = []
					found.set(label, lines)
				}

				if (text !== undefined) {
					lines.push(text)
				}
			}

			return found
		}

		it("lists every Command once, in its group and with its aliases", () => {
			let labelled = labelledLines(
				renderOverview({ ...context, width: 88 }),
			)

			expect([...labelled.keys()]).toEqual([
				"USAGE",
				...commandGroups.map((group) => group.toUpperCase()),
				"OPTIONS",
				// The first word of the next steps.
				"NEXT",
			])

			for (let group of commandGroups) {
				let grouped = commands.filter(
					(command) => command.group === group,
				)

				expect(
					labelled
						.get(group.toUpperCase())
						?.map((line) => line.split(/\s{2,}/)),
				).toEqual(
					grouped.map((command) => [
						command.name,
						...command.aliases,
						command.summary.replaceAll(PROGRAM, "esc") +
							(command === defaultCommand ? " (default)" : ""),
					]),
				)
			}
		})

		it("lists the Options that the Commands share, and no others", () => {
			let listed = labelledLines(renderOverview(context))
				.get("OPTIONS")
				?.join("  ")

			expect(listed?.split("  ")).toEqual(
				globalOptions.map(({ name, short }) =>
					short === undefined ? `--${name}` : `-${short}, --${name}`,
				),
			)

			for (let command of commands.filter(
				(each) => each.passthrough !== true,
			)) {
				for (let { name, placeholder } of globalOptions) {
					let value = placeholder?.split("|").slice(0, 1) ?? []

					expect(() =>
						parseArguments([command.name, `--${name}`, ...value]),
					).not.toThrow()
				}
			}
		})

		it("shows the version in the overview", () => {
			expect(renderOverview(context)).toContain("1.2.3")
		})

		it("documents every Option of a Command", () => {
			let rendered = renderCommandHelp(buildCommand, context)

			for (let option of buildCommand.options) {
				expect(rendered).toContain(`--${option.name}`)
			}
		})

		it("never leaves trailing whitespace on a line", () => {
			for (let line of renderOverview(context).split("\n")) {
				expect(line).toBe(line.trimEnd())
			}

			for (let command of commands) {
				for (let line of renderCommandHelp(command, context).split(
					"\n",
				)) {
					expect(line).toBe(line.trimEnd())
				}
			}
		})

		it("stays inside the given measure", () => {
			for (let width of [80, 200]) {
				for (let line of renderOverview({ ...context, width }).split(
					"\n",
				)) {
					expect(visibleLength(line)).toBeLessThanOrEqual(
						Math.min(width, 88),
					)
				}
			}
		})

		let shortScreens = (width: number): Array<[string, string]> => [
			["", renderOverview({ ...context, width }, "short")],
			...commands.map((command): [string, string] => [
				command.name,
				renderCommandHelp(command, { ...context, width }, "short"),
			]),
		]

		// 24 rows, less the one for the next prompt. A new option that goes over is
		// marked `rare` in the table, or gets a shorter summary.
		it("fits every -h on a terminal of 80 columns and 24 rows", () => {
			let tooTall = shortScreens(80)
				.map(([name, screen]) => [name, screen.split("\n").length])
				.filter(([, rows]) => Number(rows) > 23)

			expect(tooTall).toEqual([])
		})

		it("names each rare Command on one line of its -h", () => {
			let short = renderOverview(context, "short")
			let full = renderOverview(context)

			for (let { rare, summary } of commands) {
				let line = summary.replaceAll(PROGRAM, "esc")

				expect(full).toContain(line)
				expect(short.includes(line)).toBe(rare !== true)
			}

			expect(/^ {2}ALSO +(.+)$/m.exec(short)?.[1]?.split("  ")).toEqual(
				commands
					.filter(({ rare }) => rare === true)
					.map(({ name }) => name),
			)
		})

		it("keeps every -h inside the terminal", () => {
			for (let width of [60, 80]) {
				for (let [name, screen] of shortScreens(width)) {
					let tooWide = screen
						.split("\n")
						.filter((line) => visibleLength(line) > width)

					expect({ name, tooWide }).toEqual({ name, tooWide: [] })
				}
			}
		})

		it("names every Option a Command takes in its -h", () => {
			for (let command of commands) {
				let named = [
					...renderCommandHelp(command, context, "short").matchAll(
						/--(\[no-\])?([a-z-]+)/g,
					),
				].flatMap(([, negated, name = ""]) =>
					negated === undefined ? [name] : [name, `no-${name}`],
				)

				for (let option of optionsFor(command)) {
					expect(named).toContain(option.name)
				}
			}
		})

		it("opens the manual with the screen of -h", () => {
			for (let command of commands) {
				let short = renderCommandHelp(command, context, "short")
				let full = renderCommandHelp(command, context)
				let end = short.lastIndexOf("\n\n  Run esc help ")

				expect(end).toBeGreaterThan(0)
				expect(full).toStartWith(short.slice(0, end))
				expect(full).toContain("  DESCRIPTION")
				expect(short).not.toContain("  DESCRIPTION")

				let unwrapped = full.replace(/\s+/g, " ")

				for (let { summary, details = "" } of optionsFor(command)) {
					expect(unwrapped).toContain(
						`${summary} ${details}`
							.trim()
							.replaceAll(PROGRAM, "esc")
							.replaceAll("`", ""),
					)
				}
			}
		})

		let coloured = {
			...context,
			palette: createPalette(createTheme(true, true)),
		}
		// Both forms of every screen, drawn with and without colour.
		let screenPairs = (width: number) =>
			(["short", "full"] as const).flatMap((form) =>
				[null, ...commands].map((command) => {
					let [plain = "", styled = ""] = [context, coloured].map(
						(each) =>
							command === null
								? renderOverview({ ...each, width }, form)
								: renderCommandHelp(
										command,
										{ ...each, width },
										form,
									),
					)

					return { plain, styled }
				}),
			)

		it("says the same with and without colour, and shows no backtick", () => {
			for (let width of [60, 80]) {
				for (let { plain, styled } of screenPairs(width)) {
					expect(stripAnsi(styled)).toBe(plain)
					expect(plain).not.toContain("`")
				}
			}
		})

		it("draws every flag and every placeholder as one", () => {
			let { typeable, placeholder } = coloured.palette
			// The escape that is in effect at a place.
			let lastEscape = (text: string): string | undefined =>
				// oxlint-disable-next-line no-control-regex
				text.match(/\x1b\[\d+m/g)?.at(-1)
			let misdrawn = (
				styled: string,
				pattern: RegExp,
				draw: (text: string) => string,
			): Array<string> =>
				[...styled.matchAll(pattern)]
					.filter(
						({ index }) =>
							lastEscape(styled.slice(0, index)) !==
							lastEscape(draw("|").split("|")[0] ?? ""),
					)
					.map(([text]) => text)

			for (let { styled } of screenPairs(80)) {
				expect([
					...misdrawn(styled, /(?<![\w-])--[a-z[][^\s]*/g, typeable),
					...misdrawn(styled, /<[a-z][^\s]*/g, placeholder),
				]).toEqual([])
			}
		})

		// `less` ends every style with its line.
		it("ends every style on the line it began on", () => {
			// The codes that end bold or dim, italic, and a colour.
			let ends = new Set(["22", "23", "39"])

			for (let { styled } of screenPairs(60)) {
				for (let line of styled.split("\n")) {
					// oxlint-disable-next-line no-control-regex
					let codes = [...line.matchAll(/\x1b\[(\d+)m/g)].map(
						([, code = ""]) => code,
					)

					expect(codes.filter((code) => ends.has(code))).toHaveLength(
						codes.length / 2,
					)
				}
			}
		})

		it("shows examples of the project file that are highlighted and valid", () => {
			let examples = commands.flatMap((command) =>
				command.description.filter((text) => text.startsWith("    ")),
			)

			expect(examples.length).toBeGreaterThan(2)

			for (let example of examples) {
				expect(
					parseProjectConfiguration(example, "essence.json").problems,
				).toEqual([])
			}

			expect(renderCommandHelp(buildCommand, coloured)).toContain(
				`"out": ${coloured.palette.value('"dist"')}`,
			)
		})

		it("offers the Formatter and the Language Server in the overview", () => {
			let overview = renderOverview(context)

			expect(overview).toContain("format")
			expect(overview).toContain("lsp")
			expect(overview).toContain("dap")
			expect(overview).toContain("Format Essence sources in place")
			expect(overview).toContain("Start the Essence Language Server")
			expect(overview).toContain("Start the Essence Debug Adapter")
		})

		// Help names the program as it was invoked, so its lines paste back into the
		// user's shell.
		it("renders the name the binary was invoked as", () => {
			let asEssence = renderOverview({
				...context,
				programName: "essence",
			})

			expect(asEssence).toContain("essence <command> [file...] [options]")
			expect(asEssence).toContain("essence help <command>")
			expect(asEssence).toContain("essence init")
			expect(asEssence).not.toMatch(/\besc\b/)

			let asEsc = renderOverview(context)

			expect(asEsc).toContain("esc <command> [file...] [options]")
			expect(asEsc).toContain("esc help <command>")
			expect(asEsc).not.toContain("essence <command>")
		})

		it("renders the invoked name in Command help", () => {
			let rendered = renderCommandHelp(runCommand, {
				...context,
				programName: "essence",
			})

			expect(rendered).toContain("essence run <file> [options]")
			expect(rendered).toContain("essence run App.es -- --port 8080")
			expect(rendered).not.toMatch(/\besc\b/)
			expect(renderCommandHelp(runCommand, context)).toContain("esc run")
		})

		it("never leaves the placeholder in rendered text", () => {
			for (let programName of ["esc", "essence"]) {
				let rendered = [
					renderOverview({ ...context, programName }),
					...commands.map((command) =>
						renderCommandHelp(command, { ...context, programName }),
					),
					...commands.map((command) =>
						renderUsageLine(command, { ...context, programName }),
					),
				].join("\n")

				expect(rendered).not.toContain(PROGRAM)
			}
		})

		// A passthrough Command's delegate ignores `--json` and `--quiet`, so its help
		// does not list them.
		it("leaves the global Options out of a passthrough Command's help", () => {
			let rendered = renderCommandHelp(lspCommand, context)

			expect(rendered).not.toContain("GLOBAL OPTIONS")
			expect(rendered).not.toContain("--json")
			expect(renderCommandHelp(buildCommand, context)).toContain(
				"GLOBAL OPTIONS",
			)
		})
	})

	describe("wrap", () => {
		it("breaks text at the given width", () => {
			let lines = wrap("one two three four five six", 11)

			for (let line of lines) {
				expect(line.length).toBeLessThanOrEqual(11)
			}

			expect(lines.join(" ")).toBe("one two three four five six")
		})

		it("returns nothing for empty text", () => {
			expect(wrap("", 20)).toEqual([])
		})
	})

	describe("inputs", () => {
		it("names the output after the input", () => {
			expect(defaultOutputFor("src/App.es")).toBe("src/App.js")
			expect(defaultOutputFor("App.es")).toBe("App.js")
		})

		it("recognises glob patterns", () => {
			expect(looksLikeGlob("src/*.es")).toBe(true)
			expect(looksLikeGlob("src/App.es")).toBe(false)
		})

		it("requires at least one file", async () => {
			await expect(resolveInputFiles([], buildCommand)).rejects.toThrow(
				UsageError,
			)
		})

		it("fails when a pattern matches nothing", async () => {
			await expect(
				resolveInputFiles([fixturePath("*.nothing")], buildCommand),
			).rejects.toThrow(UsageError)
		})

		// An absolute pattern, since `glob` resolves against the working directory.
		it("expands a glob", async () => {
			let files = await resolveInputFiles(
				[fixturePath("*.es")],
				buildCommand,
			)

			expect(files.length).toBeGreaterThan(1)
			expect(files).toContain(fixturePath("HelloWorld.es"))
		})

		it("treats --out as a file for a single input", async () => {
			let outputs = await resolveOutputFiles(
				["a.es"],
				"build/app.js",
				buildCommand,
			)

			expect(outputs.get("a.es")).toBe("build/app.js")
		})

		it("treats --out as a directory for several inputs", async () => {
			let outputs = await resolveOutputFiles(
				["src/a.es", "src/b.es"],
				"dist",
				buildCommand,
			)

			expect(outputs.get("src/a.es")).toBe("dist/a.js")
			expect(outputs.get("src/b.es")).toBe("dist/b.js")
		})

		it("treats a trailing separator as a directory", async () => {
			let outputs = await resolveOutputFiles(
				["a.es"],
				"dist/",
				buildCommand,
			)

			expect(outputs.get("a.es")).toBe("dist/a.js")
		})

		// Flattening several directories into one can make two sources collide, which
		// must be an error.
		it("refuses inputs that would overwrite each other", async () => {
			await expect(
				resolveOutputFiles(
					["one/App.es", "two/App.es"],
					"dist/",
					buildCommand,
				),
			).rejects.toThrow(UsageError)
		})

		it("defaults to writing beside each source", async () => {
			let outputs = await resolveOutputFiles(
				["src/a.es", "other/b.es"],
				undefined,
				buildCommand,
			)

			expect(outputs.get("src/a.es")).toBe("src/a.js")
			expect(outputs.get("other/b.es")).toBe("other/b.js")
		})
	})

	describe("worker dispatch", () => {
		// One entry is one graph, which one worker compiles, however large.
		it("stays on the main thread for one file", () => {
			expect(
				shouldUseWorkers({
					fileCount: 1,
					totalBytes: 400,
					emit: true,
					jobs: undefined,
				}),
			).toBe(false)
			expect(
				shouldUseWorkers({
					fileCount: 1,
					totalBytes: 200_000,
					emit: false,
					jobs: undefined,
				}),
			).toBe(false)
		})

		it("uses workers for a batch that emits", () => {
			expect(
				shouldUseWorkers({
					fileCount: 4,
					totalBytes: 4_000,
					emit: true,
					jobs: undefined,
				}),
			).toBe(false)
			expect(
				shouldUseWorkers({
					fileCount: 8,
					totalBytes: 4_000,
					emit: true,
					jobs: undefined,
				}),
			).toBe(true)
		})

		// A check only divides enrichment, which pays off only for a large batch.
		it("keeps a check on the main thread until the sources are large", () => {
			expect(
				shouldUseWorkers({
					fileCount: 40,
					totalBytes: 130_000,
					emit: false,
					jobs: undefined,
				}),
			).toBe(false)
			expect(
				shouldUseWorkers({
					fileCount: 6,
					totalBytes: 430_000,
					emit: false,
					jobs: undefined,
				}),
			).toBe(true)
		})

		it("honours an explicit --jobs either way", () => {
			expect(
				shouldUseWorkers({
					fileCount: 40,
					totalBytes: 900_000,
					emit: true,
					jobs: 1,
				}),
			).toBe(false)
			expect(
				shouldUseWorkers({
					fileCount: 1,
					totalBytes: 10,
					emit: false,
					jobs: 4,
				}),
			).toBe(true)
		})

		it("never asks for more workers than there are files", () => {
			expect(defaultWorkerCount(1)).toBe(1)
			expect(defaultWorkerCount(2)).toBeLessThanOrEqual(2)
			expect(defaultWorkerCount(1000)).toBeLessThanOrEqual(4)
		})

		// The worker file matches how `pool.ts` runs: the published package has no
		// `worker.ts`.
		it("boots the worker its own module could be", () => {
			expect(workerFileName("file:///checkout/cli/src/pool.ts")).toBe(
				"./worker.ts",
			)
			expect(workerFileName("file:///install/cli/dist/pool.js")).toBe(
				"./worker.js",
			)
		})

		// A worker learns its run's mode either way. A slot boots on its first
		// job, after the first `begin`, and a later `begin` reaches the running
		// worker. A file whose tests do not compile shows the mode it opened in.
		it("opens a worker booted after begin in the run's mode", async () => {
			let directory = mkdtempSync(path.join(tmpdir(), "essence-pool-"))
			let entry = path.join(directory, "Mode.tests.es")
			let request: CompileRequest = {
				inputFileName: entry,
				outputFileName: null,
				minify: false,
				sourcemap: false,
			}
			let pool = createWorkerPool(1)

			writeFileSync(
				entry,
				[
					"tests {",
					'\ttest "asserts a String" {',
					'\t\texpect "not a Boolean"',
					"\t}",
					"}",
					"",
				].join("\n"),
			)

			try {
				pool.begin([entry], { tests: true })

				let asked = await pool.compile({ ...request, tests: true })

				expect(asked.ok).toBe(false)
				expect(
					asked.diagnostics.map((diagnostic) => diagnostic.code),
				).toContain("expect-not-boolean")

				pool.begin([entry])

				let plain = await pool.compile(request)

				expect(plain.diagnostics).toEqual([])
				expect(plain.ok).toBe(true)
			} finally {
				await pool.dispose()
				rmSync(directory, { recursive: true, force: true })
			}
		})
	})

	describe("formatting", () => {
		it("scales byte counts", () => {
			expect(formatBytes(512)).toBe("512 B")
			expect(formatBytes(2048)).toBe("2.0 kB")
			expect(formatBytes(1_500_000)).toBe("1.50 MB")
		})

		it("keeps durations readable at every scale", () => {
			expect(formatDuration(0.25)).toBe("0.25 ms")
			expect(formatDuration(2.5)).toBe("2.5 ms")
			expect(formatDuration(61.4)).toBe("61 ms")
			expect(formatDuration(1300)).toBe("1.30 s")
		})

		it("pluralises counts", () => {
			expect(pluralise(1, "error")).toBe("1 error")
			expect(pluralise(2, "error")).toBe("2 errors")
		})

		it("counts Diagnostics by severity", () => {
			let counts = countDiagnostics([
				testDiagnostic({ severity: "error", message: "a" }),
				testDiagnostic({ severity: "warning", message: "b" }),
				testDiagnostic({ severity: "error", message: "c" }),
				testDiagnostic({ severity: "information", message: "d" }),
			])

			expect(counts).toEqual({ errors: 2, warnings: 1, remarks: 1 })
		})
	})

	describe("colour support", () => {
		it("emits nothing when colour is off", () => {
			let palette = createPalette(createTheme(false, true))

			expect(palette.failed("boom")).toBe("boom")
		})

		it("emits escapes when colour is on", () => {
			let palette = createPalette(createTheme(true, true))

			expect(stripAnsi(palette.failed("boom"))).toBe("boom")
			expect(palette.failed("boom")).not.toBe("boom")
		})

		it("styles every token from the table, and none without colour", () => {
			let plain = createPalette(createTheme(false, true))
			let coloured = createPalette(createTheme(true, true))

			for (let token of Object.keys(namedColorTable) as Array<Token>) {
				expect(plain[token]("text")).toBe("text")
				expect(coloured[token]("text")).not.toBe("text")
				expect(stripAnsi(coloured[token]("text"))).toBe("text")
			}
		})

		describe("the verdict badge", () => {
			let variants = [
				["worked", "BUILD SUCCESSFUL", 32],
				["lookHere", "76% CAUGHT", 33],
				["failed", "TESTS FAILED", 31],
			] as const

			it("fills a block with the verdict's colour, in bold", () => {
				let { badge } = createPalette(createTheme(true, true))

				for (let [verdict, text, colour] of variants) {
					expect(badge[verdict](text)).toBe(
						`\x1b[${colour}m\x1b[7m\x1b[1m ${text} \x1b[22m\x1b[27m\x1b[39m`,
					)
				}
			})

			it("keeps the block, and only the block, under NO_COLOR", () => {
				let palette = createPalette(createTheme(false, true, true))

				for (let [verdict, text] of variants) {
					expect(palette.badge[verdict](text)).toBe(
						`\x1b[7m ${text} \x1b[27m`,
					)
				}

				expect(palette.failed("boom")).toBe("boom")
				expect(palette.strong("boom")).toBe("boom")
			})

			it("is its words alone in a pipe", () => {
				let { badge } = createPalette(createTheme(false, true))

				for (let [verdict, text] of variants) {
					expect(badge[verdict](text)).toBe(text)
				}
			})

			it("draws nothing for no text", () => {
				let { badge } = createPalette(createTheme(true, true))

				expect(badge.worked("")).toBe("")
			})
		})

		it("draws a measurement in bold, with no colour", () => {
			let palette = createPalette(createTheme(true, true))

			expect(palette.measure("1.2 kB")).toBe("\x1b[1m1.2 kB\x1b[22m")
		})

		// Magenta is a value from the reader's program, and nothing else.
		it("leaves magenta to the program's values", () => {
			let magenta = Object.entries(namedColorTable)
				.filter(([, styles]) => styles.includes("magenta"))
				.map(([token]) => token)

			expect(magenta).toEqual(["value"])
		})

		// A renderer asks for a meaning. Naming a colour outside the theme would let
		// one colour drift into two meanings.
		it("keeps colour names inside the theme", () => {
			let sourceDirectory = path.resolve(
				path.dirname(fileURLToPath(import.meta.url)),
				"..",
			)
			let fileNames = readdirSync(sourceDirectory).filter(
				(fileName) =>
					fileName.endsWith(".ts") && fileName !== "theme.ts",
			)

			for (let fileName of fileNames) {
				let source = readFileSync(
					path.resolve(sourceDirectory, fileName),
					"utf8",
				)

				expect({
					fileName,
					colours: source.match(
						/"(red|green|yellow|blue|magenta|cyan|white|gray)"|\\x1b\[[0-9;]*m/g,
					),
				}).toEqual({ fileName, colours: null })
			}
		})

		// The compiler owns the colours of a Diagnostic, since it can not depend on
		// the CLI. This keeps them the palette's.
		it("draws Diagnostics in the palette's colours", () => {
			let palette = createPalette(createTheme(true, true))
			let opening = (styled: string) =>
				styled.slice(0, styled.indexOf("text"))
			let position = {
				start: { line: 1, column: 1 },
				end: { line: 1, column: 2 },
			}
			let render = (
				severity: "error" | "warning",
				values: Array<common.DiagnosticLabel> = [],
			) =>
				renderDiagnostics(
					[
						testDiagnostic({
							severity,
							message: "m",
							position,
							labels: [{ position, message: "l" }, ...values],
						}),
					],
					'a "b"\n',
					"Test.es",
					{ color: true },
				)

			expect(render("error")).toContain(
				`${opening(palette.failed("text"))}error[`,
			)
			expect(render("warning")).toContain(
				`${opening(palette.lookHere("text"))}warning[`,
			)
			expect(render("error")).toContain(
				`${opening(palette.context("text"))}1 │`,
			)
			// A literal in an excerpt is a value from the reader's program.
			expect(render("error")).toContain(
				`${opening(palette.value("text"))}"b"`,
			)
			// So is what a test recorded.
			expect(
				render("error", [
					{
						position,
						message: "3",
						kind: "secondary",
						isValue: true,
					},
				]),
			).toContain(`${opening(palette.value("text"))}3`)
			// And what a Note quotes of it.
			expect(
				renderDiagnostics(
					[
						testDiagnostic({
							severity: "error",
							message: "m",
							notes: ["held 3"],
							noteMarks: [
								{ note: 0, start: 5, end: 6, kind: "value" },
							],
						}),
					],
					"",
					"Test.es",
					{ color: true },
				),
			).toContain(`held ${opening(palette.value("text"))}3`)
		})

		it("falls back to ASCII symbols without Unicode", () => {
			expect(createTheme(false, false).symbols.success).toBe("+")
			expect(createTheme(false, true).symbols.success).toBe("✔")
		})
	})

	describe("terminal", () => {
		it("lists the watch keys only where they work", () => {
			let { report } = createContext(testOptions(), "essence")

			expect(renderWatchFooter(report, "rebuild", true)).toContain(
				"watching for changes  r rebuild · c clear · q quit",
			)
			expect(renderWatchFooter(report, "rebuild", false)).toEndWith(
				"watching for changes",
			)
		})
	})

	describe("the line that says why a rebuild starts", () => {
		let { report } = createContext(testOptions(), "essence")
		let changed = (files: Array<string>, entries: Array<string>) =>
			renderChangeLine(
				files.map((fileName) => path.resolve(fileName)),
				entries,
				report,
			)

		it("names the saved files and the entries they reach", () => {
			expect(changed(["Table.es"], ["Main.es"])).toBe(
				"  ✎ Table.es changed → rebuilding Main.es",
			)
			expect(changed(["A.es", "B.es"], ["Main.es", "Other.es"])).toBe(
				"  ✎ A.es and B.es changed → rebuilding Main.es and Other.es",
			)
			expect(
				changed(["A.es", "B.es", "C.es"], ["D.es", "E.es", "F.es"]),
			).toBe("  ✎ A.es and 2 more changed → rebuilding D.es and 2 more")
		})

		it("leaves out entries that are the saved files themselves", () => {
			expect(changed(["Main.es"], ["Main.es"])).toBe(
				"  ✎ Main.es changed",
			)
			expect(changed(["Main.es", "Table.es"], ["./Main.es"])).toBe(
				"  ✎ Main.es and Table.es changed",
			)
			// The other entry would be a surprise without its name.
			expect(changed(["Main.es"], ["Main.es", "Other.es"])).toBe(
				"  ✎ Main.es changed → rebuilding Main.es and Other.es",
			)
		})

		it("keeps to ASCII where the terminal does", () => {
			expect(
				renderChangeLine(["A.es"], ["B.es"], {
					...report,
					theme: createTheme(false, false),
				}),
			).toBe("  ~ A.es changed -> rebuilding B.es")
		})
	})

	describe("the report of a bundle in the cache", () => {
		let { report } = createContext(testOptions(), "essence")
		let inCache = (
			overrides: Partial<CompileOutcome> = {},
			unicode = true,
		): string =>
			renderSingleReport(
				outcome({
					outputFileName: "/cache/0123abcd.mjs",
					...overrides,
				}),
				{ ...report, theme: createTheme(false, unicode) },
				{ outputInCache: true },
			)

		it("names the source, and the reuse only when the bundle was reused", () => {
			expect(inCache()).toBe("  ✔ compiled Source.es · 12 ms")
			expect(inCache({ cached: true })).toBe(
				"  ✔ compiled Source.es · bundle reused · 12 ms",
			)
		})

		it("keeps the ASCII symbols and the mark of a warning", () => {
			expect(
				inCache(
					{
						cached: true,
						diagnostics: [
							testDiagnostic({
								severity: "warning",
								message: "",
							}),
						],
					},
					false,
				),
			).toBe("  ! compiled Source.es * bundle reused * 12 ms * 1 warning")
		})

		it("still says that a compile failed", () => {
			expect(inCache({ ok: false, outputFileName: null })).toBe(
				"  ✖ Source.es failed",
			)
		})
	})

	describe("the closing line of a file", () => {
		let { report } = createContext(
			testOptions({ color: "never" }),
			"essence",
		)
		let found = (
			severity: common.DiagnosticSeverity,
			code: common.DiagnosticCode,
		) => testDiagnostic({ severity, message: "m", code })
		let many = [
			found("warning", "unused-value"),
			found("error", "unknown-name"),
			found("error", "missing-case"),
			found("error", "missing-case"),
			found("information", "lonely-tag"),
			found("warning", "unused-value"),
			found("warning", "unused-value"),
		]
		let failed = (
			overrides: Partial<CompileOutcome> = {},
			context = report,
			verdict: VerdictWords | null = verdicts.check,
		) =>
			renderSingleReport(
				outcome({
					ok: false,
					outputFileName: null,
					diagnostics: many,
					...overrides,
				}),
				context,
				{ verdict },
			)

		it("counts each code, errors first and the most frequent first", () => {
			expect(failed().split("\n")).toEqual([
				"  CHECK FAILED  Source.es 3 errors, 3 warnings, 1 remark",
				"    2  missing-case",
				"    1  unknown-name",
				"    3  unused-value",
				"    1  lonely-tag",
			])
		})

		it("says where a build stopped, under the counts", () => {
			expect(
				failed(
					{ outputFileName: "Source.js" },
					report,
					verdicts.build,
				).split("\n"),
			).toContain("    stopped before building")
		})

		it("leaves the codes out for one Diagnostic, and under --quiet", () => {
			expect(failed({ diagnostics: many.slice(1, 2) })).toBe(
				"  CHECK FAILED  Source.es 1 error",
			)
			expect(failed({}, { ...report, quiet: true })).toBe(
				"  CHECK FAILED  Source.es 3 errors, 3 warnings, 1 remark",
			)
		})

		it("has a mark in place of the badge where no verdict is given", () => {
			expect(
				failed({ diagnostics: many.slice(1, 2) }, report, null),
			).toBe(`  ${report.theme.symbols.error} Source.es 1 error`)
		})

		it("draws the badge as a block, and links each code", () => {
			let theme = createTheme(true, true)
			let palette = createPalette(theme)
			let drawn = failed(
				{},
				{
					...report,
					theme,
					palette,
					hyperlinks: true,
				},
			)

			expect(drawn).toContain(palette.badge.failed("CHECK FAILED"))
			expect(drawn).toContain(palette.failed("3 errors"))
			expect(drawn).toContain(palette.lookHere("3 warnings"))
			expect(drawn).toContain(
				"https://essencelang.org/docs/reference/diagnostics#missing-case",
			)
			expect(stripAnsi(drawn)).toContain("\n    2  missing-case\n")
		})
	})

	describe("the line of a file that compiled", () => {
		let { report } = createContext(
			testOptions({ color: "never" }),
			"essence",
		)
		let worked = (
			overrides: Partial<CompileOutcome> = {},
			context = report,
			verdict: VerdictWords | null = verdicts.build,
		) => renderSingleReport(outcome(overrides), context, { verdict })
		let warned = {
			diagnostics: [testDiagnostic({ severity: "warning", message: "" })],
		}
		let checked = { outputFileName: null, bytes: null, gzipBytes: null }

		it("is the whole report", () => {
			expect(worked()).toBe(
				"  BUILD SUCCESSFUL  Source.es → Source.js · 2.0 kB · 512 B gzip · 12 ms",
			)
			expect(worked(checked, report, verdicts.check)).toBe(
				"  CHECK PASSED  Source.es · 12 ms",
			)
		})

		it("has a mark in place of the badge where no verdict is given", () => {
			expect(worked({}, report, null)).toBe(
				"  ✔ Source.es → Source.js · 2.0 kB · 512 B gzip · 12 ms",
			)
		})

		it("says how much the output grew or shrank, beside its size", () => {
			let palette = createPalette(createTheme(true, true))
			let ascii = { ...report, theme: createTheme(false, false) }

			for (let [sizeChange, said, plain, paint] of [
				[1200, "▲ 1.2 kB", "^ 1.2 kB", palette.lookHere],
				[-3100, "▼ 3.1 kB", "v 3.1 kB", palette.context],
			] as const) {
				let changed = { bytes: 90_800, sizeChange }

				expect(worked(changed)).toContain(` · 90.8 kB ${said} · `)
				expect(worked(changed, { ...report, palette })).toContain(
					` ${paint(said)} `,
				)
				expect(worked(changed, ascii)).toContain(
					` * 90.8 kB ${plain} * `,
				)
			}
		})

		it("says when the bundle was reused, beside the time", () => {
			expect(worked({ cached: true })).toEndWith(
				" · 512 B gzip · bundle reused · 12 ms",
			)
		})

		it("counts the warnings, and turns the badge yellow", () => {
			let palette = createPalette(createTheme(true, true))
			let colored = { ...report, palette }

			expect(worked(warned)).toEndWith(" · 12 ms · 1 warning")
			expect(worked(warned, colored)).toContain(
				palette.badge.lookHere("BUILD SUCCESSFUL"),
			)
			expect(worked({}, colored)).toContain(
				palette.badge.worked("BUILD SUCCESSFUL"),
			)
		})

		it("comes last under --verbose, below the time of each stage", () => {
			let lines = worked({}, { ...report, verbose: true }).split("\n")

			expect(lines).toHaveLength(3)
			expect(lines[0]).toStartWith("    parse  1.5 ms  █")
			expect(lines[1]).toBe("")
			expect(lines[2]).toBe(worked())
		})

		it("names only the file and its warnings under --quiet", () => {
			let quiet = { ...report, quiet: true, verbose: true }

			expect(worked({ ...warned, cached: true }, quiet)).toBe(
				"  BUILD SUCCESSFUL  Source.es → Source.js · 1 warning",
			)
			expect(worked(checked, quiet, verdicts.check)).toBe(
				"  CHECK PASSED  Source.es",
			)
		})
	})

	describe("the report of a batch", () => {
		let { report } = createContext(
			testOptions({ color: "never" }),
			"essence",
		)
		let error = testDiagnostic({ severity: "error", message: "m" })
		let warning = testDiagnostic({ severity: "warning", message: "m" })
		let checked = (
			inputFileName: string,
			overrides: Partial<CompileOutcome> = {},
		) =>
			outcome({
				inputFileName,
				outputFileName: null,
				bytes: null,
				gzipBytes: null,
				...overrides,
			})
		let broken = (
			inputFileName: string,
			diagnostics: Array<common.Diagnostic>,
		) => checked(inputFileName, { ok: false, diagnostics })
		let render = (
			outcomes: Array<CompileOutcome>,
			{
				context = report,
				verdict = verdicts.check,
				workers = 1,
				groups = null,
				heading = null,
			}: {
				context?: typeof report
				verdict?: VerdictWords | null
				workers?: number
				groups?: Array<Array<string>> | null
				heading?: string | null
			} = {},
		): Array<string> => {
			let { rows, closing } = renderBatchReport(outcomes, context, {
				groups,
				heading,
				workers,
				duration: 113,
				verdict,
			})

			return [
				...(rows.length === 0 ? [] : [...rows, ""]),
				...closing.split("\n"),
			]
		}

		it("is one line for a check that found nothing", () => {
			expect(render([checked("A.es"), checked("B.es")])).toEqual([
				"  CHECK PASSED  2 files · 113 ms",
			])
		})

		it("names the files that need a look and folds the clean ones", () => {
			expect(
				render([
					checked("Clean.es"),
					broken("Broken.es", [error, error, warning]),
					checked("Other.es"),
					checked("Warned.es", { diagnostics: [warning] }),
				]),
			).toEqual([
				"    ✖ Broken.es  2 errors, 1 warning",
				"    ⚠ Warned.es  1 warning",
				"    ✔ 2 clean files",
				"",
				"  CHECK FAILED  2 errors in 1 of 4 files · 113 ms · 2 warnings",
			])
		})

		it("keeps the counts of a check near its short names", () => {
			let long = `${"folder/".repeat(12)}Long.es`

			expect(
				render([
					broken("Broken.es", [error]),
					broken(long, [error]),
				]).slice(0, 2),
			).toEqual([
				`    ✖ ${"Broken.es".padEnd(40)}  1 error`,
				`    ✖ ${long}  1 error`,
			])
		})

		it("ends the row of a file that grew or shrank with how much", () => {
			let grown = { bytes: 90_800, sizeChange: 1200 }
			let rows = render(
				[
					outcome(grown),
					outcome({ ...grown, diagnostics: [warning] }),
					outcome({ bytes: 90_800, sizeChange: -3100 }),
					outcome(),
				],
				{ verdict: verdicts.build },
			)

			expect(rows[0]).toEndWith(" gzip  ▲ 1.2 kB")
			expect(rows[1]).toEndWith(" gzip  ▲ 1.2 kB  1 warning")
			expect(rows[2]).toEndWith(" gzip  ▼ 3.1 kB")
			expect(rows[3]).toEndWith(" gzip")
		})

		it("names every file a build wrote", () => {
			expect(
				render(
					[
						outcome(),
						outcome({
							inputFileName: "Other.es",
							outputFileName: "Other.js",
							bytes: 12_345,
							diagnostics: [warning],
						}),
					],
					{ verdict: verdicts.build },
				),
			).toEqual([
				"    ✔ Source.es  → Source.js    2.0 kB     512 B gzip",
				"    ⚠ Other.es   → Other.js    12.3 kB     512 B gzip  1 warning",
				"",
				"  BUILD SUCCESSFUL  2 files · 14.4 kB · 113 ms · 1 warning",
			])
		})

		it("has the command over its rows, and not over a verdict alone", () => {
			let heading = "essence check"

			expect(
				render([checked("A.es"), broken("B.es", [error])], { heading }),
			).toEqual([
				"  essence check · 2 files",
				"",
				"    ✖ B.es  1 error",
				"    ✔ 1 clean file",
				"",
				"  CHECK FAILED  1 error in 1 of 2 files · 113 ms",
			])
			expect(
				render([checked("A.es"), checked("B.es")], { heading }),
			).toHaveLength(1)
		})

		it("is the verdict alone under --quiet", () => {
			expect(
				render([checked("A.es"), broken("B.es", [error])], {
					context: { ...report, quiet: true },
				}),
			).toEqual(["  CHECK FAILED  1 error in 1 of 2 files · 113 ms"])
		})

		it("counts the workers under --verbose", () => {
			let outcomes = [checked("A.es"), checked("B.es")]
			let context = { ...report, verbose: true }

			expect(render(outcomes, { context, workers: 2 })).toEqual([
				"  CHECK PASSED  2 files · 113 ms · 2 workers",
			])
			expect(render(outcomes, { context })).toEqual([
				"  CHECK PASSED  2 files · 113 ms",
			])
			expect(render(outcomes, { workers: 2 })).toEqual([
				"  CHECK PASSED  2 files · 113 ms",
			])
		})

		it("names what each module graph cost, the slowest first", () => {
			expect(
				render(
					[
						checked("Small.es", { duration: 9 }),
						checked("Main.es", { duration: 300 }),
						checked("Table.es", { duration: 20 }),
						checked("Season.es", { duration: 1 }),
					],
					{
						groups: [
							["Small.es"],
							["Main.es", "Table.es", "Season.es"],
						],
					},
				),
			).toEqual([
				"    time per module graph",
				"      321 ms  Main.es and 2 more",
				"      9.0 ms  Small.es",
				"",
				"  CHECK PASSED  4 files · 113 ms",
			])
		})

		it("asks for the times of the graphs with --verbose and --jobs", () =>
			withFiles(
				{
					"Main.es":
						'import {\n\tfrom "./Name.es" { name }\n}\n\nimplementation {\n\tconstant _a = name\n}\n',
					"Name.es":
						'implementation {\n\tconstant name = "a"\n}\n\nexport {\n\tname\n}\n',
					"Other.es": "implementation {}\n",
				},
				async (directory) => {
					let check = async (...flags: Array<string>) => {
						let { out } = await capture(() =>
							run(
								[
									"check",
									"--color",
									"never",
									...flags,
									path.join(directory, "*.es"),
								],
								PROGRAM,
							),
						)

						return out
					}
					let times = await check("--verbose", "--jobs", "2")

					expect(times).toContain("    time per module graph\n")
					expect(times).toMatch(/ m?s {2}\S*Main\.es and 1 more\n/)
					expect(times).toMatch(/ m?s {2}\S*Other\.es\n/)

					for (let flags of [
						["--verbose"],
						["--jobs", "2"],
						["--verbose", "--jobs", "1"],
					]) {
						expect(await check(...flags)).not.toContain(
							"module graph",
						)
					}
				},
			))

		it("has a mark in place of the badge where no verdict is given", () => {
			let last = (outcomes: Array<CompileOutcome>) =>
				render(outcomes, { verdict: null }).at(-1)

			expect(last([checked("A.es"), checked("B.es")])).toBe(
				"  ✔ 2 files · 113 ms",
			)
			expect(last([checked("A.es"), broken("B.es", [error])])).toBe(
				"  ✖ 1 error in 1 of 2 files · 113 ms",
			)
		})

		// A module two entries share is reported under one of them, so the other can
		// fail with no error of its own.
		it("says a file failed where it has no error to count", () => {
			let lines = render([checked("A.es"), broken("B.es", [])])

			expect(lines[0]).toBe("    ✖ B.es  failed")
			expect(lines.at(-1)).toBe(
				"  CHECK FAILED  failed in 1 of 2 files · 113 ms",
			)
		})

		it("draws the badge in the colour of the result", () => {
			let theme = createTheme(true, true)
			let palette = createPalette(theme)
			let last = (outcomes: Array<CompileOutcome>) =>
				render(outcomes, {
					context: { ...report, theme, palette },
				}).at(-1)

			expect(last([checked("A.es"), checked("B.es")])).toContain(
				palette.badge.worked("CHECK PASSED"),
			)
			expect(
				last([
					checked("A.es"),
					checked("B.es", { diagnostics: [warning] }),
				]),
			).toContain(palette.badge.lookHere("CHECK PASSED"))
			expect(last([checked("A.es"), broken("B.es", [error])])).toContain(
				palette.badge.failed("CHECK FAILED"),
			)
		})

		it("goes to stderr with its Diagnostics when a file failed", () =>
			withFiles(
				{
					"Broken.es":
						'implementation {\n\tconstant a: Integer = "a"\n}\n',
					"Clean.es": "implementation {}\n",
				},
				async (directory) => {
					let files = path.join(directory, "*.es")

					for (let [command, words] of [
						["check", "CHECK FAILED"],
						["build", "BUILD FAILED"],
					]) {
						let { code, out, err } = await capture(() =>
							run([command, "--color", "never", files], PROGRAM),
						)

						expect(code).toBe(EXIT_FAILURE)
						expect(out).toBe("")
						expect(err).toMatch(
							new RegExp(
								`\\n  ${words}  1 error in 1 of 2 files · .*\\n$`,
							),
						)
					}
				},
			))
	})

	describe("the line a Help asks for", () => {
		let misspelled = {
			"Broken.es":
				"implementation {\n\tconstant name = 1\n\tconstant other = nmae\n}\n",
			"Fine.es": "implementation {\n\tconstant x = 1\n}\n",
		}
		let compile = (fileName: string, previewFixes?: boolean) =>
			compileFile({
				inputFileName: fileName,
				outputFileName: null,
				minify: false,
				sourcemap: false,
				previewFixes,
			})

		it("stands under the Help, also once a worker has sent the outcome", async () => {
			await withModules(misspelled, async (directory) => {
				let compiled = await compile(
					path.join(directory, "Broken.es"),
					true,
				)

				for (let each of [compiled, structuredClone(compiled)]) {
					expect(renderDiagnosticsFor(each, plainReport())).toMatch(
						/Help: Did you mean 'name'\?\n 3 │ +constant other = name\n +│ +\+{4}\n/,
					)
				}
			})
		})

		it("is worked out only when asked for, and where there is a Diagnostic", async () => {
			await withModules(misspelled, async (directory) => {
				let previewsOf = async (name: string, asked?: boolean) =>
					(
						await compile(path.join(directory, name), asked)
					).modules.map((module) => module.previews)

				expect(await previewsOf("Broken.es")).toEqual([undefined])
				expect(await previewsOf("Fine.es", true)).toEqual([undefined])
				expect((await previewsOf("Broken.es", true))[0]?.size).toBe(1)
			})
		})

		it("is left out of a JSON report", async () => {
			await withModules(misspelled, async (directory) => {
				let { terminal, lines, errors } = captureTerminal()

				await runCheck(
					createContext(
						testOptions({ json: true }),
						"essence",
						terminal,
					),
					findCommand("check") as Command,
					[path.join(directory, "Broken.es")],
				)

				expect(errors).toEqual([])
				expect(lines.join("\n")).not.toContain("constant other = name")
			})
		})
	})

	// The count stands once, in the closing line. Where that line closes the reports
	// of a failure, it goes to stderr with them.
	it("counts the Diagnostics of one file once, on the stream of the reports", async () => {
		await withModules(
			{
				"Broken.es": "implementation {\n\tconstant x = missing\n}\n",
				"Fine.es": "implementation {\n\tconstant x = 1\n}\n",
			},
			async (directory) => {
				let broken = path.join(directory, "Broken.es")
				let check = async (files: Array<string>) => {
					let { terminal, lines, errors } = captureTerminal()
					let code = await runCheck(
						createContext(testOptions(), "essence", terminal),
						findCommand("check") as Command,
						files,
					)

					return {
						code,
						out: stripAnsi(lines.join("\n")),
						err: stripAnsi(errors.join("\n")),
					}
				}
				let one = await check([broken])

				expect(one.code).toBe(EXIT_FAILURE)
				expect(one.out).toBe("")
				expect(one.err.match(/1 error/g)).toHaveLength(1)
				expect(one.err).toMatch(
					/╯\n\n +CHECK FAILED +\S*Broken\.es 1 error$/,
				)

				let two = await check([broken, path.join(directory, "Fine.es")])

				expect(two.err).not.toContain("─── 1 error")
				expect(two.err).toMatch(
					/^ +essence check · 2 files\n\n +✖ \S*Broken\.es +1 error\n +✔ 1 clean file\n\nerror[^]*╯\n\n +CHECK FAILED +1 error in 1 of 2 files · .*$/,
				)
				expect(two.out).toBe("")
			},
		)
	})

	describe("JSON report", () => {
		it("flattens Diagnostics to plain positions", () => {
			let report = toJSONReport(
				[
					outcome({
						ok: false,
						diagnostics: [
							testDiagnostic({
								severity: "error",
								message: "Broken.",
								code: "unknown-name",
								position: {
									start: { line: 3, column: 5 },
									end: { line: 3, column: 9 },
								},
							}),
						],
					}),
				],
				{ command: "check", version: "1.2.3", duration: 20 },
			)

			expect(report.ok).toBe(false)
			expect(report.errors).toBe(1)
			expect(report.warnings).toBe(0)
			expect(report.files[0].diagnostics[0]).toEqual({
				file: "Source.es",
				severity: "error",
				message: "Broken.",
				code: "unknown-name",
				line: 3,
				column: 5,
				endLine: 3,
				endColumn: 9,
			})
		})

		it("reports a Diagnostic without a Position as having none", () => {
			let report = toJSONReport(
				[
					outcome({
						ok: false,
						diagnostics: [
							testDiagnostic({
								severity: "error",
								message: "No idea.",
							}),
						],
					}),
				],
				{ command: "build", version: "1.2.3", duration: 1 },
			)

			expect(report.files[0].diagnostics[0].line).toBe(null)
			expect(report.files[0].diagnostics[0].code).toBe("internal-error")
		})

		it("keeps stage timings", () => {
			let report = toJSONReport([outcome()], {
				command: "build",
				version: "1.2.3",
				duration: 20,
			})

			expect(report.files[0].stages).toEqual({ parse: 1.5 })
			expect(report.files[0].bytes).toBe(2048)
			expect(report.ok).toBe(true)
		})
	})
})

// The CLI and the Language Server agree about a file, since both route
// through `documents.ts`. So `esc check` accepts a standard library source's
// `declarations` header, as the Editor does.
describe("CLI on a standard library source", () => {
	it("checks a standard library source without Diagnostics", async () => {
		let fileNames = readdirSync(STDLIB_DIRECTORY).filter((fileName) =>
			fileName.endsWith(".es"),
		)

		expect(fileNames.length).toBeGreaterThan(0)

		for (let fileName of fileNames) {
			let outcome = await compileFile({
				inputFileName: path.resolve(STDLIB_DIRECTORY, fileName),
				outputFileName: null,
				minify: false,
				sourcemap: false,
			})

			expect([fileName, outcome.diagnostics]).toEqual([fileName, []])
			expect([fileName, outcome.ok]).toEqual([fileName, true])
		}
	})

	// A test compile is what runs a source's `@example` blocks. A source that
	// declares a Protocol with provided Methods declares one the prelude
	// already carries, and the two must not be named twice.
	it("compiles every standard library source for its tests", async () => {
		let fileNames = readdirSync(STDLIB_DIRECTORY).filter((fileName) =>
			fileName.endsWith(".es"),
		)

		// Written out, since a compile that emits nothing never rewrites.
		let directory = mkdtempSync(
			path.join(tmpdir(), "essence-stdlib-tests-"),
		)

		try {
			for (let fileName of fileNames) {
				let outcome = await compileFile({
					inputFileName: path.resolve(STDLIB_DIRECTORY, fileName),
					outputFileName: path.join(directory, `${fileName}.js`),
					minify: false,
					sourcemap: false,
					tests: true,
				})

				expect([fileName, outcome.diagnostics]).toEqual([fileName, []])
				expect([fileName, outcome.ok]).toEqual([fileName, true])
			}
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// Only the standard library may open with `declarations { … }`; the CLI rejects
	// it elsewhere, as the Editor does.
	it("still rejects a 'declarations' header outside the standard library", async () => {
		let filePath = path.resolve(
			tmpdir(),
			`essence-declarations-${process.pid}.es`,
		)

		writeFileSync(filePath, "declarations {\n\tnamespace Empty {}\n}\n")

		try {
			let outcome = await compileFile({
				inputFileName: filePath,
				outputFileName: null,
				minify: false,
				sourcemap: false,
			})

			expect(
				outcome.diagnostics.map((diagnostic) => diagnostic.code),
			).toContain("declarations-outside-stdlib")
		} finally {
			rmSync(filePath, { force: true })
		}
	})
})

// One binary is installed as `essence` and `esc`, and every name exposes every
// Command. The invoked name is threaded through every line printed.
describe("the name the binary was invoked as", () => {
	it("says essence when it was invoked as essence", async () => {
		let { code, out } = await capture(() => run(["help"], "essence"))

		expect(code).toBe(0)
		expect(out).toContain("essence <command> [file...] [options]")
		expect(out).toContain("essence help <command>")
		expect(out).not.toMatch(/\besc\b/)
	})

	it("says esc when it was invoked as esc", async () => {
		let { code, out } = await capture(() => run(["help"], "esc"))

		expect(code).toBe(0)
		expect(out).toContain("esc <command> [file...] [options]")
		expect(out).not.toMatch(/\bessence\b(?!\.json)/)
	})

	describe("in a project", () => {
		let closingLine = async (): Promise<string | undefined> => {
			let { code, out, err } = await capture(() =>
				run(["help", "--color", "never"], "essence"),
			)

			expect({ code, err }).toEqual({ code: 0, err: "" })

			return out.trimEnd().split("\n").at(-1)
		}

		it("closes the overview with the project file that applies", async () => {
			await withFiles(
				{ "essence.json": "{}", "sources/App.es": "" },
				async (directory) => {
					let file = path.join(
						realpathSync(directory),
						"essence.json",
					)

					expect(await within(directory, closingLine)).toBe(
						"  project file: essence.json",
					)
					expect(
						await within(
							path.join(directory, "sources"),
							closingLine,
						),
					).toBe(`  project file: ${shownPath(file)}`)
				},
			)
		})

		it("names a project file that can not be parsed, without a warning", async () => {
			await withFiles(
				{ "essence.json": "{ broken" },
				async (directory) => {
					expect(await within(directory, closingLine)).toBe(
						"  project file: essence.json",
					)
				},
			)
		})

		it("says so where there is none, or no working directory at all", async () => {
			let none = "  no project file — essence init writes one"

			await withFiles({ "App.es": "" }, async (directory) => {
				expect(await within(directory, closingLine)).toBe(none)
				expect(
					await within(directory, () => {
						rmSync(directory, { recursive: true })

						return closingLine()
					}),
				).toBe(none)
			})
		})
	})

	// A caller that names no program gets `esc`, so specs and scripts can drive the
	// CLI directly.
	it("defaults to esc when nobody says", async () => {
		let { code, out } = await capture(() => run(["help"]))

		expect(code).toBe(0)
		expect(out).toContain("esc <command> [file...] [options]")
		expect(out).not.toMatch(/\bessence\b(?!\.json)/)
	})

	it("names the invoked program in a usage error", async () => {
		let { code, err } = await capture(() =>
			run(["build", "--nonsense", "a.es"], "essence"),
		)

		expect(code).toBe(2)
		expect(err).toContain('Unknown option "--nonsense" for essence build.')
		expect(err).toContain("essence build -h")
		expect(err).toContain("essence build <file...> [options]")
		expect(err).not.toMatch(/\besc\b/)
	})

	// A usage error outside any Command still names the program, and comes as JSON
	// when asked.
	it("names the invoked program in a JSON usage error", async () => {
		let { code, out } = await capture(() =>
			run(["buld", "--json"], "essence"),
		)

		expect(code).toBe(2)
		expect(JSON.parse(out).command).toBe("essence")
	})
})

// Reported before the run has a context, so `--color` and `--json` are read from
// the arguments as typed.
describe("the colour of a usage error", () => {
	let reported = async (
		argv: Array<string>,
		variables: Record<string, string> = {},
	) => {
		let names = ["NO_COLOR", "FORCE_COLOR"]
		let before = names.map((name) => process.env[name])

		for (let name of names) {
			delete process.env[name]
		}

		Object.assign(process.env, variables)

		try {
			return await capture(() => run(argv, "essence"))
		} finally {
			for (let [index, name] of names.entries()) {
				let value = before[index]

				if (value === undefined) {
					delete process.env[name]
				} else {
					process.env[name] = value
				}
			}
		}
	}
	let isColoured = (text: string) => stripAnsi(text) !== text

	for (let [name, argv] of [
		["--color always", ["build", "--minfy", "--color", "always"]],
		["--color=always", ["build", "--minfy", "--color=always"]],
		[
			"the last --color",
			["build", "--minfy", "--color=never", "--color=always"],
		],
		[
			"--color always before an unreadable one",
			["build", "--color=always", "--color", "pink"],
		],
	] as Array<[string, Array<string>]>) {
		it(`follows ${name}`, async () => {
			let { code, err } = await reported(argv, { NO_COLOR: "1" })

			expect(code).toBe(EXIT_USAGE)
			expect(isColoured(err)).toBe(true)
		})
	}

	it("follows --color always when the flags contradict each other", async () => {
		let { code, err } = await reported([
			"build",
			"--minify",
			"--no-minify",
			"--color",
			"always",
			"a.es",
		])

		expect(code).toBe(EXIT_USAGE)
		expect(stripAnsi(err)).toContain("contradict each other")
		expect(isColoured(err)).toBe(true)
	})

	it("is plain under --color never, whatever FORCE_COLOR says", async () => {
		let { code, err } = await reported(
			["build", "--minfy", "--color", "never"],
			{ FORCE_COLOR: "1" },
		)

		expect(code).toBe(EXIT_USAGE)
		expect(isColoured(err)).toBe(false)
	})

	it("is plain under NO_COLOR and coloured under FORCE_COLOR", async () => {
		let argv = ["build", "--minfy"]
		let plain = await reported(argv, { NO_COLOR: "1", FORCE_COLOR: "1" })
		let coloured = await reported(argv, { FORCE_COLOR: "1" })

		expect(isColoured(plain.err)).toBe(false)
		expect(isColoured(coloured.err)).toBe(true)
	})

	it("ignores a --color without a value", async () => {
		let { code, err } = await reported(["build", "a.es", "--color"])

		expect(code).toBe(EXIT_USAGE)
		expect(isColoured(err)).toBe(false)
	})

	it("leaves the program's own arguments alone", async () => {
		let { code, out, err } = await reported([
			"run",
			"--nonsense",
			"a.es",
			"--",
			"--json",
			"--color",
			"always",
		])

		expect(code).toBe(EXIT_USAGE)
		expect(out).toBe("")
		expect(err).toContain('Unknown option "--nonsense"')
		expect(isColoured(err)).toBe(false)
	})
})

describe("the two lengths of help", () => {
	it("gives -h, --help and help a meaning of their own", async () => {
		let ask = async (...argv: Array<string>): Promise<string> => {
			let { code, out } = await capture(() => run(argv, "essence"))

			expect(code).toBe(0)

			return out
		}

		for (let [short, full, sameFull] of [
			[["-h"], ["--help"], ["help"]],
			[
				["t", "-h"],
				["test", "--help"],
				["help", "t"],
			],
			[
				["lsp", "-h"],
				["lsp", "--help"],
				["help", "lsp"],
			],
			[
				["help", "-h"],
				["help", "--help"],
				["help", "help"],
			],
			[
				["help", "dump", "-h"],
				["dump", "--help"],
				["help", "dump"],
			],
		] as Array<[Array<string>, Array<string>, Array<string>]>) {
			let [brief, manual, sameManual] = [
				await ask(...short),
				await ask(...full),
				await ask(...sameFull),
			]

			expect(manual).toBe(sameManual)
			expect(brief.length).toBeLessThan(manual.length)
		}

		expect(await ask()).toBe(await ask("help"))
	})
})

// No spec starts the Server, which holds stdio open until the other end closes.
// This only checks that asking about it does not start it.
describe("essence lsp", () => {
	it("documents itself without starting a Server", async () => {
		let { code, out } = await capture(() => run(["help", "lsp"], "essence"))

		expect(code).toBe(0)
		expect(out).toContain("essence lsp")
		expect(out).toContain("Language Server Protocol")
		expect(out).not.toContain("GLOBAL OPTIONS")
	})
})

// The same holds for the Debug Adapter.
describe("essence dap", () => {
	it("documents itself without starting an Adapter", async () => {
		let { code, out } = await capture(() => run(["help", "dap"], "essence"))

		expect(code).toBe(0)
		expect(out).toContain("essence dap")
		expect(out).toContain("Debug Adapter Protocol")
		expect(out).not.toContain("GLOBAL OPTIONS")
	})
})

// Installs what an abandoned hijack leaves, without timing a test out. The next
// test asserts that the `afterEach` restored the globals.
describe("an abandoned output hijack", () => {
	it("leaves the globals held, as a timed-out test would", () => {
		console.log = (() => {}) as typeof console.log
		process.stdout.write = (() => true) as typeof process.stdout.write
		process.stderr.write = (() => true) as typeof process.stderr.write

		expect(console.log).not.toBe(originalLog)
	})

	it("hands the next test the real ones back", () => {
		expect(console.log).toBe(originalLog)
		expect(process.stdout.write).toBe(originalStandardOut)
		expect(process.stderr.write).toBe(originalStandardError)
	})
})

// `essence check` must not load tools it never calls, so the Formatter, the
// Language Server and the Debug Adapter are imported at their point of use.
describe("delegation stays lazy", () => {
	let sourceDirectory = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		"..",
	)

	it("imports the delegates nowhere statically", () => {
		let fileNames = readdirSync(sourceDirectory).filter((fileName) =>
			fileName.endsWith(".ts"),
		)

		expect(fileNames.length).toBeGreaterThan(0)

		for (let fileName of fileNames) {
			let source = readFileSync(
				path.resolve(sourceDirectory, fileName),
				"utf8",
			)

			expect([
				fileName,
				/from\s+"@essence-lang\/(?:formatter|language-server|debug-adapter)/.test(
					source,
				),
			]).toEqual([fileName, false])
		}
	})

	it("reaches them through a dynamic import instead", () => {
		let source = readFileSync(
			path.resolve(sourceDirectory, "index.ts"),
			"utf8",
		)

		expect(source).toContain(
			'await import("@essence-lang/language-server")',
		)
		expect(source).toContain('await import("@essence-lang/debug-adapter")')
		expect(
			readFileSync(path.resolve(sourceDirectory, "format.ts"), "utf8"),
		).toContain('await import("@essence-lang/formatter/cli")')
	})
})

// A Module graph belongs to a directory, so a test that needs one writes it
// outside the repository and removes it afterwards.
async function withModules<Value>(
	files: Record<string, string>,
	body: (directory: string) => Promise<Value>,
): Promise<Value> {
	let directory = mkdtempSync(path.join(tmpdir(), "esc-modules-"))

	try {
		for (let [fileName, source] of Object.entries(files)) {
			let filePath = path.join(directory, fileName)

			mkdirSync(path.dirname(filePath), { recursive: true })
			writeFileSync(filePath, source)
		}

		return await body(directory)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

function captureTerminal(): {
	terminal: Terminal
	lines: Array<string>
	errors: Array<string>
} {
	let lines: Array<string> = []
	let errors: Array<string> = []

	return {
		lines,
		errors,
		terminal: {
			...createTerminal(process.stdout, process.stderr, { CI: "true" }),
			out: (text: string) => {
				lines.push(text)
			},
			err: (text: string) => {
				errors.push(text)
			},
		},
	}
}

// One job, so a test compiles in this process without booting a worker.
function testOptions(overrides: Partial<OptionValues> = {}): OptionValues {
	return {
		help: null,
		version: false,
		verbose: false,
		quiet: false,
		json: false,
		color: "never",
		diagnostics: "full",
		noPager: false,
		out: undefined,
		watch: false,
		execute: false,
		clear: false,
		notify: false,
		sourcemap: false,
		noSourcemap: false,
		minify: false,
		noMinify: false,
		embed: false,
		noEmbed: false,
		tests: false,
		noOptimise: false,
		denyWarnings: false,
		withoutOptimisation: [],
		jobs: 1,
		filter: undefined,
		exact: false,
		list: false,
		tag: [],
		skipTag: [],
		coverage: false,
		coverageReport: null,
		coverageOut: undefined,
		reporter: null,
		junit: null,
		mutate: false,
		mutationLimit: null,
		strict: false,
		bench: false,
		contracts: false,
		noContracts: false,
		update: false,
		seed: undefined,
		cases: null,
		stage: "javascript",
		check: false,
		diff: false,
		stdin: false,
		stdinFilepath: undefined,
		...overrides,
	}
}

async function checkAsJSON(files: Array<string>): Promise<JSONReport> {
	let { terminal, lines } = captureTerminal()
	let context = createContext(testOptions({ json: true }), "esc", terminal)

	await runCheck(
		context,
		findCommand("check") as NonNullable<ReturnType<typeof findCommand>>,
		files,
	)

	return JSON.parse(lines.join("\n")) as JSONReport
}

function plainReport() {
	let theme = createTheme(false, false)

	return {
		terminal: captureTerminal().terminal,
		theme,
		palette: createPalette(theme),
		hyperlinks: false,
		locationTarget: () => null,
		verbose: false,
		quiet: false,
		diagnostics: "full" as const,
	}
}

// The bundle is imported rather than spawned, since a child would write to the
// test runner's streams. Both of a Program's outputs go to one buffer in order:
// `Terminal.inspect` writes through `console.log`, and `terminal::print` and
// `terminal::write` through the stream.
async function runBundle(fileName: string): Promise<Array<string>> {
	let written = ""
	let log = console.log
	let out = process.stdout.write

	console.log = (...values: Array<unknown>) => {
		written += `${values.map((value) => String(value)).join(" ")}\n`
	}

	process.stdout.write = ((chunk: unknown) => {
		written += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(fileName)
	} finally {
		console.log = log
		process.stdout.write = out
	}

	return written === "" ? [] : written.replace(/\n$/, "").split("\n")
}

const brokenDependency = {
	"Dep.es": [
		"implementation {",
		"",
		"\tfunction halve(_ amount: Integer) -> Integer {",
		'\t\t<- "not a Number"',
		"\t}",
		"}",
		"",
		"export {",
		"\thalve",
		"}",
		"",
	].join("\n"),
	"Main.es": [
		"import {",
		'\tfrom "./Dep.es" { halve }',
		"}",
		"",
		"implementation {",
		"",
		"\tTerminal.inspect(halve(4)::toString())",
		"}",
		"",
	].join("\n"),
}

const sharedDependency = {
	"Dep.es": [
		"implementation {",
		"",
		"\tfunction halve(_ amount: Integer) -> Integer {",
		"\t\t<- amount::divide(by 2)::round(toward #TowardZero)",
		"\t}",
		"}",
		"",
		"export {",
		"\thalve",
		"}",
		"",
	].join("\n"),
	"Main.es": [
		"import {",
		'\tfrom "./Dep.es" { halve }',
		"}",
		"",
		"implementation {",
		"",
		"\tTerminal.inspect(halve(9)::toString())",
		"}",
		"",
	].join("\n"),
}

describe("CLI on a Module graph", () => {
	// The whole graph as one bundle, run: five files, a cycle and a Namespace reached
	// only by implicit dispatch. Three lines of output show each Module body ran once.
	it("compiles the Module fixtures into one standalone file and runs it", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "esc-bundle-"))

		try {
			let outputFileName = path.join(directory, "Main.js")
			let compiled = await compileFile({
				inputFileName: fixturePath("modules", "Main.es"),
				outputFileName,
				minify: false,
				sourcemap: false,
			})

			expect(compiled.diagnostics).toEqual([])
			expect(compiled.ok).toBe(true)
			expect(
				compiled.modules.map((module) =>
					path.basename(module.fileName),
				),
			).toEqual(["A.es", "B.es", "Geometry.es", "Math.es", "Main.es"])
			expect(readdirSync(directory)).toEqual(["Main.js"])

			let emitted = readFileSync(outputFileName, "utf8")

			// Standalone: the runtime is inlined, and nothing resolves at run time.
			expect(emitted).not.toMatch(/^import\s/m)
			expect(emitted).not.toContain("require(")

			// The Bundler labels each inlined Module with its specifier, so the labels show
			// five Modules and one prelude, one copy each.
			expect(
				[...emitted.matchAll(/^\/\/ (essence:\S+)$/gm)].map(
					(match) => match[1],
				),
			).toEqual([
				"essence:$prelude",
				"essence:./B.es",
				"essence:./A.es",
				"essence:./Geometry.es",
				"essence:./math/Math.es",
				"essence:./Main.es",
			])

			expect(await runBundle(outputFileName)).toEqual([
				"area: 12",
				"25",
				"157",
			])
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// A Diagnostic renders against the source it was reported in, so every Module
	// carries its own source through the outcome.
	it("reports a dependency's Diagnostics under the dependency's own name", async () => {
		await withModules(brokenDependency, async (directory) => {
			let outcome = await compileFile({
				inputFileName: path.join(directory, "Main.es"),
				outputFileName: null,
				minify: false,
				sourcemap: false,
			})

			expect(outcome.ok).toBe(false)
			expect(
				outcome.modules.map((module) => path.basename(module.fileName)),
			).toEqual(["Dep.es", "Main.es"])

			let [dependency, entry] = outcome.modules

			expect(
				dependency?.diagnostics.map((diagnostic) => diagnostic.code),
			).toEqual(["return-type-mismatch"])
			// The entry's own Diagnostic says why it did not compile, over the import, as
			// the Editor shows it.
			expect(
				entry?.diagnostics.map((diagnostic) => diagnostic.code),
			).toEqual(["dependency-has-errors"])
			expect(outcome.diagnostics).toHaveLength(2)

			let rendered = stripAnsi(
				renderDiagnosticsFor(outcome, plainReport()) ?? "",
			)

			expect(rendered).toContain("Dep.es")
			expect(rendered).toContain('<- "not a Number"')
			expect(rendered).not.toContain("Terminal.inspect")
		})
	})

	// `esc check Dep.es Main.es`, where the second imports the first. Both compile,
	// but the shared file is reported once, by the outcome that owns it.
	it("reports a file that is both an entry and a dependency exactly once", async () => {
		await withModules(brokenDependency, async (directory) => {
			let report = await checkAsJSON([
				path.join(directory, "Dep.es"),
				path.join(directory, "Main.es"),
			])

			expect(report.ok).toBe(false)
			expect(report.files).toHaveLength(2)

			let diagnostics = report.files.flatMap((file) => file.diagnostics)

			// Dep.es's mistake once, and Main.es's own answer for why it did not compile.
			expect(
				diagnostics.map((diagnostic) => [
					path.basename(diagnostic.file),
					diagnostic.code,
				]),
			).toEqual([
				["Dep.es", "return-type-mismatch"],
				["Main.es", "dependency-has-errors"],
			])
			expect(report.errors).toBe(2)
			expect(report.files.map((file) => file.ok)).toEqual([false, false])
		})
	})

	describe("a mistake in an imported file", () => {
		let reader = (name: string) =>
			[
				"import {",
				'\tfrom "./Table.es" { rows }',
				"}",
				"",
				"implementation {",
				`\tconstant ${name} = rows`,
				"}",
				"",
				`export { ${name} }`,
				"",
			].join("\n")
		let project = {
			"Table.es":
				"implementation {\n\tconstant rows = missing\n}\n\nexport { rows }\n",
			"Main.es": reader("main"),
			"Other.es": reader("other"),
			"Clean.es": "implementation {}\n",
		}
		// What a command writes when it runs inside the project.
		let print = (
			[command = "", ...files]: Array<string>,
			...flags: Array<string>
		) =>
			withModules(project, (directory) =>
				within(directory, async () => {
					let { code, out, err } = await capture(() =>
						run(
							[
								command,
								...files.map((name) => `${name}.es`),
								...(flags.includes("--json")
									? []
									: ["--color", "never"]),
								...flags,
							],
							PROGRAM,
						),
					)

					return { code, out, err, text: `${out}${err}` }
				}),
			)
		let countOf = (text: string, part: string) =>
			text.split(part).length - 1

		for (let [command, lead] of [
			["check", "CHECK FAILED "],
			["build", "BUILD FAILED "],
			["run", "✖"],
		] as const) {
			it(`is counted once by ${command}, which names the import`, async () => {
				let { code, out, err } = await print([command, "Main"])

				expect(code).toBe(EXIT_FAILURE)
				expect(out).toBe("")
				expect(countOf(err, "'missing' is not declared")).toBe(1)
				expect(err).not.toContain("dependency-has-errors")
				expect(err).toContain(
					`\n  ${lead} Main.es 1 error · Table.es did not compile\n`,
				)
			})
		}

		for (let [command, unfinished] of [
			["check", "not checked"],
			["build", "not built"],
		] as const) {
			it(`is counted once by ${command} in a batch`, async () => {
				let { code, err } = await print([
					command,
					"Table",
					"Main",
					"Other",
					"Clean",
				])

				expect(code).toBe(EXIT_FAILURE)
				expect(countOf(err, "'missing' is not declared")).toBe(1)
				expect(err).not.toContain("dependency-has-errors")
				expect(err).toContain(
					[
						"    ✖ Table.es  1 error",
						`    ✖ Main.es   ${unfinished} · Table.es did not compile`,
						`    ✖ Other.es  ${unfinished} · Table.es did not compile`,
						"    ✔ ",
					].join("\n"),
				)
				expect(err).toContain(
					" FAILED  1 error · 3 of 4 files did not compile · ",
				)
			})
		}

		// `Table.es` has no row here, so the first file that reaches it has its error.
		it("is counted once where the broken file is not an entry", async () => {
			let { err } = await print(["check", "Main", "Other"])

			expect(err).toContain(
				[
					"    ✖ Main.es   1 error · Table.es did not compile",
					"    ✖ Other.es  not checked · Table.es did not compile",
					"",
				].join("\n"),
			)
			expect(err).toContain(
				"  CHECK FAILED  1 error · 2 of 2 files did not compile · ",
			)
		})

		it("has one file's line say what the command did not do", () => {
			let line = (checksOnly: boolean) =>
				renderSingleReport(
					outcome({
						ok: false,
						outputFileName: null,
						brokenBy: ["Table.es"],
					}),
					{ ...plainReport(), checksOnly },
					{ verdict: verdicts.check },
				)

			expect(line(true)).toBe(
				"  CHECK FAILED  Source.es not checked * Table.es did not compile",
			)
			expect(line(false)).toContain(" Source.es not built * ")
		})

		it("follows the same rule in every format, and under --quiet", async () => {
			for (let [flags, times] of [
				[["--diagnostics", "short"], 1],
				// Its report, and its annotation.
				[["--diagnostics", "github"], 2],
				[["--quiet"], 1],
			] as const) {
				let { err } = await print(["check", "Main", "Other"], ...flags)

				expect(countOf(err, "'missing' is not declared")).toBe(times)
				expect(err).not.toContain("has errors of its own")
				expect(err).toContain(
					"  CHECK FAILED  1 error · 2 of 2 files did not compile · ",
				)
			}
		})

		it("keeps every error under --json, with the same exit code", async () => {
			for (let command of ["check", "build", "run"]) {
				let { code, out } = await print([command, "Main"], "--json")
				let report = JSON.parse(out) as JSONReport

				expect(code).toBe(EXIT_FAILURE)
				expect(report.errors).toBe(2)
				expect(
					report.files[0]!.diagnostics.map(({ code }) => code),
				).toEqual(["unknown-name", "dependency-has-errors"])
			}
		})

		it("leaves the count per code to the errors that are left", () =>
			withModules(
				{
					...project,
					"Main.es": reader("main").replace("= rows", "= absent"),
				},
				(directory) =>
					within(directory, async () => {
						let { err } = await capture(() =>
							run(
								["check", "--color", "never", "Main.es"],
								PROGRAM,
							),
						)

						expect(err).toContain(
							"  CHECK FAILED  Main.es 2 errors",
						)
						expect(err).toContain("    2  unknown-name\n")
						expect(err).not.toContain("1  dependency")
					}),
			))
	})

	// A Diagnostic belongs to the file it was written in, often not the compiled
	// one.
	it("names the file each Diagnostic was written in under --json", async () => {
		await withModules(brokenDependency, async (directory) => {
			let report = await checkAsJSON([path.join(directory, "Main.es")])

			expect(report.files).toHaveLength(1)
			expect(path.basename(report.files[0]!.input)).toBe("Main.es")
			expect(
				report.files[0]!.diagnostics.map((diagnostic) => [
					path.basename(diagnostic.file),
					diagnostic.line,
				]),
			).toEqual([
				["Dep.es", 4],
				["Main.es", 2],
			])
		})
	})

	// The entry reaches the broken file only through a facade, and still reports on
	// the import leading there.
	it("reports a dependency broken behind a re-export on the entry", async () => {
		await withModules(
			{
				"Dep.es": brokenDependency["Dep.es"],
				"Facade.es": [
					"implementation {}",
					"",
					"export {",
					'\tfrom "./Dep.es" { halve }',
					"}",
					"",
				].join("\n"),
				"Main.es": brokenDependency["Main.es"].replace(
					"./Dep.es",
					"./Facade.es",
				),
			},
			async (directory) => {
				let report = await checkAsJSON([
					path.join(directory, "Main.es"),
				])

				expect(report.ok).toBe(false)
				expect(
					report.files[0]!.diagnostics.map((diagnostic) => [
						path.basename(diagnostic.file),
						diagnostic.code,
						diagnostic.message,
					]),
				).toEqual([
					[
						"Dep.es",
						"return-type-mismatch",
						"This value does not fit the declared return Type",
					],
					[
						"Facade.es",
						"dependency-has-errors",
						"./Dep.es has errors of its own",
					],
					[
						"Main.es",
						"dependency-has-errors",
						"./Facade.es has errors of its own",
					],
				])
			},
		)
	})

	// Both files built in one invocation share the dependency's typed Program, which
	// is emitted twice and simplified once.
	it("emits a Module twice over without simplifying it twice", async () => {
		await withModules(sharedDependency, async (directory) => {
			let session = createCompileSession([
				path.join(directory, "Main.es"),
				path.join(directory, "Dep.es"),
			])
			let compile = (fileName: string) =>
				compileFile(
					{
						inputFileName: path.join(directory, `${fileName}.es`),
						outputFileName: path.join(directory, `${fileName}.js`),
						minify: false,
						sourcemap: false,
					},
					undefined,
					session,
				)

			let main = await compile("Main")
			let dependency = await compile("Dep")

			expect(main.diagnostics).toEqual([])
			expect(dependency.diagnostics).toEqual([])
			expect(dependency.ok).toBe(true)

			expect(await runBundle(path.join(directory, "Main.js"))).toEqual([
				'"4"',
			])
		})
	})

	// Which entries a worker gets together: an entry importing another shares its
	// worker, and an unrelated file may go anywhere.
	it("gathers the entries whose graphs overlap", async () => {
		await withModules(
			{
				...brokenDependency,
				"Other.es": ["implementation {", "}", ""].join("\n"),
			},
			async (directory) => {
				let groups = groupEntries([
					path.join(directory, "Main.es"),
					path.join(directory, "Other.es"),
					path.join(directory, "Dep.es"),
				]).map((group) =>
					group.map((fileName) => path.basename(fileName)).sort(),
				)

				expect(groups).toHaveLength(2)
				expect(groups).toContainEqual(["Dep.es", "Main.es"])
				expect(groups).toContainEqual(["Other.es"])
			},
		)
	})
})

// The optimisation flags must reach the Compiler, so this builds a real fixture
// through `compileFile` and reads the output.
describe("the optimisation Options", () => {
	async function build(
		optimisation: CompileRequest["optimisation"],
	): Promise<{ emitted: string; printed: Array<string> }> {
		let directory = mkdtempSync(path.join(tmpdir(), "esc-optimise-"))

		try {
			let outputFileName = path.join(directory, "Loops.js")
			let compiled = await compileFile({
				inputFileName: fixturePath("Loops.es"),
				outputFileName,
				minify: false,
				sourcemap: false,
				optimisation,
			})

			expect(compiled.diagnostics).toEqual([])
			expect(compiled.ok).toBe(true)

			return {
				emitted: readFileSync(outputFileName, "utf8"),
				printed: await runBundle(outputFileName),
			}
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}

	// Only the Program's own emission is checked, since the inlined runtime
	// calls `createList` however the Program compiled. The bundler labels each
	// inlined module and emits the entry last, after the final label.
	function userModuleOf(emitted: string): string {
		let start = emitted.lastIndexOf("// essence:")

		expect(start).toBeGreaterThan(-1)

		return emitted.slice(start)
	}

	it("optimises when nothing is said", async () => {
		let { emitted } = await build(undefined)
		let program = userModuleOf(emitted)

		expect(program).not.toContain("createRecord(")
		expect(program).not.toContain("createList(")
		expect(program).not.toContain("Object.assign(")
	})

	it("emits the Program as written with the phase off", async () => {
		let optimised = await build(undefined)
		let plain = await build({
			enabled: false,
			disabledPasses: new Set(),
		})

		expect(plain.emitted).toContain("createRecord(")
		expect(plain.emitted).toContain("createList(")
		expect(plain.emitted).toContain("Object.assign(")
		expect(plain.printed).toEqual(optimised.printed)
	})

	it("turns one named pass off and leaves the rest running", async () => {
		let optimised = await build(undefined)
		let partial = await build({
			enabled: true,
			disabledPasses: new Set(["collapse-construction"]),
		})

		expect(partial.emitted).toContain("createRecord(")
		// The pass not named still ran, read off the Program's own emission.
		expect(userModuleOf(partial.emitted)).not.toContain("Object.assign(")
		expect(partial.printed).toEqual(optimised.printed)
	})
})

// What a debug session builds, driven directly rather than through a spawned
// adapter.
describe("the Debug Adapter's compile", () => {
	it("emits the Program as written", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "esc-dap-"))

		try {
			let outputFileName = path.join(directory, "Loops.js")
			let result = await debugAdapterCompile()(
				fixturePath("Loops.es"),
				outputFileName,
			)

			expect(result.diagnostics).toEqual([])
			expect(result.ok).toBe(true)
			expect(result.bundlePath).toBe(outputFileName)

			let emitted = readFileSync(outputFileName, "utf8")

			// The shapes the passes would remove all remain, since a debugger steps through
			// Statements and reads bindings.
			expect(emitted).toContain("createRecord(")
			expect(emitted).toContain("createList(")
			expect(emitted).toContain("Object.assign(")
			expect(emitted).not.toContain("$pool_")
			expect(emitted).not.toContain("$loop_")
			// It still runs and prints what an optimised build prints.
			expect(await runBundle(outputFileName)).toEqual([
				"55",
				"321",
				"15",
				"128",
				"128",
				"15",
				"2",
			])
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
})

// `build` writes the map beside the output, and `run` inlines it, since its
// scratch output is deleted when the program exits. Either way the map holds
// only Essence sources.
describe("source maps", () => {
	it("adds --enable-source-maps exactly for Node with a map", () => {
		expect(runtimeArguments(true, false)).toEqual(["--enable-source-maps"])
		expect(runtimeArguments(true, true)).toEqual([])
		expect(runtimeArguments(false, false)).toEqual([])
		expect(runtimeArguments(false, true)).toEqual([])
	})

	it("writes a linked map holding only Essence sources beside the output", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-sourcemap-"))

		try {
			let outputFileName = path.join(directory, "HelloWorld.js")
			let outcome = await compileFile({
				inputFileName: fixturePath("HelloWorld.es"),
				outputFileName,
				minify: false,
				sourcemap: true,
			})

			expect(outcome.ok).toBe(true)

			let map = JSON.parse(
				readFileSync(`${outputFileName}.map`, "utf-8"),
			) as { sources: Array<string>; sourcesContent: Array<string> }

			expect(map.sources.length).toBeGreaterThan(0)
			expect(
				map.sources.filter((source) => !source.endsWith(".es")),
			).toEqual([])
			expect(readFileSync(outputFileName, "utf-8")).toContain(
				"sourceMappingURL=HelloWorld.js.map",
			)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("rides the map inside the bundle when asked to", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-sourcemap-"))

		try {
			let outputFileName = path.join(directory, "HelloWorld.js")
			let outcome = await compileFile({
				inputFileName: fixturePath("HelloWorld.es"),
				outputFileName,
				minify: false,
				sourcemap: true,
				sourcemapMode: "inline",
			})

			expect(outcome.ok).toBe(true)
			expect(existsSync(`${outputFileName}.map`)).toBe(false)
			expect(readFileSync(outputFileName, "utf-8")).toContain(
				"sourceMappingURL=data:application/json;base64,",
			)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
})

// `--embed` builds a Module for a JavaScript host to load, with the runtime
// bridge inside and a Descriptor beside it. `loadPrebuilt`'s own spec loads the
// pair; this only checks `esc` writes both.
describe("essence build --embed", () => {
	// A Module of its own, since importing a fixture program would run it and print.
	const embeddable = {
		"Doubling.es": [
			"implementation {",
			"",
			"\tfunction doubled(_ value: Integer) -> Integer {",
			"\t\t<- value::multiply(with 2)",
			"\t}",
			"}",
			"",
			"export {",
			"\tdoubled",
			"}",
			"",
		].join("\n"),
	}

	// The rule on this side. `descriptorPath` states it in the client, whose spec
	// holds the two together.
	it("names the Descriptor after the bundle", () => {
		expect(descriptorFileName("dist/app.js")).toBe(
			"dist/app.descriptor.json",
		)
		expect(descriptorFileName("/build/app.mjs")).toBe(
			"/build/app.descriptor.json",
		)
		// A dot in a directory is no extension, and a name that is only an extension has
		// nothing to replace.
		expect(descriptorFileName("/opt/v1.2/app")).toBe(
			"/opt/v1.2/app.descriptor.json",
		)
		expect(descriptorFileName("/build/.app")).toBe(
			"/build/.app.descriptor.json",
		)
	})

	it("writes the Descriptor beside a bundle carrying the bridge", async () => {
		await withModules(embeddable, async (directory) => {
			let outputFileName = path.join(directory, "out", "Doubling.mjs")
			let outcome = await compileFile({
				inputFileName: path.join(directory, "Doubling.es"),
				outputFileName,
				minify: false,
				sourcemap: false,
				embed: true,
			})

			expect(outcome.ok).toBe(true)
			expect(readdirSync(path.dirname(outputFileName)).sort()).toEqual([
				"Doubling.descriptor.json",
				"Doubling.mjs",
			])

			let descriptor = JSON.parse(
				readFileSync(descriptorFileName(outputFileName), "utf8"),
			) as { exports: Record<string, { kind: string; emitted: string }> }

			expect(descriptor.exports.doubled?.kind).toBe("function")

			// The bundle itself, imported: the bridge is its default export, recognised by
			// its Type key.
			let bundle = (await import(
				pathToFileURL(outputFileName).href
			)) as Record<string, { typeKey?: symbol }>

			expect(typeof bundle.default?.typeKey).toBe("symbol")
			expect(bundle.default?.typeKey?.description).toBe("$type")
			expect(
				bundle[descriptor.exports.doubled?.emitted ?? ""],
			).toBeTypeOf("function")
		})
	})

	// A graph, so the Descriptor must describe the entry rather than the last linked
	// Module. Both files export a name, so picking the wrong one would still compile.
	it("describes the entry rather than something it imports", async () => {
		await withModules(
			{
				"Dep.es": [
					"implementation {",
					"",
					"\tfunction halved(_ value: Integer) -> Integer {",
					"\t\t<- value::divide(by 2)::round(toward #TowardZero)",
					"\t}",
					"}",
					"",
					"export {",
					"\thalved",
					"}",
					"",
				].join("\n"),
				"Main.es": [
					"import {",
					'\tfrom "./Dep.es" { halved }',
					"}",
					"",
					"implementation {",
					"",
					"\tfunction quartered(_ value: Integer) -> Integer {",
					"\t\t<- halved(halved(value))",
					"\t}",
					"}",
					"",
					"export {",
					"\tquartered",
					"}",
					"",
				].join("\n"),
			},
			async (directory) => {
				let outputFileName = path.join(directory, "out", "Main.mjs")
				let outcome = await compileFile({
					inputFileName: path.join(directory, "Main.es"),
					outputFileName,
					minify: false,
					sourcemap: false,
					embed: true,
				})

				expect(outcome.ok).toBe(true)

				let descriptor = JSON.parse(
					readFileSync(descriptorFileName(outputFileName), "utf8"),
				) as { exports: Record<string, unknown> }

				expect(Object.keys(descriptor.exports)).toEqual(["quartered"])
			},
		)
	})

	// Off by default: nothing extra is written or bundled.
	it("leaves a build that did not ask for it alone", async () => {
		await withModules(embeddable, async (directory) => {
			let outputFileName = path.join(directory, "out", "Doubling.mjs")
			let outcome = await compileFile({
				inputFileName: path.join(directory, "Doubling.es"),
				outputFileName,
				minify: false,
				sourcemap: false,
			})

			expect(outcome.ok).toBe(true)
			expect(readdirSync(path.dirname(outputFileName))).toEqual([
				"Doubling.mjs",
			])

			let bundle = (await import(
				pathToFileURL(outputFileName).href
			)) as Record<string, unknown>

			expect(bundle.default).toBeUndefined()
		})
	})
})

describe("essence run", () => {
	// `--out` may name a directory, so what runs is the bundle the Compiler wrote
	// into it.
	it("executes the bundle it wrote into an --out directory", async () => {
		await withModules(
			{
				"Quiet.es":
					'import {\n\tfrom host { terminal }\n}\n\nimplementation {\n\tterminal::write("")\n}\n',
			},
			async (directory) => {
				let outDirectory = path.join(directory, "out")

				mkdirSync(outDirectory)

				let context = createContext(
					testOptions({
						quiet: true,
						out: outDirectory + path.sep,
					}),
					"essence",
					captureTerminal().terminal,
				)

				let code = await runRun(
					context,
					runCommand,
					[path.join(directory, "Quiet.es")],
					[],
				)

				expect(code).toBe(EXIT_SUCCESS)
				expect(existsSync(path.join(outDirectory, "Quiet.js"))).toBe(
					true,
				)
			},
		)
	})

	// `--json` changes only how the compile is reported: the exit code is still the
	// program's. The program overflows the stack at run time, so a non-zero exit
	// means it ran. It runs as a child with captured streams, so the stack trace is
	// asserted rather than printed into this suite's output.
	it("still executes the program and answers its exit code under --json", async () => {
		await withModules(
			{
				"Overflow.es": [
					"import {",
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					"\tfunction deepen(_ n: Integer) -> Integer {",
					"\t\tif n::isGreaterThan(0) {",
					"\t\t\t<- deepen(n::add(1))::add(0)",
					"\t\t} else {",
					"\t\t\t<- 0",
					"\t\t}",
					"\t}",
					"",
					"\tterminal::write(deepen(1)::toString())",
					"}",
					"",
				].join("\n"),
			},
			async (directory) => {
				let binary = fileURLToPath(
					import.meta.resolve("../../bin/essence"),
				)
				let result = await spawnAndWait(
					[
						process.execPath,
						binary,
						"run",
						path.join(directory, "Overflow.es"),
						"--json",
						"--no-optimise",
					],
					{ env: { ...process.env } },
				)

				let report = JSON.parse(result.stdout) as JSONReport

				expect(report.command).toBe("run")
				expect(report.ok).toBe(true)
				expect(result.stderr).toContain(
					"Maximum call stack size exceeded",
				)
				expect(result.code).not.toBe(EXIT_SUCCESS)
			},
		)
	})

	// A Module whose top level waits, and an entry reading what it waited for.
	// Emitted Modules are ESM, so the importer awaits the top-level `await`.
	it("waits for a Module whose top level completes before the entry runs", async () => {
		await withModules(
			{
				"Store.es": [
					"import {",
					'\tfrom "essence:async" { Async }',
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					"\tconstant loaded = complete Async.deferred(() {",
					'\t\tterminal::print("the Module waited")',
					"",
					"\t\t<- 7",
					"\t})",
					"",
					"\tfunction held() -> Integer {",
					"\t\t<- loaded",
					"\t}",
					"}",
					"",
					"export {",
					"\theld",
					"}",
					"",
				].join("\n"),
				"Main.es": [
					"import {",
					'\tfrom "./Store.es" { held }',
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					'\tterminal::print("the Program starts")',
					"\tterminal::print(held()::toString())",
					"}",
					"",
				].join("\n"),
			},
			async (directory) => {
				let binary = fileURLToPath(
					import.meta.resolve("../../bin/essence"),
				)
				let result = await spawnAndWait(
					[
						process.execPath,
						binary,
						"run",
						path.join(directory, "Main.es"),
						"--quiet",
					],
					{ env: { ...process.env } },
				)

				expect(result.code).toBe(EXIT_SUCCESS)
				expect(result.stdout).toBe(
					"the Module waited\nthe Program starts\n7\n",
				)
			},
		)
	})

	// `build --execute` runs a program too, so it keeps the same rule. The plain
	// `build` runs nothing, and its report is the result.
	it("keeps stdout to the program's own output", async () => {
		await withModules(
			{
				"Answer.es": [
					"import {",
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					'\tterminal::print("42")',
					"}",
					"",
				].join("\n"),
			},
			async (directory) => {
				let binary = fileURLToPath(
					import.meta.resolve("../../bin/essence"),
				)
				let source = path.join(directory, "Answer.es")
				let essence = (...commandLine: Array<string>) =>
					spawnAndWait([process.execPath, binary, ...commandLine], {
						env: { ...process.env },
					})

				for (let commandLine of [
					["run", source],
					["build", source, "--execute"],
				]) {
					let { stdout, stderr, code } = await essence(...commandLine)

					expect(stdout).toBe("42\n")
					expect(stderr).toContain("Answer.es")
					expect(stderr).not.toContain("program output")
					expect(stderr).toMatch(/✔ exited 0 after [\d.]+ ms\n$/)
					expect(code).toBe(EXIT_SUCCESS)
				}

				let built = await essence("build", source)

				expect(built.stdout).toContain("Answer.js")
				expect(built.stderr).toBe("")
			},
		)
	})

	// The program prints nothing, since it would print into this suite's output.
	it("frames the program's output only where a terminal shows it", async () => {
		await withModules({ "silent.mjs": "" }, async (directory) => {
			let reported = async (
				programFrame: boolean,
				options: Partial<OptionValues> = {},
			): Promise<string> => {
				let { terminal, errors } = captureTerminal()
				let context = createContext(
					testOptions({ color: "never", ...options }),
					"essence",
					terminal,
				)

				await execute(
					{
						...context,
						capabilities: { ...context.capabilities, programFrame },
						theme: createTheme(false, false),
					},
					path.join(directory, "silent.mjs"),
					[],
				)

				return errors.join("\n")
			}
			let closing = "  \\+ exited 0 after [\\d.]+ ms"

			expect(await reported(true)).toMatch(
				new RegExp(
					`^\n  --- program output -{59}\n  -{78}\n\n${closing}$`,
				),
			)
			expect(await reported(false)).toMatch(new RegExp(`^${closing}$`))
			expect(await reported(true, { quiet: true })).toBe("")
		})
	})

	describe("how the program ended", () => {
		let { palette, theme } = createContext(
			testOptions({ color: "never" }),
			"essence",
		)

		it("is its exit code, or the signal that stopped it", () => {
			let ended = (ending: Parameters<typeof renderEnding>[1]) =>
				renderEnding({ palette, theme }, ending, 4200)

			expect(ended({ code: 0 })).toBe("  ✔ exited 0 after 4.20 s")
			expect(ended({ code: 1 })).toBe("  ✖ exited 1 after 4.20 s")
			expect(ended({ signal: "SIGINT" })).toBe(
				"  ✖ stopped by SIGINT after 4.20 s",
			)
		})

		it("is red where it failed, and has no badge", () => {
			let colored = createTheme(true, true)
			let drawn = createPalette(colored)

			expect(
				renderEnding(
					{ palette: drawn, theme: colored },
					{ code: 1 },
					4200,
				),
			).toBe(
				`  ${drawn.failed("✖")} ${drawn.failed("exited 1")} ` +
					`${drawn.context("after")} ${drawn.measure("4.20 s")}`,
			)
		})

		it("is the code of the run, as a shell counts a signal", async () => {
			await withModules(
				{
					"code.mjs": "process.exit(3)",
					"signal.mjs":
						'process.kill(process.pid, "SIGKILL")\nsetInterval(() => {}, 1000)',
				},
				async (directory) => {
					let end = async (name: string) => {
						let { terminal, errors } = captureTerminal()
						let { code } = await execute(
							createContext(testOptions(), "essence", terminal),
							path.join(directory, name),
							[],
						)

						return [code, stripAnsi(errors.at(-1) ?? "")]
					}

					expect(await end("code.mjs")).toEqual([
						3,
						expect.stringContaining("exited 3 after"),
					])
					expect(await end("signal.mjs")).toEqual([
						137,
						expect.stringContaining("stopped by SIGKILL after"),
					])
				},
			)
		})

		const waiting = [
			"import {",
			"\tfrom host { terminal }",
			"}",
			"",
			"implementation {",
			'\tterminal::print("ready")',
			"\tconstant line = terminal::readLine()",
			'\tterminal::print("never")',
			"}",
			"",
		].join("\n")

		// The signal goes to `essence` alone, so the program ends only because it is
		// passed on.
		it.skipIf(process.platform === "win32")(
			"is said when a signal stops the run, which then ends by it too",
			async () => {
				await withModules(
					{
						"Waiting.es": waiting,
					},
					async (directory) => {
						let binary = fileURLToPath(
							import.meta.resolve("../../bin/essence"),
						)

						for (let signal of ["SIGINT", "SIGTERM"] as const) {
							let run = spawn(
								process.execPath,
								[
									binary,
									"run",
									path.join(directory, "Waiting.es"),
								],
								{ env: { ...process.env } },
							)
							let out = ""
							let err = ""

							run.stderr.on("data", (chunk) => (err += chunk))
							run.stdout.on("data", (chunk) => {
								out += chunk

								if (out === "ready\n") {
									run.kill(signal)
								}
							})

							let [code, endedBy] = await once(run, "close")

							expect([code, endedBy]).toEqual([null, signal])
							expect(out).toBe("ready\n")
							expect(stripAnsi(err)).toMatch(
								new RegExp(
									`✖ stopped by ${signal} after [\\d.]+ m?s\\n$`,
								),
							)
						}
					},
				)
			},
		)

		// The program is a process of its own by the time `spawn` returns. A signal that
		// comes first must reach it as well, or it runs on alone.
		it.skipIf(process.platform === "win32")(
			"is said for a signal that comes as the program starts",
			async () => {
				await withModules(
					{
						"Waiting.es": waiting,
						"signal.cjs": [
							'let childProcess = process.getBuiltinModule("node:child_process")',
							"let { spawn } = childProcess",
							"childProcess.spawn = (...parts) => {",
							"\tlet program = spawn(...parts)",
							// The compile starts esbuild the same way.
							"\tif (parts[0] === process.execPath) {",
							"\t\tprocess.stderr.write(`program ${program.pid}\\n`)",
							'\t\tprocess.kill(process.pid, "SIGTERM")',
							"\t}",
							"\treturn program",
							"}",
							"",
						].join("\n"),
					},
					async (directory) => {
						let run = spawn(
							process.execPath,
							[
								"--preload",
								path.join(directory, "signal.cjs"),
								fileURLToPath(
									import.meta.resolve("../../bin/essence"),
								),
								"run",
								path.join(directory, "Waiting.es"),
							],
							{ env: { ...process.env } },
						)
						let out = ""
						let err = ""

						run.stderr.on("data", (chunk) => (err += chunk))
						run.stdout.on("data", (chunk) => (out += chunk))

						let [code, endedBy] = await once(run, "close")
						let program = Number(/program (\d+)/.exec(err)?.[1])

						expect([code, endedBy]).toEqual([null, "SIGTERM"])
						expect(out).not.toContain("never")
						expect(stripAnsi(err)).toMatch(
							/✖ stopped by SIGTERM after [\d.]+ m?s\n$/,
						)
						expect(() => process.kill(program, 0)).toThrow("ESRCH")
					},
				)
			},
		)
	})

	it("names the cached bundle's source, and an --out file's path", async () => {
		await withModules(
			{ "Silent.es": "implementation {\n\tconstant x = 38\n}\n" },
			async (directory) => {
				let source = path.join(directory, "Silent.es")
				let output = path.join(directory, "Kept.js")
				let firstLine = async ({
					out,
					quiet = true,
				}: {
					out?: string
					quiet?: boolean
				} = {}): Promise<string> => {
					let { terminal, errors } = captureTerminal()
					let code = await runRun(
						createContext(
							testOptions({ quiet, out }),
							"essence",
							terminal,
						),
						runCommand,
						[source],
						[],
					)

					expect(code).toBe(EXIT_SUCCESS)

					return errors[0]
				}

				expect(await firstLine()).toEndWith(`compiled ${source}`)
				expect(await firstLine({ quiet: false })).toMatch(
					/Silent\.es · bundle reused · [\d.]+ ms$/,
				)
				expect(await firstLine({ out: output })).toEndWith(output)
			},
		)
	})

	it("keeps stdout empty when the program does not compile", async () => {
		await withModules(
			{ "Broken.es": "implementation {\n\tconstant x = missing\n}\n" },
			async (directory) => {
				let { terminal, lines, errors } = captureTerminal()
				let code = await runRun(
					createContext(testOptions(), "essence", terminal),
					runCommand,
					[path.join(directory, "Broken.es")],
					[],
				)

				expect(code).toBe(EXIT_FAILURE)
				expect(lines).toEqual([])
				expect(errors.join("\n")).toContain("Broken.es 1 error")
			},
		)
	})

	// Only a real child shows where a program's output lands. Under `--json` it goes
	// to stderr, so `… --json | jq` still works.
	it("keeps stdout a single JSON document while the program prints under --json", async () => {
		await withModules(
			{
				"Noisy.es": [
					"import {",
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					'\tterminal::print("hello from the program")',
					"}",
					"",
				].join("\n"),
			},
			async (directory) => {
				let binary = fileURLToPath(
					import.meta.resolve("../../bin/essence"),
				)
				// The environment is passed explicitly, since Bun does not pass a child the
				// `process.env` assignments that name this suite's bundle cache.
				let result = await spawnAndWait(
					[
						process.execPath,
						binary,
						"run",
						path.join(directory, "Noisy.es"),
						"--json",
					],
					{ env: { ...process.env } },
				)

				let report = JSON.parse(result.stdout) as JSONReport

				expect(report.command).toBe("run")
				expect(report.ok).toBe(true)
				expect(result.stderr).toContain("hello from the program")
				expect(result.code).toBe(EXIT_SUCCESS)
			},
		)
	})
})

// The project file's reading is the Compiler's spec. This covers where a setting
// meets its flag.
describe("the project's settings against the flags", () => {
	function withSettings(
		overrides: (configuration: ProjectConfiguration) => void = () => {},
	): ProjectConfiguration {
		let configuration = defaultConfiguration()

		configuration.filePath = path.join("/project", "essence.json")
		configuration.root = "/project"
		overrides(configuration)

		return configuration
	}

	function resolve(
		argv: Array<string>,
		configuration: ProjectConfiguration = withSettings(),
	): OptionValues {
		let invocation = parseArguments(argv, "essence")

		return resolveProjectOptions(
			invocation.options,
			configuration,
			invocation.command,
		)
	}

	// Which commands read the file: not `check`, the Formatter or the servers.
	it("reads the project file for the commands it speaks to", () => {
		expect(
			commands
				.filter((command) => readsProjectConfiguration(command))
				.map((command) => command.name),
		).toEqual(["build", "run", "check", "watch", "test", "init"])
	})

	it("takes the value a flag named, and the project's where none did", () => {
		let configuration = withSettings((settings) => {
			settings.test.cases = 250
			settings.test.coverage.report = "lcov"
			settings.test.coverage.out = "/project/reports"
		})

		expect(resolve(["test"], configuration).cases).toBe(250)
		expect(resolve(["test", "--cases", "10"], configuration).cases).toBe(10)
		expect(resolve(["test"], configuration).coverageReport).toBe("lcov")
		expect(
			resolve(["test", "--coverage-report", "json"], configuration)
				.coverageReport,
		).toBe("json")
		expect(resolve(["test"], configuration).coverageOut).toBe(
			"/project/reports",
		)
		expect(
			resolve(["test", "--coverage-out", "here"], configuration)
				.coverageOut,
		).toBe("here")
	})

	// Collecting coverage is a choice about one run. A configured format or
	// directory does not turn it on.
	it("does not turn coverage on because a format was configured", () => {
		let configuration = withSettings((settings) => {
			settings.test.coverage.report = "lcov"
		})

		expect(resolve(["test"], configuration).coverage).toBe(false)
		expect(resolve(["test", "--coverage"], configuration).coverage).toBe(
			true,
		)
		expect(
			resolve(["test", "--coverage-report", "json"], configuration)
				.coverage,
		).toBe(true)
	})

	it("turns a switch on where either says so, and --no-… off whatever", () => {
		let configuration = withSettings((settings) => {
			settings.build.sourcemap = true
			settings.build.minify = true
			settings.build.embed = true
		})

		expect(resolve(["build", "a.es"], configuration)).toMatchObject({
			sourcemap: true,
			minify: true,
			embed: true,
		})
		expect(
			resolve(
				[
					"build",
					"a.es",
					"--no-sourcemap",
					"--no-minify",
					"--no-embed",
				],
				configuration,
			),
		).toMatchObject({ sourcemap: false, minify: false, embed: false })
		expect(
			resolve(["build", "a.es", "--sourcemap", "--minify", "--embed"]),
		).toMatchObject({ sourcemap: true, minify: true, embed: true })
		expect(resolve(["build", "a.es"])).toMatchObject({
			sourcemap: false,
			minify: false,
			embed: false,
		})
	})

	it("refuses `--exact` without a name to be exact about", () => {
		expect(() => parseArguments(["test", "--exact"])).toThrow(
			"--exact needs --filter",
		)
		expect(
			parseArguments(["test", "--exact", "-f", "adds"]).options,
		).toMatchObject({ exact: true, filter: "adds" })
	})

	it("refuses `--notify` for a run that does not stay up", () => {
		let refusal = (argv: Array<string>): UsageError | null => {
			try {
				parseArguments(argv)

				return null
			} catch (error) {
				expect(error).toBeInstanceOf(UsageError)

				return error as UsageError
			}
		}
		let refused = refusal(["test", "--notify"])

		expect(refused?.message).toStartWith("--notify needs --watch")
		expect(refused?.suggestion).toBe("Try --watch --notify.")
		expect(refused?.command?.name).toBe("test")
		expect(refusal(["test", "--notify", "--watch"])).toBeNull()
		expect(refusal(["watch", "a.es", "--notify"])).toBeNull()
		// `build` does not know it, with `--watch` or without.
		expect(refusal(["build", "a.es", "--notify"])?.message).toContain(
			'Unknown option "--notify"',
		)
	})

	it("refuses both twins of a switch", () => {
		for (let flag of ["sourcemap", "minify", "embed"]) {
			try {
				resolve(["build", "a.es", `--${flag}`, `--no-${flag}`])
				expect.unreachable()
			} catch (error) {
				expect(error).toBeInstanceOf(UsageError)
				expect((error as UsageError).message).toBe(
					`--${flag} and --no-${flag} contradict each other — say one.`,
				)
				expect((error as UsageError).command?.name).toBe("build")
			}
		}
	})

	// `--no-embed` is offered where `--embed` is, which excludes `run`.
	it("offers each way out beside the flag it undoes", () => {
		let named = (name: string) =>
			(findCommand(name) as CommandSpec).options.map(
				(option) => option.name,
			)

		expect(named("build")).toEqual(
			expect.arrayContaining(["no-sourcemap", "no-minify", "no-embed"]),
		)
		expect(named("watch")).toEqual(
			expect.arrayContaining(["no-sourcemap", "no-minify", "no-embed"]),
		)
		expect(named("run")).toEqual(
			expect.arrayContaining(["no-sourcemap", "no-minify"]),
		)
		expect(named("run")).not.toContain("no-embed")
	})

	it("leaves the Optimiser off where either says so", () => {
		let configuration = withSettings((settings) => {
			settings.build.optimise = false
		})

		expect(resolve(["build", "a.es"], configuration).noOptimise).toBe(true)
		expect(resolve(["build", "a.es"]).noOptimise).toBe(false)
		expect(resolve(["build", "a.es", "--no-optimise"]).noOptimise).toBe(
			true,
		)
	})

	it("unions the passes the project leaves out with the flag's", () => {
		let configuration = withSettings((settings) => {
			settings.build.withoutOptimisations = [
				"pool-constants",
				"fold-constants",
			]
		})

		expect(
			resolve(
				[
					"build",
					"a.es",
					"--without-optimisation",
					"fold-constants",
					"--without-optimisation",
					"inline-loops",
				],
				configuration,
			).withoutOptimisation,
		).toEqual(["fold-constants", "inline-loops", "pool-constants"])
	})

	// A configured `out` is always a directory, so it arrives with a trailing
	// separator, and a single bundle is never written as `dist`.
	it("writes bundles where the project says, as a directory", () => {
		let configuration = withSettings((settings) => {
			settings.build.out = path.resolve("/project/dist")
		})

		expect(resolve(["build", "a.es"], configuration).out).toBe(
			`${path.resolve("/project/dist")}${path.sep}`,
		)
		expect(
			resolve(["build", "a.es", "-o", "out.js"], configuration).out,
		).toBe("out.js")
		expect(resolve(["build", "a.es"]).out).toBeUndefined()
	})
})

// End to end: a bare `essence build` finds the project file by walking up from
// the working directory and obeys it.
describe("a project's build settings, end to end", () => {
	// Spawned in the directory the build starts in, not via `process.chdir`.
	// The bundler's child process keeps the working directory it started in,
	// so later builds would resolve against a removed directory.
	async function essence(
		directory: string,
		essenceArguments: Array<string>,
	): Promise<{ code: number; out: string; err: string }> {
		let binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
		let result = await spawnAndWait(
			[process.execPath, binary, ...essenceArguments, "--color", "never"],
			{ cwd: directory, env: { ...process.env } },
		)

		return {
			code: result.code ?? 1,
			out: result.stdout,
			err: result.stderr,
		}
	}

	function build(
		directory: string,
		essenceArguments: Array<string>,
	): Promise<{ code: number; err: string }> {
		return essence(directory, ["build", ...essenceArguments])
	}

	// A Program whose one Diagnostic is the warning `unused-name`.
	let unusedName = [
		"implementation {",
		"\tfunction run() -> Integer {",
		"\t\tconstant unused = 1",
		"\t\t<- 2",
		"\t}",
		"",
		"\tTerminal.inspect(run())",
		"}",
		"",
	].join("\n")

	it("writes where the project says, with the map it asked for", async () => {
		await withModules(
			{
				"essence.json": `{ "build": { "out": "dist", "sourcemap": true } }`,
				"Quiet.es":
					'import {\n\tfrom host { terminal }\n}\n\nimplementation {\n\tterminal::write("")\n}\n',
			},
			async (directory) => {
				let { code, err } = await build(directory, ["Quiet.es"])
				let written = path.join(directory, "dist", "Quiet.js")

				expect([code, err]).toEqual([EXIT_SUCCESS, err])
				expect(existsSync(written)).toBe(true)
				expect(existsSync(`${written}.map`)).toBe(true)
			},
		)
	})

	// Each setting can be overridden by its negative flag.
	it("lets one run out of what the project configured", async () => {
		await withModules(
			{
				"essence.json": `{ "build": { "sourcemap": true } }`,
				"Quiet.es":
					'import {\n\tfrom host { terminal }\n}\n\nimplementation {\n\tterminal::write("")\n}\n',
			},
			async (directory) => {
				let { code, err } = await build(directory, [
					"Quiet.es",
					"--no-sourcemap",
				])

				expect([code, err]).toEqual([EXIT_SUCCESS, err])
				expect(existsSync(path.join(directory, "Quiet.js.map"))).toBe(
					false,
				)
				expect(
					readFileSync(
						path.join(directory, "Quiet.js"),
						"utf8",
					).includes("sourceMappingURL"),
				).toBe(false)
			},
		)
	})

	it("weighs a warning at the level the project gave it", async () => {
		await withModules(
			{
				"essence.json": `{ "diagnostics": { "severity": { "unused-name": "error" } } }`,
				"Unused.es": unusedName,
			},
			async (directory) => {
				let checked = await essence(directory, ["check", "Unused.es"])

				expect(checked.code).not.toBe(EXIT_SUCCESS)
				expect(checked.out + checked.err).toContain(
					"essence.json raises 'unused-name' to an Error.",
				)

				let built = await build(directory, ["Unused.es"])

				expect(built.code).not.toBe(EXIT_SUCCESS)
				expect(existsSync(path.join(directory, "Unused.js"))).toBe(
					false,
				)
			},
		)
	})

	it("turns a warning off, which --deny-warnings leaves off", async () => {
		await withModules(
			{
				"essence.json": `{ "diagnostics": { "severity": { "unused-name": "off" } } }`,
				"Unused.es": unusedName,
			},
			async (directory) => {
				let checked = await essence(directory, [
					"check",
					"Unused.es",
					"--deny-warnings",
				])

				expect([checked.code, checked.err]).toEqual([
					EXIT_SUCCESS,
					checked.err,
				])
				expect(checked.out + checked.err).not.toContain("unused-name")
			},
		)
	})

	it("refuses any warning under --deny-warnings", async () => {
		await withModules({ "Unused.es": unusedName }, async (directory) => {
			let plain = await essence(directory, ["check", "Unused.es"])

			expect([plain.code, plain.err]).toEqual([EXIT_SUCCESS, plain.err])

			let denied = await essence(directory, [
				"check",
				"Unused.es",
				"--deny-warnings",
			])

			expect(denied.code).not.toBe(EXIT_SUCCESS)
			expect(denied.out + denied.err).toContain(
				"Warnings are denied, so this one counts as an Error.",
			)
		})
	})

	it("refuses a run that wrote both twins of a flag", async () => {
		let { code, err } = await capture(() =>
			run(
				[
					"build",
					"Quiet.es",
					"--minify",
					"--no-minify",
					"--color",
					"never",
				],
				"essence",
			),
		)

		expect(code).toBe(EXIT_USAGE)
		expect(err).toContain(
			"--minify and --no-minify contradict each other — say one.",
		)
	})
})

describe("essence init", () => {
	// The Help names the file that is read.
	it("spells the project file the way the reader does", () => {
		expect(PROJECT_FILE).toBe(PROJECT_FILE_NAME)
	})

	// The written file lands in the working directory and reads cleanly.
	it("writes a project file the reader reads back", async () => {
		await withModules({ "keep.txt": "" }, async (directory) =>
			within(directory, async () => {
				let { code, out } = await capture(() =>
					run(["init", "--color", "never"], "essence"),
				)
				// Compared through `process.cwd()`: on macOS `/var` links to `/private/var`, and
				// the reader answers with the path it was given.
				let root = process.cwd()
				let written = path.join(root, "essence.json")

				expect(code).toBe(EXIT_SUCCESS)
				expect(out).toContain("  PROJECT CREATED  essence.json\n")
				expect(existsSync(written)).toBe(true)

				let configuration = readProjectConfiguration(root)

				expect(configuration.problems).toEqual([])
				expect(configuration.root).toBe(root)
				expect(configuration.exclude).toEqual([])
				expect(configuration.test.skipTags).toEqual([])
				expect(configuration.test.contracts).toBe(false)
				expect(readFileSync(written, "utf8")).toContain(
					"// Directories whose sources are not this project's.",
				)
			}),
		)
	})

	// An existing file holds a project's own decisions, so it is never overwritten.
	it("refuses a directory that already holds one, and writes nothing", async () => {
		await withModules(
			{ "essence.json": `{ "test": { "skipTags": ["slow"] } }` },
			async (directory) =>
				within(directory, async () => {
					let { code, err } = await capture(() =>
						run(["init", "--color", "never"], "essence"),
					)

					expect(code).toBe(EXIT_USAGE)
					expect(err).toContain("essence.json already exists.")
					expect(
						readFileSync(
							path.join(process.cwd(), "essence.json"),
							"utf8",
						),
					).toBe(`{ "test": { "skipTags": ["slow"] } }`)
				}),
		)
	})

	// A project inside a project is allowed, as for a monorepo package, but may be a
	// mistake, so it is written and reported.
	it("writes under a project that already governs, and says so", async () => {
		await withModules(
			{
				"essence.json": `{ "test": { "skipTags": ["slow"] } }`,
				"inner/keep.txt": "",
			},
			async (directory) =>
				within(path.join(directory, "inner"), async () => {
					let { code, out } = await capture(() =>
						run(["init", "--color", "never"], "essence"),
					)

					expect(code).toBe(EXIT_SUCCESS)
					expect(
						existsSync(path.join(process.cwd(), "essence.json")),
					).toBe(true)
					expect(out.replace(/\s+/g, " ")).toContain(
						`The settings of ${shownPath(
							path.join(process.cwd(), "../essence.json"),
						)} no longer apply here.`,
					)
					expect(
						readProjectConfiguration(process.cwd()).test.skipTags,
					).toEqual([])
				}),
		)
	})

	// A file that can not be read governs nothing, so the search for one does not
	// find it. A dead link would have the file written where it leads.
	it("never writes over what is there under the file's name", async () => {
		await withModules(
			{ "unreadable/essence.json": "{}", "link/keep.txt": "" },
			async (directory) => {
				let unreadable = path.join(directory, "unreadable")
				let link = path.join(directory, "link")

				chmodSync(path.join(unreadable, "essence.json"), 0o200)
				symlinkSync("elsewhere.json", path.join(link, "essence.json"))

				for (let each of [unreadable, link]) {
					let { code, err } = await within(each, () =>
						capture(() =>
							run(["init", "--color", "never"], "essence"),
						),
					)

					expect(code).toBe(EXIT_USAGE)
					expect(err).toContain("essence.json already exists.")
				}

				chmodSync(path.join(unreadable, "essence.json"), 0o600)
				expect(
					readFileSync(path.join(unreadable, "essence.json"), "utf8"),
				).toBe("{}")
				expect(existsSync(path.join(link, "elsewhere.json"))).toBe(
					false,
				)
			},
		)
	})

	// A name would otherwise be dropped, and the file written one level too high.
	it("refuses a name, and writes nothing", async () => {
		await withModules({ "keep.txt": "" }, async (directory) =>
			within(directory, async () => {
				let { code, err } = await capture(() =>
					run(["init", "my-app", "--color", "never"], "essence"),
				)

				expect(code).toBe(EXIT_USAGE)
				expect(err).toContain("essence init takes no names.")
				expect(existsSync("essence.json")).toBe(false)
			}),
		)
	})

	// The specs may run as root, which may write anywhere. So the write fails for
	// another reason: the directory is gone.
	it("says on stderr that the file could not be written", async () => {
		await withModules({ "gone/keep.txt": "" }, async (directory) =>
			within(path.join(directory, "gone"), async () => {
				rmSync(process.cwd(), { recursive: true })

				let { code, out, err } = await capture(() =>
					run(["init", "--color", "never"], "essence"),
				)

				expect(code).toBe(EXIT_FAILURE)
				expect(out).toBe("")
				expect(err).toContain("PROJECT NOT CREATED")
				expect(err).not.toContain("Internal Compiler Error")
			}),
		)
	})

	it("prints one line under --quiet", async () => {
		await withModules({ "keep.txt": "" }, async (directory) =>
			within(directory, async () => {
				let { out } = await capture(() =>
					run(["init", "--quiet", "--color", "never"], "essence"),
				)

				expect(out.trimEnd().split("\n")).toHaveLength(1)
				expect(out).toContain("essence.json")
			}),
		)
	})

	it("prints a document alone under --json", async () => {
		await withModules(
			{ "essence.json": "{}", "inner/keep.txt": "" },
			async (directory) =>
				within(path.join(directory, "inner"), async () => {
					let { code, out, err } = await capture(() =>
						run(["init", "--json"], "essence"),
					)

					expect(code).toBe(EXIT_SUCCESS)
					expect(err).toBe("")
					expect(JSON.parse(out)).toMatchObject({
						command: "init",
						ok: true,
						file: "essence.json",
						outerFile: path.join(process.cwd(), "../essence.json"),
					})
				}),
		)
	})
})

describe("the file `essence init` shows", () => {
	let context = (color: boolean, width: number) => ({
		palette: createPalette(createTheme(color, true)),
		width,
		version: "0.0.0",
		programName: "essence",
		projectFile: null,
	})
	let created = (color: boolean, width: number) =>
		renderCreated(
			{ target: path.resolve("essence.json"), outer: null },
			context(color, width),
		)

	it("is the file as written, with its tabs drawn narrow", () => {
		let shown = created(false, 80)
			.split("\n")
			.filter((line) => line.startsWith("    "))
			.map((line) => line.trimStart())

		expect(shown).toEqual(
			projectFileTemplate()
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line !== ""),
		)
	})

	it("fits a narrow window", () => {
		for (let line of created(true, 60).split("\n")) {
			expect(visibleLength(line)).toBeLessThanOrEqual(60)
		}
	})

	it("draws values and comments apart from keys", () => {
		let palette = createPalette(createTheme(true, true))

		expect(
			highlightJSON(
				`"url": "https://x", // why\n"a": [1, true]`,
				palette,
			),
		).toBe(
			`"url": ${palette.value(`"https://x"`)}, ${palette.context("// why")}\n` +
				`"a": [${palette.value("1")}, ${palette.value("true")}]`,
		)
	})

	it("styles every line of a comment on its own", () => {
		let palette = createPalette(createTheme(true, true))

		expect(highlightJSON("/* a\nb */", palette)).toBe(
			`${palette.context("/* a")}\n${palette.context("b */")}`,
		)
	})
})

// What `init` says of the tests, after the file.
describe("what `essence init` counts", () => {
	let theme = createTheme(false, true)
	let root = path.resolve("project")
	let shown = (
		files: Array<string>,
		tests: TestSurvey["tests"],
		{ isWhole = true, width = 80 } = {},
	) =>
		renderSurvey(
			{
				root,
				sources: files.map((file) => path.join(root, file)),
				isWhole,
				tests,
			},
			{ theme, palette: createPalette(theme) },
			width,
		)
	let some = (count: number, directory: string) =>
		Array.from({ length: count }, (_, index) => `${directory}F${index}.es`)
	let none = { files: 0, count: 0, unparsed: [] }

	it("counts sources, files with tests, and tests", () => {
		expect(shown(some(5, ""), { files: 4, count: 49, unparsed: [] })).toBe(
			"  5 sources · 4 with tests · 49 tests",
		)
		expect(shown(some(1, ""), { files: 1, count: 1, unparsed: [] })).toBe(
			"  1 source · 1 with tests · 1 test",
		)
	})

	it("says so where there is nothing yet", () => {
		expect(shown([], none)).toStartWith("  No Essence sources here yet.")
		expect(shown(some(2, ""), none)).toBe("  2 sources · no tests yet")
	})

	it("names a file whose tests it can not count", () => {
		let broken = path.resolve("Broken.tests.es")

		expect(
			shown(some(2, ""), { files: 1, count: 0, unparsed: [broken] }),
		).toBe(
			[
				"  2 sources · 1 with tests",
				"  ⚠ Broken.tests.es does not parse, so its tests are not counted.",
			].join("\n"),
		)
	})

	it("leads from a surprising number to `exclude`", () => {
		expect(
			shown([...some(14, "src/"), ...some(398, "third/vendor/")], {
				files: 4,
				count: 49,
				unparsed: [],
			}),
		).toBe(
			[
				"  412 sources · 4 with tests · 49 tests",
				`  398 of them are in third/vendor/. Add "third/vendor" to "exclude" if they are`,
				"  not this project's.",
			].join("\n"),
		)
		// No directory stands out where all of them are in one.
		expect(shown(some(200, "src/"), none)).toContain(
			`Add each directory that is not this project's to "exclude".`,
		)
	})

	it("never shows a part of a count as the whole", () => {
		expect(shown(some(900, "src/"), null, { isWhole: false })).toContain(
			"  more than 900 sources · too many to count their tests here\n",
		)
		expect(shown([], null, { isWhole: false })).toContain("first second")
	})

	it("fits a narrow window", () => {
		let text = shown([...some(1, ""), ...some(400, "vendor/")], null, {
			width: 60,
		})

		for (let line of text.split("\n")) {
			expect(visibleLength(line)).toBeLessThanOrEqual(60)
		}
	})

	// Called with a patience of its own, so no count depends on a busy machine.
	let initialise = async (
		files: Record<string, string>,
		flags: Array<string>,
		patience: number,
	) =>
		withFiles(files, (directory) =>
			within(directory, async () => {
				let { command, options } = parseArguments(
					["init", "--color", "never", ...flags],
					"essence",
				)

				return capture(() =>
					runInit(
						createContext(options, "essence"),
						command,
						[],
						patience,
					),
				)
			}),
		)
	let files = {
		"Rules.es": 'tests {\n\ttest "a" {\n\t\texpect true\n\t}\n}\n',
		"src/Plain.es": "implementation {}\n",
	}

	it("counts the project it has just created", async () => {
		expect((await initialise(files, [], Infinity)).out).toContain(
			"\n\n  2 sources · 1 with tests · 1 test\n\n  NEXT STEPS\n",
		)
		expect(
			JSON.parse((await initialise(files, ["--json"], Infinity)).out),
		).toMatchObject({
			ok: true,
			sources: 2,
			filesWithTests: 1,
			tests: 1,
			unparsed: [],
		})
	})

	it("writes the file also where it gives up counting", async () => {
		let { code, out } = await initialise(files, ["--json"], -1)

		expect(code).toBe(EXIT_SUCCESS)
		expect(JSON.parse(out)).toMatchObject({
			ok: true,
			file: "essence.json",
			sources: null,
			tests: null,
		})
	})
})

// Every step is typed into a shell as it is shown, so none of them can go stale.
describe("the next steps", () => {
	let context = (programName: string, width = 80, color = false) => ({
		palette: createPalette(createTheme(color, true)),
		width,
		version: "0.0.0",
		programName,
		projectFile: null,
	})
	let passing = 'tests {\n\ttest "a" {\n\t\texpect true\n\t}\n}\n'
	let plain = "implementation {}\n"
	let stepsIn = async (directory: string): Promise<Array<string>> => {
		// The survey names files by their real path, as the walk does.
		let root = realpathSync(directory)

		return projectSteps(
			await surveyTests(findCommand("test")!, { root }),
		).map(({ command }) => command.replace(PROGRAM, "essence"))
	}

	// Runs a line as a person types it, with `essence` found on the path. One that
	// waits for a save is only read.
	async function type(line: string, directory: string): Promise<number> {
		if (line.endsWith(" --watch")) {
			parseArguments(line.split(" ").slice(1))

			return EXIT_SUCCESS
		}

		let binaries = mkdtempSync(path.join(tmpdir(), "essence-bin-"))

		symlinkSync(
			path.resolve(import.meta.dirname, "../../bin/essence"),
			path.join(binaries, "essence"),
		)

		try {
			let { code } = await spawnAndWait(["sh", "-c", line], {
				cwd: directory,
				env: {
					...process.env,
					PATH: `${binaries}${path.delimiter}${process.env.PATH}`,
				},
			})

			return code ?? EXIT_FAILURE
		} finally {
			rmSync(binaries, { recursive: true, force: true })
		}
	}

	it.each<[string, Record<string, string>, Array<string>]>([
		[
			"an empty directory",
			{ "keep.txt": "" },
			["essence help run", "essence help test"],
		],
		[
			"a project with tests",
			{ "src/Rules.es": passing },
			["essence test", "essence test --watch", "essence help test"],
		],
		[
			"one file",
			{ "A.es": plain },
			["essence run A.es", "essence help test"],
		],
		[
			"a program without tests",
			{ "my src/Main.es": plain, "my src/deep/Part.es": plain },
			[
				'essence run "my src/Main.es"',
				'essence check "my src"/*.es',
				"essence help test",
			],
		],
		[
			"a copied library",
			{
				"A.es": plain,
				...Object.fromEntries(
					[1, 2, 3].map((each) => [`vendor/x/${each}.es`, plain]),
				),
			},
			["essence check *.es", "essence help test"],
		],
	])("work as they are typed in %s", async (_, files, expected) => {
		await withFiles(files, async (directory) => {
			let steps = await stepsIn(directory)

			expect(steps).toEqual(expected)

			for (let step of steps) {
				expect({ step, code: await type(step, directory) }).toEqual({
					step,
					code: EXIT_SUCCESS,
				})
			}
		})
	})

	it("open with the file that does not parse", async () => {
		await withFiles(
			{ "Broken.tests.es": 'tests {\n\ttest "open" {\n' },
			async (directory) => {
				let [first = ""] = await stepsIn(directory)

				expect(first).toBe("essence check Broken.tests.es")
				expect(await type(first, directory)).toBe(EXIT_FAILURE)
			},
		)
	})

	it("offer the overview only what works there", async () => {
		await withFiles({ "keep.txt": "" }, async (directory) => {
			for (let hasProject of [false, true]) {
				for (let { command } of overviewSteps(hasProject)) {
					let step = command.replace(PROGRAM, "essence")

					expect({ step, code: await type(step, directory) }).toEqual(
						{ step, code: EXIT_SUCCESS },
					)
				}
			}
		})
	})

	it("close `essence help`, for a project or for none", async () => {
		await withFiles(
			{ "with/essence.json": "{}", "without/keep.txt": "" },
			async (directory) => {
				let help = (each: string) =>
					within(path.join(directory, each), () =>
						capture(() => run(["help"], "essence")),
					)

				expect((await help("without")).out).toContain("essence init ")
				expect((await help("with")).out).toContain(
					"essence test --watch ",
				)
			},
		)
	})

	it("name the program as it was started, in the colour of what can be typed", () => {
		let { palette } = context("esc", 80, true)
		let lines = renderNextSteps(
			overviewSteps(true),
			context("esc", 80, true),
		)

		expect(lines.join("\n")).toContain(palette.typeable("esc test"))
		expect(lines.join("\n")).not.toContain("essence")
	})

	it("fit a narrow window, also with a long path", () => {
		let root = path.resolve("project")
		let deep = path.join(root, "packages/storefront/src/Main.es")
		let steps = projectSteps({
			root,
			sources: [deep, `${deep.slice(0, -3)}2.es`],
			isWhole: true,
			tests: { files: 0, count: 0, unparsed: [] },
		})

		for (let width of [60, 80]) {
			for (let line of renderNextSteps(
				steps,
				context("essence", width),
			)) {
				expect(visibleLength(line)).toBeLessThanOrEqual(width)
			}
		}
	})
})

// The reports about a path on the command line, each with its Help: a near
// miss for a missing file, a directory's files, and permissions.
describe("a path that can not be read", () => {
	it("should answer a near miss against the files beside it", () =>
		withFiles(
			{ "src/Main.es": "implementation {}\n" },
			async (directory) => {
				let { code, out, err } = await capture(() =>
					run(
						[
							"check",
							"--color",
							"never",
							path.join(directory, "src/Mian.es"),
						],
						PROGRAM,
					),
				)

				expect(code).not.toBe(EXIT_SUCCESS)
				expect(`${out}${err}`).toContain("No such file")
				expect(`${out}${err}`).toContain("Did you mean")
				expect(`${out}${err}`).toContain("Main.es")
			},
		))

	it("should ask for the path where nothing is near it", () =>
		withFiles(
			{ "src/Main.es": "implementation {}\n" },
			async (directory) => {
				let { code, out, err } = await capture(() =>
					run(
						[
							"check",
							"--color",
							"never",
							path.join(directory, "src/Completely-Different.es"),
						],
						PROGRAM,
					),
				)

				expect(code).not.toBe(EXIT_SUCCESS)
				expect(`${out}${err}`).toContain(
					"Help: Check the path, and that the file is saved where it says.",
				)
			},
		))

	// The advice is a Help, not part of the message.
	it("should offer the glob for a directory as a Help", () =>
		withFiles(
			{ "src/Main.es": "implementation {}\n" },
			async (directory) => {
				let { code, out, err } = await capture(() =>
					run(
						[
							"check",
							"--color",
							"never",
							path.join(directory, "src"),
						],
						PROGRAM,
					),
				)

				expect(code).not.toBe(EXIT_SUCCESS)
				expect(`${out}${err}`).toContain("is a directory")
				expect(`${out}${err}`).toContain(
					"Pass the source files inside it instead",
				)
				expect(`${out}${err}`).toContain("src/*.es")
			},
		))

	// Each Help names a path, and the command run again on that path reads it.
	// The path is taken from the printed Help, so a Help that names the wrong
	// one fails here.
	describe("followed", () => {
		let helpedPath = (printed: string): string => {
			let quoted = /Help: [^']*'([^']+)'/.exec(printed)

			if (quoted === null) {
				throw new Error(`No path in: ${printed}`)
			}

			return quoted[1] as string
		}

		let reportedCode = (printed: string): string | undefined =>
			/\[([a-z-]+)\]/.exec(printed)?.[1]

		it("should check the file a near miss names", () =>
			withFiles(
				{ "src/Main.es": "implementation {}\n" },
				async (directory) => {
					let refused = await capture(() =>
						run(
							[
								"check",
								"--color",
								"never",
								path.join(directory, "src/Mian.es"),
							],
							PROGRAM,
						),
					)
					let { code } = await capture(() =>
						run(
							[
								"check",
								"--color",
								"never",
								helpedPath(`${refused.out}${refused.err}`),
							],
							PROGRAM,
						),
					)

					expect(reportedCode(`${refused.out}${refused.err}`)).toBe(
						"file-not-found",
					)
					expect(code).toBe(EXIT_SUCCESS)
				},
			))

		// The CLI expands the glob itself, so the Help's spelling is passed as
		// written, as a shell that matched nothing would pass it.
		it("should check the files the glob for a directory names", () =>
			withFiles(
				{
					"src/Main.es": "implementation {}\n",
					"src/Other.es": "implementation {}\n",
				},
				async (directory) => {
					let refused = await capture(() =>
						run(
							[
								"check",
								"--color",
								"never",
								path.join(directory, "src"),
							],
							PROGRAM,
						),
					)
					let { code, out, err } = await capture(() =>
						run(
							[
								"check",
								"--color",
								"never",
								helpedPath(`${refused.out}${refused.err}`),
							],
							PROGRAM,
						),
					)

					expect(reportedCode(`${refused.out}${refused.err}`)).toBe(
						"not-a-file",
					)
					expect(code).toBe(EXIT_SUCCESS)
					expect(`${out}${err}`).toContain("CHECK PASSED  2 files")
				},
			))
	})
})
