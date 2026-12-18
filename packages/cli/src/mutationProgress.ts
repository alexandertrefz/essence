import type { MutationSite } from "@essence-lang/compiler/mutation"

import type { CLIContext } from "./context"
import {
	type MutantCounts,
	type MutantRecord,
	renderCounts,
	tallyMutants,
} from "./mutationReport"
import { shownPath } from "./paths"
import type { CompileOutcome } from "./pipeline"
import { renderProgressBar } from "./report"
import { type Drawing, elapsedSince, type Pace, Progress } from "./spinner"
import { TabProgress } from "./terminal"

// What `essence test --mutate` shows while it runs: a bar, and under it what became
// of the mutants so far. The score takes the place of the bar. The report of a file
// is printed over them once its last mutant is judged.

type MutationProgressOptions = {
	// Whether the compile leaves the main thread free, which the progress in the
	// terminal's tab needs. See `TabProgress`.
	isInWorkers: boolean
	strict: boolean
	pace?: Pace
}

// What is known of the mutants before the first one is judged.
type MutationPlan = {
	// How many will be judged.
	total: number
	uncovered: number
	// How many sites `--mutation-limit` leaves.
	unjudged: number
}

const INDENT = "  "

// How much of the bar the compile and the first run of the tests take. The mutants
// are most of the work.
const PREPARATION = 0.1

export class MutationProgress {
	private context: CLIContext
	private files: Map<string, "waiting" | "compiling" | "done" | "failed">
	private strict: boolean
	private progress: Progress
	private phase: "compile" | "baseline" | "mutants" = "compile"
	private planned: MutationPlan = { total: 0, uncovered: 0, unjudged: 0 }
	private counts: MutantCounts = tallyMutants([])
	private current: { site: MutationSite; startedAt: number } | null = null
	// The lines of the report that are on the screen for good, and those that join
	// them with the next frame.
	private printed = 0
	private pending: Array<string> = []

	constructor(
		context: CLIContext,
		inputFileNames: Array<string>,
		options: MutationProgressOptions,
	) {
		this.context = context
		this.files = new Map(inputFileNames.map((name) => [name, "waiting"]))
		this.strict = options.strict
		this.progress = new Progress({
			terminal: context.terminal,
			theme: context.theme,
			enabled: !context.options.json && !context.options.quiet,
			tab: context.capabilities.tabProgress
				? {
						progress: new TabProgress(context.terminal.stderr),
						state: () => this.tabState(options.isInWorkers),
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
		this.files.set(inputFileName, "compiling")
		this.progress.update()
	}

	finish(outcome: CompileOutcome): void {
		this.files.set(outcome.inputFileName, outcome.ok ? "done" : "failed")
		this.progress.update()
	}

	// Says that the project's own tests run from now on, on the main thread. Nothing
	// may handle a signal then, so this takes the progress out of the tab.
	endCompile(): void {
		this.phase = "baseline"
		this.progress.flush()
	}

	plan(planned: MutationPlan): void {
		this.phase = "mutants"
		this.planned = planned
		this.progress.update()
	}

	judging(site: MutationSite): void {
		this.current = { site, startedAt: performance.now() }
		this.progress.update()
	}

	record({ status }: MutantRecord): void {
		this.counts[status] += 1
		this.progress.update()
	}

	// Takes the report of a file that has no mutant left to judge. It is printed only
	// where the rest of the report will follow it on the same screen.
	finishFile(report: Array<string>): void {
		if (this.context.terminal.stdout.isTTY === true) {
			this.pending.push(...report)
			this.progress.update()
		}
	}

	stop(): void {
		this.progress.stop()
	}

	// Ends the progress with the report that `print` writes. It gets the number of
	// the report's lines that are on the screen already.
	replace(print: (printed: number) => void): void {
		this.progress.replace(() => print(this.printed))
	}

	private draw(spinner: string): Drawing {
		let above: Array<string> = []

		// The report opens with a blank line, which leaves with its first file.
		if (this.pending.length > 0) {
			above = [...(this.printed === 0 ? [""] : []), ...this.pending]
			this.printed += above.length
			this.pending = []
		}

		return {
			above,
			lines: [
				...(this.printed === 0 ? [""] : []),
				...(this.phase === "mutants"
					? this.mutants(spinner)
					: this.preparation(spinner)),
			],
		}
	}

	private preparation(spinner: string): Array<string> {
		let { palette, report } = this.context
		let states = [...this.files]
		let [active] = states.find(([, state]) => state === "compiling") ?? []
		let activity =
			this.phase === "baseline"
				? palette.context("running the tests once without a change")
				: active === undefined
					? palette.context("compiling")
					: `${palette.context("compiling")} ${palette.path(
							shownPath(active),
						)}`

		return [
			renderProgressBar(
				{
					done: this.compiled(),
					total: this.files.size,
					share: this.share(),
					activity: "",
				},
				report,
			),
			`${INDENT}${palette.context(spinner)} ${activity}`,
		]
	}

	private mutants(spinner: string): Array<string> {
		let { report } = this.context
		let counts = renderCounts(
			{ ...this.counts, uncovered: this.planned.uncovered },
			report,
			{ unjudged: this.planned.unjudged, strict: this.strict },
		)

		return [
			renderProgressBar(
				{
					done: this.judged(),
					total: this.planned.total,
					unit: "mutants",
					share: this.share(),
					activity: this.activity(spinner),
				},
				report,
			),
			// The row is there from the start, so that the bar does not move.
			...(counts.length === 0 ? [""] : counts),
		]
	}

	private activity(spinner: string): string {
		let { palette } = this.context

		if (this.current === null) {
			return palette.context(spinner)
		}

		let { site, startedAt } = this.current
		let place = `${palette.path(shownPath(site.module ?? ""))}:${
			site.position.start.line
		}`

		return [
			palette.context(spinner),
			place,
			palette.context(elapsedSince(startedAt) ?? ""),
		]
			.filter((part) => part !== "")
			.join(" ")
	}

	private compiled(): number {
		return [...this.files.values()].filter(
			(state) => state === "done" || state === "failed",
		).length
	}

	// Every mutant that was run, whatever became of it. A hung one is among them, and
	// a site that no test reaches is not.
	private judged(): number {
		let { hung, invalid, killed, survived } = this.counts

		return hung + invalid + killed + survived
	}

	private share(): number {
		let { total } = this.planned

		return this.phase === "mutants"
			? PREPARATION +
					(1 - PREPARATION) *
						(total === 0 ? 1 : this.judged() / total)
			: (PREPARATION * this.compiled()) / this.files.size
	}

	// A mutant runs in a Worker, and compiling one takes a moment. So the main thread
	// is free but for the first run of the tests, and for a compile on it.
	private tabState(
		isInWorkers: boolean,
	): { share: number; hasFailed: boolean } | null {
		switch (this.phase) {
			case "compile":
				return isInWorkers
					? {
							share: this.share(),
							hasFailed: [...this.files.values()].includes(
								"failed",
							),
						}
					: null
			case "baseline":
				return null
			case "mutants":
				return {
					share: this.share(),
					hasFailed: this.strict && this.counts.survived > 0,
				}
		}
	}
}
