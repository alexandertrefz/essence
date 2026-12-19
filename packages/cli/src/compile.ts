import { type CompileMode, modeOf } from "@essence-lang/compiler/compileMode"

import { optimiserOptionsFor } from "./args"
import type { CommandSpec } from "./commands"
import { CompileProgress } from "./compileProgress"
import type { CLIContext } from "./context"
import { crashesOf, printCrashes } from "./crash"
import { reportToGitHub } from "./githubActions"
import {
	resolveInputFiles,
	resolveOutputFiles,
	totalSourceBytes,
} from "./inputs"
import {
	attributeDiagnostics,
	type CompileOutcome,
	foldFollowOnErrors,
} from "./pipeline"
import {
	type CompileDispatcher,
	createInlineDispatcher,
	createWorkerPool,
	defaultWorkerCount,
	shouldUseWorkers,
} from "./pool"
import { diagnosticPolicyFor } from "./projectOptions"
import {
	diagnosticFilesOf,
	renderBatchReport,
	renderDiagnosticsFor,
	renderSingleReport,
	type VerdictWords,
	verdicts,
} from "./report"

// build, check and watch differ only in what they do with the result, so the
// shared work happens here.

// The compile mode is planned for the whole run, since every entry's Session
// opens in it. See `CompileMode`.
export type CompilationPlan = CompileMode & {
	inputFileNames: Array<string>
	outputs: Map<string, string> | null
	dispatcher: CompileDispatcher
	// Whether every entry reports its mutation sites, as only a mutation run's
	// baseline asks. See `CompileRequest.enumerateMutations`.
	enumerateMutations?: boolean
	// Whether every entry is only asked what it would count. See
	// `CompileRequest.countsCoverage`.
	countsCoverage?: boolean
	// The same of its tests. See `CompileRequest.listsTests`.
	listsTests?: boolean
}

export type CompilationResult = {
	outcomes: Array<CompileOutcome>
	duration: number
	workers: number
	// See `CompileDispatcher.groups`.
	groups: Array<Array<string>> | null
	heading: string | null
	// The progress that is still on the screen, for `printCompilationResult` to
	// replace. Null for a run that ends in another report.
	progress: CompileProgress | null
}

export async function planCompilation(
	context: CLIContext,
	command: CommandSpec,
	patterns: Array<string>,
	options: CompileMode & {
		emit: boolean
		cacheOutput?: boolean
		enumerateMutations?: boolean
		countsCoverage?: boolean
		listsTests?: boolean
		// Whether a search found the files. None is then no mistake on the command
		// line, as for a watch session that waits for the first one.
		discovered?: boolean
	},
): Promise<CompilationPlan> {
	let inputFileNames =
		options.discovered === true
			? patterns
			: await resolveInputFiles(patterns, command, context.programName)
	// A compile into the bundle cache has no output name until it has emitted.
	// Defaulting one would leave a `.js` beside every file `esc run` was given.
	let outputs =
		options.emit && options.cacheOutput !== true
			? await resolveOutputFiles(
					inputFileNames,
					context.options.out,
					command,
				)
			: null

	let totalBytes = await totalSourceBytes(inputFileNames)
	let useWorkers = shouldUseWorkers({
		fileCount: inputFileNames.length,
		totalBytes,
		emit: options.emit,
		jobs: context.options.jobs,
	})

	let workerCount =
		context.options.jobs ?? defaultWorkerCount(inputFileNames.length)

	return {
		// Every request of the run carries `--embed`, so its Sessions link for it.
		...modeOf({ ...options, embed: context.options.embed }),
		inputFileNames,
		outputs,
		dispatcher: useWorkers
			? createWorkerPool(workerCount)
			: createInlineDispatcher(),
		enumerateMutations: options.enumerateMutations,
		countsCoverage: options.countsCoverage,
		listsTests: options.listsTests,
	}
}

// What is told how a compile goes, such as `CompileProgress`.
export type CompileObserver = Pick<
	CompileProgress,
	"start" | "stage" | "finish" | "stop"
>

export async function runCompilation(
	context: CLIContext,
	plan: CompilationPlan,
	options?: {
		// See `CompileRequest.holdIn`.
		holdIn?: string
		sourcemapMode?: "linked" | "inline"
		// Given by a run that passes its result to `printCompilationResult`. Its
		// progress stays up until then. `heading` is the line over a batch's rows.
		report?: { heading: string | null }
		// Whether an error that only follows from a broken import is left out. See
		// `foldFollowOnErrors`.
		foldsFollowOn?: boolean
		// Whether nothing is drawn while it runs, as for a program that writes to the
		// same screen.
		hidesProgress?: boolean
		// Takes the place of the compile's own progress, for a run that goes on after
		// it. Whoever gives one ends it, unless the compile throws.
		observer?: CompileObserver
		// Ends the progress of a run that is given up. The run itself then may never
		// settle, since its workers are gone.
		signal?: AbortSignal
	},
): Promise<CompilationResult> {
	let started = performance.now()
	let heading = options?.report?.heading ?? null
	// A file two entries reach is reported by one of them, so a shared dependency's
	// errors print once. The progress shows the rows the report will.
	let arrange = (outcomes: Array<CompileOutcome>): Array<CompileOutcome> => {
		let attributed = attributeDiagnostics(outcomes)

		return options?.foldsFollowOn === true
			? foldFollowOnErrors(attributed)
			: attributed
	}
	let progress = new CompileProgress(context, plan.inputFileNames, {
		outputs: plan.outputs,
		emits: plan.outputs !== null || options?.holdIn !== undefined,
		reports: options?.report !== undefined,
		heading,
		isInWorkers: plan.dispatcher.groups !== null,
		arrange,
		isHidden: options?.hidesProgress === true,
	})
	let observer = options?.observer ?? progress
	let giveUp = () => observer.stop()

	options?.signal?.addEventListener("abort", giveUp)

	// All entries begin before any request, since overlapping graphs decide how
	// often each file is read.
	plan.dispatcher.begin(plan.inputFileNames, plan)

	observer.start()

	let outcomes = await Promise.all(
		plan.inputFileNames.map(async (inputFileName) => {
			let outcome = await plan.dispatcher.compile(
				{
					...modeOf(plan),
					inputFileName,
					outputFileName: plan.outputs?.get(inputFileName) ?? null,
					holdIn: options?.holdIn,
					minify: context.options.minify,
					sourcemap: context.options.sourcemap,
					sourcemapMode: options?.sourcemapMode,
					optimisation: optimiserOptionsFor(context.options),
					embed: context.options.embed,
					enumerateMutations: plan.enumerateMutations,
					countsCoverage: plan.countsCoverage,
					listsTests: plan.listsTests,
					previewFixes:
						!context.options.json &&
						context.options.diagnostics !== "short",
					diagnosticPolicy: diagnosticPolicyFor(
						context.options,
						context.configuration,
					),
				},
				(stage) => observer.stage(inputFileName, stage),
			)

			observer.finish(outcome)

			return outcome
		}),
	)
		.catch((error: unknown) => {
			observer.stop()

			throw error
		})
		.finally(() => {
			options?.signal?.removeEventListener("abort", giveUp)
		})

	if (options?.report === undefined) {
		progress.stop()
	}

	return {
		outcomes: arrange(outcomes),
		duration: performance.now() - started,
		workers: plan.dispatcher.size,
		groups: plan.dispatcher.groups,
		heading,
		progress: options?.report === undefined ? null : progress,
	}
}

// Diagnostics go to stderr and the report to stdout, so a process reading the
// output gets no Diagnostics. `essence test` prints these without the build report.
export function printDiagnostics(
	context: CLIContext,
	{ outcomes }: Pick<CompilationResult, "outcomes">,
): void {
	if (reportToGitHub(context, outcomes.flatMap(diagnosticFilesOf))) {
		return
	}

	for (let outcome of outcomes) {
		let rendered = renderDiagnosticsFor(outcome, context.report)

		if (rendered !== null) {
			context.terminal.err(rendered)
		}
	}
}

// The Diagnostics of files whose closing line counts them. A blank line sets the
// two apart under the full reports. That line may go to the other stream.
export function printCountedDiagnostics(
	context: CLIContext,
	outcomes: Array<CompileOutcome>,
): void {
	if (reportToGitHub(context, outcomes.flatMap(diagnosticFilesOf))) {
		return
	}

	for (let outcome of outcomes) {
		let rendered = renderDiagnosticsFor(outcome, context.report, {
			tally: false,
		})

		if (rendered !== null) {
			context.terminal.err(
				context.options.diagnostics === "full"
					? `${rendered}\n`
					: rendered,
			)
		}
	}
}

// `print` is stderr where a program is about to own stdout. See `execute`.
// A command that ends here names its badge in `verdict`. The report of a failure
// closes the Diagnostics it counts, so it goes to stderr with them.
export function printCompilationResult(
	context: CLIContext,
	result: CompilationResult,
	{
		print = context.terminal.out,
		outputInCache = false,
		verdict = null,
		isSession = false,
	}: {
		print?: (text: string) => void
		outputInCache?: boolean
		verdict?: VerdictWords | null
		// Whether the command goes on after a failure, and has its badge elsewhere.
		isSession?: boolean
	} = {},
): void {
	if (context.options.json) {
		return
	}

	let crashes = crashesOf(result.outcomes)

	// A crash ends a command that would have gone on, such as `run`.
	if (crashes.length > 0 && !isSession) {
		verdict = verdicts.crash
	}

	let close =
		hasFailures(result) && verdict !== null ? context.terminal.err : print
	// A pipe never saw the lines that are on the screen, so it gets all of them.
	let isOnScreen =
		close === context.terminal.err || context.terminal.stdout.isTTY === true
	let printReport = (printed: number): void => {
		let [outcome] = result.outcomes

		if (result.outcomes.length === 1 && outcome !== undefined) {
			printCountedDiagnostics(context, [outcome])
			close(
				renderSingleReport(outcome, context.report, {
					outputInCache,
					verdict,
				}),
			)
			printCrashes(context, crashes, { print: close, isNamed: true })

			return
		}

		let { rows, closing } = renderBatchReport(
			result.outcomes,
			context.report,
			{
				workers: result.workers,
				duration: result.duration,
				verdict,
				heading: result.heading,
				groups:
					context.options.verbose &&
					context.options.jobs !== undefined
						? result.groups
						: null,
			},
		)

		if (rows.length > 0) {
			close([...rows.slice(isOnScreen ? printed : 0), ""].join("\n"))
		}

		printCountedDiagnostics(context, result.outcomes)

		close(closing)
		printCrashes(context, crashes, { print: close, isNamed: true })
	}

	if (result.progress === null) {
		printReport(0)
	} else {
		result.progress.replace(printReport)
	}
}

export function hasFailures(result: CompilationResult): boolean {
	return result.outcomes.some((outcome) => !outcome.ok)
}
