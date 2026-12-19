import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import * as path from "node:path"
import { pathToFileURL } from "node:url"

import {
	benchmarkOrigin,
	type BenchmarkStore,
	type BenchmarkWrites,
	collectBenchmarks,
	collectCorpusChanges,
	collectSnapshots,
	type CorpusStore,
	coverageReportFileName,
	hasCoverage,
	noBenchmarkWrites,
	noWrites,
	readBenchmarks,
	readCorpus,
	readSnapshots,
	type SnapshotStore,
	type SnapshotWrites,
	writeBenchmarks,
	writeCorpus,
	writeSnapshots,
} from "@essence-lang/compiler/testing"
import {
	type entryPoints,
	randomSeed,
	type Registry,
	registryOf,
	type TestEvent,
	type TestModule,
} from "@essence-lang/runtime/Testing"

import {
	EXIT_COVERAGE,
	EXIT_FAILURE,
	EXIT_FOCUSED,
	EXIT_SUCCESS,
} from "./actions"
import type { TestReporter } from "./args"
import {
	compareBenchmarks,
	renderBenchmarks,
	testWords,
} from "./benchmarkReport"
import type { CommandSpec } from "./commands"
import {
	hasFailures,
	planCompilation,
	printDiagnostics,
	runCompilation,
} from "./compile"
import type { CLIContext } from "./context"
import {
	coverageOfRun,
	coverageTotalEvent,
	narrowsTheProject,
	type RunCoverage,
	shortfallWords,
} from "./coverageMinimum"
import { renderCoverage } from "./coverageReport"
import {
	type Crash,
	crashesOf,
	crashEvent,
	crashForJSON,
	printCrashes,
} from "./crash"
import { searchForTestFiles } from "./discovery"
import { reportTestsToGitHub } from "./githubTests"
import { summariseTests } from "./jobSummary"
import { notCompiledEvent } from "./json"
import { removeJUnit, writeJUnit } from "./junit"
import { shownPath } from "./paths"
import { attributeDiagnostics, type CompileOutcome } from "./pipeline"
import {
	renderNotCompiled,
	testVerdict,
	verdicts,
	type VerdictWords,
} from "./report"
import { rerunOptionsOf } from "./rerun"
import {
	bundleHashOf,
	createStoreReader,
	hostKey,
	linksEffectfulRuntime,
	readResult,
	RESULTS_FORMAT,
	type ResultRecord,
	resultCacheDirectory,
	resultKey,
	writeResult,
} from "./resultCache"
import { noteProjectCode, redirectOutput, redirectStdout } from "./running"
import { createStagingDirectory } from "./staging"
import { createOwnTerminal } from "./terminal"
import { type RanEntry, rememberTestNames } from "./testNames"
import { type PlannedTest, TestProgress, testsIn } from "./testProgress"
import {
	chooseReporter,
	collectTestRun,
	type CoverageSummary,
	emptyRun,
	type FocusedTest,
	renderFocusedTests,
	renderNoTests,
	renderTestDots,
	renderTestFiles,
	renderTestReport,
	type SourceLookup,
	type TestRun,
	toCoverageJson,
	toLcov,
} from "./testReport"
import type { Verdict } from "./theme"
import {
	countUntested,
	UNCOUNTED,
	untestedAmong,
	untestedEvents,
	withUntested,
} from "./untestedFiles"

// `essence test` compiles every file it is pointed at with the tests enriched,
// loads the bundles and drives each one's own runner in this process. A bundle
// inlines its own runtime, and each value's hidden Type key is a Symbol of that
// instance. So values stay inside the bundle, and only events cross back out.

// What a bundle publishes on its entry Module when its graph has a `tests`
// block. A bundle without tests publishes nothing, which is not an error.
type TestEntryPoints = typeof entryPoints

// Whether a Module's own statements read the host's input, entropy, clock or
// files as the bundle loaded. The key holds none of them, so such an entry is
// never remembered.
function readTheHostAtLoad(tests: TestEntryPoints): boolean {
	return (
		tests.hasReadHostInput() ||
		tests.hasDrawnEntropy() ||
		tests.hasReadHostClock() ||
		tests.hasTouchedHostFiles()
	)
}

type LoadedTestBundle = { $tests?: TestEntryPoints }

// One compiled entry and everything its bundle registered. Two entries that
// reach one Module both carry its tests, so `claimRegistries` picks which
// entry runs them.
export type LoadedBundle = {
	inputFileName: string
	tests: TestEntryPoints
	modules: Array<TestModule>
}

// A bundle and the tests it is the one to run.
export type LoadedSuite = LoadedBundle & { registry: Registry }

// One entry whose answer a result cache held, written into the stream in
// place of running it. `tests` is how many it planned, which `run-start` counts.
type CachedEntry = {
	inputFileName: string
	tests: number
	events: Array<TestEvent>
}

// The entries a run replays from the result cache. A replayed entry is written
// where it would have run, so a warm run reports exactly what a cold one does.
type ReplayOptions = {
	entries?: Array<CachedEntry>
	// Every entry of the run by name, replayed and live alike. Without it, the
	// replays go first and the suites follow in the order given.
	order?: Array<string>
}

// How many tests one entry planned and how many its filters matched. A result
// cache records both so a replay can answer them without a bundle.
type EntrySelection = {
	inputFileName: string
	planned: number
	matched: number
}

// What a run tells every property test: `--seed`, `--cases`, and the values
// each one failed on before, read from the `__counterexamples__` companions.
type PropertyOptions = {
	seed?: string
	cases?: number | null
	counterexamples?: Record<string, CorpusStore>
}

// The stored snapshots of every Module in a run, and whether one that differs
// is recorded.
type SnapshotOptions = {
	stored?: Record<string, SnapshotStore>
	update?: boolean
}

// What a run reads from the coverage counters. A bundle compiled without them
// answers with nothing. `byTest` also records which points each test reached,
// which `--mutate` uses to run a mutant against only the tests that reach it.
type CoverageOptions = {
	byTest?: boolean
}

export type TestFilters = {
	filter: string | null
	// Whether the filter names one test whole. See `--exact`.
	exact: boolean
	tags: Array<string>
	skipTags: Array<string>
	// Whether benchmarks are measured. An unmeasured benchmark is deselected like
	// any filtered test, so the report says why it did not run.
	bench: boolean
}

// The key a Module is claimed by: its path, or its first test's id when the
// compile had no path. A result cache records claims under the same key.
function moduleKeyOf(module: TestModule): string {
	return module.module ?? module.tests[0]?.id ?? ""
}

function claimModules(
	modules: Array<TestModule>,
	claimed: Set<string>,
): Array<TestModule> {
	let kept: Array<TestModule> = []

	for (let module of modules) {
		if (module.tests.length === 0) {
			continue
		}

		let key = moduleKeyOf(module)

		if (claimed.has(key)) {
			continue
		}

		claimed.add(key)
		kept.push(module)
	}

	return kept
}

// Which bundle runs which Module. It is decided across the whole run in the
// order the entries were named, so reloading one entry never moves a Module.
// `claimed` holds Modules already given to entries a result cache answered.
export function claimRegistries<Bundle extends Pick<LoadedBundle, "modules">>(
	bundles: Array<Bundle>,
	claimed: Set<string> = new Set(),
): Array<Bundle & { registry: Registry }> {
	return bundles.map((bundle) => ({
		...bundle,
		registry: registryOf(claimModules(bundle.modules, claimed)),
	}))
}

// Every focused test, for the refusal that names them. A skipped test's
// `focused` narrows nothing. `--mutate` refuses a focused baseline with the same
// list.
export function focusedTests(suites: Array<LoadedSuite>): Array<FocusedTest> {
	return suites.flatMap((suite) =>
		suite.registry.tests
			.filter((test) => test.entry.focused && test.entry.skipped === null)
			.map((test) => ({
				module: test.module.module,
				name: test.entry.name,
				suitePath: test.entry.suitePath,
				keywordPosition: test.entry.keywordPosition,
			})),
	)
}

// Imports the bundles that a run holds in its own directory. `import()` caches by URL,
// and Bun's resolver remembers a directory's files once it resolves from it. So every
// bundle of a run is in the directory before the first import, and no directory is
// used for two runs.
export async function loadBundles(
	held: Array<{ inputFileName: string; bundle: string }>,
): Promise<Array<LoadedBundle>> {
	let bundles: Array<LoadedBundle> = []

	noteProjectCode()

	for (let { inputFileName, bundle } of held) {
		let loaded = (await import(
			pathToFileURL(bundle).href
		)) as LoadedTestBundle
		let tests = loaded.$tests

		if (tests === undefined) {
			continue
		}

		bundles.push({
			inputFileName,
			tests,
			modules: tests
				.registry()
				.modules.filter((module) => module.tests.length > 0),
		})
	}

	return bundles
}

// Whether any bundle of a run holds a focused test. Selecting can wait on a
// setup that completes something, so the bundles are asked one at a time.
export async function holdsFocus(
	suites: Array<LoadedSuite>,
	bench: boolean | undefined,
): Promise<boolean> {
	for (let suite of suites) {
		if ((await suite.tests.select(suite.registry, { bench })).focused) {
			return true
		}
	}

	return false
}

// One run over several bundles. `all` is every bundle the run knows and
// `running` the ones to drive; a watch session drives fewer but decides focus
// across all. Once one bundle holds a focused test, every other runs nothing.
export async function runSuites(
	all: Array<LoadedSuite>,
	running: Array<LoadedSuite>,
	chosen: TestFilters,
	// The suite an event came from, so a session holding one stream per entry
	// replaces the right one. Null for the run's own bookends.
	emit: (event: TestEvent, suite: LoadedSuite | null) => void,
	{
		coverage = false,
		snapshots = {},
		properties = {},
		benchmarks = {},
		replay = {},
		notCompiled = [],
		onPlan,
	}: {
		// `true` reads the whole table and nothing per test.
		coverage?: boolean | CoverageOptions
		// Bundles read no files, so the stored snapshots are read here.
		snapshots?: SnapshotOptions
		// The caller makes the seed, so every bundle of a run draws from one seed
		// and a printed replay reproduces the whole run.
		properties?: PropertyOptions
		// The stored baselines, by Module. `snapshots.update` also records a
		// measurement outside its band instead of failing it.
		benchmarks?: Record<string, BenchmarkStore>
		// Counted into the plan and written into the stream in their own place.
		replay?: ReplayOptions
		// The files that did not compile, which the events name first.
		notCompiled?: Array<CompileOutcome>
		// Told before the first event which tests the events will be about.
		onPlan?: (tests: Array<PlannedTest>) => void
	} = {},
): Promise<{
	planned: number
	focused: boolean
	matched: number
	// Per running suite, so a caller keeping one record per entry need not
	// select again, which would rerun every interpolating Module's setup.
	entries: Array<EntrySelection>
}> {
	let counters = coverage === true || coverage !== false
	let byTest = coverage !== true && coverage !== false && coverage.byTest
	// An exact name may also stand in a file that one of these imports.
	let filters: TestFilters & { modules?: Array<string> } = chosen.exact
		? { ...chosen, modules: all.map((suite) => suite.inputFileName) }
		: chosen
	// One bundle at a time: selecting runs each interpolating Module's setup to
	// render names, and a setup that completes something is waited for.
	let selected: Array<Awaited<ReturnType<LoadedSuite["tests"]["select"]>>> =
		[]

	for (let suite of all) {
		selected.push(await suite.tests.select(suite.registry, filters))
	}
	let focused = selected.some((selection) => selection.focused)
	let runFilters: typeof filters & { focusedElsewhere?: boolean } = focused
		? { ...filters, focusedElsewhere: true }
		: filters
	// Counted from the first selection: a bundle with a focused test selected
	// correctly, and one without runs nothing once another holds one.
	let entries = all.flatMap((suite, index): Array<EntrySelection> => {
		if (!running.includes(suite)) {
			return []
		}

		let selection = selected[index]!

		return [
			{
				inputFileName: suite.inputFileName,
				planned:
					focused && !selection.focused
						? 0
						: selection.selections.filter(
								(each) => each.state === "run",
							).length,
				matched: selection.matched,
			},
		]
	})
	let replayed = replay.entries ?? []
	let planned =
		entries.reduce((total, entry) => total + entry.planned, 0) +
		replayed.reduce((total, entry) => total + entry.tests, 0)

	let replays = new Map(replayed.map((entry) => [entry.inputFileName, entry]))
	let live = new Map(running.map((suite) => [suite.inputFileName, suite]))
	// Without an order, every replay still goes out, ahead of the suites.
	let sequence = replay.order ?? [
		...replays.keys(),
		...running.map((suite) => suite.inputFileName),
	]

	onPlan?.(
		sequence.flatMap((entry): Array<PlannedTest> => {
			let held = replays.get(entry)

			if (held !== undefined) {
				return testsIn(entry, held.events).map(
					({ earlier: _, ...test }) => test,
				)
			}

			let suite = live.get(entry)

			if (suite === undefined) {
				return []
			}

			let selection = selected[all.indexOf(suite)]!
			let isSilenced = focused && !selection.focused

			return selection.selections.map(({ state, test }) => ({
				id: test.entry.id,
				entry,
				module: test.module.module,
				isShown: state === "skip" || (state === "run" && !isSilenced),
			}))
		}),
	)
	emit({ schema: 1, kind: "run-start", tests: planned, focused }, null)

	for (let outcome of notCompiled) {
		emit(notCompiledEvent(outcome), null)
	}

	for (let inputFileName of sequence) {
		let entry = replays.get(inputFileName)

		if (entry !== undefined) {
			// Attributed to no suite, so a replayed record is never written back.
			// A focused run is never recorded, so a replay never holds focus.
			emit(
				{
					schema: 1,
					kind: "results-cached",
					entry: inputFileName,
					tests: entry.tests,
				},
				null,
			)

			for (let event of entry.events) {
				emit(event, null)
			}

			continue
		}

		let suite = live.get(inputFileName)

		// An entry neither replayed nor running published no tests.
		if (suite === undefined) {
			continue
		}

		await suite.tests.run(suite.registry, {
			// Each bundle's own bookends are dropped. This function writes the
			// run's `run-start` and the caller its `run-end`.
			sink: (event) => {
				if (event.kind === "run-start" || event.kind === "run-end") {
					return
				}

				emit(event, suite)
			},
			filters: runFilters,
			coverage: counters,
			coverageByTest: byTest,
			snapshots: snapshots.stored,
			benchmarks,
			origin: chosen.bench ? benchmarkOrigin() : undefined,
			update: snapshots.update,
			seed: properties.seed,
			cases: properties.cases ?? undefined,
			counterexamples: properties.counterexamples,
		})
	}

	return {
		planned,
		focused,
		// Across every bundle: a filter that matches in any file matched the run.
		matched: selected.reduce(
			(total, selection) => total + selection.matched,
			0,
		),
		entries,
	}
}

// A project's configured skip tags join `--skip-tag`, except a tag the command
// line names with `--tag`. So `--tag slow` runs what a project skips by default.
export function resolveFilters(
	options: {
		filter: string | undefined
		exact?: boolean
		tag: Array<string>
		skipTag: Array<string>
		bench?: boolean
	},
	configured: Array<string>,
): TestFilters {
	let tags = [...new Set(options.tag)]
	let skipTags = [
		...new Set([
			...options.skipTag,
			...configured.filter((tag) => !tags.includes(tag)),
		]),
	]

	return {
		filter: options.filter ?? null,
		exact: options.exact === true,
		tags,
		skipTags,
		bench: options.bench === true,
	}
}

// `--contracts` or the setting turns the generated goals on, and
// `--no-contracts` turns them off whatever the setting says. Callers refuse
// both flags at once.
export function resolveContracts(
	options: { contracts: boolean; noContracts: boolean },
	configured: boolean,
): boolean {
	return options.noContracts ? false : options.contracts || configured
}

// Whether a run may read or write the result cache at all. `--json` is
// allowed and the filters are part of the key. See "What the result cache
// remembers" in DEVELOPMENT.md.
export function remembersResults(
	options: {
		update: boolean
		coverage: boolean
		bench: boolean
		mutate: boolean
		// An exact run also depends on which files it was given.
		exact?: boolean
		seed: string | undefined
		cases: number | null
	},
	// The project's configured case count. A run at that count is an ordinary
	// run and is remembered like one.
	configuredCases: number | null = null,
): boolean {
	return (
		!options.update &&
		!options.coverage &&
		!options.bench &&
		!options.mutate &&
		options.exact !== true &&
		options.seed === undefined &&
		(options.cases === null || options.cases === configuredCases)
	)
}

// Whether an entry's stream may be recorded for a later run to replay. Failures,
// property tests, focus deselections and written snapshots or baselines are
// not. See "What the result cache remembers" in DEVELOPMENT.md.
function isRemembered(events: Array<TestEvent>): boolean {
	return events.every((event) => {
		switch (event.kind) {
			case "test-fail":
			case "property":
				return false
			case "test-deselected":
				return event.reason !== "not-focused"
			case "snapshot":
			case "benchmark":
				return event.status !== "written"
			default:
				return true
		}
	})
}

// Which Modules each entry would claim, the walk `claimRegistries` makes but
// over Module keys, so entries a result cache answered need no bundle. A
// replay is valid only while its entry claims what it claimed when recorded.
function planClaims(
	entries: Array<{ inputFileName: string; modules: Array<string> }>,
): Map<string, Array<string>> {
	let claimed = new Set<string>()
	let plan = new Map<string, Array<string>>()

	for (let entry of entries) {
		let kept: Array<string> = []

		for (let key of entry.modules) {
			if (claimed.has(key)) {
				continue
			}

			claimed.add(key)
			kept.push(key)
		}

		plan.set(entry.inputFileName, kept)
	}

	return plan
}

function sameClaim(left: Array<string>, right: Array<string>): boolean {
	return (
		left.length === right.length &&
		left.every((key, index) => key === right[index])
	)
}

// A run with no filter and no tags, as CI runs it. Only such a run fails on a
// leftover focused test.
function isPlainRun(filters: TestFilters, explicitSkipTags: number): boolean {
	return (
		filters.filter === null &&
		filters.tags.length === 0 &&
		explicitSkipTags === 0
	)
}

function reportUnknownTags(
	context: CLIContext,
	suites: Array<LoadedSuite>,
	named: Array<string>,
	// The tags of every replayed entry, which a result record keeps so a warm
	// cache never makes a known tag look unknown.
	alsoKnown: Array<string> = [],
): void {
	if (named.length === 0) {
		return
	}

	let known = new Set([
		...suites.flatMap((suite) =>
			suite.registry.tests.flatMap((test) => test.entry.tags),
		),
		...alsoKnown,
	])

	for (let tag of named) {
		if (known.has(tag)) {
			continue
		}

		context.terminal.err(
			`  ${context.palette.lookHere(
				context.theme.symbols.warning,
			)} ${context.palette.context(`no test carries tag "${tag}"`)}`,
		)
	}
}

// Warns about a `--filter` that matched nothing, since a run that selected
// nothing otherwise looks like one where everything passed.
export function reportUnmatchedFilter(
	context: CLIContext,
	filter: string | null,
	matched: number,
): void {
	if (filter === null || matched > 0) {
		return
	}

	context.terminal.err(
		`  ${context.palette.lookHere(
			context.theme.symbols.warning,
		)} ${context.palette.context(`no test matches "${filter}"`)}`,
	)
}

// Warns about a filter that matched only benchmarks in a run that does not
// measure them. `reportUnmatchedFilter` stays quiet there, since `selectTests`
// counts what the filter matched.
function reportBenchOnlyFilter(
	context: CLIContext,
	run: TestRun,
	filter: string | null,
	bench: boolean,
): void {
	if (bench || filter === null) {
		return
	}

	let ran = run.tests.some(
		(test) => test.state === "passed" || test.state === "failed",
	)
	let benched = run.tests.some(
		(test) => test.state === "deselected" && test.reason === "bench",
	)

	if (ran || !benched) {
		return
	}

	context.terminal.err(
		`  ${context.palette.lookHere(
			context.theme.symbols.warning,
		)} ${context.palette.context(
			`"${filter}" matched only benchmarks — measure them with --bench`,
		)}`,
	)
}

function sourceLookup(sources: Map<string, string>): SourceLookup {
	return (module) => (module === null ? null : (sources.get(module) ?? null))
}

// The closing line, the blank ones around it and over the list, and the prompt.
const REPORT_ROWS = 5

// The words of the badge, by what fails the run.
function badgeWords(
	run: TestRun,
	{
		hasCrashed,
		isUncovered,
		...others
	}: { hasCrashed: boolean; isUncovered: boolean } & Parameters<
		typeof testWords
	>[1],
): VerdictWords {
	return hasCrashed
		? verdicts.crash
		: isUncovered
			? verdicts.coverage
			: testWords(run, others)
}

// Prints the report of a run. What passed goes to stdout, and what failed goes to
// stderr as a whole, as the report of a failed compile does. A watch session always
// writes to its log, since no run ends it.
export function printReport(
	context: CLIContext,
	run: TestRun,
	sources: Map<string, string>,
	{
		coverage = null,
		snapshots = noWrites,
		baselines = noBenchmarkWrites,
		focused = [],
		cacheWarm,
		entries,
		notCompiled = [],
		uncounted = 0,
		earlier,
		problems = () => {},
		reporter = context.options.reporter,
		files = null,
		searched = null,
		heading = null,
		printed = 0,
		around = REPORT_ROWS,
		isLog = false,
		verdict,
		crashes = [],
	}: {
		verdict: Verdict | null
		// Where the toolchain threw on one of the files.
		crashes?: Array<Crash>
		isLog?: boolean
		// Prints why files did not compile.
		problems?: () => void
		reporter?: TestReporter | null
		// The files the run was about. See `renderTestFiles`.
		files?: Array<string> | null
		// Where a run without any test looked for one. Its coverage is still reported.
		searched?: Array<string> | null
		// How many lines of the list are on the screen already.
		printed?: number
		// What a `--coverage` run reached. `isOnlyFault` is whether nothing but the
		// minimum failed the run.
		coverage?: (RunCoverage & { isOnlyFault: boolean }) | null
		snapshots?: SnapshotWrites
		// Whether every entry came from the bundle cache, noted in the summary.
		cacheWarm?: boolean
		baselines?: BenchmarkWrites
		// How many entries the run compiled, the total the replayed count is shown
		// against. Zero leaves that note off, as a watch session does.
		entries?: number
		// The line over a list of files.
		heading?: string | null
		// The rows on the screen beside the list of the tests.
		around?: number
		// The files that did not compile, and how many of the results are from before.
		notCompiled?: Array<string>
		// How many files that no test reaches did not compile. They have no row, since
		// the rows are of tests.
		uncounted?: number
		earlier?: number
		// The focused tests that fail the run.
		focused?: Array<FocusedTest>
	},
): void {
	let { quiet } = context.options
	let { capabilities, terminal } = context
	let { err, out, stdout } = terminal
	let print = verdict === "failed" && !isLog ? err : out
	let sourceOf = sourceLookup(sources)
	let { failures, summary, tree } = renderTestReport(
		run,
		context.report,
		sourceOf,
		{
			snapshots: snapshots.recorded,
			cacheWarm,
			baselines: baselines.recorded,
			entries,
			notCompiled: notCompiled.length + uncounted,
			earlier,
			verdict,
			rerun: rerunOptionsOf(context),
			shortfalls: coverage?.check.shortfalls.map(shortfallWords),
			words: badgeWords(run, {
				hasCrashed: crashes.length > 0,
				isUncovered: coverage?.isOnlyFault === true,
				recorded: baselines.recorded,
				hasOtherFailure:
					notCompiled.length + uncounted > 0 || focused.length > 0,
			}),
		},
	)
	let benchmarks = quiet ? [] : renderBenchmarks(run, context.report)
	let table =
		quiet || coverage === null
			? []
			: renderCoverage(coverage.summary, context.report, coverage.check)
	let chosen = chooseReporter({
		requested: reporter,
		verbose: context.options.verbose,
		ci: capabilities.ci,
		rows: terminal.live.rowsOf([...tree, ...benchmarks, ...table]) + around,
		height: stdout.isTTY === true ? capabilities.height : null,
	})
	let { rows, trees } = {
		tree: () => ({ rows: tree, trees: [] }),
		files: () =>
			renderTestFiles(run, context.report, {
				heading,
				files,
				notCompiled,
			}),
		dots: () => ({ rows: renderTestDots(run, context.report), trees: [] }),
	}[chosen]()

	if (!quiet && searched !== null) {
		print("")
		print(renderNoTests(searched, context.report, { hasBadge: false }))
	}

	if (!quiet && rows.length > 0) {
		// A pipe never saw the lines that are on the screen, so it gets all of them.
		let isOnScreen = print === err || stdout.isTTY === true
		let left = ["", ...rows].slice(isOnScreen ? printed : 0)

		if (left.length > 0) {
			print(left.join("\n"))
		}
	}

	problems()

	if (!quiet && trees.length > 0) {
		print("")
		print(trees.join("\n"))
	}

	if (benchmarks.length > 0) {
		print("")
		print(benchmarks.join("\n"))
	}

	if (context.github !== null) {
		reportTestsToGitHub(context, run, {
			sourceOf,
			focused,
			coverage: coverage?.isOnlyFault === true ? coverage : null,
			hasReports: true,
		})
	} else if (failures !== "") {
		err("")
		err(failures)
	}

	if (table.length > 0) {
		print("")
		print(table.join("\n"))
	}

	if (focused.length > 0 && context.github === null) {
		err("")
		err(renderFocusedTests(focused, context.report, sourceOf).join("\n"))
	}

	// Last, since it says how the run ended. Nothing else tells a quiet run that its
	// coverage or a crash failed it.
	if (!quiet || coverage?.isOnlyFault === true || crashes.length > 0) {
		print("")
		print(summary)
		printCrashes(context, crashes, { print })

		if (isLog) {
			print("")
		}
	}
}

// Writes the coverage file when a format was named. A failure to write is a
// warning, not a failed run.
export async function writeCoverageReport(
	context: CLIContext,
	coverage: CoverageSummary | null,
): Promise<void> {
	let format = context.options.coverageReport

	if (format === null || coverage === null) {
		return
	}

	let written =
		format === "lcov" ? toLcov(coverage) : toCoverageJson(coverage)

	// A viewer reads an empty tracefile as a claim about zero files, so nothing
	// counted writes nothing.
	if (!hasCoverage(coverage)) {
		return
	}

	let directory = path.resolve(context.options.coverageOut ?? "coverage")
	let fileName = path.join(directory, coverageReportFileName(format))

	try {
		await mkdir(directory, { recursive: true })
		await writeFile(fileName, written, "utf8")
	} catch (error) {
		context.terminal.err(
			`  ${context.palette.lookHere(
				context.theme.symbols.warning,
			)} ${context.palette.context(
				`could not write ${shownPath(fileName)}: ${String(error)}`,
			)}`,
		)

		return
	}

	if (!context.options.json && !context.options.quiet) {
		context.terminal.out(
			`  ${context.palette.context(
				"coverage written to",
			)} ${context.palette.path(shownPath(fileName))}`,
		)
	}
}

// The rows that the tree of these files takes at least, read off their text. It is
// asked before anything is compiled, so it counts the lines that start a test or a
// suite. A wrong guess only means that the other reporter lists the tests.
async function rowsOfTree(
	fileNames: Array<string>,
	enough: number,
): Promise<number> {
	let least = 2 * fileNames.length

	if (least > enough) {
		return least
	}

	let counts = await Promise.all(
		fileNames.map(async (fileName) => {
			let source = await readFile(fileName, "utf8").catch(() => "")
			let examples = source.split("@example").length - 1

			return (
				1 +
				(source.match(/^\s*(?:test|suite) +"/gm) ?? []).length +
				(examples === 0 ? 0 : examples + 1)
			)
		}),
	)

	return counts.reduce((sum, count) => sum + count, 0)
}

// Whether the run was asked for some tests only. Most files then have none to run.
export function isNarrowed({ filter, tags }: TestFilters): boolean {
	return filter !== null || tags.length > 0
}

// Whether the run draws a line for each file from the start, which its report then
// takes the place of. That is only sure where the tree can not fit. A filter leaves
// most files without a test to run, so it gets no rows.
export async function drawsRows(
	{ capabilities, options, terminal }: CLIContext,
	fileNames: Array<string>,
	filters: TestFilters,
	// The rows on the screen beside the list of the tests.
	around: number = REPORT_ROWS,
): Promise<boolean> {
	if (
		!capabilities.liveRegion ||
		terminal.stdout.isTTY !== true ||
		isNarrowed(filters)
	) {
		return false
	}

	if (options.reporter !== null || options.verbose) {
		return options.reporter === "files"
	}

	let room = capabilities.height - around

	return (await rowsOfTree(fileNames, room)) > room
}

// Records what each entry of a run said, for a later run to replay. It is written
// after the stores, so the keys read a settled disk. A focused run records nothing.
// See "What the result cache remembers" in DEVELOPMENT.md.
async function writeRecords(
	resultStore: string,
	{
		suites,
		keys,
		byEntry,
		selections,
		bundleOf,
	}: {
		suites: Array<LoadedSuite>
		// All of these by entry.
		keys: Map<string, string>
		byEntry: Map<string, Array<TestEvent>>
		selections: Array<EntrySelection>
		bundleOf: Map<string, string>
	},
): Promise<void> {
	for (let suite of suites) {
		let key = keys.get(suite.inputFileName)
		let stream = byEntry.get(suite.inputFileName) ?? []
		let selection = selections.find(
			(entry) => entry.inputFileName === suite.inputFileName,
		)

		if (
			key === undefined ||
			selection === undefined ||
			!isRemembered(stream)
		) {
			continue
		}

		if (readTheHostAtLoad(suite.tests)) {
			continue
		}

		// An entry whose bundle links the effectful runtime is never recorded,
		// so a warm run need not read the bundles it replays.
		if (await linksEffectfulRuntime(bundleOf.get(suite.inputFileName)!)) {
			continue
		}

		await writeResult(resultStore, key, {
			format: RESULTS_FORMAT,
			entry: suite.inputFileName,
			tags: [
				...new Set(
					suite.registry.tests.flatMap((test) => test.entry.tags),
				),
			].sort(),
			tests: selection.planned,
			matched: selection.matched,
			modules: suite.modules.map(moduleKeyOf),
			claimed: suite.registry.modules.map(moduleKeyOf),
			events: stream,
		})
	}
}

// What each entry said, live or replayed, for the names that a shell completes.
function ranEntries(
	suites: Array<LoadedSuite>,
	byEntry: Map<string, Array<TestEvent>>,
	hits: Map<string, ResultRecord>,
): Array<RanEntry> {
	return [
		...suites.map(({ inputFileName, registry }) => ({
			entry: inputFileName,
			events: byEntry.get(inputFileName) ?? [],
			tags: registry.tests.flatMap((test) => test.entry.tags),
		})),
		...[...hits].map(([entry, { events, tags }]) => ({
			entry,
			events,
			tags,
		})),
	]
}

export function runEndEvent(
	{ counts, duration, focused }: TestRun,
	notCompiled: number,
): TestEvent {
	return {
		schema: 1,
		kind: "run-end",
		passed: counts.passed,
		failed: counts.failed,
		skipped: counts.skipped,
		deselected: counts.notFocused + counts.deselected,
		duration,
		focused,
		notCompiled,
	}
}

// How a run ends. A failed test or a file that did not compile comes first. A `focused`
// test left behind is next, and a coverage that is too low last.
function endingOf(
	run: TestRun,
	{
		hasBroken,
		isPlain,
		coverage,
	}: { hasBroken: boolean; isPlain: boolean; coverage: RunCoverage | null },
): {
	exitCode: number
	verdict: Verdict
	isLeftFocused: boolean
	isUncovered: boolean
} {
	let hasFailed = run.counts.failed > 0 || hasBroken
	let isLeftFocused = !hasFailed && run.focused && isPlain
	let isUncovered =
		!hasFailed && !isLeftFocused && coverage?.check.result === "short"

	return {
		exitCode: hasFailed
			? EXIT_FAILURE
			: isLeftFocused
				? EXIT_FOCUSED
				: isUncovered
					? EXIT_COVERAGE
					: EXIT_SUCCESS,
		verdict: testVerdict(
			run.counts,
			hasFailed || isLeftFocused || isUncovered,
		),
		isLeftFocused,
		isUncovered,
	}
}

export async function runTest(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
): Promise<number> {
	let progress: TestProgress | null = null
	let staging = await createStagingDirectory("essence-test-")

	try {
		return await testFiles(context, command, files, staging, (started) => {
			progress = started
		})
	} finally {
		// Whatever ended the run, nothing is left on the screen that still moves.
		;(progress as TestProgress | null)?.stop()
		// The cache entries its files link to stay.
		await rm(staging, { recursive: true, force: true })
	}
}

// Compile Diagnostics, and the files that they left out of the run. They go to
// stderr even under `--json`, where a person may read along. A report has them
// between its list and the failures.
function printNotCompiled(
	context: CLIContext,
	outcomes: Array<CompileOutcome>,
	{
		isSetApart,
		untested = [],
	}: {
		isSetApart: boolean
		// Those of them that no test reaches.
		untested?: Array<CompileOutcome>
	},
): void {
	if (
		isSetApart &&
		!context.options.json &&
		outcomes.some(({ diagnostics, ok }) => !ok || diagnostics.length > 0)
	) {
		context.terminal.err("")
	}

	printDiagnostics(context, { outcomes })

	for (let outcome of outcomes) {
		if (!outcome.ok || outcome.outputFileName === null) {
			context.terminal.err(
				renderNotCompiled(
					outcome,
					untested.includes(outcome)
						? UNCOUNTED
						: "its tests did not run",
					context.report,
				),
			)
		}
	}
}

function warn({ palette, terminal, theme }: CLIContext, message: string): void {
	terminal.err(
		`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(message)}`,
	)
}

// An unreadable companion is neither replayed nor rewritten, so every run warns
// about it.
function warnAboutCorpus(
	context: CLIContext,
	{ unreadable }: Pick<Awaited<ReturnType<typeof readCorpus>>, "unreadable">,
): void {
	for (let { problem } of unreadable) {
		warn(context, problem)
	}
}

function streamCrash(
	context: CLIContext,
	crashes: Array<Crash>,
	writeEvent: (text: string) => void,
): void {
	let crash = crashForJSON(context, crashes)

	if (crash !== null) {
		writeEvent(`${crashEvent(crash)}\n`)
	}
}

// What `--json` says of the files that no test reaches and that did not compile. Those
// with tests were reported before any test ran.
function streamUncounted(
	context: CLIContext,
	reported: Array<CompileOutcome>,
	uncounted: Array<CompileOutcome>,
	writeEvent: (text: string) => void,
): void {
	let untested = attributeDiagnostics([...reported, ...uncounted]).slice(
		reported.length,
	)

	printNotCompiled(context, untested, { isSetApart: false, untested })
	streamCrash(context, crashesOf(uncounted), writeEvent)
}

async function reportNoTests(
	context: CLIContext,
	files: Array<string>,
	started: Date,
): Promise<number> {
	let { options, report, terminal } = context

	if (!options.json && !options.quiet) {
		terminal.out("")
		terminal.out(renderNoTests(files, report))
		terminal.out("")
	}

	await writeJUnit(context, emptyRun, {
		started,
		notCompiled: [],
		sourceOf: () => null,
		focused: [],
		coverage: null,
	})
	await summariseTests(context, emptyRun, {
		verdict: "lookHere",
		words: verdicts.test,
		notCompiled: [],
		entries: 0,
		coverage: null,
	})

	return EXIT_SUCCESS
}

// The remembered result of each entry, and the key that a new one is stored under.
async function readHits(
	loadable: Array<
		Pick<CompileOutcome, "inputFileName" | "modules" | "ok"> & {
			outputFileName: string
		}
	>,
	resultStore: string | null,
	filters: TestFilters,
): Promise<{ keys: Map<string, string>; hits: Map<string, ResultRecord> }> {
	let keys = new Map<string, string>()
	let hits = new Map<string, ResultRecord>()

	if (resultStore !== null) {
		let readStores = createStoreReader()
		let host = hostKey()

		for (let outcome of loadable) {
			// An entry that did not compile neither reads nor writes the store:
			// its bundle may be an older run's.
			if (!outcome.ok) {
				continue
			}

			let key = resultKey({
				bundleHash: bundleHashOf(outcome.outputFileName),
				stores: await readStores(
					outcome.modules.map((module) => module.fileName),
				),
				filters,
				host,
			})

			keys.set(outcome.inputFileName, key)

			let held = await readResult(resultStore, key)

			if (held !== null) {
				hits.set(outcome.inputFileName, held)
			}
		}
	}

	return { keys, hits }
}

// What the remembered results say, in the order of the run.
function replayed(
	ordered: Array<string>,
	hits: Map<string, ResultRecord>,
): Array<CachedEntry> {
	return ordered.flatMap((inputFileName) => {
		let held = hits.get(inputFileName)

		return held === undefined
			? []
			: [{ inputFileName, tests: held.tests, events: held.events }]
	})
}

function sourceTexts(outcomes: Array<CompileOutcome>): Map<string, string> {
	return new Map(
		outcomes.flatMap(({ modules }) =>
			modules.map(({ fileName, sourceText }): [string, string] => [
				fileName,
				sourceText,
			]),
		),
	)
}

async function testFiles(
	invoked: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	// Holds the bundles until the run ends.
	staging: string,
	onProgress: (progress: TestProgress) => void,
): Promise<number> {
	let { json, quiet } = invoked.options
	let isLive = invoked.capabilities.liveRegion && !json && !quiet
	// The tests run in this process, so its streams are theirs for a while.
	let terminal = isLive ? createOwnTerminal() : invoked.terminal
	let context: CLIContext = {
		...invoked,
		terminal,
		report: { ...invoked.report, terminal },
	}

	let { configuration } = context
	let filters = resolveFilters(context.options, configuration.test.skipTags)
	let contracts = resolveContracts(
		context.options,
		configuration.test.contracts,
	)
	let writeEvent = process.stdout.write.bind(process.stdout)
	let events: Array<TestEvent> = []
	// The same events by entry, which result records are written from. `events`
	// keeps the run's order for the report and `--json`.
	let byEntry = new Map<string, Array<TestEvent>>()
	let progress: TestProgress | null = null
	let emit = (event: TestEvent, suite: LoadedSuite | null = null): void => {
		events.push(event)
		progress?.event(event)

		if (suite !== null) {
			let held = byEntry.get(suite.inputFileName)

			if (held === undefined) {
				held = []
				byEntry.set(suite.inputFileName, held)
			}

			held.push(event)
		}

		if (context.options.json) {
			writeEvent(`${JSON.stringify(event)}\n`)
		}
	}

	await removeJUnit(context)

	let started = new Date()
	let { tests: inputFileNames, files: sourceFiles } =
		await searchForTestFiles(files, command, {
			programName: context.programName,
			root: configuration.root,
			exclude: configuration.exclude,
			contracts,
		})
	// Whether the run speaks for the whole project, a `focused` test aside.
	let countsProject =
		context.options.coverage &&
		!narrowsTheProject(files, context.options, configuration)

	// Sources without any test still have a coverage to report.
	if (
		inputFileNames.length === 0 &&
		!(countsProject && sourceFiles.length > 0)
	) {
		emit({ schema: 1, kind: "run-start", tests: 0, focused: false })
		emit(runEndEvent(emptyRun, 0))

		return reportNoTests(context, files, started)
	}

	let plan = await planCompilation(context, command, inputFileNames, {
		emit: true,
		cacheOutput: true,
		tests: true,
		contracts,
		discovered: inputFileNames.length === 0,
	})
	let heading = `${context.programName} ${command.name}`
	let hasRows = isLive && (await drawsRows(context, inputFileNames, filters))
	let compilation

	progress = new TestProgress(context, plan.inputFileNames, {
		hasRows,
		heading,
		isInWorkers: plan.dispatcher.groups !== null,
	})
	onProgress(progress)

	try {
		compilation = await runCompilation(context, plan, {
			holdIn: staging,
			sourcemapMode: "inline",
			// A tool that reads the JSON gets every error.
			foldsFollowOn: !context.options.json,
			observer: progress,
		})
	} finally {
		await plan.dispatcher.dispose()
	}

	progress.endCompile()

	// An entry that would not compile is reported and left out, the rest run, and
	// the run ends non-zero. A stream always gets its `run-start`.
	let broken = compilation.outcomes.filter(
		(outcome) => !outcome.ok || outcome.outputFileName === null,
	)
	// Warm only when no entry had to be compiled. There is at least one.
	let cacheWarm = compilation.outcomes.every((outcome) => outcome.cached)

	// Those that no test reaches and that did not compile.
	let uncounted: Array<CompileOutcome> = []
	let printProblems = (): void => {
		let outcomes = withUntested(compilation.outcomes, uncounted)

		printNotCompiled(context, outcomes, {
			// Nothing sets apart the lines that a tool reads, unless there is a list.
			isSetApart:
				context.options.diagnostics === "full" || run.tests.length > 0,
			untested: outcomes.slice(compilation.outcomes.length),
		})
	}

	let crashes = crashesOf(compilation.outcomes)

	if (json) {
		// Not `printProblems`, which reads the run that is yet to come.
		printNotCompiled(context, compilation.outcomes, { isSetApart: false })
		streamCrash(context, crashes, writeEvent)
	}

	let sources = sourceTexts(compilation.outcomes)

	// The stores are read here because a bundle reads no files. Baselines are
	// read only when measuring.
	let stored = await readSnapshots(sources.keys())
	let baselines = context.options.bench
		? await readBenchmarks(sources.keys())
		: {}
	let corpus = await readCorpus(sources.keys())

	warnAboutCorpus(context, corpus)
	// One seed for the whole run, which every property test folds its own
	// identity into.
	let seed = context.options.seed ?? randomSeed()

	let resultStore = remembersResults(
		context.options,
		configuration.test.cases,
	)
		? resultCacheDirectory()
		: null
	// The entries that have a bundle.
	let loadable = compilation.outcomes.flatMap((outcome) =>
		outcome.outputFileName === null || !outcome.heldFileName
			? []
			: [
					{
						...outcome,
						outputFileName: outcome.outputFileName,
						heldFileName: outcome.heldFileName,
					},
				],
	)
	let ordered = loadable.map((outcome) => outcome.inputFileName)
	let bundleOf = new Map(
		loadable.map((outcome) => [
			outcome.inputFileName,
			outcome.heldFileName,
		]),
	)
	let { keys, hits } = await readHits(loadable, resultStore, filters)
	let restore = isLive
		? redirectOutput((text) => context.terminal.err(text))
		: redirectStdout()
	let suites: Array<LoadedSuite>
	let run: TestRun = emptyRun
	let matchedNames = 0
	let selections: Array<EntrySelection> = []
	let coverage: RunCoverage | null = null

	try {
		let live = new Map<string, LoadedBundle>()
		let load = async (names: Array<string>): Promise<void> => {
			if (names.length > 0) {
				context.github?.hold()
			}

			let loaded = await loadBundles(
				names.map((name) => ({
					inputFileName: name,
					bundle: bundleOf.get(name)!,
				})),
			)

			for (let bundle of loaded) {
				live.set(bundle.inputFileName, bundle)
			}
		}

		await load(ordered.filter((name) => !hits.has(name)))

		let claimBundles = (): Array<LoadedBundle> =>
			ordered.flatMap((name) => {
				let bundle = live.get(name)

				return bundle === undefined ? [] : [bundle]
			})
		// What the run would give each entry if every bundle were loaded. A hit
		// reads its Modules from its record, which its bundle hash pins.
		let plan = planClaims(
			ordered.map((name) => ({
				inputFileName: name,
				modules:
					hits.get(name)?.modules ??
					(live.get(name)?.modules ?? []).map(moduleKeyOf),
			})),
		)
		// A hit whose claim moved, because an earlier entry now reaches a shared
		// Module or no longer does, runs live. Demoting it moves no other claim.
		let moved = ordered.filter((name) => {
			let held = hits.get(name)

			return (
				held !== undefined &&
				!sameClaim(plan.get(name) ?? [], held.claimed)
			)
		})

		if (moved.length > 0) {
			for (let name of moved) {
				hits.delete(name)
			}

			await load(moved)
		}

		// The Modules the surviving hits hold, so a live entry never reports
		// tests a replay reports.
		let claimHits = (): Set<string> =>
			new Set([...hits.keys()].flatMap((name) => plan.get(name) ?? []))

		suites = claimRegistries(claimBundles(), claimHits())

		// A focused live bundle silences every other test, so it discards every
		// hit and everything runs live. Of the filters, focus depends only on
		// `bench`, so the probe passes no other.
		if (hits.size > 0 && (await holdsFocus(suites, filters.bench))) {
			let demoted = [...hits.keys()]

			hits.clear()

			await load(demoted)

			suites = claimRegistries(claimBundles())
		}

		let started = performance.now()
		let { focused, matched, entries } = await runSuites(
			suites,
			suites,
			filters,
			emit,
			{
				coverage: context.options.coverage,
				snapshots: { stored, update: context.options.update },
				properties: {
					seed,
					cases: context.options.cases,
					counterexamples: corpus.stores,
				},
				benchmarks: baselines,
				replay: { entries: replayed(ordered, hits), order: ordered },
				notCompiled: broken,
				onPlan: (tests) => progress?.plan(tests),
			},
		)
		// `run-end` carries the counts of the one fold of the events, and the
		// duration measured around the run.
		let duration = performance.now() - started

		// Across live and replayed entries: a filter that matched in either
		// matched the run.
		matchedNames =
			matched +
			[...hits.values()].reduce((total, held) => total + held.matched, 0)
		selections = entries
		run = { ...collectTestRun(events), duration }

		if (countsProject && !focused) {
			let { outcomes } = compilation
			let untested = untestedAmong(sourceFiles, events, outcomes)
			let counted = await countUntested(context, command, untested, {
				contracts,
				observer: progress.counting(untested.length),
			})

			untestedEvents(counted).forEach((event) => emit(event))
			uncounted = counted.filter(({ ok }) => !ok)
			uncounted.forEach((outcome) => emit(notCompiledEvent(outcome)))

			if (json) {
				streamUncounted(context, outcomes, uncounted, writeEvent)
			}
		}

		coverage = coverageOfRun(events, context, {
			files,
			leavesOut: focused,
			hasBroken: hasFailures(compilation) || uncounted.length > 0,
		})

		for (let comparison of compareBenchmarks(run)) {
			emit(comparison)
		}

		if (coverage !== null) {
			emit(coverageTotalEvent(coverage.check))
		}

		emit(runEndEvent({ ...run, focused }, broken.length + uncounted.length))
	} finally {
		restore()
	}

	reportUnknownTags(
		context,
		suites,
		[...filters.tags, ...context.options.skipTag],
		[...hits.values()].flatMap((held) => held.tags),
	)
	reportUnmatchedFilter(context, filters.filter, matchedNames)
	reportBenchOnlyFilter(context, run, filters.filter, context.options.bench)

	// The stores are written before the report, so what it says was recorded
	// is on disk.
	let written = await writeSnapshots({
		snapshots: collectSnapshots(events),
		sources,
		stored,
		// A loader, so only a run that writes an inline snapshot loads the
		// Formatter.
		inline: async () =>
			(await import("@essence-lang/formatter/snapshots"))
				.writeInlineSnapshots,
	})

	// Without `--bench` nothing was measured, so `--update` writes no baseline.
	let recorded = await writeBenchmarks({
		benchmarks: collectBenchmarks(events),
		stored: baselines,
	})

	// So the next run replays the values this one failed on.
	let kept = await writeCorpus({
		corpus,
		...collectCorpusChanges(events),
	})

	for (let problem of [
		...written.problems,
		...recorded.problems,
		...kept.problems,
	]) {
		warn(context, problem)
	}

	if (resultStore !== null && !run.focused) {
		await writeRecords(resultStore, {
			suites,
			keys,
			byEntry,
			selections,
			bundleOf,
		})
	}

	await rememberTestNames(
		configuration.root,
		ranEntries(suites, byEntry, hits),
		{
			isWhole: files.length === 0,
			broken: broken.map((outcome) => outcome.inputFileName),
		},
	)

	crashes = [...crashes, ...crashesOf(uncounted)]

	let { exitCode, isLeftFocused, isUncovered, verdict } = endingOf(run, {
		hasBroken: hasFailures(compilation) || uncounted.length > 0,
		isPlain: isPlainRun(filters, context.options.skipTag.length),
		coverage,
	})

	let faults = {
		sourceOf: sourceLookup(sources),
		focused: isLeftFocused ? focusedTests(suites) : [],
		coverage: isUncovered ? coverage : null,
	}

	if (json && context.github !== null) {
		reportTestsToGitHub(context, run, { ...faults, hasReports: false })
	}

	if (!json) {
		progress.replace((printed) => {
			printReport(context, run, sources, {
				coverage: coverage && { ...coverage, isOnlyFault: isUncovered },
				snapshots: written,
				cacheWarm,
				baselines: recorded,
				entries: ordered.length,
				notCompiled: broken.map((outcome) => outcome.inputFileName),
				uncounted: uncounted.length,
				problems: printProblems,
				// What was drawn decides, so that the rows can stay where they are.
				reporter: hasRows ? "files" : context.options.reporter,
				files: isNarrowed(filters) ? null : inputFileNames,
				searched: inputFileNames.length === 0 ? files : null,
				heading,
				printed,
				focused: faults.focused,
				verdict,
				crashes,
			})
		})
	}

	await writeCoverageReport(context, coverage?.summary ?? null)
	await writeJUnit(context, run, {
		started,
		notCompiled: [...broken, ...uncounted],
		...faults,
	})
	await summariseTests(context, run, {
		verdict,
		words: badgeWords(run, {
			hasCrashed: crashes.length > 0,
			isUncovered,
			recorded: recorded.recorded,
			hasOtherFailure:
				broken.length + uncounted.length > 0 || isLeftFocused,
		}),
		notCompiled: events.filter((event) => event.kind === "not-compiled"),
		entries: ordered.length,
		coverage,
	})

	return exitCode
}
