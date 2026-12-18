import { canonicalPath } from "@essence-lang/compiler/modules"
import { collectTestRun } from "@essence-lang/compiler/testing"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import type { CompileObserver } from "./compile"
import type { CLIContext } from "./context"
import { padEnd, padStart, truncate, visibleLength } from "./layout"
import { LiveRows } from "./liveRows"
import { shownPath } from "./paths"
import type { CompileOutcome } from "./pipeline"
import { renderBatchHeading, renderProgressBar } from "./report"
import { type Drawing, elapsedSince, type Pace, Progress } from "./spinner"
import { TabProgress } from "./terminal"
import { renderTestFileRow, testFilesLayout } from "./testReport"

// What `essence test` shows while it compiles and runs. A run that ends in a line
// for each file draws those lines from the start, and they stay where they are. Any
// other run draws one line.

// A test that the report will hold, in the order of its events.
export type PlannedTest = {
	id: string
	// The entry whose bundle holds it.
	entry: string
	module: string | null
	// Whether it gets a dot. A test that a filter left out does not.
	isShown: boolean
	// What an earlier run said of it, where a watch session does not run it again.
	earlier?: Array<TestEvent>
}

// The tests that the events of an earlier run tell of.
export function testsIn(
	entry: string,
	events: Array<TestEvent>,
): Array<PlannedTest & { earlier: Array<TestEvent> }> {
	let tests = new Map<string, PlannedTest & { earlier: Array<TestEvent> }>()

	for (let event of events) {
		switch (event.kind) {
			case "test-start":
			case "test-skip":
			case "test-deselected":
				tests.set(event.id, {
					id: event.id,
					entry,
					module: event.module,
					isShown: event.kind !== "test-deselected",
					earlier: [event],
				})
				break
			default:
				if ("id" in event) {
					tests.get(event.id)?.earlier.push(event)
				}
		}
	}

	return [...tests.values()]
}

type Mark = "pending" | "passed" | "failed" | "skipped"

type FileProgress = {
	fileName: string
	// Whether this run compiles it.
	isCompiled: boolean
	compile: "waiting" | "compiling" | "done" | "failed"
	startedAt: number
	// The tests that have a dot, and what became of them.
	marks: Array<Mark>
	// How many tests will be reported, with those that have no dot.
	expected: number
	reported: number
	events: Array<TestEvent>
	// The line of the report, once nothing of it can change.
	settled: string | null
}

type TestProgressOptions = {
	// Whether the run ends in a line for each file.
	hasRows: boolean
	// The line over the files, or null where one stands there already.
	heading: string | null
	// The files that this run compiles, where it is not all of them. The others show
	// what an earlier run said of them.
	compiles?: Array<string>
	earlier?: Array<PlannedTest>
	// Those of the others that did not compile then.
	notCompiled?: Array<string>
	// How many lines the report has under the one that takes the bar's place. They are
	// kept free, so that a full screen does not scroll at the end.
	below?: number
	// Called before the first frame is drawn.
	onShow?: () => void
	// Whether the compile leaves the main thread free, which the progress in the
	// terminal's tab needs. See `TabProgress`.
	isInWorkers: boolean
	isHidden?: boolean
	pace?: Pace
}

const GAP = "  "

export class TestProgress {
	readonly hasRows: boolean
	private context: CLIContext
	// The files the run is about, and after them the Modules that came with one.
	private asked: Array<FileProgress>
	private files: Array<FileProgress>
	// By the path a Module is known under.
	private byPath: Map<string, FileProgress>
	private byName: Map<string, FileProgress>
	private byTest = new Map<
		string,
		{ file: FileProgress; dot: number | null }
	>()
	private heading: Array<string>
	private rows: LiveRows
	private layout: number
	private below: Array<string>
	private progress: Progress
	private isCompiling = true
	private isRunning = false
	// The files that no test reaches, while they are counted.
	private counted: { done: number; total: number } | null = null

	constructor(
		context: CLIContext,
		inputFileNames: Array<string>,
		options: TestProgressOptions,
	) {
		let { palette, report, terminal } = context

		this.context = context
		this.asked = inputFileNames.map((fileName) => ({
			...createFile(fileName),
			isCompiled: options.compiles?.includes(fileName) ?? true,
			compile: options.notCompiled?.includes(fileName)
				? "failed"
				: "waiting",
		}))
		this.files = this.asked
		this.byName = new Map(this.files.map((file) => [file.fileName, file]))
		this.byPath = new Map(
			this.files.map((file) => [canonicalPath(file.fileName), file]),
		)
		this.hasRows = options.hasRows
		this.layout = testFilesLayout(inputFileNames, report)
		// The report starts with a blank line, so the rows do too.
		this.heading = [
			"",
			...renderBatchHeading(
				options.heading,
				inputFileNames.length,
				report,
			),
		]
		this.below = Array.from({ length: options.below ?? 0 }, () => "")
		this.rows = new LiveRows(terminal.live, palette)
		this.progress = new Progress({
			terminal,
			theme: context.theme,
			enabled:
				!context.options.json &&
				!context.options.quiet &&
				options.isHidden !== true,
			tab:
				context.capabilities.tabProgress && options.isInWorkers
					? {
							progress: new TabProgress(terminal.stderr),
							state: () =>
								this.isCompiling
									? {
											share: this.share(),
											hasFailed: this.files.some(
												({ compile, isCompiled }) =>
													isCompiled &&
													compile === "failed",
											),
										}
									: null,
						}
					: null,
			pace: options.pace,
			onShow: options.onShow,
			draw: (spinner) => this.draw(spinner),
		})
		this.take(options.earlier ?? [])
	}

	start(): void {
		this.progress.start()
	}

	stage(inputFileName: string): void {
		let file = this.byName.get(inputFileName)

		if (file?.compile === "waiting") {
			file.compile = "compiling"
			file.startedAt = performance.now()
		}

		this.progress.update()
	}

	finish(outcome: CompileOutcome): void {
		let file = this.byName.get(outcome.inputFileName)

		if (file !== undefined) {
			file.compile = outcome.ok ? "done" : "failed"
		}

		this.progress.update()
	}

	// Says that code of the project runs from now on, on the main thread. Nothing may
	// handle a signal then, since no handler runs while a test keeps the thread busy.
	// So this takes the progress out of the tab, however soon after the last frame.
	endCompile(): void {
		this.isCompiling = false
		this.progress.flush()
	}

	// Says which tests will run, once every bundle is loaded. It takes the place of
	// what the rows showed of an earlier run.
	plan(tests: Array<PlannedTest>): void {
		this.isRunning = true
		this.files = this.asked
		this.byPath = new Map()

		for (let file of this.files) {
			this.byPath.set(canonicalPath(file.fileName), file)
			file.events = []
			file.settled = null
		}

		this.take(tests)

		// The last frame that is sure to come before the tests. Rows settle in place, so
		// they do no harm in a run that ends at once.
		if (this.hasRows && this.tests().total > 0) {
			this.progress.showNow()
		}

		this.progress.update()
		this.progress.flush()
	}

	// Gives each test to the row of its Module. A Module that is not one of the files
	// brings a row of its own, where the report has one.
	private take(tests: Array<PlannedTest>): void {
		let listed = new Set(
			tests
				.filter(({ isShown }) => isShown || this.context.report.verbose)
				.map(({ module }) => module),
		)

		for (let { earlier, id, isShown, module } of tests) {
			let path = module ?? ""
			let file = this.byPath.get(path)

			if (file === undefined) {
				if (!listed.has(module)) {
					continue
				}

				file = createFile(path)
				this.byPath.set(path, file)
				this.files = [...this.files, file]
			}

			if (earlier !== undefined) {
				file.events.push(...earlier)

				continue
			}

			file.expected += 1
			this.byTest.set(id, {
				file,
				dot: isShown ? file.marks.push("pending") - 1 : null,
			})
		}

		for (let file of this.files) {
			if (this.isRunning || !file.isCompiled) {
				this.settle(file)
			}
		}
	}

	event(event: TestEvent): void {
		if (!("id" in event)) {
			return
		}

		let test = this.byTest.get(event.id)

		if (test === undefined) {
			return
		}

		let { dot, file } = test
		let mark = markOf(event)

		file.events.push(event)

		if (mark === null) {
			return
		}

		if (dot !== null) {
			file.marks[dot] = mark
		}

		file.reported += 1
		this.settle(file)
		this.progress.update()
	}

	// The compile that counts files without a test, after the tests of a coverage run.
	// Only the bar's numbers change, since none of the files has a row.
	counting(total: number): CompileObserver {
		let counted = { done: 0, total }

		this.counted = counted

		return {
			start: () => this.progress.update(),
			stage: () => this.progress.update(),
			finish: () => {
				counted.done += 1
				this.progress.update()
			},
			stop: () => this.stop(),
		}
	}

	stop(): void {
		this.progress.stop()
	}

	// Ends the progress with the report that `print` writes. It gets the number of
	// the report's lines that are on the screen already.
	replace(print: (printed: number) => void): void {
		this.progress.replace(() => print(this.rows.count))
	}

	private settle(file: FileProgress): void {
		if (file.settled === null && file.reported === file.expected) {
			file.settled = renderTestFileRow(
				{
					fileName: file.fileName,
					tests: collectTestRun(file.events).tests,
					hasCompiled: file.compile !== "failed",
				},
				this.context.report,
				this.layout,
			)
		}
	}

	private draw(spinner: string): Drawing {
		if (this.hasRows) {
			let unsettled = this.files.findIndex((file) => !this.isFinal(file))

			return this.rows.draw({
				heading: this.heading,
				foot: ["", this.progressBar(), ...this.below],
				length: this.files.length,
				row: (position) =>
					this.row(this.files[position] as FileProgress, spinner),
				isFinal: (position) =>
					position < this.files.length &&
					(unsettled === -1 || position < unsettled),
			})
		}

		let [only, ...others] = this.files.filter(
			({ isCompiled, marks }) => isCompiled || marks.length > 0,
		)

		return {
			lines: [
				only !== undefined &&
				others.length === 0 &&
				this.counted === null
					? truncate(
							// One step to the left of a row, as it stands alone.
							this.pendingRow(
								only,
								spinner,
								testFilesLayout(
									[only.fileName],
									this.context.report,
								),
							).slice(GAP.length),
							this.context.terminal.width,
						)
					: this.progressBar(),
			],
		}
	}

	private isFinal(file: FileProgress): boolean {
		return this.isRunning && file.settled !== null
	}

	private row(file: FileProgress, spinner: string): string {
		return file.settled ?? this.pendingRow(file, spinner)
	}

	private pendingRow(
		file: FileProgress,
		spinner: string,
		layout: number = this.layout,
	): string {
		let { palette, report, theme } = this.context
		let isActive =
			file.compile === "compiling" ||
			(file.reported > 0 && file.reported < file.expected)

		if (file.compile === "failed") {
			return renderTestFileRow(
				{ fileName: file.fileName, tests: [], hasCompiled: false },
				report,
				layout,
			)
		}

		return renderTestFileRow(
			{
				fileName: file.fileName,
				mark: isActive
					? palette.context(spinner)
					: palette.chrome(theme.symbols.pending),
				detail: this.isRunning
					? this.dots(file, layout)
					: this.activity(file),
			},
			report,
			layout,
		)
	}

	private activity({ compile, startedAt }: FileProgress): string {
		let { palette } = this.context

		switch (compile) {
			case "compiling": {
				let elapsed = elapsedSince(startedAt)

				return palette.context(
					elapsed === null ? "compiling" : `compiling ${elapsed}`,
				)
			}
			case "done":
				return palette.chrome("compiled")
			default:
				return ""
		}
	}

	// A dot for each test, and how many are done. A file with more tests than the
	// window has room for gets a dot for every few of them.
	private dots(file: FileProgress, layout: number): string {
		let { palette, terminal, theme } = this.context
		let counts = this.files.map(({ marks }) =>
			visibleLength(`${marks.length} of ${marks.length}`),
		)
		let countWidth = Math.max(...counts)
		let room =
			terminal.width -
			2 * GAP.length -
			layout -
			2 * GAP.length -
			countWidth
		let width = Math.max(
			1,
			Math.min(
				room,
				Math.max(...this.files.map(({ marks }) => marks.length)),
			),
		)
		let { marks } = file
		let cells =
			marks.length <= width
				? marks
				: Array.from({ length: width }, (_, cell) =>
						worstOf(
							marks.slice(
								Math.floor((cell * marks.length) / width),
								Math.floor(((cell + 1) * marks.length) / width),
							),
						),
					)
		let { dot, dotPending, fail, skip } = theme.symbols
		let drawn = {
			pending: palette.chrome(dotPending),
			passed: palette.worked(dot),
			failed: palette.failed(fail),
			skipped: palette.context(skip),
		}
		let done = marks.filter((mark) => mark !== "pending").length

		return `${padEnd(
			cells.map((mark) => drawn[mark]).join(""),
			width,
		)}${GAP}${padStart(
			`${palette.measure(`${done}`)} of ${marks.length}`,
			countWidth,
		)}`
	}

	// How much of the work is done. The compile is one half of it, and the tests are
	// the other.
	private share(): number {
		let tests = this.tests()
		let files = this.compiled()

		return (
			(files.total === 0 ? 1 : files.done / files.total) / 2 +
			(tests.total === 0 ? 0 : tests.done / tests.total) / 2
		)
	}

	private compiled(): { done: number; total: number } {
		let files = this.files.filter(({ isCompiled }) => isCompiled)

		return {
			done: files.filter(
				({ compile }) => compile === "done" || compile === "failed",
			).length,
			total: files.length,
		}
	}

	private tests(): { done: number; total: number } {
		let marks = this.files.flatMap((file) => file.marks)

		return {
			done: marks.filter((mark) => mark !== "pending").length,
			total: marks.length,
		}
	}

	private progressBar(): string {
		let { palette, report } = this.context

		if (this.counted !== null) {
			return renderProgressBar(
				{
					...this.counted,
					unit: "files without a test",
					share: 1,
					activity: "",
				},
				report,
			)
		}

		let active = this.files.find(({ compile }) => compile === "compiling")

		return renderProgressBar(
			{
				...(this.isRunning
					? { ...this.tests(), unit: "tests" }
					: this.compiled()),
				share: this.share(),
				activity:
					this.hasRows || active === undefined
						? ""
						: `${palette.path(
								shownPath(active.fileName),
							)} ${this.activity(active)}`,
			},
			report,
		)
	}
}

// A file that this run does not compile.
function createFile(fileName: string): FileProgress {
	return {
		fileName,
		isCompiled: false,
		compile: "done",
		startedAt: 0,
		marks: [],
		expected: 0,
		reported: 0,
		events: [],
		settled: null,
	}
}

// What an event says became of its test, or null for one that comes before.
function markOf({ kind }: TestEvent): Mark | null {
	switch (kind) {
		case "test-pass":
			return "passed"
		case "test-fail":
			return "failed"
		case "test-skip":
		case "test-deselected":
			return "skipped"
		default:
			return null
	}
}

// Of a few tests that share a dot, the one to look at.
function worstOf(marks: Array<Mark>): Mark {
	return (
		(["failed", "pending", "passed"] as const).find((mark) =>
			marks.includes(mark),
		) ?? "skipped"
	)
}
