import type { common } from "@essence-lang/interfaces"
import type { TextDocuments } from "vscode-languageserver"
import type { TextDocument } from "vscode-languageserver-textdocument"

import { analyseDocument } from "./analyse"
import type { LoadingProgress } from "./loadingProgress"
import type { Publisher } from "./publisher"
import type { Workspace } from "./workspace"

const analysisDebounceInMilliseconds = 200

// A sweep over every entry, one entry per callback. See "The workspace sweep"
// in DEVELOPMENT.md.
type Sweep = {
	// The entries it still owes.
	queue: Array<string>
	// The reach of each queued entry, which orders the queue and names what
	// each entry should have covered.
	reaches: Map<string, Set<string>>
	// Whether the queue holds entries or the fallbacks they left uncovered.
	phase: "entries" | "fallbacks"
	// The files the queue's entries should have judged and did not, collected
	// right after each entry runs.
	uncovered: Set<string>
	// How many files the entries reach between them, and which of those an entry
	// that ran has covered. The client is shown the two counts.
	total: number
	covered: Set<string>
	// The focus the sweep started with. A root is linked once, so the focus is
	// named to every callback of the queue.
	focus: string | undefined
}

function emptySweep(): Sweep {
	return {
		queue: [],
		reaches: new Map(),
		phase: "entries",
		uncovered: new Set(),
		total: 0,
		covered: new Set(),
		focus: undefined,
	}
}

// When the Server analyses and publishes. Changes wait out a debounce window,
// and a sweep covers the whole workspace a callback at a time. It also answers
// `essence/idle`. See "The analysis loop" in DEVELOPMENT.md.
export class AnalysisLoop {
	constructor(
		private readonly publisher: Publisher,
		private readonly documents: TextDocuments<TextDocument>,
		private readonly workspace: Workspace,
		// Open documents by canonical path.
		private readonly openPaths: Map<string, string>,
		// What the test session says about a file, joined to its list.
		private readonly testDiagnosticsFor: (
			filePath: string,
		) => Array<common.Diagnostic>,
		private readonly progress: LoadingProgress,
	) {}

	// Changed files by analysis deadline. One timer serves them all, armed for
	// the earliest deadline. See "The debounce window" in DEVELOPMENT.md.
	private pendingChanges = new Map<string, number>()
	// The deadline of a sweep over every entry, or null when none is waiting.
	private pendingSweep: number | null = null
	private analysisTimer: ReturnType<typeof setTimeout> | null = null
	// The file the last keystroke landed in, whose annotations the next Hover
	// reads. See "The debounce window" in DEVELOPMENT.md.
	private analysisFocus: string | null = null
	// The sweep in progress, or an empty one. See "The workspace sweep" in
	// DEVELOPMENT.md.
	private sweep: Sweep = emptySweep()
	// URIs the sweep's entries stopped reporting on, cleared once the queue
	// empties. A replacing sweep inherits them.
	private sweepDropped = new Set<string>()
	private sweepChunk: ReturnType<typeof setImmediate> | null = null
	// Callers of `essence/idle` waiting for the loop to go quiet.
	private idleWaiters: Array<() => void> = []

	// Records changed files for the next window, which works out the entries.
	scheduleAnalysis(filePaths: Iterable<string>, focus?: string): void {
		let deadline = Date.now() + analysisDebounceInMilliseconds

		for (let filePath of filePaths) {
			this.pendingChanges.set(filePath, deadline)
		}

		if (focus !== undefined) {
			this.analysisFocus = focus
		}

		this.armAnalysis()
	}

	// Asks the next window for a sweep over every entry.
	scheduleSweep(): void {
		this.pendingSweep = Date.now() + analysisDebounceInMilliseconds
		this.armAnalysis()
	}

	// Publishes again for the entries covering these files, with the held
	// focus, as when the test session's Diagnostics for them changed. See
	// "The analysis loop" in DEVELOPMENT.md.
	reanalyse(filePaths: Array<string>): void {
		this.analyseBatch(
			this.entriesFor(filePaths),
			this.analysisFocus ?? undefined,
		)
	}

	// Answers `essence/idle`: at once when idle, else once the loop goes quiet.
	whenIdle(): null | Promise<null> {
		if (this.isIdle()) {
			return null
		}

		return new Promise((resolve) => {
			this.idleWaiters.push(() => {
				resolve(null)
			})
		})
	}

	// Cancels whatever is armed, since a callback firing after the connection
	// is gone would throw.
	shutdown(): void {
		// A closing Editor schedules an analysis per closed file, and one firing
		// after the connection is gone would throw from a timer.
		if (this.analysisTimer !== null) {
			clearTimeout(this.analysisTimer)
			this.analysisTimer = null
		}

		// The sweep in flight goes too.
		if (this.sweepChunk !== null) {
			clearImmediate(this.sweepChunk)
			this.sweepChunk = null
		}

		this.pendingChanges.clear()
		this.pendingSweep = null
		this.sweep = emptySweep()
		this.sweepDropped.clear()
		this.progress.end()

		// A waiter left in the list would wait for a cancelled callback.
		this.answerIdle()
	}

	// #region The debounce window

	// Arms the one timer for the earliest deadline; everything pending runs
	// together. See "The debounce window" in DEVELOPMENT.md.
	private armAnalysis() {
		if (this.analysisTimer !== null) {
			clearTimeout(this.analysisTimer)
			this.analysisTimer = null
		}

		if (this.pendingChanges.size === 0 && this.pendingSweep === null) {
			return
		}

		let due = this.pendingSweep ?? Infinity

		for (let deadline of this.pendingChanges.values()) {
			due = Math.min(due, deadline)
		}

		this.analysisTimer = setTimeout(
			() => {
				this.analysisTimer = null

				let focus = this.analysisFocus ?? undefined
				let changed = [...this.pendingChanges.keys()]
				let sweeping = this.pendingSweep !== null

				this.pendingChanges.clear()
				this.pendingSweep = null
				this.analysisFocus = null

				// A sweep covers every changed file too.
				if (sweeping) {
					this.startSweep(focus)
				} else {
					this.analyseBatch(this.entriesFor(changed), focus)
				}

				// A no-op after arming a sweep, which answers when it drains.
				this.answerIdle()
			},
			Math.max(0, due - Date.now()),
		)
	}

	// The entries that cover a set of changed files. See "The debounce window"
	// in DEVELOPMENT.md.
	private entriesFor(filePaths: Array<string>): Array<string> {
		let entries = new Set(this.workspace.rootsReaching(filePaths))
		let changed = new Set(filePaths)
		// A sweep's queued roots have not published yet and would all look new.
		let queued = new Set(this.sweep.queue)

		// A root that has never published is new. The cache cannot tell, since
		// an edit drops the enrichment of its whole undirected component.
		for (let root of this.workspace.roots()) {
			if (!this.publisher.hasPublished(root) && !queued.has(root)) {
				entries.add(root)
			}
		}

		for (let filePath of this.openPaths.keys()) {
			if (!this.needsOwnEntry(filePath)) {
				continue
			}

			for (let reached of this.reachOf(filePath)) {
				if (changed.has(reached)) {
					entries.add(filePath)
					break
				}
			}
		}

		return [...entries]
	}

	// The entries, then the fallbacks, then the hand-over, in one callback. See
	// "Batches" in DEVELOPMENT.md.
	private analyseBatch(entries: Array<string>, focus?: string): void {
		let reaches = this.reachesOf(entries)
		// The URIs the entries stopped reporting on, for `retireEntries`.
		let dropped = new Set<string>()
		let analysed = new Set<string>()

		for (let entryPath of this.analysisOrder(reaches)) {
			this.analyseAndPublish(entryPath, focus, dropped)
			analysed.add(entryPath)
		}

		for (let uncovered of this.analysisOrder(
			this.reachesOf(this.uncoveredBy(reaches)),
		)) {
			// A fallback that ran earlier may have covered it.
			if (!this.needsOwnAnalysis(uncovered)) {
				continue
			}

			this.analyseAndPublish(uncovered, focus, dropped)
			analysed.add(uncovered)
		}

		// A sweep no longer owes what this batch analysed.
		if (this.sweep.queue.length > 0) {
			this.sweep.queue = this.sweep.queue.filter(
				(entryPath) => !analysed.has(entryPath),
			)
		}

		this.retireEntries(dropped)
	}

	// #endregion

	// #region The sweep

	// Queues a batch over every entry, replacing what a previous sweep left.
	// See "The workspace sweep" in DEVELOPMENT.md.
	private startSweep(focus: string | undefined): void {
		let reaches = this.reachesOf(this.everyEntry())

		this.sweep = {
			queue: this.analysisOrder(reaches),
			reaches,
			phase: "entries",
			uncovered: new Set(),
			total: new Set([...reaches.values()].flatMap((each) => [...each]))
				.size,
			covered: new Set(),
			focus,
		}

		this.reportSweep()
		this.armSweepChunk()
	}

	// Arms the next entry of the sweep one macrotask away, after the loop has
	// read waiting requests. At most one is armed.
	private armSweepChunk(): void {
		if (this.sweepChunk !== null) {
			return
		}

		this.sweepChunk = setImmediate(() => {
			this.sweepChunk = null
			this.runSweepChunk()
		})
	}

	// One entry of the sweep. See "The workspace sweep" in DEVELOPMENT.md.
	private runSweepChunk(): void {
		let entryPath = this.sweep.queue.shift()

		if (entryPath === undefined) {
			if (this.sweep.phase === "entries") {
				this.sweep.phase = "fallbacks"
				this.sweep.queue = this.analysisOrder(
					this.reachesOf(this.sweep.uncovered),
				)
				this.sweep.reaches = new Map()
				this.sweep.uncovered = new Set()

				this.armSweepChunk()

				return
			}

			// Retired once, at the end: mid-sweep, the entry taking a file over is
			// usually still queued.
			this.retireEntries(this.sweepDropped)
			this.sweepDropped.clear()
			this.sweep = emptySweep()
			this.publisher.publishConfiguration()
			this.progress.end()
			// After the last publish. A window armed mid-sweep keeps this a no-op.
			this.answerIdle()

			return
		}

		if (this.sweep.phase === "entries") {
			this.analyseAndPublish(
				entryPath,
				this.sweep.focus,
				this.sweepDropped,
			)

			let reached = this.sweep.reaches.get(entryPath) ?? []

			// Collected now and analysed once every entry has run, since a later
			// root may read what this one could not.
			for (let filePath of this.uncoveredIn(reached)) {
				this.sweep.uncovered.add(filePath)
			}

			for (let filePath of reached) {
				this.sweep.covered.add(filePath)
			}

			this.reportSweep()
		} else if (this.needsOwnAnalysis(entryPath)) {
			// A later entry or a change batch may have covered it since it was
			// queued.
			this.analyseAndPublish(
				entryPath,
				this.sweep.focus,
				this.sweepDropped,
			)
		}

		this.armSweepChunk()
	}

	// Tells the client how many files the sweep is through.
	private reportSweep(): void {
		let { covered, total } = this.sweep

		this.progress.step(
			`Analysing ${covered.size} of ${total}`,
			covered.size,
			total,
		)
	}

	// #endregion

	// #region Entries and coverage

	// Analyses one entry and publishes every file's list, dependencies
	// included.
	private analyseAndPublish(
		filePath: string,
		focus: string | undefined,
		dropped: Set<string>,
	) {
		// Through the Workspace, so the analysis fills the cache every request
		// reads, for every Module of the graph.
		let uri = this.openPaths.get(filePath)
		let document = uri === undefined ? undefined : this.documents.get(uri)
		let analysis = this.workspace.analysisOf(filePath, {
			annotationsFor: focus,
		})

		// The Workspace holds nothing for a standard library source or an
		// unreadable path. An open one is analysed alone; a closed one has nothing
		// to say.
		if (analysis === null) {
			if (uri === undefined || document === undefined) {
				return
			}

			analysis = analyseDocument(document.getText(), filePath, {
				host: this.workspace.host,
				// As in the Workspace, the `tests` block is typed too.
				tests: true,
			})
		}

		// Every file's list under its own URI, dependencies included. See "The
		// analysis loop" in DEVELOPMENT.md.
		let results = new Map<string, Array<common.Diagnostic>>([
			[
				this.publisher.uriFor(filePath),
				[...analysis.diagnostics, ...this.testDiagnosticsFor(filePath)],
			],
		])

		for (let [dependencyPath, diagnostics] of analysis.dependencies) {
			// A dependency writing neither Module section publishes from its own
			// entry; the graph's list for it is a second opinion.
			if (!this.workspace.isModuleFile(dependencyPath)) {
				continue
			}

			results.set(this.publisher.uriFor(dependencyPath), [
				...diagnostics,
				...this.testDiagnosticsFor(dependencyPath),
			])
		}

		this.publisher.publishEntry(filePath, results, dropped)
	}

	// The entry and its transitive dependencies, read off the parses the
	// Workspace holds: what the entry's graph should cover.
	private reachOf(filePath: string): Set<string> {
		let reached = new Set<string>([filePath])
		let pending = [filePath]

		while (pending.length > 0) {
			let current = pending.shift()!

			for (let dependency of this.workspace
				.dependenciesOf(current)
				.values()) {
				if (reached.has(dependency)) {
					continue
				}

				reached.add(dependency)
				pending.push(dependency)
			}
		}

		return reached
	}

	// Each entry's reach, walked once for both the order and the coverage check.
	private reachesOf(filePaths: Iterable<string>): Map<string, Set<string>> {
		return new Map(
			[...filePaths].map((filePath) => [
				filePath,
				this.reachOf(filePath),
			]),
		)
	}

	// The entries reaching the most files first, so an overlapping smaller
	// graph is a cache read. See "Batches" in DEVELOPMENT.md.
	private analysisOrder(reaches: Map<string, Set<string>>): Array<string> {
		return [...reaches.keys()].sort(
			(left, right) => reaches.get(right)!.size - reaches.get(left)!.size,
		)
	}

	// A file no root's graph reaches: a standard library source, or a buffer
	// outside the workspace folders. An open one is an entry of its own.
	private needsOwnEntry(filePath: string): boolean {
		return (
			!this.workspace.knownFiles().has(filePath) ||
			this.workspace.programOf(filePath) === null
		)
	}

	// Every root, which between them cover every file, and every open document
	// that needs an entry of its own.
	private everyEntry(): Array<string> {
		let entries = new Set(this.workspace.roots())

		for (let filePath of this.openPaths.keys()) {
			if (this.needsOwnEntry(filePath)) {
				entries.add(filePath)
			}
		}

		return [...entries]
	}

	// The files these entries should have judged and did not: the fallbacks.
	// See "Batches" in DEVELOPMENT.md.
	private uncoveredBy(reaches: Map<string, Set<string>>): Array<string> {
		let uncovered = new Set<string>()

		for (let reached of reaches.values()) {
			for (let filePath of this.uncoveredIn(reached)) {
				uncovered.add(filePath)
			}
		}

		return [...uncovered]
	}

	// The same question about one entry's reach. It reads the cache, so it is
	// only true right after the entry ran. A file the Workspace cannot read is
	// left out: there is no text to judge.
	private uncoveredIn(reached: Iterable<string>): Array<string> {
		let uncovered: Array<string> = []

		for (let filePath of reached) {
			if (
				!this.needsOwnAnalysis(filePath) ||
				this.workspace.programOf(filePath) === null
			) {
				continue
			}

			uncovered.push(filePath)
		}

		return uncovered
	}

	// Whether a file needs its own entry: nothing judged it, or it writes
	// neither Module section. The second holds even when cached, since only its
	// own entry publishes its list.
	private needsOwnAnalysis(filePath: string): boolean {
		return (
			!this.workspace.isAnalysed(filePath) ||
			!this.workspace.isModuleFile(filePath)
		)
	}

	// Retires the entries that stopped being entries and clears what nobody
	// claims, after every analysis has published. See "Who owns a published
	// list" in DEVELOPMENT.md.
	private retireEntries(dropped: Set<string>): void {
		let roots = new Set(this.workspace.roots())
		let retiring = new Set<string>()

		for (let entryPath of this.publisher.entries()) {
			// A current root, or an open document no root reaches, stays.
			if (
				roots.has(entryPath) ||
				(this.openPaths.has(entryPath) && this.needsOwnEntry(entryPath))
			) {
				continue
			}

			if (
				this.publisher.claimedElsewhere(
					this.publisher.uriFor(entryPath),
					entryPath,
				) ||
				!this.workspace.knownFiles().has(entryPath) ||
				this.workspace.programOf(entryPath) === null
			) {
				retiring.add(entryPath)
			}
		}

		let orphaned = new Set(dropped)

		// Every retirement is recorded before anything is cleared, so two
		// entries owning each other's URIs do not each count on the other.
		for (let entryPath of retiring) {
			for (let targetUri of this.publisher.release(entryPath)) {
				orphaned.add(targetUri)
			}
		}

		// Mid-sweep, the new owner of an orphan may still be queued, so the
		// sweep decides at its end.
		if (this.sweepChunk !== null) {
			for (let targetUri of orphaned) {
				this.sweepDropped.add(targetUri)
			}

			return
		}

		for (let targetUri of orphaned) {
			if (this.publisher.claimedElsewhere(targetUri)) {
				continue
			}

			this.publisher.publish(targetUri, [])
		}
	}

	// Idle when neither the window nor a sweep callback is armed. See "Waiting
	// for idle" in DEVELOPMENT.md.
	private isIdle(): boolean {
		return this.analysisTimer === null && this.sweepChunk === null
	}

	// The waiters are taken before they are told, so one that asks again waits
	// for the next quiet moment.
	private answerIdle(): void {
		if (!this.isIdle() || this.idleWaiters.length === 0) {
			return
		}

		let waiters = this.idleWaiters

		this.idleWaiters = []

		for (let waiter of waiters) {
			waiter()
		}
	}

	// #endregion
}
