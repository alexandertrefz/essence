import { canonicalPath } from "@essence-lang/compiler/modules"
import { collectTestRun } from "@essence-lang/compiler/testing"
import type { TestEvent } from "@essence-lang/runtime/Testing"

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

// A test that the run will report, in the order of its events.
export type PlannedTest = {
	id: string
	module: string | null
	// Whether it gets a dot. A test that a filter left out does not.
	isShown: boolean
}

type Mark = "pending" | "passed" | "failed" | "skipped"

type FileProgress = {
	fileName: string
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
	heading: string
	// Whether the compile leaves the main thread free, which the progress in the
	// terminal's tab needs. See `TabProgress`.
	isInWorkers: boolean
	isHidden?: boolean
	pace?: Pace
}

const GAP = "  "

export class TestProgress {
	private context: CLIContext
	private files: Array<FileProgress>
	// By the path a Module is known under.
	private byPath: Map<string, FileProgress>
	private byName: Map<string, FileProgress>
	private byTest = new Map<
		string,
		{ file: FileProgress; dot: number | null }
	>()
	private hasRows: boolean
	private heading: Array<string>
	private rows: LiveRows
	private layout: number
	private progress: Progress
	private isCompiling = true
	private isRunning = false

	constructor(
		context: CLIContext,
		inputFileNames: Array<string>,
		options: TestProgressOptions,
	) {
		let { palette, report, terminal } = context

		this.context = context
		this.files = inputFileNames.map(createFile)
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
												({ compile }) =>
													compile === "failed",
											),
										}
									: null,
						}
					: null,
			pace: options.pace,
			draw: (spinner) => this.draw(spinner),
		})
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

	// Says which tests will run, once every bundle is loaded. A Module that is not
	// one of the files brings a row of its own.
	plan(tests: Array<PlannedTest>): void {
		this.isRunning = true

		for (let { id, module, isShown } of tests) {
			let path = module ?? ""
			let file = this.byPath.get(path)

			if (file === undefined) {
				file = { ...createFile(path), compile: "done" }
				this.byPath.set(path, file)
				this.files.push(file)
			}

			file.expected += 1
			this.byTest.set(id, {
				file,
				dot: isShown ? file.marks.push("pending") - 1 : null,
			})
		}

		for (let file of this.files) {
			this.settle(file)
		}

		// The last frame that is sure to come before the tests.
		this.progress.update()
		this.progress.flush()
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
		let [only] = this.files

		if (this.hasRows) {
			let unsettled = this.files.findIndex((file) => !this.isFinal(file))

			return this.rows.draw({
				heading: this.heading,
				foot: ["", this.progressBar()],
				length: this.files.length,
				row: (position) =>
					this.row(this.files[position] as FileProgress, spinner),
				isFinal: (position) =>
					position < this.files.length &&
					(unsettled === -1 || position < unsettled),
			})
		}

		return {
			lines: [
				this.files.length === 1 && only !== undefined
					? truncate(
							// One step to the left of a row, as it stands alone.
							this.pendingRow(only, spinner).slice(GAP.length),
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
		return file.settled !== null && this.isFinal(file)
			? file.settled
			: this.pendingRow(file, spinner)
	}

	private pendingRow(file: FileProgress, spinner: string): string {
		let { palette, report, theme } = this.context
		let isActive =
			file.compile === "compiling" ||
			(file.reported > 0 && file.reported < file.expected)

		if (file.compile === "failed") {
			return renderTestFileRow(
				{ fileName: file.fileName, tests: [], hasCompiled: false },
				report,
				this.layout,
			)
		}

		return renderTestFileRow(
			{
				fileName: file.fileName,
				mark: isActive
					? palette.context(spinner)
					: palette.chrome(theme.symbols.pending),
				detail: this.isRunning ? this.dots(file) : this.activity(file),
			},
			report,
			this.layout,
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
	private dots(file: FileProgress): string {
		let { palette, terminal, theme } = this.context
		let counts = this.files.map(({ marks }) =>
			visibleLength(`${marks.length} of ${marks.length}`),
		)
		let countWidth = Math.max(...counts)
		let room =
			terminal.width -
			2 * GAP.length -
			this.layout -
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
		let { done, total } = this.tests()
		let compiled = this.files.filter(
			({ compile }) => compile === "done" || compile === "failed",
		).length

		return (
			(compiled / this.files.length + (total === 0 ? 0 : done / total)) /
			2
		)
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
		let active = this.files.find(({ compile }) => compile === "compiling")
		let compiled = this.files.filter(
			({ compile }) => compile === "done" || compile === "failed",
		).length

		return renderProgressBar(
			{
				...(this.isRunning
					? { ...this.tests(), unit: "tests" }
					: { done: compiled, total: this.files.length }),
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

function createFile(fileName: string): FileProgress {
	return {
		fileName,
		compile: "waiting",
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
