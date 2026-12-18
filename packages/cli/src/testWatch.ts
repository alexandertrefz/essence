import { rm } from "node:fs/promises"
import { constants } from "node:os"
import * as path from "node:path"

import { removeStagingDirectory } from "@essence-lang/compiler/testing"
import { randomSeed, type TestEvent } from "@essence-lang/runtime/Testing"

import { EXIT_SUCCESS } from "./actions"
import type { CommandSpec } from "./commands"
import {
	type CompilationPlan,
	type CompilationResult,
	planCompilation,
	printDiagnostics,
	runCompilation,
} from "./compile"
import type { CLIContext } from "./context"
import { discoverTestFiles } from "./discovery"
import { pluralise, renderWatchFooter } from "./report"
import { redirectStdout } from "./running"
import { clearScreen, SHOW_CURSOR } from "./terminal"
import {
	claimRegistries,
	createStagingDirectory,
	holdsFocus,
	type LoadedBundle,
	type LoadedSuite,
	loadBundles,
	printReport,
	reportUnmatchedFilter,
	resolveContracts,
	resolveFilters,
	runSuites,
	type TestFilters,
	writeCoverageReport,
} from "./test"
import {
	collectBenchmarks,
	collectCorpusChanges,
	collectCoverage,
	collectSnapshots,
	collectTestRun,
	emptyCoverage,
	readBenchmarks,
	readCorpus,
	readSnapshots,
	renderNoTests,
	type TestRun,
	writeBenchmarks,
	writeCorpus,
	writeSnapshots,
} from "./testReport"
import {
	createDependentsIndex,
	createSourceWatcher,
	type DependentsIndex,
	type SourceWatcher,
} from "./watcher"

// `essence test --watch` stays up and reruns the entries a change reached, found
// from the last compile's module graphs as `esc watch` does. A rerun replaces
// its entry's events, and the report folds every entry's, so the tree shows
// every test.

// Raw mode delivers Ctrl+C as data rather than as a signal.
const CTRL_C = String.fromCharCode(3)

function timestamp(): string {
	let now = new Date()
	let pad = (value: number) => String(value).padStart(2, "0")

	return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(
		now.getSeconds(),
	)}`
}

// Before anything else a cycle prints, so a terminal shows one cycle's output
// whole. The header fills the wait while the tests run. The first cycle clears
// nothing, since the warnings about `essence.json` are above it.
function openReport(context: CLIContext, files: number, cycle: number): void {
	let { palette, terminal, theme } = context

	if (cycle > 1) {
		clearScreen(terminal.stdout)
	}

	terminal.out("")
	terminal.out(
		`  ${palette.strong(
			`${context.programName} test`,
		)} ${palette.chrome(theme.symbols.bullet)} ${palette.context(
			pluralise(files, "file"),
		)}  ${palette.chrome(timestamp())}`,
	)
}

// The ids of the tests a suite claims. When a shared Module moves between
// entries, both rerun, so the loser stops reporting its tests.
function claimedIds(suite: LoadedSuite): string {
	return suite.registry.tests.map((test) => test.entry.id).join("\n")
}

// The signals that end a session.
type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP"

// One `essence test --watch` session. Its cycles, the watcher's callbacks and
// the key handler all change it, so every step takes it.
type WatchSession = {
	context: CLIContext
	command: CommandSpec
	// The paths the command was given, searched again when a file appears.
	files: Array<string>
	filters: TestFilters
	contracts: boolean
	plan: CompilationPlan
	// One staging root per session, with a fresh directory per cycle. See
	// `stageBundle`.
	staging: string
	// Bound before any cycle redirects stdout, so events always reach it.
	writeEvent: (text: string) => void
	inputFileNames: Array<string>
	dependents: DependentsIndex
	watcher: SourceWatcher
	bundles: Map<string, LoadedBundle>
	eventsByEntry: Map<string, Array<TestEvent>>
	// The ids each entry's suite claimed in the last cycle. See `claimedIds`.
	claims: Map<string, string>
	sources: Map<string, string>
	cycles: number
	// Whether the last cycle held a focused test. When that changes, every
	// suite reruns.
	focused: boolean
	running: boolean
	// Puts stdout back while a cycle has it redirected, and null otherwise.
	restoreStdout: (() => void) | null
	// The entries a change reached while a cycle ran.
	pending: Set<string>
	// Whether a file appeared while a cycle ran.
	searchAgain: boolean
	stopped: boolean
	stopOnSignal: Map<StopSignal, () => void>
	handlingSignals: boolean
}

export async function runTestWatch(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
): Promise<number> {
	let { configuration, terminal } = context
	let filters: TestFilters = resolveFilters(
		context.options,
		configuration.test.skipTags,
	)
	let contracts = resolveContracts(
		context.options,
		configuration.test.contracts,
	)
	let writeEvent = process.stdout.write.bind(process.stdout)
	let inputFileNames = await findTestFiles(context, command, files, contracts)
	let plan = await planCompilation(context, command, inputFileNames, {
		emit: true,
		cacheOutput: true,
		tests: true,
		contracts,
	})
	let staging = await createStagingDirectory("essence-test-watch-")
	let session: WatchSession = {
		context,
		command,
		files,
		filters,
		contracts,
		plan,
		staging,
		writeEvent,
		inputFileNames,
		dependents: createDependentsIndex(),
		watcher: createSourceWatcher({
			onChange: (changed) => {
				let targets = session.dependents.entriesFor(changed)

				if (targets.length > 0) {
					void cycle(targets, session)
				}
			},
			// Activity no watched file accounts for may be a new source, so the
			// project is searched again.
			onActivity: () => {
				void rediscover(session)
			},
			onError: (directory, error) => {
				warn(
					context,
					`Could not watch ${directory}: ${
						error instanceof Error ? error.message : String(error)
					}`,
				)
			},
		}),
		bundles: new Map(),
		eventsByEntry: new Map(),
		claims: new Map(),
		sources: new Map(),
		cycles: 0,
		focused: false,
		running: false,
		restoreStdout: null,
		pending: new Set(),
		searchAgain: false,
		stopped: false,
		stopOnSignal: signalStoppers(context, staging),
		handlingSignals: false,
	}

	if (inputFileNames.length === 0 && !context.options.json) {
		terminal.out("")
		terminal.out(renderNoTests(files, context.report))
	}

	await session.watcher.watch(
		inputFileNames.map((fileName) => path.resolve(fileName)),
	)
	await cycle(inputFileNames, session)

	return untilQuit(session)
}

function findTestFiles(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	contracts: boolean,
): Promise<Array<string>> {
	return discoverTestFiles(files, command, {
		programName: context.programName,
		root: context.configuration.root,
		exclude: context.configuration.exclude,
		contracts,
	})
}

// A warning line on stderr, shaped like every other warning the command prints.
function warn(context: CLIContext, message: string): void {
	let { palette, terminal, theme } = context

	terminal.err(
		`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(message)}`,
	)
}

function printFooter(context: CLIContext): void {
	context.terminal.out("")
	context.terminal.out(
		renderWatchFooter(context.report, "re-run", context.capabilities.keys),
	)
}

// A signal ends the session at once, with the status a shell reports
// for it. While the session waits, a handler removes the staging first; while
// it compiles or runs tests, the next session's sweep does.
function signalStoppers(
	context: CLIContext,
	staging: string,
): Map<StopSignal, () => void> {
	return new Map(
		(["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => [
			signal,
			() => {
				if (context.capabilities.keys) {
					process.stdin.setRawMode(false)
				}

				if (process.stderr.isTTY) {
					process.stderr.write(SHOW_CURSOR)
				}

				removeStagingDirectory(staging)
				process.exit(128 + constants.signals[signal])
			},
		]),
	)
}

function handleSignals(handled: boolean, session: WatchSession): void {
	if (handled === session.handlingSignals) {
		return
	}

	session.handlingSignals = handled

	for (let [signal, stop] of session.stopOnSignal) {
		if (handled) {
			process.on(signal, stop)
		} else {
			process.off(signal, stop)
		}
	}
}

function restoreStdout(session: WatchSession): void {
	if (session.restoreStdout !== null) {
		session.restoreStdout()
		session.restoreStdout = null
	}
}

// The events of the given entries, in their order. Over every entry they make
// the report. Over one cycle's entries they are what the store writes act on,
// since earlier cycles' writes are on disk already.
function eventsOf(
	entries: Array<string>,
	session: WatchSession,
): Array<TestEvent> {
	let events: Array<TestEvent> = []

	for (let inputFileName of entries) {
		events.push(...(session.eventsByEntry.get(inputFileName) ?? []))
	}

	return events
}

function recordGraphs(result: CompilationResult, session: WatchSession): void {
	for (let outcome of result.outcomes) {
		session.dependents.record(
			outcome.inputFileName,
			outcome.modules.map((module) => module.fileName),
		)

		for (let module of outcome.modules) {
			session.sources.set(module.fileName, module.sourceText)
		}
	}
}

async function rediscover(session: WatchSession): Promise<void> {
	if (session.stopped) {
		return
	}

	// Remembered, since nothing else would ever notice a file written while
	// a cycle runs.
	if (session.running) {
		session.searchAgain = true

		return
	}

	let { inputFileNames } = session
	let found = await findTestFiles(
		session.context,
		session.command,
		session.files,
		session.contracts,
	)
	let added = found.filter((fileName) => !inputFileNames.includes(fileName))
	let removed = inputFileNames.filter((fileName) => !found.includes(fileName))

	if (added.length === 0 && removed.length === 0) {
		return
	}

	for (let fileName of removed) {
		session.bundles.delete(fileName)
		session.eventsByEntry.delete(fileName)
		session.claims.delete(fileName)
	}

	session.inputFileNames = found

	await cycle(added, session)
}

// One turn of the session: compile what changed, load it, run what must
// run, and reprint the report. A change during a cycle waits for it to end.
async function cycle(
	targets: Array<string>,
	session: WatchSession,
): Promise<void> {
	if (session.stopped) {
		return
	}

	if (session.running) {
		for (let target of targets) {
			session.pending.add(target)
		}

		return
	}

	session.running = true

	// A handler only runs once the thread is free, and a cycle compiles and
	// runs tests on it. So until its report, a cycle leaves each signal its
	// default action. The turn first lets a signal already caught run.
	await new Promise((resolve) => setImmediate(resolve))
	handleSignals(false, session)
	session.cycles += 1

	let started = performance.now()
	let compilation = await compileTargets(targets, session)

	if (!session.context.options.json) {
		openReport(
			session.context,
			session.inputFileNames.length,
			session.cycles,
		)
	}

	if (compilation !== null) {
		recordGraphs(compilation, session)
		await session.watcher.watch([
			...session.inputFileNames.map((fileName) => path.resolve(fileName)),
			...session.dependents.files(),
		])
	}

	// stdout carries the events or the report, so what a Module prints as it
	// loads goes to stderr until the run ends.
	session.restoreStdout = redirectStdout()

	try {
		await testAndReport(targets, compilation, started, session)
	} finally {
		restoreStdout(session)
		handleSignals(true, session)
		session.running = false
	}

	if (session.pending.size > 0) {
		let next = [...session.pending]

		session.pending.clear()

		await cycle(next, session)

		return
	}

	if (session.searchAgain) {
		session.searchAgain = false

		await rediscover(session)
	}
}

// Compiles the targets that are still entries, or nothing when none is.
async function compileTargets(
	targets: Array<string>,
	session: WatchSession,
): Promise<CompilationResult | null> {
	let compiled = targets.filter((target) =>
		session.inputFileNames.includes(target),
	)

	if (compiled.length === 0) {
		return null
	}

	return runCompilation(
		session.context,
		{ ...session.plan, inputFileNames: compiled },
		{ cacheOutput: true, sourcemapMode: "inline" },
	)
}

// The part of a cycle that runs with stdout redirected. It loads what compiled,
// runs the suites that must run, writes the stores and prints the report.
async function testAndReport(
	targets: Array<string>,
	compilation: CompilationResult | null,
	started: number,
	session: WatchSession,
): Promise<void> {
	let { context, filters } = session
	// A cycle that compiled nothing reuses the last cycle's bundles, so it is
	// warm.
	let cacheWarm = (compilation?.outcomes ?? []).every(
		(outcome) => outcome.cached,
	)
	let broken = await loadCompiled(compilation, session)
	let suites = claimRegistries(
		session.inputFileNames.flatMap((fileName) => {
			let bundle = session.bundles.get(fileName)

			return bundle === undefined ? [] : [bundle]
		}),
	)
	let toRun = await suitesToRun(suites, targets, session)

	for (let suite of toRun) {
		session.eventsByEntry.set(suite.inputFileName, [])
	}

	let { stored, baselines, corpus } = await readStores(session)
	let { matched } = await runSuites(
		suites,
		toRun,
		filters,
		(event, suite) => {
			if (suite !== null) {
				session.eventsByEntry.get(suite.inputFileName)?.push(event)
			}

			if (context.options.json) {
				session.writeEvent(`${JSON.stringify(event)}\n`)
			}
		},
		{
			coverage: context.options.coverage,
			snapshots: { stored, update: context.options.update },
			// A fresh seed per cycle, so a property that fails only sometimes
			// is not hidden. `--seed` pins it.
			properties: {
				seed: context.options.seed ?? randomSeed(),
				cases: context.options.cases,
				counterexamples: corpus.stores,
			},
			benchmarks: baselines,
		},
	)

	reportUnmatchedFilter(context, filters.filter, matched)

	// Module output is done, so stdout returns to the report. What tests
	// wrote was captured by the runtime.
	restoreStdout(session)

	// Over every entry's events, so the report and coverage describe the
	// whole project rather than the save.
	let events = eventsOf(session.inputFileNames, session)
	let run = {
		...collectTestRun(events),
		duration: performance.now() - started,
	}
	let coverage = context.options.coverage
		? collectCoverage(events)
		: emptyCoverage
	// Only this cycle's events are written to the stores.
	let cycled = eventsOf(
		toRun.map((suite) => suite.inputFileName),
		session,
	)
	let { written, recorded } = await writeStores(
		cycled,
		{ stored, baselines, corpus },
		session,
	)

	printCompileProblems(compilation, broken, context)

	// Before the cycle says it has ended, so that a signal sent
	// on seeing that finds the handler there.
	handleSignals(true, session)

	if (context.options.json) {
		writeRunEnd(run, session)
	} else {
		printReport(context, run, session.sources, {
			coverage,
			snapshots: written,
			cacheWarm,
			baselines: recorded,
		})
		printFooter(context)
	}

	// The coverage file is written under `--json` too.
	await writeCoverageReport(context, coverage)
}

// Loads every entry that compiled into the cycle's own staging directory, and
// returns the entries that did not compile.
async function loadCompiled(
	compilation: CompilationResult | null,
	session: WatchSession,
): Promise<Array<string>> {
	let broken: Array<string> = []
	let toLoad: Array<{ inputFileName: string; bundle: string }> = []

	for (let outcome of compilation?.outcomes ?? []) {
		if (!outcome.ok || outcome.outputFileName === null) {
			// An entry that would not compile keeps its last events, and
			// its Diagnostics print above the tree.
			broken.push(outcome.inputFileName)

			continue
		}

		toLoad.push({
			inputFileName: outcome.inputFileName,
			bundle: outcome.outputFileName,
		})
	}

	// One call per cycle, into the cycle's own directory. Staging is
	// numbered within a call, and `import()` caches by URL, so two calls
	// into one directory would load the first bundle twice.
	let loaded = await loadBundles(
		path.join(session.staging, String(session.cycles)),
		toLoad,
	)

	for (let { inputFileName } of toLoad) {
		let bundle = loaded.find((each) => each.inputFileName === inputFileName)

		if (bundle === undefined) {
			session.bundles.delete(inputFileName)
			session.eventsByEntry.delete(inputFileName)

			continue
		}

		session.bundles.set(inputFileName, bundle)
	}

	return broken
}

// What the change reached and every suite whose claim moved, or
// everything once the session's focus changes.
async function suitesToRun(
	suites: Array<LoadedSuite>,
	targets: Array<string>,
	session: WatchSession,
): Promise<Array<LoadedSuite>> {
	let toRun = suites.filter(
		(suite) =>
			targets.includes(suite.inputFileName) ||
			session.claims.get(suite.inputFileName) !== claimedIds(suite),
	)

	for (let suite of suites) {
		session.claims.set(suite.inputFileName, claimedIds(suite))
	}

	let focusedNow = await holdsFocus(suites, session.filters.bench)

	// The kept events have no `run-start`, so focus is remembered apart.
	if (focusedNow !== session.focused && session.cycles > 1) {
		toRun = suites
	}

	session.focused = focusedNow

	return toRun
}

// The stores are read every cycle: another terminal or an editor may
// change them, and a cycle must see the counterexample the last one
// wrote.
async function readStores(session: WatchSession) {
	let { sources } = session
	let stored = await readSnapshots(sources.keys())
	let baselines = session.context.options.bench
		? await readBenchmarks(sources.keys())
		: {}
	let corpus = await readCorpus(sources.keys())

	for (let entry of corpus.unreadable) {
		warn(session.context, entry.problem)
	}

	return { stored, baselines, corpus }
}

// Writes what this cycle's events change in the stores, and warns about every
// write that failed.
async function writeStores(
	cycled: Array<TestEvent>,
	stores: Awaited<ReturnType<typeof readStores>>,
	session: WatchSession,
) {
	let written = await writeSnapshots({
		snapshots: collectSnapshots(cycled),
		sources: session.sources,
		stored: stores.stored,
		inline: async () =>
			(await import("@essence-lang/formatter/snapshots"))
				.writeInlineSnapshots,
	})
	let kept = await writeCorpus({
		corpus: stores.corpus,
		...collectCorpusChanges(cycled),
	})
	let recorded = await writeBenchmarks({
		benchmarks: collectBenchmarks(cycled),
		stored: stores.baselines,
	})

	for (let problem of [
		...written.problems,
		...recorded.problems,
		...kept.problems,
	]) {
		warn(session.context, problem)
	}

	return { written, recorded }
}

// Compile Diagnostics go to stderr even under `--json`, since they
// are not events.
function printCompileProblems(
	compilation: CompilationResult | null,
	broken: Array<string>,
	context: CLIContext,
): void {
	if (compilation !== null) {
		let reported = compilation.outcomes.some(
			(outcome) => outcome.diagnostics.length > 0,
		)

		// Apart from the header, which no event stream has.
		if (reported && !context.options.json) {
			context.terminal.err("")
		}

		printDiagnostics(context, compilation)
	}

	for (let entry of broken) {
		warn(context, `${entry} did not compile — showing the last run`)
	}
}

function writeRunEnd(run: TestRun, session: WatchSession): void {
	session.writeEvent(
		`${JSON.stringify({
			schema: 1,
			kind: "run-end",
			passed: run.counts.passed,
			failed: run.counts.failed,
			skipped: run.counts.skipped,
			deselected: run.counts.notFocused + run.counts.deselected,
			duration: run.duration,
			focused: run.focused,
		})}\n`,
	)
}

// Waits for `q` or Ctrl+C, then ends the session with success.
function untilQuit(session: WatchSession): Promise<number> {
	let { capabilities, terminal } = session.context

	return new Promise<number>((resolve) => {
		let onKey = (chunk: Buffer) => {
			pressKey(chunk.toString(), session, () => {
				void quit()
			})
		}

		let quit = async () => {
			session.stopped = true
			session.watcher.close()

			if (capabilities.keys) {
				process.stdin.setRawMode(false)
				process.stdin.pause()
			}

			process.stdin.off("data", onKey)
			await session.plan.dispatcher.dispose()
			await rm(session.staging, { recursive: true, force: true })
			terminal.out("")
			resolve(EXIT_SUCCESS)
		}

		// Raw mode delivers single keypresses without return. It also delivers
		// Ctrl+C as data rather than as a signal, so `pressKey` handles it.
		if (capabilities.keys) {
			process.stdin.setRawMode(true)
			process.stdin.resume()
			process.stdin.on("data", onKey)
		}
	})
}

function pressKey(key: string, session: WatchSession, quit: () => void): void {
	if (key === "q" || key === CTRL_C) {
		quit()

		return
	}

	if (key === "r") {
		void cycle(session.inputFileNames, session)

		return
	}

	// While stdout is redirected the escape codes would go to stderr, which may
	// be a pipe, and would clear what the running cycle has printed.
	if (key === "c" && session.restoreStdout === null) {
		clearScreen(session.context.terminal.stdout)
		printFooter(session.context)
	}
}
