import { mkdir, readFile, rm } from "node:fs/promises"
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
import {
	coverageOfRun,
	coverageTotalEvent,
	narrowsTheProject,
} from "./coverageMinimum"
import { crashesOf, crashEvent, crashForJSON } from "./crash"
import { searchForTestFiles, type TestSearch } from "./discovery"
import { notCompiledEvent } from "./json"
import { type Key, type KeyInput, readKeys } from "./keyInput"
import { LinePrompt } from "./linePrompt"
import { shownPath } from "./paths"
import { attributeDiagnostics, type CompileOutcome } from "./pipeline"
import { createReadingTime, type ReadingTime } from "./readingTime"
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
	runEndEvent,
	runSuites,
	type TestFilters,
	writeCoverageReport,
} from "./test"
import { rememberTestNames } from "./testNames"
import { type PlannedTest, TestProgress, testsIn } from "./testProgress"
import {
	collectBenchmarks,
	collectCorpusChanges,
	collectSnapshots,
	collectTestRun,
	type TestRun,
	readBenchmarks,
	readCorpus,
	readSnapshots,
	renderNoTests,
	writeBenchmarks,
	writeCorpus,
	writeSnapshots,
} from "./testReport"
import {
	renderFilters,
	renderHints,
	renderRunReason,
	renderTestKeys,
	type RunReason,
} from "./testStatus"
import {
	countUntested,
	createUntestedCounts,
	UNCOUNTED,
	type UntestedCounts,
	untestedAmong,
	untestedEvents,
} from "./untestedFiles"
import {
	createWatchDisplay,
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
function openReport(
	{ entries, changed }: Pick<Work, "entries" | "changed">,
	session: WatchSession,
): void {
	let { context, cycles, display, inputFileNames } = session
	let shown = shownEntries(session)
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
				shown.length === inputFileNames.length
					? pluralise(shown.length, "file")
					: `${shown.length} of ${pluralise(inputFileNames.length, "file")}`,
			)}  ${palette.chrome(timestamp())}`,
		)

		if (changed.length > 0 && !options.quiet) {
			terminal.out(
				renderChangeLine(
					changed,
					entriesAmong(entries, session),
					report,
					"re-running",
				),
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

// What a cycle is to do.
type Work = Reach & {
	reason: RunReason
	// What runs besides the entries that are compiled: nothing, every entry, or a few
	// tests by their ids. Their results then take the place of the last ones.
	also?: "all" | Set<string>
	// Whether a snapshot that differs is recorded.
	update?: boolean
	// Whether there is work without any entry: a file that no test reaches was saved,
	// and the coverage counts it.
	recounts?: boolean
}

// One `essence test --watch` session. Its cycles, the watcher's callbacks and
// the key handler all change it, so every step takes it.
type WatchSession = {
	context: CLIContext
	// The paths the command was given.
	files: Array<string>
	// The `t` key changes which tests these name, and `p` which files a run is about.
	filters: TestFilters
	fileFilter: string | null
	plan: CompilationPlan
	// Looks for the test files, as when a file appears.
	search: () => Promise<TestSearch & { since: number }>
	// Every source file of the last search.
	sourceFiles: Array<string>
	// The files that no test reaches, for a coverage run.
	untested: UntestedCounts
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
	// What a change reached while a cycle ran or a line was typed.
	pending: PendingWork
	// Entries that changed while the file filter left them out, so that their bundles
	// are old.
	stale: Set<string>
	// The line that is being typed.
	prompt: { line: LinePrompt; submit: (text: string) => void } | null
	// Whether a save waits for that line.
	isWaiting: boolean
	// Since the last report, or since `u` asked to be pressed again.
	reading: ReadingTime
	// What there is to say about the last key, in the place of the keys.
	notice: string | null
	// What the `f` and `u` keys would run again.
	failed: Set<string>
	differing: Set<string>
	// The sources that the `u` key has just written, which the watcher then reports as
	// changed, and what the status says of it.
	recorded: { sources: Array<string>; reason: RunReason } | null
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

	context.github?.hold()

	let display = createWatchDisplay(context, {
		command: "test",
		words: verdicts.test,
		again: "re-run",
		log: terminal.out,
		// The prompts need a line that is redrawn.
		...(context.capabilities.liveRegion && !context.options.json
			? { below: () => linesBelow(session) }
			: {}),
	})
	let hasWarned = false
	let session: WatchSession = {
		context,
		files,
		filters,
		fileFilter: null,
		plan,
		search,
		sourceFiles: found.files,
		untested: createUntestedCounts((fileNames, observer) =>
			countUntested(context, command, fileNames, {
				contracts,
				observer,
				signal: session.ended.signal,
			}),
		),
		staging,
		writeEvent,
		inputFileNames,
		dependents: createDependentsIndex(),
		watcher: createSourceWatcher({
			onChange: (changed) => {
				let reach = session.dependents.reachOf(changed)

				session.untested.saved(changed)

				if (reach.entries.length > 0) {
					void cycle(workFor(reach, session), session)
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
		stale: new Set(),
		prompt: null,
		isWaiting: false,
		reading: createReadingTime(),
		notice: null,
		failed: new Set(),
		differing: new Set(),
		recorded: null,
		searching: false,
		searchAgain: false,
		input: null,
		ended: new AbortController(),
		stopOnSignal: signalStoppers(staging, () => {
			session.input?.end()
			display.end()
		}),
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
	await cycle(
		{ entries: inputFileNames, changed: [], reason: { kind: "start" } },
		session,
	)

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

// The entries that the file filter lets through, by the rule of `--filter`: the path
// has the text in it as it is written.
function shownEntries({
	fileFilter,
	inputFileNames,
}: WatchSession): Array<string> {
	return fileFilter === null
		? inputFileNames
		: inputFileNames.filter((fileName) =>
				shownPath(fileName)
					.split(path.sep)
					.join("/")
					.includes(fileFilter),
			)
}

// What stands under the status: the line that is typed, or the filters and the keys.
function linesBelow(session: WatchSession): Array<string> {
	let { context, differing, failed, notice, prompt } = session
	let { palette, report, terminal, theme } = context

	if (!context.capabilities.keys) {
		return filterLines(session)
	}

	if (prompt !== null) {
		return [
			prompt.line.render(
				theme,
				palette,
				terminal.width,
				renderHints(
					[
						["enter", "run"],
						["esc", "cancel"],
						...(session.isWaiting
							? [[null, "a save waits"] as [null, string]]
							: []),
					],
					report,
				),
			),
		]
	}

	return [
		...filterLines(session),
		notice === null
			? renderTestKeys(
					{ failed: failed.size, differing: differing.size },
					report,
				)
			: `  ${palette.context(notice)}`,
	]
}

function filterLines({
	context,
	fileFilter,
	filters,
}: WatchSession): Array<string> {
	return filters.filter === null && fileFilter === null
		? []
		: [
				renderFilters(
					{ file: fileFilter, test: filters.filter },
					context.report,
					context.capabilities.keys,
				),
			]
}

// A signal ends the session at once, with the status a shell reports
// for it. While the session waits, a handler removes the staging first; while
// it compiles or runs tests, the next session's sweep does.
function signalStoppers(
	staging: string,
	// Gives the terminal back.
	release: () => void,
): Map<StopSignal, () => void> {
	return new Map(
		(["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => [
			signal,
			() => {
				// Whatever fails on a terminal that is gone, the session ends.
				try {
					release()
				} finally {
					removeStagingDirectory(staging)
					process.exit(128 + constants.signals[signal])
				}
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
		session.input?.prepare()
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
async function searchAndWatch(session: WatchSession): Promise<Array<string>> {
	let { search, watcher } = session
	let found = await search()

	// A file may have been written into a new directory before it was watched.
	while (await watcher.watch([], found)) {
		found = await search()
	}

	session.sourceFiles = found.files

	return found.tests
}

async function rediscover(session: WatchSession): Promise<void> {
	if (session.ended.signal.aborted) {
		return
	}

	// Remembered, since nothing else would ever notice a file written while
	// a cycle or a search runs, or a line is typed.
	if (session.running || session.searching || session.prompt !== null) {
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

	// A line was opened during the search.
	if (session.prompt !== null) {
		session.searchAgain = true

		return
	}

	let { inputFileNames } = session
	let added = found.filter((fileName) => !inputFileNames.includes(fileName))
	let removed = inputFileNames.filter((fileName) => !found.includes(fileName))

	if (added.length === 0 && removed.length === 0) {
		// A cycle that started meanwhile searches again itself.
		if (session.searchAgain && !session.running) {
			session.searchAgain = false

			await rediscover(session)
		} else if (!session.running) {
			await recount(session)
		}

		return
	}

	let before = shownEntries(session)

	for (let fileName of removed) {
		session.stale.delete(fileName)
		session.bundles.delete(fileName)
		session.eventsByEntry.delete(fileName)
		session.claims.delete(fileName)
		session.compiles.forget(fileName)
	}

	session.inputFileNames = found

	let after = shownEntries(session)

	if (
		after.every((fileName) => before.includes(fileName)) &&
		before.every((fileName) => after.includes(fileName))
	) {
		// The filter leaves them out, until it is cleared.
		added.forEach((fileName) => session.stale.add(fileName))

		return
	}

	await cycle(
		{
			entries: added,
			changed: added,
			reason:
				added.length === 0
					? { kind: "removed", removed }
					: { kind: "changed", changed: added },
		},
		session,
	)
}

// Whether the report is about every file of the project, as its coverage then is.
function showsProject({
	context: { configuration, options },
	fileFilter,
	files,
	filters,
	focused,
}: WatchSession): boolean {
	return (
		!focused &&
		filters.filter === null &&
		fileFilter === null &&
		!narrowsTheProject(files, options, configuration)
	)
}

function countsProject(session: WatchSession): boolean {
	return session.context.options.coverage && showsProject(session)
}

function untestedFiles({
	compiles,
	inputFileNames,
	sourceFiles,
	...session
}: WatchSession): Array<string> {
	return untestedAmong(
		sourceFiles,
		inputFileNames.flatMap((name) => session.eventsByEntry.get(name) ?? []),
		compiles.broken(inputFileNames),
	)
}

// Reports again where a file that no test reaches was saved, has appeared or is gone.
async function recount(session: WatchSession): Promise<void> {
	if (!countsProject(session)) {
		return
	}

	let counted = session.untested.files()
	let changed = untestedFiles(session).filter(
		(fileName) => !counted.includes(fileName),
	)
	let removed = counted.filter(
		(fileName) => !session.sourceFiles.includes(fileName),
	)

	if (changed.length + removed.length > 0) {
		await cycle(
			{
				entries: [],
				changed,
				reason:
					changed.length === 0
						? { kind: "removed", removed }
						: { kind: "changed", changed },
				recounts: true,
			},
			session,
		)
	}
}

// Counts what has changed among the files that no test reaches, and forgets those that
// one reaches now or that are gone. A report of fewer files keeps the counts for later.
async function countUntestedFiles(
	progress: TestProgress,
	session: WatchSession,
): Promise<{ all: Array<CompileOutcome>; fresh: Array<CompileOutcome> }> {
	if (!countsProject(session)) {
		return { all: [], fresh: [] }
	}

	let { compiles, inputFileNames, sourceFiles, untested, watcher } = session
	let { all, fresh, gone } = await untested.count(
		untestedFiles(session),
		(total) => progress.counting(total),
	)

	// One that has tests now has the outcome of its entry.
	gone.filter((fileName) => !inputFileNames.includes(fileName)).forEach(
		(fileName) => compiles.forget(fileName),
	)
	compiles.record(fresh)

	// The files of the project are watched already.
	await watcher.watch(
		untested
			.reached()
			.filter((fileName) => !sourceFiles.includes(fileName)),
	)

	return { all, fresh }
}

// The work for a save. A file that the `u` key has just written is saved too, and the
// status goes on to say what was recorded.
function workFor(reach: Reach, session: WatchSession): Work {
	let { recorded } = session

	return {
		...reach,
		reason:
			recorded !== null &&
			reach.changed.length > 0 &&
			reach.changed.every((fileName) =>
				recorded.sources.includes(fileName),
			)
				? recorded.reason
				: { kind: "changed", changed: reach.changed },
	}
}

// Goes on with what waited for a cycle or for a line to end.
async function goOn(session: WatchSession): Promise<void> {
	let next = session.pending.take()

	if (next !== null) {
		await cycle(
			next.changed.length === 0
				? { ...next, reason: { kind: "again" } }
				: workFor(next, session),
			session,
		)

		return
	}

	if (session.searchAgain) {
		session.searchAgain = false

		await rediscover(session)
	}
}

function restoreLog(session: WatchSession): void {
	if (!session.display.isLive) {
		session.restoreOutput()
		session.restoreOutput = () => {}
	}
}

// One turn of the session: compile what changed, load it, run what must
// run, and reprint the report. A change during a cycle waits for it to end.
async function cycle(work: Work, session: WatchSession): Promise<void> {
	if (session.ended.signal.aborted) {
		return
	}

	// The terminal has its usual mode during a run, where nobody could go on typing.
	if (session.running || session.prompt !== null) {
		session.pending.add(work)
		session.isWaiting = session.prompt !== null
		session.display.refresh()

		return
	}

	let shown = shownEntries(session)

	for (let fileName of work.entries) {
		if (!shown.includes(fileName)) {
			session.stale.add(fileName)
		}
	}

	// A save of what the file filter leaves out.
	if (
		work.reason.kind === "changed" &&
		work.recounts !== true &&
		!work.entries.some((fileName) => shown.includes(fileName))
	) {
		await goOn(session)

		return
	}

	session.running = true
	session.notice = null
	session.recorded = null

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
	let progress = await createProgress(work, session)

	session.progress = progress
	progress.start()

	try {
		let compilation = await compileTargets(work.entries, session)

		// The session may have ended during the compile.
		if (session.ended.signal.aborted) {
			return
		}

		progress.endCompile()
		listen(false, session)
		openReport(work, session)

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

		await testAndReport(work, compilation, progress, started, session)
	} finally {
		restoreLog(session)
		progress.stop()
		session.progress = null
		session.isOpen = false
		session.running = false
		listen(true, session)
		session.reading.restart()
		// Only now, since a key is about the run that has ended.
		session.input?.resume()
	}

	await goOn(session)
}

// The rows of a report beside the list of its tests. They are the header, the change, the
// counts, the status line and the blank lines between them, and the keys.
const REPORT_ROWS = 11

function rowsAround(session: WatchSession): number {
	return REPORT_ROWS + filterLines(session).length
}

// The live output of a cycle. Its rows stand for every file of the session, as those
// of the report do.
async function createProgress(
	{ entries, changed }: Work,
	session: WatchSession,
): Promise<TestProgress> {
	let { context, display, filters } = session
	let inputFileNames = shownEntries(session)
	let hasRows =
		display.isLive &&
		!context.options.quiet &&
		inputFileNames.length > 0 &&
		(await drawsRows(context, inputFileNames, filters, rowsAround(session)))

	return new TestProgress(context, inputFileNames, {
		hasRows,
		heading: null,
		compiles: entriesAmong(entries, session),
		earlier: inputFileNames.flatMap((fileName) =>
			testsIn(fileName, session.eventsByEntry.get(fileName) ?? []),
		),
		notCompiled: session.compiles
			.broken(inputFileNames)
			.map((outcome) => outcome.inputFileName)
			.filter((fileName) => !entries.includes(fileName)),
		isInWorkers: session.plan.dispatcher.groups !== null,
		// The blank line, the status line, and the filters and the keys.
		below: hasRows ? 2 + linesBelow(session).length : 0,
		// Rows stand under the header. A single line is drawn under the last report, so that
		// it stays readable until the tests run.
		onShow: hasRows
			? () => openReport({ entries, changed }, session)
			: undefined,
	})
}

// The targets that are still entries, and that the file filter lets through.
function entriesAmong(
	targets: Array<string>,
	session: WatchSession,
): Array<string> {
	let shown = shownEntries(session)

	return targets.filter((target) => shown.includes(target))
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

	compiled.forEach((target) => session.stale.delete(target))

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
	{ also, entries: targets, reason, update = false }: Work,
	compilation: CompilationResult | null,
	progress: TestProgress,
	started: number,
	session: WatchSession,
): Promise<void> {
	let { context, filters } = session
	let shown = shownEntries(session)
	// A cycle that compiled nothing has nothing to say about the cache.
	let cacheWarm =
		compilation?.outcomes.every((outcome) => outcome.cached) ?? false

	await loadCompiled(compilation, session)

	let broken = session.compiles.broken(shown)
	let isBroken = (inputFileName: string): boolean =>
		broken.some((outcome) => outcome.inputFileName === inputFileName)
	let suites = claimRegistries(
		shown.flatMap((fileName) => {
			let bundle = session.bundles.get(fileName)

			return bundle === undefined ? [] : [bundle]
		}),
	)
	let only = also instanceof Set ? also : null

	if (only !== null) {
		suites = suites.map((suite) => narrowedTo(only, suite))
	}

	// The bundle of a file that no longer compiles is an old one, so its tests do
	// not run again.
	let toRun =
		only === null
			? await suitesToRun(
					suites,
					(also === "all" ? shown : targets).filter(
						(target) => !isBroken(target),
					),
					session,
				)
			: suites.filter((suite) => suite.registry.tests.length > 0)
	// What the tests of this cycle say, by the entry.
	let said = new Map<string, Array<TestEvent>>(
		toRun.map((suite) => [suite.inputFileName, []]),
	)

	let { stored, baselines, corpus } = await readStores(session)
	let { matched } = await runSuites(
		suites,
		toRun,
		filters,
		(event, suite) => {
			progress.event(event)

			if (suite !== null) {
				said.get(suite.inputFileName)?.push(event)
			}

			if (context.options.json) {
				session.writeEvent(`${JSON.stringify(event)}\n`)
			}
		},
		{
			coverage: context.options.coverage,
			snapshots: {
				stored,
				update: update || context.options.update,
			},
			// A fresh seed per cycle, so a property that fails only sometimes
			// is not hidden. `--seed` pins it.
			properties: {
				seed: context.options.seed ?? randomSeed(),
				cases: context.options.cases,
				counterexamples: corpus.stores,
			},
			benchmarks: baselines,
			notCompiled: compilation?.outcomes.filter(({ ok }) => !ok),
			// The rows of what does not run again keep their results.
			onPlan: (tests) => {
				let planned = Map.groupBy(tests, (test) => test.entry)
				let byId = new Map(tests.map((test) => [test.id, test]))

				progress.plan(
					shown.flatMap((fileName): Array<PlannedTest> => {
						let runs = planned.get(fileName) ?? []

						return only === null && said.has(fileName)
							? runs
							: testsIn(
									fileName,
									session.eventsByEntry.get(fileName) ?? [],
								).map((test) => byId.get(test.id) ?? test)
					}),
				)
			},
		},
	)

	for (let [fileName, events] of said) {
		session.eventsByEntry.set(
			fileName,
			only === null
				? events
				: withResults(
						session.eventsByEntry.get(fileName) ?? [],
						events,
					),
		)
	}

	if (only === null) {
		await rememberTestNames(
			context.configuration.root,
			toRun.map(({ inputFileName, registry }) => ({
				entry: inputFileName,
				events: said.get(inputFileName) ?? [],
				tags: registry.tests.flatMap((test) => test.entry.tags),
			})),
			{ isWhole: false, broken: [] },
		)
	}

	if (shown.length > 0) {
		reportUnmatchedFilter(context, filters.filter, matched)
	}

	let untested = await countUntestedFiles(progress, session)

	// The session may have ended during the compile.
	if (session.ended.signal.aborted) {
		return
	}

	let uncounted = untested.all.filter(({ ok }) => !ok)

	if (context.options.json) {
		for (let event of [
			...untestedEvents(untested.fresh),
			...untested.fresh.filter(({ ok }) => !ok).map(notCompiledEvent),
		]) {
			session.writeEvent(`${JSON.stringify(event)}\n`)
		}
	}

	// Module output is done, so stdout returns to the report. What tests
	// wrote was captured by the runtime.
	restoreLog(session)

	// Over every entry's events, so the report and coverage describe the
	// whole project rather than the save.
	let events = eventsOf(shown, session)
	let run = {
		...collectTestRun(events),
		duration: performance.now() - started,
	}
	// What the sources say as they are now, without the results that are only kept
	// for a file that does not compile.
	let current = {
		...collectTestRun(
			eventsOf(
				shown.filter((fileName) => !isBroken(fileName)),
				session,
			),
		),
		duration: run.duration,
	}
	let coverage = coverageOfRun(
		[...events, ...untestedEvents(untested.all)],
		context,
		{
			files: session.files,
			leavesOut: !showsProject(session),
			hasBroken: broken.length + uncounted.length > 0,
		},
	)
	// Only this cycle's events are written to the stores.
	let cycled = [...said.values()].flat()
	let { written, recorded } = await writeStores(
		cycled,
		{ stored, baselines, corpus },
		session,
	)

	if (update) {
		let records = collectSnapshots(cycled).filter(
			({ status }) => status === "written",
		)

		reason = {
			kind: "recorded",
			snapshots: written.recorded,
			files: [...new Set(records.flatMap(({ module }) => module ?? []))],
		}
		session.recorded = {
			sources: written.sources.map(({ module }) => module),
			reason,
		}
	}

	// What the keys would run again. The tests of a file that does not compile are old.
	session.failed = new Set(
		current.tests
			.filter((test) => test.state === "failed")
			.map((test) => test.id),
	)
	session.differing = new Set(
		collectSnapshots(
			eventsOf(
				shown.filter((fileName) => !isBroken(fileName)),
				session,
			),
		)
			.filter(({ status }) => status === "mismatched")
			.map(({ id }) => id),
	)

	let result = {
		words: testWords(current, {
			recorded: recorded.recorded,
			hasOtherFailure: broken.length + uncounted.length > 0,
		}),
		// Coverage that is too low brings words of its own.
		...testResult(
			current.counts,
			session.compiles.state([
				...shown,
				...untested.all.map(({ inputFileName }) => inputFileName),
			]),
			coverage?.check.result === "short",
		),
	}

	let problems = (): void =>
		printCompileProblems(
			[
				...(compilation?.outcomes ?? []),
				...untested.fresh.filter(({ ok }) => !ok),
			],
			[...broken, ...uncounted],
			session,
		)

	if (context.options.json) {
		problems()

		let crash = crashForJSON(
			context,
			crashesOf([...(compilation?.outcomes ?? []), ...untested.fresh]),
		)

		if (crash !== null) {
			session.writeEvent(`${crashEvent(crash)}\n`)
		}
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

			session.writeEvent(
				`${JSON.stringify(
					runEndEvent(current, broken.length + uncounted.length),
				)}\n`,
			)
		} else if (shown.length === 0 && untested.all.length === 0) {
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
				uncounted: uncounted.length,
				around: rowsAround(session),
				earlier: ranIn(run) - ranIn(current),
				problems,
				// What was drawn decides, so that the rows can stay where they are.
				reporter:
					progress.hasRows === true
						? "files"
						: context.options.reporter,
				files: isNarrowed(filters) ? null : shown,
				searched: shown.length === 0 ? session.files : null,
				printed,
				isLog: true,
				// The badge of a session is in the status line under its log.
				verdict: session.display.isLive ? null : result.verdict,
				crashes: crashesOf(
					attributeDiagnostics([...broken, ...uncounted]),
				),
			})
		}

		// The session may have ended while the tests ran.
		if (!session.ended.signal.aborted) {
			session.display.record(
				result,
				session.display.isLive
					? renderRunReason(
							reason,
							{ ran: toRun.length, total: shown.length },
							context.report,
						)
					: undefined,
			)
			showStatus(session)
		}
	}

	progress.replace(finish)

	// The coverage file is written under `--json` too.
	await writeCoverageReport(context, coverage?.summary ?? null)
}

// A suite with a few of its tests alone. The others are not left out of the run, which
// would report them anew, but unknown to it.
function narrowedTo(ids: Set<string>, suite: LoadedSuite): LoadedSuite {
	let { byId, modules, tests } = suite.registry

	return {
		...suite,
		registry: {
			modules,
			tests: tests.filter((test) => ids.has(test.entry.id)),
			byId,
		},
	}
}

// What an entry said, with the new results of some of its tests where their last ones
// stood. What belongs to no test, such as the coverage, stays that of the whole run.
function withResults(
	earlier: Array<TestEvent>,
	events: Array<TestEvent>,
): Array<TestEvent> {
	let results = new Map(
		testsIn("", events).map((test) => [test.id, test.earlier]),
	)
	let placed = new Set<string>()

	return earlier.flatMap((event) => {
		let result = "id" in event ? results.get(event.id) : undefined

		if (!("id" in event) || result === undefined) {
			return [event]
		}

		if (placed.has(event.id)) {
			return []
		}

		placed.add(event.id)

		return result
	})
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
// They go to stderr even under `--json`, where a person may read along. A stream
// keeps what it was given, so nothing is repeated there.
function printCompileProblems(
	compiled: Array<CompileOutcome>,
	broken: Array<CompileOutcome>,
	{ context, eventsByEntry, inputFileNames }: WatchSession,
): void {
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
					!inputFileNames.includes(outcome.inputFileName)
						? UNCOUNTED
						: hasResults
							? "showing the last run"
							: "its tests did not run",
					context.report,
				),
			)
		}
	}
}

function printNoTests({
	context,
	display,
	fileFilter,
	files,
	inputFileNames,
}: WatchSession): void {
	if (context.options.quiet) {
		return
	}

	if (inputFileNames.length > 0) {
		let { palette, terminal, theme } = context

		terminal.out("")
		terminal.out(
			`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(
				`no test file has "${fileFilter}" in its path`,
			)}`,
		)
		terminal.out("")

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

// Waits for `q` or Ctrl+C, then ends the session with success.
function untilQuit(session: WatchSession): Promise<number> {
	let { context, display, ended } = session

	return new Promise<number>((resolve) => {
		let quit = async () => {
			if (ended.signal.aborted) {
				return
			}

			ended.abort()
			session.watcher.close()
			session.progress?.stop()
			session.reading.stop()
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
			hangUp: () => {
				session.stopOnSignal.get("SIGHUP")?.()
			},
			press: (key, isAlone) => {
				if (!ended.signal.aborted) {
					press(key, isAlone, session)
				}
			},
			line: () => {
				let { prompt } = session

				return prompt === null
					? null
					: (key) => typeInto(prompt, key, session)
			},
			suspend: () => {
				display.hide()
			},
			resume: () => {
				if (!session.running) {
					session.reading.restart()
					showStatus(session)
				}
			},
		})

		display.sayReady()
		showStatus(session)
	})
}

// What a key does while no line is typed.
function press(key: string, isAlone: boolean, session: WatchSession): void {
	let { context, display, filters } = session

	if (key === "r") {
		void cycle(
			{
				entries: shownEntries(session),
				changed: [],
				reason: { kind: "again" },
			},
			session,
		)

		return
	}

	if (key === "c") {
		// What a running cycle has printed belongs to its report.
		if (!session.isOpen) {
			display.clear(context.terminal.stdout)
			display.sayReady()
		}

		return
	}

	// The other keys are about the report on the screen, and answer under it.
	if (session.running || !display.isLive) {
		return
	}

	let say = (notice: string): void => {
		session.notice = notice
		display.refresh()
	}

	session.notice = null
	display.refresh()

	switch (key) {
		case "f":
			if (session.failed.size === 0) {
				say("no test has failed")
			} else {
				runSome(
					session.failed,
					{ kind: "failures", tests: session.failed.size },
					session,
				)
			}

			break
		case "u":
			if (session.differing.size === 0) {
				say("no snapshot differs")
			} else if (!isAlone || !session.reading.hasPassed) {
				// It writes files, so it never acts on a report that nobody has read. A key
				// that is held down asks again and again.
				session.reading.restart()
				say("press u again to record what differs in this report")
			} else {
				void recordSnapshots(session, say)
			}

			break
		case "t":
			ask("test name contains", filters.filter, session, (text) => {
				session.filters = { ...filters, filter: text, exact: false }
			})
			break
		case "p":
			ask("file path contains", session.fileFilter, session, (text) => {
				session.fileFilter = text
			})
			break
		case "escape":
			if (filters.filter !== null || session.fileFilter !== null) {
				session.filters = { ...filters, filter: null, exact: false }
				session.fileFilter = null
				runFiltered(session)
			}

			break
	}
}

// Runs a few tests again, from the bundles that are there.
function runSome(
	ids: Set<string>,
	reason: RunReason,
	session: WatchSession,
	update = false,
): void {
	void cycle({ entries: [], changed: [], reason, also: ids, update }, session)
}

// Runs the tests again whose snapshots differ, and records what they hold now. An inline
// snapshot is written into the source the run was compiled from, so a newer save is not
// written over.
async function recordSnapshots(
	session: WatchSession,
	say: (notice: string) => void,
): Promise<void> {
	let modules = new Set(
		collectSnapshots(eventsOf(shownEntries(session), session)).flatMap(
			({ id, module }) =>
				session.differing.has(id) && module !== null ? [module] : [],
		),
	)

	for (let module of modules) {
		let current = await readFile(module, "utf8").catch(() => null)

		if (current !== session.sources.get(module)) {
			say(`${shownPath(module)} has changed, so nothing was recorded`)

			return
		}
	}

	if (!session.running && session.prompt === null) {
		runSome(
			session.differing,
			{ kind: "recorded", snapshots: 0, files: [] },
			session,
			true,
		)
	}
}

// Opens a line under the report, filled with the text that holds now. An empty one sets
// no filter.
function ask(
	label: string,
	current: string | null,
	session: WatchSession,
	set: (text: string | null) => void,
): void {
	session.prompt = {
		line: new LinePrompt(label, current ?? ""),
		submit: (text) => {
			set(text === "" ? null : text)
			runFiltered(session)
		},
	}
	session.display.refresh()
}

function typeInto(
	{ line, submit }: NonNullable<WatchSession["prompt"]>,
	key: Key,
	session: WatchSession,
): void {
	let text = line.take(key)

	if (text !== undefined) {
		session.prompt = null
		session.isWaiting = false
	}

	session.display.refresh()

	if (text === null) {
		void goOn(session)
	} else if (text !== undefined) {
		submit(text)
	}
}

// Runs every test that the filters let through. What was saved meanwhile is compiled
// with them.
function runFiltered(session: WatchSession): void {
	for (let fileName of session.pending.take()?.entries ?? []) {
		session.stale.add(fileName)
	}

	void cycle(
		{
			entries: shownEntries(session).filter((fileName) =>
				session.stale.has(fileName),
			),
			changed: [],
			reason: { kind: "filter" },
			also: "all",
		},
		session,
	)
}
