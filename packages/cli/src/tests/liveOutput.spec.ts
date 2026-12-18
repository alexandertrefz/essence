import { describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { common } from "@essence-lang/interfaces"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import { emptyOptions } from "../args"
import { type CompilationResult, printCompilationResult } from "../compile"
import { CompileProgress } from "../compileProgress"
import { type CLIContext, createContext } from "../context"
import { MutationProgress } from "../mutationProgress"
import {
	type MutantRecord,
	renderMutatedFile,
	renderMutation,
} from "../mutationReport"
import {
	attributeDiagnostics,
	type CompileOutcome,
	foldFollowOnErrors,
} from "../pipeline"
import { testVerdict, verdicts } from "../report"
import { Progress } from "../spinner"
import {
	createTerminal,
	LiveRegion,
	TabProgress,
	type Terminal,
} from "../terminal"
import { printReport } from "../test"
import { type PlannedTest, TestProgress, testsIn } from "../testProgress"
import { collectTestRun } from "../testReport"
import { createPalette, createTheme } from "../theme"
import {
	type Emulator,
	emulateTerminal,
	onTerminal,
	withFiles,
} from "./harness"

// What a person sees while a command runs, read off an emulated screen. The badge
// keeps its block without colour, so its words are padded.

// Draws at every change and never on its own, so a spec decides when.
const EVERY_CHANGE = { delay: 0, interval: 1_000_000, minimum: 0 }

type Window = {
	terminal: Terminal
	screen: Emulator
	// What each stream was given, escapes included.
	written: { out: Array<string>; err: Array<string> }
	// Each picture a person saw, one after the other.
	seen: Array<string>
}

// A terminal with both streams on one screen, or with stdout in a pipe.
function openWindow({
	rows = 24,
	columns = 80,
	pipesOut = false,
	env = {},
}: {
	rows?: number
	columns?: number
	pipesOut?: boolean
	env?: NodeJS.ProcessEnv
} = {}): Window {
	let screen = emulateTerminal({ rows, columns })
	let written: Window["written"] = { out: [], err: [] }
	let seen: Array<string> = []
	let stream = (name: "out" | "err", isTTY: boolean) =>
		({
			isTTY,
			...(isTTY ? { rows, columns } : {}),
			write: (text: string) => {
				written[name].push(text)

				if (isTTY) {
					screen.write(text)

					let picture = screen.lines().join("\n")

					if (picture !== seen.at(-1)) {
						seen.push(picture)
					}
				}

				return true
			},
		}) as unknown as NodeJS.WriteStream

	return {
		terminal: createTerminal(
			stream("out", !pipesOut),
			stream("err", true),
			env,
		),
		screen,
		written,
		seen,
	}
}

// The theme follows the window alone. On a CI machine the badge would lose its block
// otherwise.
function contextOn(terminal: Terminal, checksOnly = false): CLIContext {
	let context = createContext(
		{ ...emptyOptions, color: "never", diagnostics: "short" },
		"essence",
		terminal,
	)
	let theme = createTheme(false, true, terminal.stdout.isTTY === true)
	let palette = createPalette(theme)

	return {
		...context,
		theme,
		palette,
		report: { ...context.report, theme, palette, checksOnly },
	}
}

function diagnostic(severity: common.DiagnosticSeverity): common.Diagnostic {
	return {
		severity,
		message: "m",
		position: null,
		labels: [],
		notes: [],
		helps: [],
		code: "unknown-name",
	} as common.Diagnostic
}

type Module = {
	fileName: string
	found?: Array<common.DiagnosticSeverity>
	// Whether it also has the error that only says an import is broken.
	followsOn?: boolean
}

function compiled(
	inputFileName: string,
	outputFileName: string | null,
	modules: Array<Module>,
): CompileOutcome {
	let compiledModules = modules.map(
		({ fileName, found = [], followsOn = false }) => ({
			fileName,
			sourceText: "",
			diagnostics: [
				...found.map(diagnostic),
				...(followsOn
					? [
							{
								...diagnostic("error"),
								code: "dependency-has-errors" as const,
							},
						]
					: []),
			],
		}),
	)
	let diagnostics = compiledModules.flatMap((module) => module.diagnostics)
	let ok = diagnostics.every(({ severity }) => severity !== "error")
	let bytes =
		ok && outputFileName !== null ? inputFileName.length * 997 : null

	return {
		inputFileName,
		outputFileName,
		ok,
		sourceText: "",
		modules: compiledModules,
		diagnostics,
		timings: [],
		duration: 5,
		bytes,
		gzipBytes: bytes === null ? null : Math.round(bytes / 3),
		failedStage: null,
		cached: false,
	}
}

const real = (name: string) => path.resolve(name)

// A batch that a spec drives one step at a time, and ends with its report.
function startBatch(
	window: Window,
	names: Array<string>,
	{ emits, folds = false }: { emits: boolean; folds?: boolean },
) {
	let arrange = (finished: Array<CompileOutcome>) =>
		folds
			? foldFollowOnErrors(attributeDiagnostics(finished))
			: attributeDiagnostics(finished)
	let context = contextOn(window.terminal, !emits)
	let heading = emits ? "essence build" : "essence check"
	let outputs = emits
		? new Map(
				names.map((name) => [
					name,
					`dist/${name.replace(/\.es$/, ".js")}`,
				]),
			)
		: null
	let progress = new CompileProgress(context, names, {
		outputs,
		emits,
		reports: true,
		heading,
		isInWorkers: false,
		arrange,
		pace: EVERY_CHANGE,
	})
	let outcomes = new Map<string, CompileOutcome>()
	let report = (target: CLIContext, shown: CompileProgress | null) => {
		let result: CompilationResult = {
			outcomes: arrange(names.map((name) => outcomes.get(name)!)),
			duration: 113,
			workers: 1,
			groups: null,
			heading,
			progress: shown,
		}

		printCompilationResult(target, result, {
			verdict: emits ? verdicts.build : verdicts.check,
		})
	}

	progress.start()

	return {
		stage: (name: string, stage: "enrich" | "bundle" = "enrich") =>
			progress.stage(name, stage),
		finish: (
			name: string,
			modules: Array<Module> = [{ fileName: real(name) }],
		) => {
			let outcome = compiled(name, outputs?.get(name) ?? null, modules)

			outcomes.set(name, outcome)
			progress.finish(outcome)
		},
		end: () => report(context, progress),
		// The report alone, as a terminal that showed no progress draws it.
		expected: ({ rows = 24, columns = 80 } = {}) => {
			let plain = openWindow({ rows, columns })

			report(contextOn(plain.terminal, !emits), null)

			return plain.screen.lines()
		},
	}
}

describe("the progress of a batch", () => {
	it("draws the rows of a build, which settle in place", () => {
		let window = openWindow()
		let batch = startBatch(window, ["Main.es", "Table.es", "Season.es"], {
			emits: true,
		})

		batch.stage("Main.es")
		batch.stage("Table.es", "bundle")

		expect(window.screen.lines()).toEqual([
			"  essence build · 3 files",
			"",
			"    ⠋ Main.es    inferring types",
			"    ⠋ Table.es   bundling",
			"    ◌ Season.es",
			"",
			"  ████████▉░░░░░░░░░░░░░░░  0 of 3 files".replace(
				/[█▉░]+/,
				window.screen.lines().at(-1)!.trim().split(" ")[0]!,
			),
		])

		batch.finish("Table.es")

		expect(window.screen.lines().slice(2, 5)).toEqual([
			"    ⠋ Main.es    inferring types",
			"    ✔ Table.es   → dist/Table.js     8.0 kB    2.7 kB gzip",
			"    ◌ Season.es",
		])

		batch.finish("Main.es")
		batch.finish("Season.es")

		let live = window.screen.lines()

		batch.end()

		let settled = window.screen.lines()

		// Only the line of the bar changes.
		expect(settled.slice(0, -1)).toEqual(live.slice(0, -1))
		expect(live.at(-1)).toContain("3 of 3 files")
		expect(settled).toEqual([
			"  essence build · 3 files",
			"",
			"    ✔ Main.es    → dist/Main.js      7.0 kB    2.3 kB gzip",
			"    ✔ Table.es   → dist/Table.js     8.0 kB    2.7 kB gzip",
			"    ✔ Season.es  → dist/Season.js    9.0 kB    3.0 kB gzip",
			"",
			"   BUILD SUCCESSFUL   3 files · 23.9 kB · 113 ms",
		])
	})

	it("is one line for a check, until a file has something to say", () => {
		let window = openWindow()
		let batch = startBatch(window, ["A.es", "B.es", "C.es"], {
			emits: false,
		})

		batch.stage("A.es")
		expect(window.screen.lines()).toHaveLength(1)
		expect(window.screen.lines()[0]).toEndWith(
			"  0 of 3 files  A.es inferring types",
		)

		batch.finish("A.es")
		batch.stage("C.es")
		batch.finish("B.es", [{ fileName: real("B.es"), found: ["error"] }])
		expect(window.screen.lines().slice(0, -1)).toEqual([
			"  essence check · 3 files",
			"",
			"    ✖ B.es  1 error",
			"    ✔ 1 clean file",
			"",
		])

		batch.finish("C.es")

		let live = window.screen.lines()

		batch.end()
		// The rows stay, and the Diagnostics go between them and the verdict.
		expect(window.screen.lines()).toEqual([
			...live.slice(0, -1),
			"B.es: error[unknown-name]: m",
			"   CHECK FAILED   1 error in 1 of 3 files · 113 ms",
		])
	})

	// The report goes to stdout, its Diagnostics to stderr.
	it("shows no picture between the last frame and the report", () => {
		let window = openWindow()
		let batch = startBatch(window, ["A.es", "B.es"], { emits: true })

		batch.finish("A.es", [{ fileName: real("A.es"), found: ["warning"] }])
		batch.finish("B.es")

		let before = window.seen.length

		batch.end()
		expect(window.seen).toHaveLength(before + 1)
		expect(window.seen.at(-1)).toContain("A.es: warning[unknown-name]: m")
		expect(window.seen.at(-1)).toContain("BUILD SUCCESSFUL")
	})

	it("says what a broken import stopped, in the live row and the final one", () => {
		for (let [emits, unfinished] of [
			[false, "not checked"],
			[true, "not built"],
		] as const) {
			let window = openWindow()
			let batch = startBatch(window, ["Table.es", "Main.es", "C.es"], {
				emits,
				folds: true,
			})
			let row = `    ✖ Main.es   ${unfinished} · Table.es did not compile`

			batch.finish("Table.es", [
				{ fileName: real("Table.es"), found: ["error"] },
			])
			batch.finish("Main.es", [
				{ fileName: real("Table.es"), found: ["error"] },
				{ fileName: real("Main.es"), followsOn: true },
			])
			expect(window.screen.lines()).toContain(row)

			batch.finish("C.es")
			batch.end()
			expect(window.screen.lines()).toContain(row)
			expect(window.screen.lines()).toEqual(batch.expected())
		}
	})

	it("ends a clean check on the line its bar was on", () => {
		let window = openWindow()
		let batch = startBatch(window, ["A.es", "B.es"], { emits: false })

		batch.finish("A.es")
		batch.finish("B.es")
		batch.end()

		expect(window.screen.lines()).toEqual([
			"   CHECK PASSED   2 files · 113 ms",
		])
	})

	it("prints the rows at the top for good when a batch is too tall", () => {
		let rows = 12
		let window = openWindow({ rows })
		let names = Array.from({ length: 40 }, (_, index) => `File${index}.es`)
		let batch = startBatch(window, names, { emits: true })

		batch.stage("File0.es")
		expect(window.screen.lines()).toHaveLength(rows - 1)
		expect(window.screen.lines()).toContain("    … 34 more")

		for (let name of names.slice(1, 30)) {
			batch.finish(name)
		}

		// Nothing leaves before the file above it is done.
		expect(window.screen.lines()).toHaveLength(rows - 1)

		batch.finish("File0.es")
		expect(window.screen.lines().slice(0, 3)).toEqual([
			"  essence build · 40 files",
			"",
			"    ✔ File0.es   → dist/File0.js     8.0 kB    2.7 kB gzip",
		])

		for (let name of names.slice(30)) {
			batch.finish(name)
		}

		batch.end()
		expect(window.screen.lines()).toEqual(batch.expected({ rows }))
	})

	it("gives a pipe the whole report, whatever the screen showed", () => {
		let names = Array.from({ length: 30 }, (_, index) => `File${index}.es`)
		let window = openWindow({ rows: 10, pipesOut: true })
		let batch = startBatch(window, names, { emits: true })

		for (let name of names) {
			batch.finish(name)
		}

		batch.end()

		let piped = window.written.out.join("")

		expect(piped).not.toContain("\x1b")
		expect(piped.match(/✔ File\d+\.es/g)).toHaveLength(30)
		expect(piped).toStartWith(
			"  essence build · 30 files\n\n    ✔ File0.es",
		)
	})

	// Files that share a broken Module report it once, which is settled only when
	// the last of them is done. A row that left the region can not change.
	it("ends as the report alone would look, in any order of events", () => {
		// A fixed sequence, so a failure comes back.
		let state = 7
		let pick = (count: number) => {
			state = (state * 48_271) % 2_147_483_647

			return state % count
		}

		for (let round = 0; round < 100; round += 1) {
			let size = { rows: 6 + pick(20), columns: 34 + pick(60) }
			let window = openWindow(size)
			let names = Array.from(
				{ length: 2 + pick(30) },
				(_, index) => `${"d/".repeat(pick(4))}File${index}.es`,
			)
			let shared = ["Shared.es", names[pick(names.length)]!].map(real)
			let found = [[], [], ["warning"], ["error", "warning"]] as Array<
				Array<common.DiagnosticSeverity>
			>
			let perModule = new Map(
				[...shared, ...names.map(real)].map((name) => [
					name,
					found[pick(found.length)]!,
				]),
			)
			let batch = startBatch(window, names, {
				emits: pick(2) === 0,
				folds: pick(2) === 0,
			})
			let left = [...names]

			while (left.length > 0) {
				let [name] = left.splice(pick(Math.min(6, left.length)), 1)
				let modules = [
					...shared.filter(
						(module) => module !== real(name!) && pick(3) === 0,
					),
					real(name!),
				]

				batch.stage(name!, pick(2) === 0 ? "enrich" : "bundle")
				// A shared file says the same in every graph, so it never gets one.
				let followsOn =
					!shared.includes(real(name!)) &&
					modules
						.slice(0, -1)
						.some((module) =>
							perModule.get(module)!.includes("error"),
						)

				batch.finish(
					name!,
					modules.map((fileName) => ({
						fileName,
						found: perModule.get(fileName),
						followsOn: followsOn && fileName === real(name!),
					})),
				)
			}

			batch.end()
			expect({ round, lines: window.screen.lines() }).toEqual({
				round,
				lines: batch.expected(size),
			})
		}
	})

	it("shows the bar alone before a report that is not the batch's", () => {
		let window = openWindow()
		let progress = new CompileProgress(
			contextOn(window.terminal),
			["A.es", "B.es"],
			{
				outputs: null,
				emits: true,
				reports: false,
				heading: null,
				isInWorkers: false,
				pace: EVERY_CHANGE,
			},
		)

		progress.start()
		progress.stage("B.es", "bundle")
		expect(window.screen.lines()).toHaveLength(1)
		expect(window.screen.lines()[0]).toEndWith(
			"  0 of 2 files  B.es bundling",
		)

		progress.stop()
		expect(window.screen.lines()).toEqual([])
	})
})

type Test = { name: string; state: "pass" | "fail" | "skip" | "deselect" }

// A run that a spec drives one step at a time, and ends with its report.
function startTests(
	window: Window,
	names: Array<string>,
	{
		hasRows = true,
		isInWorkers = false,
		tabProgress = false,
		pace = EVERY_CHANGE,
		rerun = null,
	}: {
		hasRows?: boolean
		isInWorkers?: boolean
		tabProgress?: boolean
		pace?: typeof EVERY_CHANGE
		// What a watch session kept of its last run, and the files it compiles again.
		rerun?: {
			compiles: Array<string>
			earlier: Map<string, Array<TestEvent>>
			notCompiled: Array<string>
		} | null
	} = {},
) {
	let heading = rerun === null ? "essence test" : null
	let context = contextOn(window.terminal)
	let progress = new TestProgress(
		{
			...context,
			capabilities: { ...context.capabilities, tabProgress },
		},
		names,
		{
			hasRows,
			heading,
			isInWorkers,
			pace,
			...(rerun === null
				? {}
				: {
						compiles: rerun.compiles,
						notCompiled: rerun.notCompiled,
						earlier: names.flatMap((name) =>
							testsIn(name, rerun.earlier.get(name) ?? []),
						),
						below: 2,
					}),
		},
	)
	// By the entry whose bundle holds the tests.
	let events = new Map(rerun?.earlier ?? [])
	let notCompiled = [...(rerun?.notCompiled ?? [])]
	let idOf = (fileName: string, test: Test) => `${fileName}/${test.name}`
	let report = (target: CLIContext, shown: TestProgress | null) => {
		let run = {
			...collectTestRun(names.flatMap((name) => events.get(name) ?? [])),
			duration: 113,
		}
		let print = (printed: number): void => {
			printReport(target, run, new Map(), {
				reporter: hasRows ? "files" : "dots",
				files: names,
				notCompiled,
				heading,
				printed,
				isLog: rerun !== null,
				verdict: testVerdict(run.counts, notCompiled.length > 0),
			})

			if (rerun !== null) {
				target.terminal.live.pin(["the status line"])
			}
		}

		if (shown === null) {
			print(0)
		} else {
			shown.replace(print)
		}
	}

	progress.start()

	return {
		progress,
		// What each entry said, for a rerun to start from.
		events,
		notCompiled,
		hasFailed: () =>
			notCompiled.length > 0 ||
			[...events.values()]
				.flat()
				.some((event) => event.kind === "test-fail"),
		compile: (name: string) => progress.stage(name),
		finish: (name: string, ok = true) => {
			if (!ok) {
				notCompiled.push(name)
			}

			progress.finish({ ...compiled(name, null, []), ok })
		},
		// The tests of a file are in its own bundle, unless `entries` names another.
		plan: (
			files: Record<string, Array<Test>>,
			entries: Record<string, string> = {},
		) => {
			let planned = new Map<string, Array<PlannedTest>>()

			for (let [fileName, tests] of Object.entries(files)) {
				let entry = entries[fileName] ?? fileName

				events.set(entry, [])
				planned.set(entry, [
					...(planned.get(entry) ?? []),
					...tests.map((test) => ({
						id: idOf(fileName, test),
						entry,
						module: real(fileName),
						isShown: test.state !== "deselect",
					})),
				])
			}

			progress.plan(
				names.flatMap(
					(name): Array<PlannedTest> =>
						planned.get(name) ??
						testsIn(name, events.get(name) ?? []),
				),
			)
		},
		run: (fileName: string, test: Test, entry = fileName) => {
			let about = {
				schema: 1 as const,
				id: idOf(fileName, test),
				name: test.name,
			}
			let place = { suitePath: [], module: real(fileName), row: null }
			let ended = { ...about, duration: 1, expectations: 1 }
			let told: Array<TestEvent> = {
				pass: (): Array<TestEvent> => [
					{ ...about, ...place, kind: "test-start" },
					{ ...ended, kind: "test-pass" },
				],
				fail: (): Array<TestEvent> => [
					{ ...about, ...place, kind: "test-start" },
					{ ...ended, kind: "test-fail", failures: [], error: null },
				],
				skip: (): Array<TestEvent> => [
					{ ...about, ...place, kind: "test-skip", reason: "later" },
				],
				deselect: (): Array<TestEvent> => [
					{
						...about,
						...place,
						kind: "test-deselected",
						reason: "tag",
					},
				],
			}[test.state]()

			for (let event of told) {
				events.get(entry)!.push(event)
				progress.event(event)
			}
		},
		end: () => report(context, progress),
		// The report alone, as a terminal that showed no progress draws it.
		expected: ({ rows = 24, columns = 80 } = {}) => {
			let plain = openWindow({ rows, columns })

			report(contextOn(plain.terminal), null)

			return plain.screen.lines()
		},
	}
}

describe("the progress of the tests", () => {
	const passing = (...names: Array<string>): Array<Test> =>
		names.map((name) => ({ name, state: "pass" }))

	it("draws a row for each file, which settles in place", () => {
		let window = openWindow()
		let files = {
			"Main.es": passing("a", "b", "c"),
			"Table.es": [
				...passing("d"),
				{ name: "e", state: "skip" },
				{ name: "f", state: "deselect" },
			] satisfies Array<Test>,
		}
		let tests = startTests(window, ["Main.es", "Table.es", "Season.es"])
		let shown = () => window.screen.lines().slice(3, 6)

		tests.compile("Main.es")
		expect(window.screen.lines()).toEqual([
			"",
			"  essence test · 3 files",
			"",
			"    ⠋ Main.es    compiling",
			"    ◌ Table.es",
			"    ◌ Season.es",
			"",
			`  ${"░".repeat(24)}  0 of 3 files`,
		])

		tests.finish("Main.es")
		tests.compile("Table.es")
		tests.finish("Season.es", false)
		expect(shown()).toEqual([
			"    ◌ Main.es    compiled",
			"    ⠋ Table.es   compiling",
			"    ✗ Season.es  did not compile",
		])

		tests.finish("Table.es")
		tests.plan(files)
		tests.run("Main.es", files["Main.es"][0]!)
		expect(shown()).toEqual([
			"    ⠋ Main.es    ●○○  1 of 3",
			"    ◌ Table.es   ○○   0 of 2",
			"    ✗ Season.es  did not compile",
		])
		expect(window.screen.lines().at(-1)).toEndWith("  1 of 5 tests")

		tests.run("Main.es", files["Main.es"][1]!)
		tests.run("Main.es", files["Main.es"][2]!)
		tests.run("Table.es", files["Table.es"][0]!)
		tests.run("Table.es", files["Table.es"][1]!)
		// One more of its tests is still to be reported.
		expect(shown().slice(0, 2)).toEqual([
			"    ✓ Main.es    3 passed",
			"    ⠋ Table.es   ●–   2 of 2",
		])
		tests.run("Table.es", files["Table.es"][2]!)

		let live = window.screen.lines()

		tests.end()

		let settled = window.screen.lines()

		// Only the line of the bar changes. The new one is wider than the window.
		expect(settled.slice(0, 7)).toEqual(live.slice(0, 7))
		expect(settled.slice(3).join("\n")).toBe(
			[
				"    ✓ Main.es    3 passed",
				"    ✓ Table.es   1 passed · 1 skipped · 1 deselected",
				"    ✗ Season.es  did not compile",
				"",
				"   TESTS FAILED   4 passed · 1 file did not compile · 1 skipped · 1 deselected ·",
				" 113 ms",
			].join("\n"),
		)
	})

	it("shares the dots out where a file has more tests than there is room", () => {
		let window = openWindow({ columns: 40 })
		let tests = startTests(window, ["Main.es"])
		let many = passing(
			...Array.from({ length: 100 }, (_, index) => `${index}`),
		)

		tests.finish("Main.es")
		tests.plan({ "Main.es": many })

		for (let test of many.slice(0, 50)) {
			tests.run("Main.es", test)
		}

		expect(window.screen.lines()[3]).toBe(
			`    ⠋ Main.es  ${"●".repeat(6)}${"○".repeat(7)}   50 of 100`,
		)

		tests.run("Main.es", { name: "50", state: "fail" })
		expect(window.screen.lines()[3]).toContain("●●●●●●✗○○○○○○")
		expect(window.screen.lines().every((line) => line.length <= 40)).toBe(
			true,
		)
	})

	it("is one line where the report is not a line for each file", () => {
		let window = openWindow()
		let tests = startTests(window, ["Main.es", "Table.es"], {
			hasRows: false,
		})

		tests.compile("Table.es")
		expect(window.screen.lines()).toEqual([
			`  ${"░".repeat(24)}  0 of 2 files  Table.es compiling`,
		])

		tests.finish("Main.es")
		tests.finish("Table.es")
		tests.plan({ "Main.es": passing("a", "b") })
		tests.run("Main.es", passing("a")[0]!)
		expect(window.screen.lines()).toHaveLength(1)
		expect(window.screen.lines()[0]).toEndWith("  1 of 2 tests")

		tests.run("Main.es", passing("b")[0]!)
		tests.end()
		expect(window.screen.lines()).toEqual(tests.expected())
	})

	it("shows the dots of a single file", () => {
		let window = openWindow()
		let tests = startTests(window, ["Main.es"], { hasRows: false })

		tests.compile("Main.es")
		expect(window.screen.lines()).toEqual(["  ⠋ Main.es  compiling"])

		tests.finish("Main.es")
		tests.plan({ "Main.es": passing("a", "b") })
		tests.run("Main.es", passing("a")[0]!)
		expect(window.screen.lines()).toEqual(["  ⠋ Main.es  ●○  1 of 2"])
		tests.progress.stop()
	})

	it("stays under what the tests print", () => {
		let window = openWindow()
		let tests = startTests(window, ["Main.es", "Table.es"])

		tests.compile("Main.es")
		window.terminal.err("loaded")
		tests.finish("Main.es")
		tests.finish("Table.es")
		tests.plan({ "Main.es": passing("a") })
		window.terminal.err("ran")
		tests.run("Main.es", passing("a")[0]!)
		tests.end()

		expect(window.screen.lines()).toEqual([
			"loaded",
			"ran",
			...tests.expected(),
		])
	})

	// Rounds of random runs, each in a window of its own. A fixed sequence, so a failure
	// comes back.
	const STATES = ["pass", "pass", "pass", "fail", "skip", "deselect"] as const

	function randomRuns(seed: number) {
		let state = seed
		let pick = (count: number) => {
			state = (state * 48_271) % 2_147_483_647

			return state % count
		}
		let randomTests = (): Array<Test> =>
			Array.from({ length: pick(50) }, (_, index) => ({
				name: `${index}`,
				state: STATES[pick(STATES.length)]!,
			}))

		return {
			pick,
			size: () => ({ rows: 7 + pick(20), columns: 34 + pick(60) }),
			names: () =>
				Array.from(
					{ length: 1 + pick(30) },
					(_, index) => `${"d/".repeat(pick(4))}File${index}.es`,
				),
			// Compiles these files and runs what they hold, and sometimes a Module that
			// came with one of them.
			drive: (
				tests: ReturnType<typeof startTests>,
				compiled: Array<string>,
				alsoRun: Array<string> = [],
			) => {
				let files: Record<string, Array<Test>> = {}
				let entries: Record<string, string> = {}

				for (let name of compiled) {
					tests.compile(name)

					let ok = pick(8) !== 0

					tests.finish(name, ok)

					if (ok) {
						files[name] = randomTests()
					}
				}

				for (let name of alsoRun) {
					files[name] ??= randomTests()
				}

				for (let entry of Object.keys(files)) {
					if (pick(6) === 0) {
						let shared = `Shared of ${path.basename(entry)}`

						files[shared] = randomTests().slice(0, 3)
						entries[shared] = entry
					}
				}

				tests.plan(files, entries)

				for (let entry of Object.keys(files)) {
					for (let [name, each] of Object.entries(files)) {
						if ((entries[name] ?? name) === entry) {
							for (let test of each) {
								tests.run(name, test, entry)
							}
						}
					}
				}
			},
		}
	}

	it("ends as the report alone would look, in any run", () => {
		let { drive, names: randomNames, size: randomSize } = randomRuns(11)

		for (let round = 0; round < 100; round += 1) {
			let size = randomSize()
			let window = openWindow(size)
			let names = randomNames()
			let tests = startTests(window, names)

			drive(tests, names)

			let before = window.seen.length

			tests.end()
			expect({ round, lines: window.screen.lines() }).toEqual({
				round,
				lines: tests.expected(size),
			})
			// Nothing is drawn between the last frame and the report.
			expect(window.seen.length - before).toBeLessThanOrEqual(1)
		}
	})

	it("ends as the report alone would look, when only some files run again", () => {
		let {
			drive,
			names: randomNames,
			pick,
			size: randomSize,
		} = randomRuns(23)

		for (let round = 0; round < 100; round += 1) {
			let names = randomNames()
			let first = startTests(openWindow(), names)

			drive(first, names)
			first.progress.stop()

			let size = randomSize()
			let window = openWindow(size)
			let compiles = names.filter(() => pick(4) === 0)
			let tests = startTests(window, names, {
				rerun: {
					compiles,
					earlier: first.events,
					notCompiled: first.notCompiled.filter(
						(name) => !compiles.includes(name),
					),
				},
			})

			// A Module can move between entries, so more may run than was compiled.
			drive(
				tests,
				compiles,
				names.filter(
					(name) =>
						!first.notCompiled.includes(name) && pick(8) === 0,
				),
			)

			let before = window.screen.lines().length

			tests.end()
			expect({ round, lines: window.screen.lines() }).toEqual({
				round,
				lines: tests.expected(size),
			})

			let isShort = tests.expected(size).length < size.rows

			// The bar's line is the one of the counts, and two more follow it.
			if (isShort && !tests.hasFailed()) {
				expect(window.screen.lines().length - before).toBe(2)
			}
		}
	})

	it("shows what it knows of the files that do not run again", () => {
		let first = startTests(openWindow(), ["A.es", "B.es", "C.es"])
		let file = { name: "a", state: "pass" } as const

		for (let name of ["A.es", "B.es", "C.es"]) {
			first.finish(name, name !== "C.es")
		}

		first.plan(
			{
				"A.es": [file],
				"From A.es": [file, { name: "b", state: "deselect" }],
				"Left out.es": [{ name: "b", state: "deselect" }],
				"B.es": [file],
				"From B.es": [file],
			},
			{
				"From A.es": "A.es",
				"Left out.es": "A.es",
				"From B.es": "B.es",
			},
		)
		first.run("A.es", file)
		first.run("From A.es", file, "A.es")
		first.run("From A.es", { name: "b", state: "deselect" }, "A.es")
		first.run("Left out.es", { name: "b", state: "deselect" }, "A.es")
		first.run("B.es", file)
		first.run("From B.es", file, "B.es")
		first.progress.stop()

		let window = openWindow()
		let tests = startTests(window, ["A.es", "B.es", "C.es"], {
			rerun: {
				compiles: ["A.es"],
				earlier: first.events,
				notCompiled: ["C.es"],
			},
		})

		tests.compile("A.es")
		expect(window.screen.lines()).toEqual([
			"",
			"    ⠋ A.es  compiling",
			"    ✓ B.es  1 passed",
			"    ✗ C.es  did not compile",
			"    ✓ From A.es  1 passed · 1 deselected",
			"    ✓ From B.es  1 passed",
			"",
			`  ${"░".repeat(24)}  0 of 1 files`,
		])

		tests.finish("A.es")
		tests.plan(
			{
				"A.es": [file],
				"From A.es": [file, { name: "c", state: "pass" }],
			},
			{ "From A.es": "A.es" },
		)
		expect(window.screen.lines()).toEqual([
			"",
			"    ◌ A.es  ○   0 of 1",
			"    ✓ B.es  1 passed",
			"    ✗ C.es  did not compile",
			"    ◌ From A.es  ○○  0 of 2",
			"    ✓ From B.es  1 passed",
			"",
			`  ${"█".repeat(12)}${"░".repeat(12)}  0 of 3 tests`,
		])
		tests.progress.stop()
	})

	it("gives a pipe the whole report, and no sequence", () => {
		let window = openWindow({ rows: 8, pipesOut: true })
		let names = Array.from({ length: 12 }, (_, index) => `File${index}.es`)
		let tests = startTests(window, names)

		for (let name of names) {
			tests.finish(name)
		}

		tests.plan({ "File0.es": passing("a") })
		tests.run("File0.es", passing("a")[0]!)
		tests.end()

		let piped = window.written.out.join("")

		expect(piped).not.toContain("\x1b")
		expect(piped).toStartWith(
			"\n  essence test · 12 files\n\n    ✓ File0.es   1 passed\n    – File1.es   no tests\n",
		)
		expect(piped).toEndWith("\n\n  TESTS PASSED  1 passed · 113 ms\n")
	})

	// Tests run on the main thread, where no handler could clear the tab.
	it("shows the compile in the terminal's tab, and not the tests", () => {
		let window = openWindow()
		let tests = startTests(window, ["Main.es", "Table.es"], {
			isInWorkers: true,
			tabProgress: true,
		})

		tests.compile("Main.es")
		tests.finish("Main.es")
		tests.finish("Table.es", false)
		expect(process.listenerCount("SIGINT")).toBe(1)

		tests.progress.endCompile()
		tests.plan({ "Main.es": passing("a") })

		tests.run("Main.es", passing("a")[0]!)
		tests.end()
		expect(
			window.written.err
				.join("")
				// oxlint-disable-next-line no-control-regex
				.match(/(?<=\x1b\]9;4;)[^\x1b]*/g),
		).toEqual(["1;0", "1;25", "2;50", "0;0"])
	})

	// The project's code may keep the thread busy for good, and a handler would never
	// run then.
	it("gives Ctrl+C back before the bundles load, however soon that is", () => {
		let window = openWindow()
		let tests = startTests(window, ["Main.es", "Table.es"], {
			isInWorkers: true,
			tabProgress: true,
			// No second frame is due for a long time.
			pace: { ...EVERY_CHANGE, minimum: 1_000_000 },
		})

		tests.compile("Main.es")
		tests.finish("Main.es")
		tests.finish("Table.es")
		expect(process.listenerCount("SIGINT")).toBe(1)

		tests.progress.endCompile()
		expect(process.listenerCount("SIGINT")).toBe(0)

		tests.plan({ "Main.es": passing("a") })
		expect(window.screen.lines().at(-1)).toEndWith("  0 of 1 tests")
		tests.progress.stop()
	})
})

describe("essence test on a terminal", () => {
	const essence = [
		process.execPath,
		fileURLToPath(import.meta.resolve("../../bin/essence")),
		"test",
	]
	const tested = (count: number, lead = "", body = "expect 1::is(1)") =>
		`${lead}tests {\n${Array.from(
			{ length: count },
			(_, index) => `\ttest "holds ${index}" {\n\t\t${body}\n\t}\n`,
		).join("")}}\n`
	const printing =
		'import {\n\tfrom host { terminal }\n}\n\nimplementation {\n\tterminal::print("loaded")\n}\n\n'
	const project = {
		"essence.json": "{}\n",
		"A.es": tested(3, printing),
		"B.es": tested(12),
		"C.es": tested(1),
	}
	let inProject = <Value>(
		files: Record<string, string>,
		size: { rows: number; columns: number },
		body: (
			screen: Parameters<Parameters<typeof onTerminal<Value>>[2]>[0],
		) => Promise<Value>,
		env: Record<string, string> = {},
		flags: Array<string> = [],
	): Promise<Value> =>
		withFiles(files, (directory) =>
			onTerminal(
				[...essence, ...flags],
				{
					cwd: directory,
					...size,
					env: {
						ESSENCE_CLI_CACHE: path.join(directory, "bundles"),
						ESSENCE_RESULTS_CACHE: "off",
						ESSENCE_UNICODE: "1",
						...env,
					},
				},
				body,
			),
		)
	let linesOf = (
		text: string,
		size: { rows: number; columns: number },
	): Array<string> => {
		let screen = emulateTerminal(size)

		screen.write(text)

		return screen.lines()
	}

	it("ends in a line for each file where the tree does not fit", async () => {
		let size = { rows: 16, columns: 80 }

		await inProject(project, size, async (screen) => {
			expect(await screen.exitCode).toBe(0)

			let lines = linesOf(screen.text(), size)

			expect(lines.slice(0, -1)).toEqual([
				"loaded",
				"",
				"  essence test · 3 files",
				"",
				"    ✓ A.es  3 passed",
				"    ✓ B.es  12 passed",
				"    ✓ C.es  1 passed",
				"",
			])
			expect(lines.at(-1)).toMatch(/^ {3}TESTS PASSED {3}16 passed · /)
		})
	})

	it("ends in the tree where it fits", async () => {
		let size = { rows: 40, columns: 80 }

		await inProject(project, size, async (screen) => {
			expect(await screen.exitCode).toBe(0)

			let lines = linesOf(screen.text(), size)

			expect(lines.slice(0, 4)).toEqual([
				"loaded",
				"",
				"  A.es",
				"    ✓ holds 0",
			])
			expect(lines.join("\n")).not.toContain("files")
		})
	})

	// The handler of the tab's progress would keep a busy thread from ending. Nothing
	// but SIGKILL stops it then, so the test ends by itself after some minutes. That is
	// longer than a spec may take, so the spec still fails.
	it("ends at once on Ctrl+C while a test runs on", async () => {
		const spinning = `implementation {\n\tfunction spin(_ value: Integer) -> Integer {\n\t\tif value::isGreaterThan(60_000_000_000) {\n\t\t\t<- value\n\t\t}\n\n\t\t<- spin(value::add(1))\n\t}\n}\n\n${tested(1, "", "expect spin(1)::is(0)")}`

		await inProject(
			{ ...project, "A.es": spinning },
			{ rows: 12, columns: 80 },
			async (screen) => {
				// The last frame that can be drawn, since the thread is busy from then on.
				await screen.until("0 of 14\x1b[22m tests")
				expect(screen.text()).toContain("\x1b]9;4;0;0")
				screen.type("\u0003")

				expect(await screen.exitCode).toBe(130)
			},
			{ TERM_PROGRAM: "ghostty" },
			["--jobs", "2"],
		)
	})
})

// A run over `A.es` and `B.es` with one mutant on each line of its `sites`.
function startMutants(
	window: Window,
	{
		strict = false,
		tabProgress = false,
	}: { strict?: boolean; tabProgress?: boolean } = {},
) {
	let { terminal } = window
	let context = contextOn(terminal)
	let source = "implementation {}\n"
	let judged: Array<MutantRecord> = []
	let progress = new MutationProgress(
		{
			...context,
			capabilities: { ...context.capabilities, tabProgress },
		},
		["A.es", "B.es"],
		{ isInWorkers: true, strict, pace: EVERY_CHANGE },
	)
	let mutant = (
		module: string,
		status: MutantRecord["status"],
	): MutantRecord => ({
		module,
		position: {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 15 },
		},
		operator: "integer",
		description: "swap 1 for 2",
		status,
		killedBy: null,
		tests: 1,
	})
	let reportOn = (target: CLIContext) =>
		renderMutation(judged, target.report, () => source, { strict })

	progress.start()

	return {
		progress,
		prepare: () => {
			for (let name of ["A.es", "B.es"]) {
				progress.stage(name)
				progress.finish(compiled(name, null, []))
			}

			progress.endCompile()
		},
		judge: (module: string, status: MutantRecord["status"]) => {
			let record = mutant(module, status)

			judged.push(record)

			if (status !== "uncovered") {
				progress.judging({
					id: 0,
					module,
					position: record.position,
					operator: "integer",
					description: record.description,
				})
				progress.record(record)
			}
		},
		finishFile: (module: string) =>
			progress.finishFile(
				renderMutatedFile(
					module,
					judged.filter((each) => each.module === module),
					source,
					context.report,
				),
			),
		end: () =>
			progress.replace((printed) =>
				terminal.out(reportOn(context).slice(printed).join("\n")),
			),
		// The report alone, as a terminal that showed no progress draws it.
		expected: () => {
			let plain = openWindow()

			plain.terminal.out(reportOn(contextOn(plain.terminal)).join("\n"))

			return plain.screen.lines()
		},
	}
}

describe("the progress of a mutation run", () => {
	it("settles in place, with the score where the bar was", () => {
		let window = openWindow()
		let run = startMutants(window)
		// The bar is on the second row of the window in every picture.
		let rows = () => window.screen.lines().slice(1)

		run.progress.stage("A.es")
		expect(rows()).toEqual([
			`  ${"░".repeat(24)}  0 of 2 files`,
			"  ⠋ compiling A.es",
		])

		run.prepare()
		expect(rows()).toEqual([
			`  ██▍${"░".repeat(21)}  2 of 2 files`,
			"  ⠋ running the tests once without a change",
		])

		run.progress.plan({ total: 4, uncovered: 1, unjudged: 0 })
		expect(rows()[0]).toStartWith(`  ██▍${"░".repeat(21)}  0 of 4 mutants`)
		expect(rows()[1]).toBe("  1 not reached by a test")

		// A hung mutant is done too, and one that no test reaches was never due.
		run.judge("A.es", "killed")
		run.judge("A.es", "hung")
		run.judge("A.es", "uncovered")
		expect(rows()[0]).toContain("  2 of 4 mutants  ⠋ A.es:1")
		expect(rows()[1]).toBe("  1 killed · 1 hung · 1 not reached by a test")

		run.judge("A.es", "killed")
		run.finishFile("A.es")
		run.judge("B.es", "killed")
		run.finishFile("B.es")
		run.end()
		expect(rows()).toEqual([
			`   100% CAUGHT   ${"█".repeat(24)}  4 of 4 mutants`,
			"  3 killed · 1 hung · 1 not reached by a test",
		])
		expect(window.screen.lines()).toEqual(run.expected())
	})

	it("prints the report of a file above the bar once it is done", () => {
		let window = openWindow()
		let run = startMutants(window)

		run.prepare()
		run.progress.plan({ total: 3, uncovered: 0, unjudged: 0 })
		run.judge("A.es", "survived")
		expect(window.screen.lines().join("\n")).not.toContain("swap")

		run.finishFile("A.es")

		let above = window.screen.lines().slice(0, -2)

		expect(above.join("\n")).toContain("swap 1 for 2 (reached by 1 test)")
		expect(window.screen.lines().at(-1)).toBe("  1 survived")

		run.judge("B.es", "survived")
		run.finishFile("B.es")
		run.judge("B.es", "killed")
		run.end()
		expect(window.screen.lines().slice(0, above.length)).toEqual(above)
	})

	it("ends as the report alone would look", () => {
		let window = openWindow()
		let run = startMutants(window)

		run.prepare()
		run.progress.plan({ total: 3, uncovered: 0, unjudged: 0 })

		for (let [module, status] of [
			["A.es", "survived"],
			["A.es", "killed"],
			["B.es", "survived"],
		] as const) {
			run.judge(module, status)

			if (status !== "survived" || module === "B.es") {
				run.finishFile(module)
			}
		}

		run.end()
		expect(window.screen.lines()).toEqual(run.expected())
	})

	it("gives a pipe the whole report, and no sequence", () => {
		let window = openWindow({ pipesOut: true })
		let run = startMutants(window)

		run.prepare()
		run.progress.plan({ total: 1, uncovered: 0, unjudged: 0 })
		run.judge("A.es", "survived")
		run.finishFile("A.es")
		run.end()

		let out = window.written.out.join("")

		expect(out).toContain("No test notices this change")
		expect(out).toContain("0% CAUGHT")
		expect(out).not.toContain("\x1b")
		expect(window.screen.lines()).toEqual([])
	})

	// The first run of the tests is on the main thread, where no handler could clear
	// the tab.
	it("shows all but the first run of the tests in the terminal's tab", () => {
		let window = openWindow()
		let run = startMutants(window, { strict: true, tabProgress: true })

		run.progress.stage("A.es")
		expect(process.listenerCount("SIGINT")).toBe(1)
		run.prepare()
		expect(process.listenerCount("SIGINT")).toBe(0)

		run.progress.plan({ total: 2, uncovered: 0, unjudged: 0 })
		run.judge("A.es", "killed")
		// It fails the run, under `--strict`.
		run.judge("A.es", "survived")
		run.end()
		expect(
			window.written.err
				.join("")
				// oxlint-disable-next-line no-control-regex
				.match(/(?<=\x1b\]9;4;)[^\x1b]*/g),
		).toEqual(["1;0", "1;5", "1;10", "0;0", "1;10", "1;55", "2;100", "0;0"])
		expect(process.listenerCount("SIGINT")).toBe(0)
	})
})

describe("essence test --mutate on a terminal", () => {
	const SIZE = { rows: 24, columns: 80 }
	const mutating = [
		process.execPath,
		fileURLToPath(import.meta.resolve("../../bin/essence")),
		"test",
		"--mutate",
	]
	const own = { ESSENCE_CLI_CACHE: "off", ESSENCE_UNICODE: "1" }
	const printing = [
		"import {",
		"\tfrom host { terminal }",
		"}",
		"",
		"implementation {",
		'\tterminal::print("loaded")',
		"",
		"\tfunction twice(_ n: Integer) -> Integer {",
		"\t\t<- n::multiply(with 2)",
		"\t}",
		"}",
		"",
		"tests {",
		'\ttest "doubles" {',
		"\t\texpect twice(3)::is(6)",
		"\t}",
		"}",
		"",
	].join("\n")
	// One mutant of `isLessThan` never ends, and is stopped after five seconds.
	const spinning = [
		"implementation {",
		"\tfunction settle(_ n: Integer) -> Integer {",
		"\t\t<- loop(",
		"\t\t\tstartingWith n,",
		"\t\t\twhile (each) { <- each::isLessThan(0) },",
		"\t\t\t(each) { <- each },",
		"\t\t)",
		"\t}",
		"}",
		"",
		"tests {",
		'\ttest "settles" {',
		"\t\texpect settle(1)::is(1)",
		"\t}",
		"}",
		"",
	].join("\n")

	// Every mutant loads the Module again, and only the first run shows its output.
	it("keeps what a mutant prints off the screen", () =>
		withFiles({ "Loud.es": printing }, (directory) =>
			onTerminal(
				mutating,
				{ cwd: directory, ...SIZE, env: own },
				async (screen) => {
					expect(await screen.exitCode).toBe(0)

					let shown = emulateTerminal(SIZE)

					shown.write(screen.text())
					expect(shown.lines()).toEqual([
						"loaded",
						"",
						`   100% CAUGHT   ${"█".repeat(24)}  4 of 4 mutants`,
						"  4 killed",
					])
				},
			),
		))

	it("ends at once on Ctrl+C while a mutant hangs, and clears the tab", () =>
		withFiles({ "Spinning.es": spinning }, (directory) =>
			onTerminal(
				mutating,
				{
					cwd: directory,
					...SIZE,
					env: { ...own, ESSENCE_TAB_PROGRESS: "1" },
				},
				async (screen) => {
					// The time shows up once a mutant has run for a second.
					await screen.until("Spinning.es:5 \x1b[2m1.")
					screen.type("\u0003")

					expect(await screen.exitCode).toBe(130)
					expect(screen.text()).toEndWith("\x1b]9;4;0;0\x1b\\")
				},
			),
		))
})

describe("the live region", () => {
	it("keeps pinned lines under everything that is printed", () => {
		let { screen, seen, terminal } = openWindow()

		terminal.out("before")
		terminal.live.pin(["status"])
		terminal.out("to stdout")
		terminal.err("to stderr")
		expect(screen.lines()).toEqual([
			"before",
			"to stdout",
			"to stderr",
			"status",
		])

		terminal.live.render(["working"])
		expect(screen.lines().slice(-2)).toEqual(["working", "status"])
		expect(terminal.live.room).toBe(22)

		terminal.live.clear()
		terminal.out("after")
		terminal.live.pin(["new status"])
		expect(screen.lines()).toEqual([
			"before",
			"to stdout",
			"to stderr",
			"after",
			"new status",
		])

		terminal.live.pin([])
		expect(screen.lines()).toHaveLength(4)
		// One for each call that changed something, those to stdout included.
		expect(seen).toHaveLength(9)
	})

	it("draws each change in one write", () => {
		let { terminal, written } = openWindow()

		terminal.live.render(["one"])
		terminal.err("log")
		terminal.live.render(["two"], ["done"])

		expect(written.err).toHaveLength(3)
	})

	it("draws nothing between the lines it held and what is printed", () => {
		let { screen, terminal, written } = openWindow()

		terminal.live.pin(["status"])
		terminal.live.render(["working"])
		terminal.live.hold(() => {
			terminal.live.clear()
			terminal.out("one")
			terminal.err("two")
		})

		expect(screen.lines()).toEqual(["one", "two", "status"])
		expect(written.err.join("").match(/working/g)).toHaveLength(1)
	})

	it("comes back when the body it was held for throws", () => {
		let { screen, terminal } = openWindow()

		terminal.live.pin(["status"])
		expect(() =>
			terminal.live.hold(() => {
				throw new Error("stop")
			}),
		).toThrow("stop")
		expect(screen.lines()).toEqual(["status"])

		terminal.err("log")
		expect(screen.lines()).toEqual(["log", "status"])
	})

	it("erases a line that wrapped whole, and never draws past the top", () => {
		let { screen, terminal } = openWindow({ rows: 5, columns: 10 })

		terminal.err("log")
		terminal.live.render(["0123456789", "0123456789abc"])
		terminal.live.render(["short"])
		expect(screen.lines()).toEqual(["log", "short"])

		terminal.live.render(["1", "2", "3", "4", "5", "6"])
		terminal.live.clear()
		expect(screen.lines()).toEqual(["log"])
	})

	it("counts the rows of its lines at the width the window has now", () => {
		let width = 20
		let frames: Array<string> = []
		let region = new LiveRegion({
			stream: {
				write: (text: string) => frames.push(text) > 0,
			} as unknown as NodeJS.WriteStream,
			isInteractive: true,
			get width() {
				return width
			},
			height: 24,
		})

		region.render(["x".repeat(20)])
		width = 10
		region.clear()
		expect(frames.at(-1)).toContain("\x1b[2A")
	})

	it("writes no escape to a pipe, in CI or on a dumb terminal", () => {
		for (let env of [{ CI: "true" }, { TERM: "dumb" }]) {
			let { terminal, written } = openWindow({ env })

			terminal.live.pin(["status"])
			terminal.live.render(["working"], ["done"])
			terminal.out("text")
			terminal.live.clear()

			expect(written).toEqual({ out: ["text\n"], err: ["done\n"] })
		}

		let { terminal, written } = openWindow({ pipesOut: true })

		terminal.live.pin(["status"])
		terminal.out("text")
		expect(written.out).toEqual(["text\n"])
		terminal.live.pin([])
	})

	// The main thread compiles here, so nothing but the signal itself can end it.
	it("ends at once on Ctrl+C, and leaves the cursor visible", () =>
		withFiles({}, async (directory) => {
			let script = path.join(directory, "live.ts")
			let source = fileURLToPath(import.meta.resolve("../terminal"))

			writeFileSync(
				script,
				`import { createTerminal } from ${JSON.stringify(source)}\n` +
					"createTerminal().live.render(['working'])\n" +
					"for (;;) {}\n",
			)

			await onTerminal([process.execPath, script], {}, async (screen) => {
				await screen.until("working")
				screen.type("\u0003")

				expect(await screen.exitCode).toBe(130)
				expect(screen.text()).not.toContain("\x1b[?25l")
			})
		}))
})

describe("the progress in the terminal's tab", () => {
	const tab = (state: string) => `\x1b]9;4;${state}\x1b\\`
	const tabsIn = (written: Window["written"]): Array<string> =>
		written.err
			.join("")
			// oxlint-disable-next-line no-control-regex
			.match(/\x1b\]9;4;[^\x1b]*\x1b\\/g) ?? []

	let start = ({
		isInWorkers = true,
		tabProgress = true,
		env = {},
	}: {
		isInWorkers?: boolean
		tabProgress?: boolean
		env?: NodeJS.ProcessEnv
	} = {}) => {
		let window = openWindow({ env })
		let context = contextOn(window.terminal)
		let progress = new CompileProgress(
			{
				...context,
				capabilities: { ...context.capabilities, tabProgress },
			},
			["A.es", "B.es"],
			{
				outputs: null,
				emits: false,
				reports: true,
				heading: null,
				isInWorkers,
				pace: EVERY_CHANGE,
			},
		)

		progress.start()

		return { progress, written: window.written }
	}
	let clean = compiled("A.es", null, [{ fileName: real("A.es") }])
	let broken = compiled("B.es", null, [
		{ fileName: real("B.es"), found: ["error"] },
	])

	it("follows the bar, turns to an error, and goes when the run ends", () => {
		let { progress, written } = start()

		progress.stage("A.es", "read")
		progress.stage("A.es", "enrich")
		progress.finish(clean)
		progress.finish(broken)
		progress.replace(() => {})

		expect(tabsIn(written)).toEqual(
			["1;0", "1;25", "1;50", "2;100", "0;0"].map(tab),
		)
		expect(process.listenerCount("SIGTERM")).toBe(0)
	})

	it("says nothing twice, and nothing for a run that showed nothing", () => {
		let { progress, written } = start()

		progress.stop()
		expect(tabsIn(written)).toEqual([])

		let again = start()

		again.progress.stage("A.es", "read")
		again.progress.stage("B.es", "read")
		again.progress.stop()
		again.progress.stop()
		expect(tabsIn(again.written)).toEqual(["1;0", "0;0"].map(tab))
	})

	it("needs a terminal that draws it, and a free main thread", () => {
		for (let options of [
			{ tabProgress: false },
			{ isInWorkers: false },
			{ env: { CI: "true" } },
			{ env: { TERM: "dumb" } },
		]) {
			let { progress, written } = start(options)

			progress.stage("A.es", "read")
			progress.finish(clean)
			progress.stop()
			expect({ options, tabs: tabsIn(written) }).toEqual({
				options,
				tabs: [],
			})
		}
	})

	it("goes when a signal ends the process", () =>
		withFiles({}, async (directory) => {
			let script = path.join(directory, "tab.ts")
			let source = fileURLToPath(import.meta.resolve("../terminal"))

			writeFileSync(
				script,
				`import { TabProgress } from ${JSON.stringify(source)}\n` +
					"let tab = new TabProgress(process.stderr)\n" +
					"tab.show({ share: 0.5, hasFailed: false })\n" +
					"setInterval(() => {}, 1000)\n",
			)

			await onTerminal([process.execPath, script], {}, async (screen) => {
				await screen.until(tab("1;50"))
				screen.type("\u0003")

				expect(await screen.exitCode).toBe(130)
				expect(screen.text()).toEndWith(tab("0;0"))
			})
		}))

	it("goes when an error nobody catches ends the process", () =>
		withFiles({}, async (directory) => {
			let script = path.join(directory, "tab.ts")
			let source = fileURLToPath(import.meta.resolve("../terminal"))

			writeFileSync(
				script,
				`import { TabProgress } from ${JSON.stringify(source)}\n` +
					"let tab = new TabProgress(process.stderr)\n" +
					"tab.show({ share: 0.5, hasFailed: false })\n" +
					'setTimeout(() => { throw new Error("crash") })\n',
			)

			await onTerminal([process.execPath, script], {}, async (screen) => {
				expect(await screen.exitCode).toBe(1)
				expect(screen.text()).toContain(tab("1;50"))
				expect(screen.text()).toContain(tab("0;0"))
			})
		}))

	it("keeps its share between nothing and everything", () => {
		let { terminal, written } = openWindow()
		let progress = new TabProgress(terminal.stderr)

		progress.show({ share: -1, hasFailed: false })
		progress.show({ share: 2, hasFailed: false })
		progress.clear()
		expect(tabsIn(written)).toEqual(["1;0", "1;100", "0;0"].map(tab))
	})
})

describe("the clock of the progress", () => {
	let start = (pace: ConstructorParameters<typeof Progress>[0]["pace"]) => {
		let window = openWindow()
		let progress = new Progress({
			terminal: window.terminal,
			theme: createTheme(false, true),
			enabled: true,
			draw: () => ({ lines: ["working"] }),
			pace,
		})

		progress.start()

		return { ...window, progress }
	}

	it("shows nothing for a run that ends before the delay", () => {
		let { progress, written } = start({
			delay: 1_000_000,
			interval: 1_000_000,
			minimum: 0,
		})

		progress.update()
		progress.stop()
		expect(written.err).toEqual([])
	})

	// A compile on the main thread may never let a timer run.
	it("shows the first frame without the timer once the delay is over", () => {
		let { progress, screen } = start(EVERY_CHANGE)

		expect(screen.lines()).toEqual([])
		progress.update()
		expect(screen.lines()).toEqual(["working"])
		progress.stop()
	})

	it("draws at most one frame in the least time between two", () => {
		let { progress, written } = start({
			...EVERY_CHANGE,
			minimum: 1_000_000,
		})

		progress.update()
		progress.update()
		progress.update()
		expect(written.err).toHaveLength(1)
		progress.stop()
	})
})
