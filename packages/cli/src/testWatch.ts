import { mkdir, rm } from "node:fs/promises"
import { constants } from "node:os"
import * as path from "node:path"

import { removeStagingDirectory } from "@essence-lang/compiler/testing"
import { randomSeed, type TestEvent } from "@essence-lang/runtime/Testing"

import { EXIT_SUCCESS } from "./actions"
import { compareBenchmarks, testWords } from "./benchmarkReport"
import type { CommandSpec } from "./commands"
import {
	type CompilationPlan,
	type CompilationResult,
	planCompilation,
	printDiagnostics,
	runCompilation,
} from "./compile"
import type { CLIContext } from "./context"
import { coverageOfRun, coverageTotalEvent } from "./coverageMinimum"
import { searchForTestFiles, type TestSearch } from "./discovery"
import { attributeDiagnostics, type CompileOutcome } from "./pipeline"
import {
	pluralise,
	renderChangeLine,
	renderNotCompiled,
	verdicts,
} from "./report"
import { redirectOutput, redirectStdout } from "./running"
import { createStagingDirectory } from "./staging"
import { createOwnTerminal } from "./terminal"
import {
	claimRegistries,
	drawsRows,
	holdsFocus,
	isNarrowed,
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
import { type PlannedTest, TestProgress, testsIn } from "./testProgress"
import {
	collectBenchmarks,
	collectCorpusChanges,
	collectSnapshots,
	collectTestRun,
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
	createWatchDisplay,
	type KeyInput,
	readKeys,
	timestamp,
	type WatchDisplay,
} from "./watchDisplay"
import {
	createDependentsIndex,
	createPendingWork,
	createSourceWatcher,
	type DependentsIndex,
	type PendingWork,
	type Reach,
	type SourceWatcher,
} from "./watcher"
import {
	createSessionRecord,
	type SessionRecord,
	testResult,
} from "./watchState"

// `essence test --watch` stays up and reruns the entries a change reached, found
// from the last compile's module graphs as `esc watch` does. A rerun replaces
// its entry's events, and the report folds every entry's, so the tree shows
// every test.

// Before anything else a cycle prints, so a terminal shows one cycle's output
// whole. The header fills the wait while the tests run. The first cycle clears
// nothing, since the warnings about `essence.json` are above it.
function openReport({ entries, changed }: Reach, session: WatchSession): void {
	let { context, cycles, display, inputFileNames } = session
	let { options, palette, report, terminal, theme } = context

	if (session.isOpen || options.json) {
		return
	}

	session.isOpen = true
	// The next picture has the header and whatever is drawn under it.
	terminal.live.hold(() => {
		display.hide()

		if (cycles > 1) {
			display.clear(terminal.stdout)
		}

		terminal.out("")
		terminal.out(
			`  ${palette.strong(
				`${context.programName} test`,
			)} ${palette.chrome(theme.symbols.bullet)} ${palette.context(
				pluralise(inputFileNames.length, "file"),
			)}  ${palette.chrome(timestamp())}`,
		)

		if (changed.length > 0 && !options.quiet) {
			terminal.out(
				renderChangeLine(changed, entries, report, "re-running"),
			)
		}
	})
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
	// The paths the command was given.
	files: Array<string>
	filters: TestFilters
	plan: CompilationPlan
	// Looks for the test files, as when a file appears.
	search: () => Promise<TestSearch & { since: number }>
	// One staging root per session, with a fresh directory per cycle. See
	// `loadBundles`.
	staging: string
	// Bound before any cycle redirects stdout, so events always reach it.
	writeEvent: (text: string) => void
	inputFileNames: Array<string>
	dependents: DependentsIndex
	watcher: SourceWatcher
	display: WatchDisplay
	// How each entry last compiled.
	compiles: SessionRecord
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
	// Whether the header of the running cycle's report is on the screen, and the
	// report itself is not.
	isOpen: boolean
	// What the running cycle draws.
	progress: TestProgress | null
	// Puts back what the code of the project writes to, where that is redirected.
	restoreOutput: () => void
	// What a change reached while a cycle ran.
	pending: PendingWork
	// Whether the project is being searched for test files.
	searching: boolean
	// Whether a file appeared while a cycle or a search ran.
	searchAgain: boolean
	// The keys, once the first run has ended.
	input: KeyInput | null
	// Aborted when the session ends, which ends the progress of a compile too.
	ended: AbortController
	stopOnSignal: Map<StopSignal, () => void>
	handlingSignals: boolean
}

export async function runTestWatch(
	invoked: CLIContext,
	command: CommandSpec,
	files: Array<string>,
): Promise<number> {
	// The tests run in this process, so its streams are theirs for a while.
	let terminal = createOwnTerminal()
	let context: CLIContext = {
		...invoked,
		terminal,
		report: { ...invoked.report, terminal },
	}
	let { configuration } = context
	let filters: TestFilters = resolveFilters(
		context.options,
		configuration.test.skipTags,
	)
	let contracts = resolveContracts(
		context.options,
		configuration.test.contracts,
	)
	let writeEvent = process.stdout.write.bind(process.stdout)
	let search = async () => {
		let since = Date.now()
		let found = await searchForTestFiles(files, command, {
			programName: context.programName,
			root: configuration.root,
			exclude: configuration.exclude,
			contracts,
		})

		return { ...found, since }
	}
	let found = await search()
	let inputFileNames = found.tests
	let plan = await planCompilation(context, command, inputFileNames, {
		emit: true,
		cacheOutput: true,
		tests: true,
		contracts,
		discovered: true,
	})
	let staging = await createStagingDirectory("essence-test-watch-")
	let display = createWatchDisplay(context, {
		command: "test",
		words: verdicts.test,
		again: "re-run",
		log: terminal.out,
	})
	let hasWarned = false
	let session: WatchSession = {
		context,
		files,
		filters,
		plan,
		search,
		staging,
		writeEvent,
		inputFileNames,
		dependents: createDependentsIndex(),
		watcher: createSourceWatcher({
			onChange: (changed) => {
				let reach = session.dependents.reachOf(changed)

				if (reach.entries.length > 0) {
					void cycle(reach, session)
				}

				// A file that no entry reaches may hold tests now.
				if (reach.changed.length < changed.length) {
					void rediscover(session)
				}
			},
			// Activity no watched file accounts for may be a new source, so the
			// project is searched again.
			onActivity: () => {
				void rediscover(session)
			},
			onError: (directory, error) => {
				// What stops one often stops thousands, such as a limit of the system.
				if (hasWarned) {
					return
				}

				hasWarned = true
				warn(
					context,
					`Could not watch ${directory}: ${
						error instanceof Error ? error.message : String(error)
					}`,
				)
			},
		}),
		display,
		compiles: createSessionRecord(),
		bundles: new Map(),
		eventsByEntry: new Map(),
		claims: new Map(),
		sources: new Map(),
		cycles: 0,
		focused: false,
		running: false,
		isOpen: false,
		progress: null,
		restoreOutput: () => {},
		pending: createPendingWork(),
		searching: false,
		searchAgain: false,
		input: null,
		ended: new AbortController(),
		stopOnSignal: signalStoppers(context, staging, display),
		handlingSignals: false,
	}

	// A timer that a test left behind may write at any time. So on a screen that is
	// redrawn, everything the project writes goes above the live lines for good.
	if (display.isLive) {
		session.restoreOutput = redirectOutput((text, stream) => {
			terminal.live.print(
				text,
				stream === "stdout" && !session.running
					? terminal.stdout
					: terminal.stderr,
			)
		})
	}

	// A file may have been written before its directory was watched. The first report
	// does not wait for that.
	session.searchAgain = await session.watcher.watch(inputFileNames, found)
	await cycle({ entries: inputFileNames, changed: [] }, session)

	return untilQuit(session)
}

// A warning line on stderr, shaped like every other warning the command prints.
function warn(context: CLIContext, message: string): void {
	let { palette, terminal, theme } = context

	terminal.err(
		`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(message)}`,
	)
}

// Pins the status line. Most reports end in a blank line of their own.
function showStatus({ context, display, input }: WatchSession): void {
	if (input !== null) {
		display.show({ gap: context.options.quiet })
	}
}

// A signal ends the session at once, with the status a shell reports
// for it. While the session waits, a handler removes the staging first; while
// it compiles or runs tests, the next session's sweep does.
function signalStoppers(
	context: CLIContext,
	staging: string,
	display: WatchDisplay,
): Map<StopSignal, () => void> {
	return new Map(
		(["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => [
			signal,
			() => {
				if (context.capabilities.keys) {
					process.stdin.setRawMode(false)
				}

				display.end()
				removeStagingDirectory(staging)
				process.exit(128 + constants.signals[signal])
			},
		]),
	)
}

// Whether the session reacts to the keys and the signals. Neither reaches it while the
// thread is busy, so a test that never ends could not be stopped. Without them, the
// terminal turns Ctrl+C into a signal, and that ends the process at once.
function listen(handled: boolean, session: WatchSession): void {
	if (handled === session.handlingSignals) {
		return
	}

	if (handled) {
		session.input?.resume()
	} else {
		session.input?.pause()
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

// The test files there are now. Every directory of the search is watched, since a new
// test file may appear in any of them.
async function searchAndWatch({
	search,
	watcher,
}: WatchSession): Promise<Array<string>> {
	let found = await search()

	// A file may have been written into a new directory before it was watched.
	while (await watcher.watch([], found)) {
		found = await search()
	}

	return found.tests
}

async function rediscover(session: WatchSession): Promise<void> {
	if (session.ended.signal.aborted) {
		return
	}

	// Remembered, since nothing else would ever notice a file written while
	// a cycle or a search runs.
	if (session.running || session.searching) {
		session.searchAgain = true

		return
	}

	session.searching = true

	let found: Array<string>

	try {
		found = await searchAndWatch(session)
	} finally {
		session.searching = false
	}

	let { inputFileNames } = session
	let added = found.filter((fileName) => !inputFileNames.includes(fileName))
	let removed = inputFileNames.filter((fileName) => !found.includes(fileName))

	if (added.length === 0 && removed.length === 0) {
		// A cycle that started meanwhile searches again itself.
		if (session.searchAgain && !session.running) {
			session.searchAgain = false

			await rediscover(session)
		}

		return
	}

	for (let fileName of removed) {
		session.bundles.delete(fileName)
		session.eventsByEntry.delete(fileName)
		session.claims.delete(fileName)
		session.compiles.forget(fileName)
	}

	session.inputFileNames = found

	await cycle({ entries: added, changed: added }, session)
}

function restoreLog(session: WatchSession): void {
	if (!session.display.isLive) {
		session.restoreOutput()
		session.restoreOutput = () => {}
	}
}

// One turn of the session: compile what changed, load it, run what must
// run, and reprint the report. A change during a cycle waits for it to end.
async function cycle(reach: Reach, session: WatchSession): Promise<void> {
	if (session.ended.signal.aborted) {
		return
	}

	if (session.running) {
		session.pending.add(reach)

		return
	}

	session.running = true

	// The compile and the tests keep the thread busy, unless workers compile. The turn
	// first lets a key or a signal that is there already have its effect.
	await new Promise((resolve) => setImmediate(resolve))

	if (session.ended.signal.aborted) {
		return
	}

	if (session.plan.dispatcher.groups === null) {
		listen(false, session)
	}

	session.cycles += 1

	let started = performance.now()
	let progress = await createProgress(reach, session)

	session.progress = progress
	progress.start()

	try {
		let compilation = await compileTargets(reach.entries, session)

		// The session may have ended during the compile.
		if (session.ended.signal.aborted) {
			return
		}

		progress.endCompile()
		listen(false, session)
		openReport(reach, session)

		if (compilation !== null) {
			session.compiles.record(compilation.outcomes)
			recordGraphs(compilation, session)
			await session.watcher.watch([
				...session.inputFileNames.map((fileName) =>
					path.resolve(fileName),
				),
				...session.dependents.files(),
			])
		}

		// In a log, stdout is for the report or the events. What the project's code prints
		// goes to stderr until its tests have run.
		if (!session.display.isLive) {
			session.restoreOutput = redirectStdout()
		}

		await testAndReport(
			reach.entries,
			compilation,
			progress,
			started,
			session,
		)
	} finally {
		restoreLog(session)
		progress.stop()
		session.progress = null
		session.isOpen = false
		session.running = false
		listen(true, session)
	}

	let next = session.pending.take()

	if (next !== null) {
		await cycle(next, session)

		return
	}

	if (session.searchAgain) {
		session.searchAgain = false

		await rediscover(session)
	}
}

// The rows of a report beside the list of its tests. They are the header, the change, the
// counts, the status line and the blank lines between them.
const REPORT_ROWS = 10

// The live output of a cycle. Its rows stand for every file of the session, as those
// of the report do.
async function createProgress(
	{ entries, changed }: Reach,
	session: WatchSession,
): Promise<TestProgress> {
	let { context, display, filters, inputFileNames } = session
	let hasRows =
		display.isLive &&
		!context.options.quiet &&
		inputFileNames.length > 0 &&
		(await drawsRows(context, inputFileNames, filters, REPORT_ROWS))

	return new TestProgress(context, inputFileNames, {
		hasRows,
		heading: null,
		compiles: entriesAmong(entries, session),
		earlier: inputFileNames.flatMap((fileName) =>
			testsIn(fileName, session.eventsByEntry.get(fileName) ?? []),
		),
		notCompiled: session.compiles
			.broken()
			.map((outcome) => outcome.inputFileName)
			.filter((fileName) => !entries.includes(fileName)),
		isInWorkers: session.plan.dispatcher.groups !== null,
		// The blank line and the status line.
		below: hasRows ? 2 : 0,
		// Rows stand under the header. A single line is drawn under the last report, so that
		// it stays readable until the tests run.
		onShow: hasRows
			? () => openReport({ entries, changed }, session)
			: undefined,
	})
}

// The targets that are still entries.
function entriesAmong(
	targets: Array<string>,
	{ inputFileNames }: WatchSession,
): Array<string> {
	return targets.filter((target) => inputFileNames.includes(target))
}

// Compiles the targets that are still entries, or nothing when none is.
async function compileTargets(
	targets: Array<string>,
	session: WatchSession,
): Promise<CompilationResult | null> {
	let compiled = entriesAmong(targets, session)

	// A session that has ended has removed its staging already.
	if (compiled.length === 0 || session.ended.signal.aborted) {
		return null
	}

	let held = path.join(session.staging, String(session.cycles))

	await mkdir(held)

	return runCompilation(
		session.context,
		{ ...session.plan, inputFileNames: compiled },
		{
			holdIn: held,
			sourcemapMode: "inline",
			// A tool that reads the JSON gets every error.
			foldsFollowOn: !session.context.options.json,
			signal: session.ended.signal,
			observer: session.progress ?? undefined,
		},
	)
}

// Loads what compiled, runs the suites that must run, writes the stores and prints the
// report.
async function testAndReport(
	targets: Array<string>,
	compilation: CompilationResult | null,
	progress: TestProgress,
	started: number,
	session: WatchSession,
): Promise<void> {
	let { context, filters } = session
	// A cycle that compiled nothing reuses the last cycle's bundles, so it is
	// warm.
	let cacheWarm = (compilation?.outcomes ?? []).every(
		(outcome) => outcome.cached,
	)
	await loadCompiled(compilation, session)

	let broken = session.compiles.broken()
	let isBroken = (inputFileName: string): boolean =>
		broken.some((outcome) => outcome.inputFileName === inputFileName)
	let suites = claimRegistries(
		session.inputFileNames.flatMap((fileName) => {
			let bundle = session.bundles.get(fileName)

			return bundle === undefined ? [] : [bundle]
		}),
	)
	// The bundle of a file that no longer compiles is an old one, so its tests do
	// not run again.
	let toRun = await suitesToRun(
		suites,
		targets.filter((target) => !isBroken(target)),
		session,
	)

	for (let suite of toRun) {
		session.eventsByEntry.set(suite.inputFileName, [])
	}

	let { stored, baselines, corpus } = await readStores(session)
	let { matched } = await runSuites(
		suites,
		toRun,
		filters,
		(event, suite) => {
			progress.event(event)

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
			// The rows of the entries that do not run again keep their results.
			onPlan: (tests) => {
				let planned = Map.groupBy(tests, (test) => test.entry)

				progress.plan(
					session.inputFileNames.flatMap(
						(fileName): Array<PlannedTest> =>
							planned.get(fileName) ??
							testsIn(
								fileName,
								session.eventsByEntry.get(fileName) ?? [],
							),
					),
				)
			},
		},
	)

	reportUnmatchedFilter(context, filters.filter, matched)

	// Module output is done, so stdout returns to the report. What tests
	// wrote was captured by the runtime.
	restoreLog(session)

	// Over every entry's events, so the report and coverage describe the
	// whole project rather than the save.
	let events = eventsOf(session.inputFileNames, session)
	let run = {
		...collectTestRun(events),
		duration: performance.now() - started,
	}
	// What the sources say as they are now, without the results that are only kept
	// for a file that does not compile.
	let current = {
		...collectTestRun(
			eventsOf(
				session.inputFileNames.filter(
					(fileName) => !isBroken(fileName),
				),
				session,
			),
		),
		duration: run.duration,
	}
	let coverage = coverageOfRun(events, context, {
		files: session.files,
		isFocused: session.focused,
		hasBroken: broken.length > 0,
	})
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

	let result = {
		words: testWords(current, {
			recorded: recorded.recorded,
			hasOtherFailure: broken.length > 0,
		}),
		// Coverage that is too low brings words of its own.
		...testResult(
			current.counts,
			session.compiles.state(),
			coverage?.check.result === "short",
		),
	}

	let problems = (): void =>
		printCompileProblems(compilation, broken, session)

	if (context.options.json) {
		problems()
	}

	// Before the cycle says it has ended, so that a key or a signal sent
	// on seeing that finds the session there.
	listen(true, session)

	let finish = (printed: number): void => {
		if (context.options.json) {
			// As the other events do, they cover the files that ran this time.
			for (let comparison of compareBenchmarks(collectTestRun(cycled))) {
				session.writeEvent(`${JSON.stringify(comparison)}\n`)
			}

			if (coverage !== null) {
				session.writeEvent(
					`${JSON.stringify(coverageTotalEvent(coverage.check))}\n`,
				)
			}

			writeRunEnd(current, session)
		} else if (session.inputFileNames.length === 0) {
			printNoTests(session)
		} else {
			printReport(context, run, session.sources, {
				coverage: coverage && {
					...coverage,
					isOnlyFault: result.words === verdicts.coverage,
				},
				snapshots: written,
				cacheWarm,
				baselines: recorded,
				notCompiled: broken.map((outcome) => outcome.inputFileName),
				around: REPORT_ROWS,
				earlier: ranIn(run) - ranIn(current),
				problems,
				// What was drawn decides, so that the rows can stay where they are.
				reporter:
					progress.hasRows === true
						? "files"
						: context.options.reporter,
				files: isNarrowed(filters) ? null : session.inputFileNames,
				printed,
				isLog: true,
				// The badge of a session is in the status line under its log.
				verdict: session.display.isLive ? null : result.verdict,
			})
		}

		// The session may have ended while the tests ran.
		if (!session.ended.signal.aborted) {
			session.display.record(result)
			showStatus(session)
		}
	}

	progress.replace(finish)

	// The coverage file is written under `--json` too.
	await writeCoverageReport(context, coverage?.summary ?? null)
}

function ranIn({ counts }: TestRun): number {
	return counts.passed + counts.failed
}

// Loads every entry that compiled.
async function loadCompiled(
	compilation: CompilationResult | null,
	session: WatchSession,
): Promise<void> {
	let toLoad: Array<{ inputFileName: string; bundle: string }> = []

	for (let outcome of compilation?.outcomes ?? []) {
		if (!outcome.ok || !outcome.heldFileName) {
			// It keeps its last events, and its Diagnostics print above the tree.
			continue
		}

		toLoad.push({
			inputFileName: outcome.inputFileName,
			bundle: outcome.heldFileName,
		})
	}

	let loaded = await loadBundles(toLoad)

	for (let { inputFileName } of toLoad) {
		let bundle = loaded.find((each) => each.inputFileName === inputFileName)

		if (bundle === undefined) {
			session.bundles.delete(inputFileName)
			session.eventsByEntry.delete(inputFileName)

			continue
		}

		session.bundles.set(inputFileName, bundle)
	}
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

// Why files do not compile, for every file where that is so. A run clears the
// screen, so it also repeats the errors of those that it did not compile again.
// They go to stderr even under `--json`, since they are not events. A stream
// keeps what it was given, so nothing is repeated there.
function printCompileProblems(
	compilation: CompilationResult | null,
	broken: Array<CompileOutcome>,
	{ context, eventsByEntry }: WatchSession,
): void {
	let compiled = compilation?.outcomes ?? []
	let shown = context.options.json
		? compiled
		: attributeDiagnostics([
				...compiled,
				...broken.filter((outcome) => !compiled.includes(outcome)),
			])

	// Apart from the header, which no event stream has.
	if (
		!context.options.json &&
		shown.some((outcome) => !outcome.ok || outcome.diagnostics.length > 0)
	) {
		context.terminal.err("")
	}

	printDiagnostics(context, { outcomes: shown })

	for (let outcome of shown) {
		if (!outcome.ok) {
			let hasResults =
				(eventsByEntry.get(outcome.inputFileName) ?? []).length > 0

			context.terminal.err(
				renderNotCompiled(
					outcome,
					hasResults
						? "showing the last run"
						: "its tests did not run",
					context.report,
				),
			)
		}
	}
}

function printNoTests({ context, display, files }: WatchSession): void {
	if (context.options.quiet) {
		return
	}

	context.terminal.out("")
	context.terminal.out(
		renderNoTests(files, context.report, {
			// The badge of a session is in the status line under its log.
			hasBadge: !display.isLive,
			isWaiting: true,
		}),
	)
	context.terminal.out("")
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
	let { context, display, ended } = session
	let { terminal } = context

	return new Promise<number>((resolve) => {
		let quit = async () => {
			if (ended.signal.aborted) {
				return
			}

			ended.abort()
			session.watcher.close()
			session.progress?.stop()
			display.end()
			session.restoreOutput()
			session.input?.end()
			await session.plan.dispatcher.dispose()
			await rm(session.staging, { recursive: true, force: true })
			resolve(EXIT_SUCCESS)
		}

		// The first run has ended, and only now the keys work.
		session.input = readKeys(context, {
			quit: () => {
				void quit()
			},
			again: () => {
				void cycle(
					{ entries: session.inputFileNames, changed: [] },
					session,
				)
			},
			clear: () => {
				// What a running cycle has printed belongs to its report.
				if (!session.isOpen && !ended.signal.aborted) {
					display.clear(terminal.stdout)
					display.sayReady()
				}
			},
		})

		display.sayReady()
		showStatus(session)
	})
}
