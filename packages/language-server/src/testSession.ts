import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"

import {
	collectCoverage,
	type BenchmarkRecord,
	collectTestRun,
	type CoverageSummary,
	emptyCoverage,
	mergeCoverage,
	removeStagingDirectory,
	type SourceRewrite,
	propertyHelps,
	stagingDirectoryIn,
	sweepStagingDirectories,
	type TestRecord,
	testFailureDiagnostic,
} from "@essence-lang/compiler/testing"
import type { common } from "@essence-lang/interfaces"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import {
	affectedTests,
	buildAttribution,
	coverageOfTest,
	type EntryAttribution,
	testsByModule,
} from "./affected"
import {
	TEST_RUN_VERSION,
	type Replay,
	type TestCoverage,
	type TestRunNotification,
	type TestSite,
	type TestStack,
	type TestWorkerData,
	type TestWorkerRequest,
	type TestWorkerResponse,
} from "./testProtocol"

// One test session per workspace, re-running the test files a change reached.
// See "The live test session" in DEVELOPMENT.md.

// Long enough that a burst of keystrokes is one run. Longer than the analysis
// debounce, since the squiggle matters first.
const debounceInMilliseconds = 450

// How long one cycle may take before its Worker is terminated, the only way
// to end a test that loops for ever. Generous enough for a cold compile.
const deadlineInMilliseconds = 60_000

// Said of each entry a stopped cycle had not answered for. One that answered
// finished in time.
const stoppedProblem = (deadline: number): string =>
	`The test run did not finish within ${Math.round(deadline / 1000)}s and was stopped. A test that never ends — a loop with no way out — is the usual reason.`

// One staging directory per Worker, named for the Server's process.
const stagingPrefix = "essence-lsp-tests-"

type TestSessionOptions = {
	// The workspace's test files and what a change reaches, answered by the
	// Workspace's parses and edges.
	testFiles: () => Array<string>
	dependentsOf: (filePath: string) => Array<string>
	// What the project governing an entry says about running it, asked when each
	// run is built, since the reader may have just edited it.
	settingsFor: (filePath: string) => {
		skipTags: Array<string>
		contracts: boolean
	}
	// The unsaved buffers, by absolute path.
	overlays: () => Record<string, string>
	notify: (notification: TestRunNotification) => void
	// Which files have new results, for the Server to publish beside the
	// analysis's Diagnostics.
	onResults: (filePaths: Array<string>) => void
	// Why an entry could not be compiled or loaded. Not a Diagnostic: it tells a
	// file that reports nothing apart from one without tests.
	onProblem?: (filePath: string, problem: string) => void
	// Sources an accepted snapshot rewrote, which the Server applies as edits,
	// since the compiled buffer may be unsaved.
	onRewrites?: (rewrites: Array<SourceRewrite>) => void
	// Overridable so a spec can supply its own Worker.
	workerPath?: string
	debounce?: number
	// Overridable so a spec need not wait a minute.
	deadline?: number
	// Where each Worker's staging directory goes; overridable for specs.
	stagingRoot?: string
}

export type TestSession = {
	// Files that changed. Every test file they reach re-runs.
	changed(filePaths: Array<string>): void
	// Everything, as at a session start or when a folder arrives.
	runAll(reason: TestRunNotification["reason"]): void
	// What `essence/runTests` asks for. Answers with the run number, or null where
	// nothing matched.
	run(request: {
		ids?: Array<string>
		files?: Array<string>
		update?: boolean
		replay?: Replay
	}): number | null
	setEnabled(enabled: boolean): void
	isEnabled(): boolean
	// How long a burst of edits is allowed to be before it costs a run.
	setDebounce(milliseconds: number): void
	// How long a run may take. Only specs move it.
	setDeadline(milliseconds: number): void
	// Whether a run counts coverage. Instrumented bundles differ, so the answer
	// arrives on the next cycle.
	setCoverage(coverage: boolean): void
	// The coverage of every cycle so far, laid over each other. Empty unless
	// asked for.
	coverage(): CoverageSummary
	// What one test reached of one file, in its last whole run.
	coverageOfTest(id: string, module: string): TestCoverage | null
	// The `test-failed` Diagnostics for one file.
	diagnosticsFor(filePath: string): Array<common.Diagnostic>
	// Every test the session holds a result for, in the order they ran.
	records(): Array<TestRecord>
	recordsFor(filePath: string): Array<TestRecord>
	// What each benchmark measured last, by id. A later run leaves it, since a
	// session measures only what it is asked to.
	benchmarks(): ReadonlyMap<string, BenchmarkRecord>
	// One file's events, for the value hints, which read `probe` and `expect`
	// events.
	eventsFor(filePath: string): Array<TestEvent>
	dispose(): Promise<void>
}

// The Worker is source beside this file in the repository and a bundle beside
// the Server in the extension, which `buildServer.js` writes.
function defaultWorkerPath(): string {
	let bundled = fileURLToPath(new URL("./testWorker.js", import.meta.url))

	return existsSync(bundled)
		? bundled
		: fileURLToPath(new URL("./testWorker.ts", import.meta.url))
}

// What deferred requests ask for, folded together. `whole` outranks `ids`.
type PendingRequest = {
	entries: Set<string>
	ids: Set<string>
	whole: boolean
	asked: Asked
	requested: boolean
	// The number the cycle taking these will carry, fixed when the first was
	// deferred. Null until something waits.
	run: number | null
}

// What a request wants of its run beyond the tests.
type Asked = { update: boolean; replay: Replay | null }

const nothingAsked: Asked = { update: false, replay: null }

function freshPending(): PendingRequest {
	return {
		entries: new Set(),
		ids: new Set(),
		whole: false,
		asked: nothingAsked,
		requested: false,
		run: null,
	}
}

// The cycle the Worker is running.
type Cycle = {
	run: number
	reason: TestRunNotification["reason"]
	entries: Array<string>
	// The entries the Worker has not answered for yet.
	waiting: Set<string>
	// The tests this run was narrowed to, which decides whether a batch replaces
	// a file's results or merges into them.
	ids: Array<string>
	started: number
	events: Array<TestEvent>
	// Where every test of this cycle stands, for a client drawing a tree.
	sites: Array<TestSite>
	// The sources this cycle would rewrite, when it records.
	rewrites: Array<SourceRewrite>
	// Whether this cycle records what it found. A recording cycle runs again, so
	// its results compare against what it recorded.
	update: boolean
	compiled: boolean
	// Whether this cycle was instrumented, fixed at its start, so toggling
	// coverage mid-run never makes it count as attribution.
	coverage: boolean
	// The open buffers this cycle compiled: the text its attribution's Positions
	// are in.
	snapshot: Record<string, string>
	// What the tests of each entry reached, as the Worker answers for it.
	attributions: Array<EntryAttribution>
	// Where the tests that threw were.
	stacks: Array<TestStack>
}

// What one session knows between calls, which the session's functions read
// and move. The `TestSession` the Server holds is the doors onto it.
type SessionState = {
	options: TestSessionOptions
	workerPath: string
	debounce: number
	deadline: number
	stagingRoot: string
	// The sweep of earlier processes' staging directories, awaited on dispose.
	sweeping: ReturnType<typeof sweepStagingDirectories>
	enabled: boolean
	coverageEnabled: boolean
	// Laid over cycle by cycle, since a cycle covers only what a change reached.
	coverage: CoverageSummary
	// Each entry's attribution, from its last whole cycle, and which entries are
	// fresh enough to narrow by. See "Narrowing a cycle" in DEVELOPMENT.md.
	entryAttribution: Map<string, EntryAttribution>
	freshEntries: Set<string>
	disposed: boolean
	worker: Worker | null
	runCounter: number
	// One stream per entry file, replaced when that entry runs again.
	eventsByEntry: Map<string, Array<TestEvent>>
	benchmarks: Map<string, BenchmarkRecord>
	focusedEntries: Set<string>
	dirty: Set<string>
	// The files that changed, kept raw until the window fires, since working out
	// what they reached reads the workspace's parses.
	changedFiles: Set<string>
	// A request that arrived while a run was in flight, remembered whole: its
	// tests, whether it accepts snapshots, and that it was a request.
	pending: PendingRequest
	// The debounce window, open while edits keep arriving.
	timer: ReturnType<typeof setTimeout> | null
	// The running cycle's deadline, cleared when it answers.
	clock: ReturnType<typeof setTimeout> | null
	inFlight: Cycle | null
}

export function createTestSession(options: TestSessionOptions): TestSession {
	let stagingRoot = options.stagingRoot ?? tmpdir()
	let session: SessionState = {
		options,
		workerPath: options.workerPath ?? defaultWorkerPath(),
		debounce: options.debounce ?? debounceInMilliseconds,
		deadline: options.deadline ?? deadlineInMilliseconds,
		stagingRoot,
		sweeping: sweepStagingDirectories(stagingRoot, stagingPrefix),
		enabled: true,
		coverageEnabled: false,
		coverage: emptyCoverage,
		entryAttribution: new Map(),
		freshEntries: new Set(),
		disposed: false,
		worker: null,
		runCounter: 0,
		eventsByEntry: new Map(),
		benchmarks: new Map(),
		focusedEntries: new Set(),
		dirty: new Set(),
		changedFiles: new Set(),
		pending: freshPending(),
		timer: null,
		clock: null,
		inFlight: null,
	}

	return {
		changed(filePaths) {
			if (!session.enabled || session.disposed) {
				return
			}

			for (let filePath of filePaths) {
				session.changedFiles.add(filePath)
			}

			arm(session)
		},
		runAll(reason) {
			start(options.testFiles(), reason, [], session)
		},
		run: (request) => runRequested(request, session),
		setEnabled: (next) => setEnabled(next, session),
		isEnabled: () => session.enabled,
		setDebounce(milliseconds) {
			session.debounce = Math.max(0, milliseconds)
		},
		setDeadline(milliseconds) {
			session.deadline = Math.max(1, milliseconds)
		},
		setCoverage(next) {
			if (next === session.coverageEnabled) {
				return
			}

			session.coverageEnabled = next
			// Switching discards what was counted and the attribution: instrumented and
			// plain bundles differ.
			session.coverage = emptyCoverage
			session.entryAttribution.clear()
			session.freshEntries.clear()

			start(options.testFiles(), "settings", [], session)
		},
		coverage: () => session.coverage,
		coverageOfTest: (id, module) =>
			coverageOfTest(session.entryAttribution.values(), id, module),
		diagnosticsFor(filePath) {
			let diagnostics: Array<common.Diagnostic> = []

			for (let record of recordsOf(filePath, session)) {
				for (let failure of record.failures) {
					let diagnostic = testFailureDiagnostic(record, failure)

					if (diagnostic !== null) {
						diagnostics.push({
							...diagnostic,
							helps: [
								...propertyHelps(record),
								...diagnostic.helps,
							],
						})
					}
				}
			}

			return diagnostics
		},
		records: () =>
			[...session.eventsByEntry.values()].flatMap(
				(events) => collectTestRun(events).tests,
			),
		recordsFor: (filePath) => recordsOf(filePath, session),
		benchmarks: () => session.benchmarks,
		eventsFor: (filePath) => session.eventsByEntry.get(filePath) ?? [],
		async dispose() {
			session.disposed = true
			stopTimers(session)
			session.inFlight = null

			await session.worker?.terminate()

			session.worker = null

			await session.sweeping
		},
	}
}

// The test files a change reached: itself if it writes tests, else every test
// file importing it.
function reached(
	filePaths: Array<string>,
	session: SessionState,
): Array<string> {
	let known = new Set(session.options.testFiles())
	let entries = new Set<string>()

	for (let filePath of filePaths) {
		for (let dependent of session.options.dependentsOf(filePath)) {
			if (known.has(dependent)) {
				entries.add(dependent)
			}
		}
	}

	return [...entries]
}

function ensureWorker(session: SessionState): Worker {
	if (session.worker !== null) {
		return session.worker
	}

	let staging = stagingDirectoryIn(session.stagingRoot, stagingPrefix)
	let started = new Worker(session.workerPath, {
		// The Worker's stdout stays apart from the Server's, which speaks LSP over
		// stdio.
		stdout: true,
		stderr: true,
		workerData: { staging } satisfies TestWorkerData,
	})

	started.on("message", (message: TestWorkerResponse) => {
		receive(message, session)
	})
	started.on("error", () => {
		// A dead Worker takes the run with it. The next request starts another, so
		// one that fails to start is not restarted for ever.
		session.worker = null
		finish(false, session)
	})
	// However it ended: closed, crashed, or terminated.
	started.on("exit", () => {
		removeStagingDirectory(staging)
	})
	started.unref()
	session.worker = started

	return started
}

function stopTimers(session: SessionState): void {
	if (session.timer !== null) {
		clearTimeout(session.timer)
		session.timer = null
	}

	if (session.clock !== null) {
		clearTimeout(session.clock)
		session.clock = null
	}
}

function receive(message: TestWorkerResponse, session: SessionState): void {
	let cycle = session.inFlight

	if (cycle === null || session.disposed) {
		return
	}

	if (message.kind === "entry") {
		if (message.run === cycle.run) {
			receiveEntry(message, cycle, session)
		}

		return
	}

	if (message.kind === "done" && message.run === cycle.run) {
		finish(message.exhausted, session)
	}
}

// One entry's answer within the running cycle.
function receiveEntry(
	message: Extract<TestWorkerResponse, { kind: "entry" }>,
	cycle: Cycle,
	session: SessionState,
): void {
	// A narrowed run replaces only the tests it ran; its deselections would erase
	// the others. `test-coverage` events feed the attribution and are not stored
	// or sent.
	let visible = message.events.filter(
		(event) => event.kind !== "test-coverage",
	)
	let narrowed = cycle.ids
	let events =
		narrowed.length === 0
			? visible
			: [
					...(session.eventsByEntry.get(message.entry) ?? []).filter(
						(event) =>
							!("id" in event) || !narrowed.includes(event.id),
					),
					...visible.filter(
						(event) => "id" in event && narrowed.includes(event.id),
					),
				]

	session.eventsByEntry.set(message.entry, events)

	if (visible.some((event) => event.kind === "benchmark")) {
		for (let { id, benchmark } of collectTestRun(visible).tests) {
			if (benchmark !== null) {
				session.benchmarks.set(id, benchmark)
			}
		}
	}

	cycle.waiting.delete(message.entry)
	cycle.events.push(...visible)
	cycle.sites.push(...message.sites)

	// Only a clean, whole cycle under coverage builds an entry's attribution,
	// with the text its Positions are in. See "Narrowing a cycle" in
	// DEVELOPMENT.md.
	let silenced = visible.some(
		(event) =>
			event.kind === "test-deselected" && event.reason === "not-focused",
	)

	session.freshEntries.delete(message.entry)

	if (cycle.coverage && message.compiled && cycle.ids.length === 0) {
		let byModule = buildAttribution(message.events)
		let text = new Map<string, string>()

		for (let module of byModule.keys()) {
			let source = cycle.snapshot[module]

			if (source !== undefined) {
				text.set(module, source)
			}
		}

		let attribution = { entry: message.entry, byModule, text }

		session.entryAttribution.set(message.entry, attribution)
		cycle.attributions.push(attribution)

		// A silenced test's lines look unreached, which narrowing must not
		// believe. A reader who picks a test that ran still sees its lines.
		if (!silenced) {
			session.freshEntries.add(message.entry)
		}
	}

	if (message.focused) {
		session.focusedEntries.add(message.entry)
	} else {
		session.focusedEntries.delete(message.entry)
	}

	if (!message.compiled) {
		cycle.compiled = false
	}

	if (message.problem !== null) {
		session.options.onProblem?.(message.entry, message.problem)
	}

	cycle.rewrites.push(...message.rewrites)
	cycle.stacks.push(...message.stacks)
}

function finish(exhausted: boolean, session: SessionState): void {
	let run = session.inFlight
	let { options } = session

	session.inFlight = null

	if (session.clock !== null) {
		clearTimeout(session.clock)
		session.clock = null
	}

	if (run === null) {
		return
	}

	if (exhausted) {
		void session.worker?.terminate()
		session.worker = null
	}

	let folded = collectTestRun(run.events)
	// A narrowed cycle's coverage is not adopted. See "Coverage" in
	// DEVELOPMENT.md.
	let narrowedCycle = run.ids.length > 0
	let counted =
		session.coverageEnabled && !narrowedCycle
			? collectCoverage(run.events)
			: emptyCoverage

	if (!session.coverageEnabled) {
		session.coverage = emptyCoverage
	} else if (!narrowedCycle) {
		session.coverage = mergeCoverage(session.coverage, counted)
	}

	options.notify({
		version: TEST_RUN_VERSION,
		run: run.run,
		kind: "end",
		reason: run.reason,
		files: run.entries,
		ids: run.ids,
		events: run.events,
		sites: run.sites,
		counts: {
			passed: folded.counts.passed,
			failed: folded.counts.failed,
			skipped: folded.counts.skipped,
			deselected: folded.counts.notFocused + folded.counts.deselected,
		},
		duration: performance.now() - run.started,
		compiled: run.compiled,
		// This cycle's files and the session's Choices. `coverage` in
		// `testProtocol.ts` says why they travel differently.
		coverage: { files: counted.files, choices: session.coverage.choices },
		coveredBy: session.coverageEnabled
			? testsByModule(run.attributions)
			: [],
		stacks: run.stacks,
	})
	options.onResults(run.entries)

	// After the notification, so the Editor has drawn the results before it
	// applies an edit.
	if (run.rewrites.length > 0) {
		options.onRewrites?.(run.rewrites)
	}

	// A cycle that recorded runs again, so its results compare against what it
	// recorded and the lens goes.
	if (run.update) {
		for (let entry of run.entries) {
			session.dirty.add(entry)
		}
	}

	if (session.dirty.size > 0) {
		arm(session)
	}
}

// The number a cycle carries: the one it was promised while it waited, if
// any.
function numberFor(reserved: number | null, session: SessionState): number {
	if (reserved !== null) {
		return reserved
	}

	session.runCounter += 1

	return session.runCounter
}

// Ends a cycle that will never answer, so a client waiting on its number
// stops waiting.
function endUnanswered(
	run: number,
	reason: TestRunNotification["reason"],
	session: SessionState,
): void {
	session.options.notify({
		version: TEST_RUN_VERSION,
		run,
		kind: "end",
		reason,
		files: [],
		ids: [],
		events: [],
		sites: [],
		counts: { passed: 0, failed: 0, skipped: 0, deselected: 0 },
		duration: 0,
		compiled: true,
		// The session's Choices all the same: `choices` replaces what the client
		// holds, while `files` is laid over it.
		coverage: { files: [], choices: session.coverage.choices },
		coveredBy: [],
		stacks: [],
	})
}

function start(
	entries: Array<string>,
	reason: TestRunNotification["reason"],
	ids: Array<string>,
	session: SessionState,
	asked = nothingAsked,
	// The number a deferred request was answered with, or null.
	reserved: number | null = null,
): number | null {
	if (session.disposed || entries.length === 0) {
		return null
	}

	// A switched-off session runs nothing by itself, but still runs what an
	// Editor asks for.
	if (!session.enabled && reason !== "request") {
		return null
	}

	if (session.inFlight !== null) {
		return deferred(entries, reason, ids, asked, reserved, session)
	}

	let { options } = session
	let run = numberFor(reserved, session)
	// One read of the open buffers, for the Worker and the attribution alike.
	let snapshot = options.overlays()

	session.inFlight = {
		run,
		reason,
		entries,
		waiting: new Set(entries),
		ids,
		started: performance.now(),
		events: [],
		sites: [],
		rewrites: [],
		update: asked.update,
		compiled: true,
		coverage: session.coverageEnabled,
		snapshot,
		attributions: [],
		stacks: [],
	}

	options.notify({
		version: TEST_RUN_VERSION,
		run,
		kind: "start",
		reason,
		files: entries,
		ids,
		events: [],
		sites: [],
		counts: { passed: 0, failed: 0, skipped: 0, deselected: 0 },
		duration: 0,
		compiled: true,
		coverage: emptyCoverage,
		coveredBy: [],
		stacks: [],
	})

	let request: TestWorkerRequest = {
		kind: "run",
		run,
		// Each entry carries its own project's settings. The Worker has no Workspace.
		entries: entries.map((entry) => ({
			filePath: entry,
			...options.settingsFor(entry),
		})),
		overlays: snapshot,
		// A focus elsewhere silences these tests, as on the command line. The Worker
		// learns it from the last cycle, so it converges after one.
		filters: {
			focusedElsewhere: [...session.focusedEntries].some(
				(each) => !entries.includes(each),
			),
		},
		ids,
		update: asked.update,
		replay: asked.replay,
		coverage: session.coverageEnabled,
	}

	ensureWorker(session).postMessage(request)

	// A cycle that does not answer takes the Worker with it; nothing else ends a
	// looping test.
	session.clock = setTimeout(() => {
		session.clock = null
		stopOverdue(run, session)
	}, session.deadline)

	return run
}

// A run is going, so the request is folded into `dirty` and `pending` and runs
// next. Terminating would discard a compile about to answer. Answered with the
// number of the cycle that will run it.
function deferred(
	entries: Array<string>,
	reason: TestRunNotification["reason"],
	ids: Array<string>,
	asked: Asked,
	reserved: number | null,
	session: SessionState,
): number {
	let { pending } = session

	for (let entry of entries) {
		session.dirty.add(entry)
		pending.entries.add(entry)
	}

	if (ids.length === 0) {
		pending.whole = true
	} else {
		for (let id of ids) {
			pending.ids.add(id)
		}
	}

	pending.asked = {
		update: pending.asked.update || asked.update,
		// The gesture made last wins, as in the Test Explorer.
		replay: asked.replay ?? pending.asked.replay,
	}
	pending.requested ||= reason === "request"
	// So the gesture receives its own batch. Fixed once per pending cycle.
	pending.run ??= numberFor(reserved, session)

	return pending.run
}

// The cycle `run` is past its deadline, and its Worker goes with it. What it
// reported is kept.
function stopOverdue(run: number, session: SessionState): void {
	let cycle = session.inFlight

	if (cycle === null || cycle.run !== run) {
		return
	}

	void session.worker?.terminate()
	session.worker = null

	for (let entry of cycle.waiting) {
		session.options.onProblem?.(entry, stoppedProblem(session.deadline))
	}

	finish(false, session)
}

// Opens the debounce window again, so a burst of edits is one cycle.
function arm(session: SessionState): void {
	if (session.timer !== null) {
		clearTimeout(session.timer)
	}

	session.timer = setTimeout(() => {
		session.timer = null
		startWindow(session)
	}, session.debounce)
}

// The window closed: what changed in it, and what waited, runs as one cycle.
function startWindow(session: SessionState): void {
	let known = new Set(session.options.testFiles())
	let changed = [...session.changedFiles]
	let waiting = session.pending
	let { dirty, eventsByEntry } = session

	session.changedFiles.clear()
	session.pending = freshPending()

	// What was already waiting is not this window's change, and a cycle carrying
	// any of it is never narrowed.
	let deferredEntries = new Set(dirty)

	for (let entry of reached(changed, session)) {
		dirty.add(entry)
	}

	// A file that stopped existing or writing tests stops being reported on.
	for (let entry of eventsByEntry.keys()) {
		if (!known.has(entry)) {
			eventsByEntry.delete(entry)
			session.focusedEntries.delete(entry)
			session.entryAttribution.delete(entry)
			session.freshEntries.delete(entry)
		}
	}

	let entries = [...dirty].filter((entry) => known.has(entry))

	dirty.clear()

	// The reached tests, or null to run the files whole. Only when the cycle is
	// exactly this change's reach.
	let ids =
		deferredEntries.size === 0
			? narrowingFor(entries, changed, session)
			: null

	// The request's own narrowing, only where the cycle is exactly what it asked
	// for, so no joined entry runs narrowed to tests it lacks.
	let asked =
		waiting.requested &&
		!waiting.whole &&
		waiting.ids.size > 0 &&
		entries.length === waiting.entries.size &&
		entries.every((entry) => waiting.entries.has(entry))
			? [...waiting.ids]
			: null

	// The number the deferred request was answered with.
	let started = start(
		entries,
		waiting.requested ? "request" : "change",
		asked ?? ids ?? [],
		session,
		waiting.asked,
		waiting.run,
	)

	// A promised cycle with nothing left to run still ends its number.
	if (started === null && waiting.requested && waiting.run !== null) {
		endUnanswered(waiting.run, "request", session)
	}
}

// Which reached tests to re-run, or null to run them whole. See "Narrowing a
// cycle" in DEVELOPMENT.md.
function narrowingFor(
	entries: Array<string>,
	changed: Array<string>,
	session: SessionState,
): Array<string> | null {
	if (!session.coverageEnabled || entries.length === 0) {
		return null
	}

	let attributions: Array<EntryAttribution> = []

	for (let entry of entries) {
		let attribution = session.entryAttribution.get(entry)

		if (!session.freshEntries.has(entry) || attribution === undefined) {
			return null
		}

		attributions.push(attribution)
	}

	let { options } = session
	let overlays = options.overlays()
	let affected = affectedTests(
		attributions,
		changed,
		(file) => overlays[file],
		(entry, file) => options.dependentsOf(file).includes(entry),
	)

	if (affected === null) {
		return null
	}

	let properties = propertyIdsOf(entries, session)

	return properties.length === 0
		? affected
		: [...new Set([...affected, ...properties])]
}

// The property tests of some entries, read off their last `property` events.
// A narrowed cycle runs them all, since each run draws new values.
function propertyIdsOf(
	entries: Array<string>,
	session: SessionState,
): Array<string> {
	let ids: Array<string> = []

	for (let entry of entries) {
		for (let event of session.eventsByEntry.get(entry) ?? []) {
			if (event.kind === "property") {
				ids.push(event.id)
			}
		}
	}

	return ids
}

// What `essence/runTests` asks for. See `TestSession.run`.
function runRequested(
	request: Parameters<TestSession["run"]>[0],
	session: SessionState,
): number | null {
	let ids = request.ids ?? []
	let files = request.files ?? []
	let asked: Asked = {
		update: request.update ?? false,
		replay: request.replay ?? null,
	}

	// Asking for neither means every test file, as a Test Explorer's Run and
	// Refresh do. It also finds files the client has never heard of.
	if (ids.length === 0 && files.length === 0) {
		return start(session.options.testFiles(), "request", [], session, asked)
	}

	let known = new Set(session.options.testFiles())
	let entries = new Set(files.filter((filePath) => known.has(filePath)))

	// An id's first step names its Module, escaped, so the file is read off the
	// results rather than out of the id.
	for (let id of ids) {
		for (let [entry, events] of session.eventsByEntry) {
			if (events.some((event) => "id" in event && event.id === id)) {
				entries.add(entry)
			}
		}
	}

	return start(
		[...entries],
		"request",
		// Files without ids run whole.
		entries.size > 0 && ids.length === 0 ? [] : ids,
		session,
		asked,
	)
}

function setEnabled(next: boolean, session: SessionState): void {
	if (session.enabled === next) {
		return
	}

	session.enabled = next

	if (next) {
		start(session.options.testFiles(), "open", [], session)

		return
	}

	// The running cycle and a deferred request's, so each number is ended.
	if (session.inFlight !== null) {
		endUnanswered(session.inFlight.run, session.inFlight.reason, session)
	}

	if (session.pending.requested && session.pending.run !== null) {
		endUnanswered(session.pending.run, "request", session)
	}

	session.dirty.clear()
	session.pending = freshPending()
	stopTimers(session)
	session.eventsByEntry.clear()
	session.focusedEntries.clear()
	session.entryAttribution.clear()
	session.freshEntries.clear()
	session.inFlight = null
	void session.worker?.terminate()
	session.worker = null
}

// A record belongs to the file its test was written in, the events'
// `module`, not to the entry that ran it.
function recordsOf(filePath: string, session: SessionState): Array<TestRecord> {
	return collectTestRun(
		session.eventsByEntry.get(filePath) ?? [],
	).tests.filter(
		(record) => record.module === null || record.module === filePath,
	)
}
