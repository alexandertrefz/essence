import { canonicalPath } from "@essence-lang/compiler/modules"

import type { CLIContext } from "./context"
import { shownPath } from "./paths"
import {
	attributeDiagnostics,
	type CompileOutcome,
	type StageName,
	stageLabels,
} from "./pipeline"
import {
	type BatchLayout,
	batchLayout,
	isClean,
	renderBatchHeading,
	renderBatchRow,
	renderCleanFiles,
	renderPendingRow,
	renderProgressBar,
} from "./report"
import { type Drawing, elapsedSince, type Pace, Progress } from "./spinner"
import { TabProgress } from "./terminal"

// What a compile shows while it runs. A batch that ends in a report draws the
// report's own rows, so the report can take their place without a line moving.

type FileProgress = {
	inputFileName: string
	outputFileName: string | null
	stage: StageName | null
	startedAt: number
	outcome: CompileOutcome | null
}

type CompileProgressOptions = {
	// Null where nothing is written, as for `check`.
	outputs: ReadonlyMap<string, string> | null
	emits: boolean
	// Whether the run ends in the report of a batch. Another shows only its bar.
	reports: boolean
	// The line over the rows. See `renderBatchHeading`.
	heading: string | null
	// Whether the compile leaves the main thread free, which the progress in the
	// terminal's tab needs. See `TabProgress`.
	isInWorkers: boolean
	// Which file each Diagnostic is reported under, `attributeDiagnostics` when
	// absent. It has to be what the report does, so that a row never changes.
	arrange?: (outcomes: Array<CompileOutcome>) => Array<CompileOutcome>
	// Whether the run draws nothing at all.
	isHidden?: boolean
	pace?: Pace
}

const stages = Object.keys(stageLabels) as Array<StageName>

export class CompileProgress {
	private context: CLIContext
	private files: Array<FileProgress>
	private byName: Map<string, FileProgress>
	private stageCount: number
	private hasRows: boolean
	private layout: BatchLayout
	private heading: Array<string>
	private arrange: NonNullable<CompileProgressOptions["arrange"]>
	private progress: Progress
	// The lines of the report that left the region, which are on the screen for good.
	private printed: Array<string> = []
	// The outcomes as the report will show them, and the files whose row is final.
	private shown: Array<CompileOutcome | null> = []
	private settled: Array<boolean> = []
	private isStale = true
	// By input name. Each is a question to the file system, and only files that
	// share a Diagnostic need one.
	private paths = new Map<string, string>()

	constructor(
		context: CLIContext,
		inputFileNames: Array<string>,
		options: CompileProgressOptions,
	) {
		this.context = context
		this.files = inputFileNames.map((inputFileName) => ({
			inputFileName,
			outputFileName: options.outputs?.get(inputFileName) ?? null,
			stage: null,
			startedAt: 0,
			outcome: null,
		}))
		this.byName = new Map(
			this.files.map((file) => [file.inputFileName, file]),
		)
		this.stageCount = options.emits
			? stages.length
			: stages.indexOf("validate") + 1
		this.hasRows = options.reports
		this.layout = batchLayout(this.files, context.report)
		this.heading = renderBatchHeading(
			options.heading,
			this.files.length,
			context.report,
		)
		this.arrange = options.arrange ?? attributeDiagnostics
		this.progress = new Progress({
			terminal: context.terminal,
			theme: context.theme,
			enabled:
				!context.options.json &&
				!context.options.quiet &&
				options.isHidden !== true,
			tab:
				context.capabilities.tabProgress && options.isInWorkers
					? {
							progress: new TabProgress(context.terminal.stderr),
							state: () => ({
								share: this.share(),
								hasFailed: this.files.some(
									({ outcome }) => outcome?.ok === false,
								),
							}),
						}
					: null,
			pace: options.pace,
			draw: (spinner) => this.draw(spinner),
		})
	}

	start(): void {
		this.progress.start()
	}

	stage(inputFileName: string, stage: StageName): void {
		let file = this.byName.get(inputFileName)

		if (file === undefined) {
			return
		}

		if (file.stage === null) {
			file.startedAt = performance.now()
		}

		file.stage = stage
		this.progress.update()
	}

	finish(outcome: CompileOutcome): void {
		let file = this.byName.get(outcome.inputFileName)

		if (file === undefined) {
			return
		}

		file.outcome = outcome
		this.isStale = true
		this.progress.update()
	}

	stop(): void {
		this.progress.stop()
	}

	// Ends the progress with the report that `print` writes. It gets the number of
	// the report's lines that are on the screen already.
	replace(print: (printed: number) => void): void {
		this.progress.replace(() => print(this.printed.length))
	}

	// Files that share a Module report its Diagnostics once, under the file that
	// `attributeDiagnostics` picks. So a row is final only once no file that is
	// still to come can take one of its Diagnostics over.
	private settle(): void {
		if (!this.isStale) {
			return
		}

		this.isStale = false

		let finished = this.files.flatMap(({ outcome }) => outcome ?? [])
		let attributed = new Map(
			this.arrange(finished).map((outcome) => [
				outcome.inputFileName,
				outcome,
			]),
		)
		let open = this.files.findIndex((file) => file.outcome === null)
		let openPaths: Set<string> | null = null

		this.shown = this.files.map(
			({ inputFileName }) => attributed.get(inputFileName) ?? null,
		)
		this.settled = this.files.map(({ outcome }, index) => {
			if (outcome === null) {
				return false
			}

			let shared = outcome.modules
				.slice(0, -1)
				.filter((module) => module.diagnostics.length > 0)

			if (open === -1 || shared.length === 0) {
				return true
			}

			openPaths ??= new Set(
				this.files
					.filter((file) => file.outcome === null)
					.map((file) => this.pathOf(file.inputFileName)),
			)

			return (
				index < open &&
				shared.every((module) => !openPaths?.has(module.fileName))
			)
		})
	}

	private pathOf(inputFileName: string): string {
		let filePath = this.paths.get(inputFileName)

		if (filePath === undefined) {
			filePath = canonicalPath(inputFileName)
			this.paths.set(inputFileName, filePath)
		}

		return filePath
	}

	private draw(spinner: string): Drawing {
		let [only] = this.files

		if (this.files.length === 1 && only !== undefined) {
			return { lines: [this.fileLine(only, spinner)] }
		}

		return this.hasRows
			? this.drawRows(spinner)
			: { lines: [this.progressBar(true)] }
	}

	private fileLine(file: FileProgress, spinner: string): string {
		let { palette } = this.context
		let name = palette.path(shownPath(file.inputFileName))

		return `  ${palette.context(spinner)} ${name} ${this.activity(file)}`
	}

	private activity({ stage, startedAt }: FileProgress): string {
		let { palette } = this.context

		if (stage === null) {
			return ""
		}

		let elapsed = elapsedSince(startedAt)

		return palette.context(
			elapsed === null
				? stageLabels[stage]
				: `${stageLabels[stage]} ${elapsed}`,
		)
	}

	// How much of the work is done. A file that is compiling counts for the stages
	// it is through.
	private share(): number {
		let total = this.files.reduce(
			(sum, { outcome, stage }) =>
				sum +
				(outcome !== null
					? 1
					: stage === null
						? 0
						: stages.indexOf(stage) / this.stageCount),
			0,
		)

		return total / this.files.length
	}

	// `names` is for a batch without a row for the file that is compiling.
	private progressBar(names: boolean): string {
		let { palette, report } = this.context
		let active = names
			? this.files.find(
					({ outcome, stage }) => outcome === null && stage !== null,
				)
			: undefined

		return renderProgressBar(
			{
				done: this.files.filter(({ outcome }) => outcome !== null)
					.length,
				total: this.files.length,
				share: this.share(),
				activity:
					active === undefined
						? ""
						: `${palette.path(
								shownPath(active.inputFileName),
							)} ${this.activity(active)}`,
			},
			report,
		)
	}

	// The files that have a row, in the order of the report.
	private rowIndexes(): Array<number> {
		let indexes = this.files.map((_, index) => index)

		return this.layout.emits
			? indexes
			: indexes.filter((index) => {
					let outcome = this.shown[index]

					return (
						this.settled[index] === true &&
						outcome != null &&
						!isClean(outcome)
					)
				})
	}

	private row(index: number, spinner: string): string {
		let { report } = this.context
		let file = this.files[index] as FileProgress
		let outcome = this.shown[index]

		return outcome != null
			? renderBatchRow(outcome, report, this.layout)
			: renderPendingRow(
					file.inputFileName,
					file.stage === null
						? null
						: { spinner, text: this.activity(file) },
					report,
					this.layout,
				)
	}

	// The rows that fit on the screen over the bar. Where there are more, those at
	// the top leave the region once they are final, and the report goes on after
	// them.
	private drawRows(spinner: string): Drawing {
		this.settle()

		let { live } = this.context.terminal
		let indexes = this.rowIndexes()

		if (indexes.length === 0) {
			return { lines: [this.progressBar(true)] }
		}

		let clean = this.layout.emits
			? 0
			: this.shown.filter(
					(outcome, index) =>
						this.settled[index] === true &&
						outcome !== null &&
						isClean(outcome),
				).length
		let heading = this.heading.slice(this.printed.length)
		let foot = [
			...(clean === 0
				? []
				: [renderCleanFiles(clean, this.context.report)]),
			"",
			this.progressBar(!this.layout.emits),
		]
		let space = Math.max(1, live.room - live.rowsOf([...heading, ...foot]))
		let next = Math.max(0, this.printed.length - this.heading.length)
		// A file before it can still gain a row of its own until it is settled.
		let unsettled = this.settled.indexOf(false)
		let isFinal = (position: number): boolean => {
			let index = indexes[position]

			return (
				index !== undefined && (unsettled === -1 || index < unsettled)
			)
		}
		let above: Array<string> = []

		while (indexes.length - next > space && isFinal(next)) {
			above.push(this.row(indexes[next] as number, spinner))
			next += 1
		}

		let rows = indexes
			.slice(next, next + space)
			.map((index) => this.row(index, spinner))

		// A row wider than the window takes more than one line of it.
		while (live.rowsOf(rows) > space && isFinal(next)) {
			above.push(rows.shift() as string)
			next += 1
		}

		if (live.rowsOf(rows) > space || indexes.length - next > rows.length) {
			while (rows.length > 0 && live.rowsOf(rows) >= space) {
				rows.pop()
			}

			rows.push(this.moreLine(indexes.length - next - rows.length))
		}

		if (above.length > 0) {
			above.unshift(...heading)
			heading = []
			this.printed.push(...above)
		}

		return { above, lines: [...heading, ...rows, ...foot] }
	}

	private moreLine(count: number): string {
		let { palette } = this.context

		return `    ${palette.chrome(`… ${count} more`)}`
	}
}
