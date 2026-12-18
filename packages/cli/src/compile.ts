import { type CompileMode, modeOf } from "@essence-lang/compiler/compileMode"

import { optimiserOptionsFor } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import {
	resolveInputFiles,
	resolveOutputFiles,
	totalSourceBytes,
} from "./inputs"
import { shownPath } from "./paths"
import {
	attributeDiagnostics,
	type CompileOutcome,
	stageLabels,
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
	renderBatchReport,
	renderDiagnosticsFor,
	renderSingleReport,
	type VerdictWords,
} from "./report"
import { Progress, type Task } from "./spinner"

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
}

export type CompilationResult = {
	outcomes: Array<CompileOutcome>
	duration: number
	workers: number
	// See `CompileDispatcher.groups`.
	groups: Array<Array<string>> | null
}

export async function planCompilation(
	context: CLIContext,
	command: CommandSpec,
	patterns: Array<string>,
	options: CompileMode & {
		emit: boolean
		cacheOutput?: boolean
		enumerateMutations?: boolean
	},
): Promise<CompilationPlan> {
	let inputFileNames = await resolveInputFiles(
		patterns,
		command,
		context.programName,
	)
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
	}
}

export async function runCompilation(
	context: CLIContext,
	plan: CompilationPlan,
	options?: { cacheOutput?: boolean; sourcemapMode?: "linked" | "inline" },
): Promise<CompilationResult> {
	let started = performance.now()
	let progress = new Progress({
		terminal: context.terminal,
		theme: context.theme,
		palette: context.palette,
		enabled: !context.options.json && !context.options.quiet,
	})

	// All entries begin before any request, since overlapping graphs decide how
	// often each file is read.
	plan.dispatcher.begin(plan.inputFileNames, plan)

	let tasks = plan.inputFileNames.map<Task>((fileName) => ({
		id: fileName,
		label: shownPath(fileName),
		status: "waiting",
	}))

	progress.start(
		tasks,
		plan.inputFileNames.length > 1
			? `  ${context.palette.context(
					`compiling ${plan.inputFileNames.length} files`,
				)}`
			: null,
	)

	let outcomes = await Promise.all(
		plan.inputFileNames.map(async (inputFileName) => {
			let outcome = await plan.dispatcher.compile(
				{
					...modeOf(plan),
					inputFileName,
					outputFileName: plan.outputs?.get(inputFileName) ?? null,
					cacheOutput: options?.cacheOutput,
					minify: context.options.minify,
					sourcemap: context.options.sourcemap,
					sourcemapMode: options?.sourcemapMode,
					optimisation: optimiserOptionsFor(context.options),
					embed: context.options.embed,
					enumerateMutations: plan.enumerateMutations,
					previewFixes:
						!context.options.json &&
						context.options.diagnostics === "full",
					diagnosticPolicy: diagnosticPolicyFor(
						context.options,
						context.configuration,
					),
				},
				(stage) => {
					progress.update(inputFileName, {
						status: "active",
						detail: stageLabels[stage],
					})
				},
			)

			progress.update(inputFileName, {
				status: outcome.ok ? "success" : "error",
				detail: undefined,
			})

			return outcome
		}),
	)

	progress.stop()

	return {
		// A file two entries reach is reported by one of them, so a shared dependency's
		// errors print once.
		outcomes: attributeDiagnostics(outcomes),
		duration: performance.now() - started,
		workers: plan.dispatcher.size,
		groups: plan.dispatcher.groups,
	}
}

// Diagnostics go to stderr and the report to stdout, so a process reading the
// output gets no Diagnostics. `essence test` prints these without the build report.
export function printDiagnostics(
	context: CLIContext,
	result: CompilationResult,
): void {
	for (let outcome of result.outcomes) {
		let rendered = renderDiagnosticsFor(outcome, context.report)

		if (rendered !== null) {
			context.terminal.err(rendered)
		}
	}
}

// The Diagnostics of a file whose closing line counts them. A blank line sets the
// two apart under the full reports. That line may go to the other stream.
export function printCountedDiagnostics(
	context: CLIContext,
	outcome: CompileOutcome,
): void {
	let rendered = renderDiagnosticsFor(outcome, context.report, {
		tally: false,
	})

	if (rendered !== null) {
		context.terminal.err(
			context.options.diagnostics === "full" ? `${rendered}\n` : rendered,
		)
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
	}: {
		print?: (text: string) => void
		outputInCache?: boolean
		verdict?: VerdictWords | null
	} = {},
): void {
	if (context.options.json) {
		return
	}

	let close =
		hasFailures(result) && verdict !== null ? context.terminal.err : print

	if (result.outcomes.length === 1) {
		let outcome = result.outcomes[0]

		printCountedDiagnostics(context, outcome)
		close(
			renderSingleReport(outcome, context.report, {
				outputInCache,
				verdict: verdict?.failed ?? null,
			}),
		)

		return
	}

	for (let outcome of result.outcomes) {
		printCountedDiagnostics(context, outcome)
	}

	close(
		renderBatchReport(result.outcomes, context.report, {
			workers: result.workers,
			duration: result.duration,
			verdict,
			groups:
				context.options.verbose && context.options.jobs !== undefined
					? result.groups
					: null,
		}),
	)
}

export function hasFailures(result: CompilationResult): boolean {
	return result.outcomes.some((outcome) => !outcome.ok)
}
