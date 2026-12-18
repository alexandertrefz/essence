import { referencePage } from "@essence-lang/compiler/diagnostics/reference"
import type { common } from "@essence-lang/interfaces"

import {
	type DiagnosticFile,
	type DiagnosticFormat,
	renderDiagnosticFiles,
} from "./diagnosticFormats"
import type { LocationTarget } from "./editor"
import { bar, columns, link, padEnd } from "./layout"
import { shownPath } from "./paths"
import { type CompileOutcome, ownDiagnostics, type StageName } from "./pipeline"
import type { Terminal } from "./terminal"
import type { Palette, Theme, Verdict } from "./theme"

// Every line the CLI prints about a finished compilation, rendered as strings so
// specs can assert on it without a terminal.

const BAR_WIDTH = 24
const INDENT = "  "

export type ReportContext = {
	terminal: Terminal
	theme: Theme
	palette: Palette
	hyperlinks: boolean
	// Where a click on a location leads, in a terminal that draws links.
	locationTarget: LocationTarget
	verbose: boolean
	quiet: boolean
	diagnostics: DiagnosticFormat
}

// The words of the badge a command ends with. A command that goes on to something
// else, as `run` and `watch` do, has none.
export type VerdictWords = { worked: string; failed: string }

export const verdicts = {
	build: { worked: "BUILD SUCCESSFUL", failed: "BUILD FAILED" },
	check: { worked: "CHECK PASSED", failed: "CHECK FAILED" },
} as const satisfies Record<string, VerdictWords>

export function formatBytes(bytes: number): string {
	if (bytes < 1000) {
		return `${bytes} B`
	}

	if (bytes < 1000 * 1000) {
		return `${(bytes / 1000).toFixed(1)} kB`
	}

	return `${(bytes / (1000 * 1000)).toFixed(2)} MB`
}

// About two significant digits at every scale, so a column of durations stays
// readable and no stage reads as exactly zero.
export function formatDuration(milliseconds: number): string {
	if (milliseconds < 1) {
		return `${milliseconds.toFixed(2)} ms`
	}

	if (milliseconds < 10) {
		return `${milliseconds.toFixed(1)} ms`
	}

	if (milliseconds < 1000) {
		return `${Math.round(milliseconds)} ms`
	}

	return `${(milliseconds / 1000).toFixed(2)} s`
}

export function countDiagnostics(diagnostics: Array<common.Diagnostic>): {
	errors: number
	warnings: number
	remarks: number
} {
	let errors = 0
	let warnings = 0
	let remarks = 0

	for (let diagnostic of diagnostics) {
		// An Information is a remark, which neither fails nor warns.
		if (diagnostic.severity === "error") {
			errors += 1
		} else if (diagnostic.severity === "warning") {
			warnings += 1
		} else {
			remarks += 1
		}
	}

	return { errors, warnings, remarks }
}

// Adds an `s` unless the caller gives the plural, as `entry` needs.
export function pluralise(
	count: number,
	singular: string,
	plural = `${singular}s`,
): string {
	return count === 1 ? `${count} ${singular}` : `${count} ${plural}`
}

// Each Module is reported against its own source, and the compilation's own
// Diagnostics against the entry's. `tally` closes every full report with a count,
// where the command prints none itself.
export function renderDiagnosticsFor(
	outcome: CompileOutcome,
	context: ReportContext,
	{ tally = true }: { tally?: boolean } = {},
): string | null {
	let files: Array<DiagnosticFile> = outcome.modules.filter(
		(module) => module.diagnostics.length > 0,
	)

	let own = ownDiagnostics(outcome)

	if (own.length > 0) {
		files.push({
			fileName: outcome.inputFileName,
			sourceText: outcome.sourceText,
			diagnostics: own,
			shownName: outcome.inputFileName,
		})
	}

	if (files.length === 0) {
		return null
	}

	return renderDiagnosticFiles(context.diagnostics, files, context, {
		tally,
	}).replace(/\n$/, "")
}

// The counts of a file, such as `2 errors, 1 warning`, each in the colour of its
// severity. Empty where there is nothing to count.
function renderCounts(
	diagnostics: Array<common.Diagnostic>,
	{ palette }: ReportContext,
): string {
	let { errors, warnings, remarks } = countDiagnostics(diagnostics)
	let counts: Array<string> = []

	if (errors > 0) {
		counts.push(palette.failed(pluralise(errors, "error")))
	}

	if (warnings > 0) {
		counts.push(palette.lookHere(pluralise(warnings, "warning")))
	}

	if (remarks > 0) {
		counts.push(pluralise(remarks, "remark"))
	}

	return counts.join(", ")
}

// One row per code, the most frequent first. Errors come before the rest, since
// they are why the compile failed.
function renderCodeCounts(
	diagnostics: Array<common.Diagnostic>,
	context: ReportContext,
): Array<string> {
	let rows: Array<Array<string>> = []

	for (let severity of ["error", "warning", "information"] as const) {
		let counts = new Map<common.DiagnosticCode, number>()

		for (let { code, severity: found } of diagnostics) {
			if (found === severity) {
				counts.set(code, (counts.get(code) ?? 0) + 1)
			}
		}

		let { palette } = context
		let paint = {
			error: palette.failed,
			warning: palette.lookHere,
			information: (text: string) => text,
		}[severity]

		for (let [code, count] of [...counts].sort(
			([, left], [, right]) => right - left,
		)) {
			let page = referencePage(code)

			rows.push([
				paint(String(count)),
				page === null ? code : link(context, page, code),
			])
		}
	}

	return columns(rows, { alignEnd: [0] }).map(
		(line) => `${INDENT}${INDENT}${line}`,
	)
}

function stageBar(
	duration: number,
	longest: number,
	context: ReportContext,
): string {
	if (longest <= 0) {
		return ""
	}

	let { palette, theme } = context
	let filled = bar(theme, duration / longest, BAR_WIDTH)

	return filled === ""
		? palette.chrome(theme.symbols.barEmpty)
		: palette.bar(filled)
}

function renderStageBreakdown(
	outcome: CompileOutcome,
	context: ReportContext,
): Array<string> {
	if (outcome.timings.length === 0) {
		return []
	}

	let { palette } = context
	let longest = outcome.timings.reduce(
		(max, timing) => Math.max(max, timing.duration),
		0,
	)

	return columns(
		outcome.timings.map((timing) => [
			palette.context(timing.name),
			formatDuration(timing.duration),
			stageBar(timing.duration, longest, context),
		]),
		{ alignEnd: [1] },
	).map((line) => `${INDENT}${INDENT}${line}`)
}

function outcomeSymbol(
	outcome: CompileOutcome,
	context: ReportContext,
): string {
	let { palette, theme } = context

	if (!outcome.ok) {
		return palette.failed(theme.symbols.error)
	}

	let { warnings } = countDiagnostics(outcome.diagnostics)

	return warnings > 0
		? palette.lookHere(theme.symbols.warning)
		: palette.worked(theme.symbols.success)
}

// The line a failed compile ends with. Its counts are the only ones, and those of
// each code follow where there is more than one Diagnostic to count. `verdict` is
// the badge, which a command that goes on to something else leaves out.
function renderFailure(
	outcome: CompileOutcome,
	context: ReportContext,
	verdict: string | null,
): Array<string> {
	let { palette, theme } = context
	let { diagnostics } = outcome
	let lead =
		verdict === null
			? palette.failed(theme.symbols.error)
			: `${palette.badge.failed(verdict)} `
	let input = palette.path(shownPath(outcome.inputFileName))
	let counts = renderCounts(diagnostics, context)
	let detail = counts === "" ? palette.failed("failed") : counts

	return [
		`${INDENT}${lead} ${input} ${detail}`,
		...(diagnostics.length > 1 &&
		!context.quiet &&
		context.diagnostics === "full"
			? renderCodeCounts(diagnostics, context)
			: []),
	]
}

function headline(outcome: CompileOutcome, context: ReportContext): string {
	let { palette, theme } = context
	let symbol = outcomeSymbol(outcome, context)
	let input = palette.path(shownPath(outcome.inputFileName))
	let counts = renderCounts(outcome.diagnostics, context)

	if (outcome.outputFileName === null) {
		let detail = counts === "" ? palette.context("no errors") : counts

		return `${INDENT}${symbol} ${input} ${detail}`
	}

	let output = palette.path(shownPath(outcome.outputFileName))
	let detail = counts === "" ? "" : `  ${counts}`

	return `${INDENT}${symbol} ${input} ${palette.context(theme.symbols.arrow)} ${output}${detail}`
}

// A bundle in the cache is named by a hash nobody asked for. So `run` names the
// source instead, and says when the bundle was already there.
function cachedHeadline(
	outcome: CompileOutcome,
	context: ReportContext,
): string {
	let { palette, theme } = context
	let symbol = outcomeSymbol(outcome, context)
	let input = palette.path(shownPath(outcome.inputFileName))
	let reused = outcome.cached
		? ` ${palette.chrome(theme.symbols.bullet)} ${palette.context(
				"bundle reused",
			)}`
		: ""
	let counts = renderCounts(outcome.diagnostics, context)
	let detail = counts === "" ? "" : `  ${counts}`

	return `${INDENT}${symbol} ${palette.context("compiled")} ${input}${reused}${detail}`
}

function sizeLine(
	outcome: CompileOutcome,
	context: ReportContext,
): string | null {
	if (outcome.bytes === null) {
		return null
	}

	let { palette, theme } = context
	let size = palette.measure(formatBytes(outcome.bytes))
	let gzip =
		outcome.gzipBytes === null
			? ""
			: ` ${palette.chrome(theme.symbols.bullet)} ${palette.context(
					`${formatBytes(outcome.gzipBytes)} gzipped`,
				)}`

	return `${INDENT}${INDENT}${palette.context(padEnd("output", 8))}${size}${gzip}`
}

// The full report for a single file. Its stage breakdown is the only place the
// Compiler's own stage costs show.
export function renderSingleReport(
	outcome: CompileOutcome,
	context: ReportContext,
	{
		outputInCache = false,
		verdict = null,
	}: { outputInCache?: boolean; verdict?: string | null } = {},
): string {
	let { palette } = context
	let lines: Array<string> = !outcome.ok
		? renderFailure(outcome, context, verdict)
		: [
				outputInCache
					? cachedHeadline(outcome, context)
					: headline(outcome, context),
			]

	if (context.quiet) {
		return lines.join("\n")
	}

	if (!outcome.ok) {
		let stopped = stoppedLine(outcome)

		if (stopped !== null) {
			lines.push(`${INDENT}${INDENT}${palette.context(stopped)}`)
		}

		// Where the Compiler threw, for an `internal-error`.
		for (let { stack } of context.verbose ? outcome.diagnostics : []) {
			if (stack !== undefined) {
				lines.push("")

				for (let line of stack.split("\n")) {
					lines.push(`${INDENT}${INDENT}${palette.chrome(line)}`)
				}
			}
		}

		return lines.join("\n")
	}

	lines.push("")
	lines.push(...renderStageBreakdown(outcome, context))
	lines.push("")

	let size = sizeLine(outcome, context)

	if (size !== null) {
		lines.push(size)
	}

	lines.push(
		`${INDENT}${INDENT}${palette.context(padEnd("total", 8))}${palette.measure(
			formatDuration(outcome.duration),
		)}`,
	)

	return lines.join("\n")
}

// While watching, a rebuild is one line, so earlier rebuilds and their
// Diagnostics stay on screen.
export function renderWatchLine(
	outcome: CompileOutcome,
	context: ReportContext,
	timestamp: string,
): string {
	let { palette, theme } = context
	let symbol = outcomeSymbol(outcome, context)
	let time = palette.chrome(timestamp)
	let input = palette.path(shownPath(outcome.inputFileName))

	let counts = renderCounts(outcome.diagnostics, context)

	if (!outcome.ok) {
		return `${INDENT}${symbol} ${time}  ${input}  ${
			counts === "" ? palette.failed("failed") : counts
		}`
	}

	let size =
		outcome.bytes === null
			? ""
			: `  ${palette.measure(formatBytes(outcome.bytes))}`
	let target =
		outcome.outputFileName === null
			? ""
			: ` ${palette.context(theme.symbols.arrow)} ${palette.path(
					shownPath(outcome.outputFileName),
				)}`

	let detail = counts === "" ? "" : `  ${counts}`

	return `${INDENT}${symbol} ${time}  ${input}${target}${size}  ${palette.context(
		formatDuration(outcome.duration),
	)}${detail}`
}

// The line a watching command waits under. `again` is what the `r` key does, and
// the keys are listed only where they work.
export function renderWatchFooter(
	{ palette, theme }: ReportContext,
	again: string,
	keys: boolean,
): string {
	let hint = keys
		? `  ${palette.chrome(`r ${again} · c clear · q quit`)}`
		: ""

	return `${INDENT}${palette.chrome(theme.symbols.bullet)} ${palette.context(
		"watching for changes",
	)}${hint}`
}

// What a failed compile stopped short of. A stage is named only where it refused
// to go on, which only reading and the emitter do. Otherwise it says the output
// was not written, and a `check` says nothing.
function stoppedLine(outcome: CompileOutcome): string | null {
	if (outcome.failedStage !== null) {
		return `stopped while ${stageVerb(outcome.failedStage)}`
	}

	return outcome.outputFileName === null ? null : "stopped before building"
}

function stageVerb(stage: StageName): string {
	let verbs: Record<StageName, string> = {
		read: "reading the file",
		parse: "parsing",
		enrich: "inferring types",
		validate: "validating",
		simplify: "simplifying",
		optimise: "optimising",
		generate: "generating JavaScript",
		bundle: "bundling",
		write: "writing the output",
	}

	return verbs[stage]
}

// A file with nothing to report. `check` folds these into one line, and a build
// still says what it wrote.
function isClean(outcome: CompileOutcome): boolean {
	return outcome.ok && outcome.diagnostics.length === 0
}

// One file of a batch, as the cells `columns` aligns.
function batchRow(
	outcome: CompileOutcome,
	context: ReportContext,
): Array<string> {
	let { palette, theme } = context
	let name = `${outcomeSymbol(outcome, context)} ${palette.path(
		shownPath(outcome.inputFileName),
	)}`
	let counts = renderCounts(outcome.diagnostics, context)

	if (!outcome.ok) {
		return [name, counts === "" ? palette.failed("failed") : counts]
	}

	if (outcome.outputFileName === null) {
		return [name, counts]
	}

	let output = palette.path(shownPath(outcome.outputFileName))

	return [
		name,
		`${palette.context(theme.symbols.arrow)} ${output}`,
		palette.measure(
			outcome.bytes === null ? "" : formatBytes(outcome.bytes),
		),
		counts,
	]
}

// The rows of a batch: every file of a build, and the files of a `check` that
// failed or have something to say. The clean files of a `check` share the last.
function batchRows(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
): Array<string> {
	let { palette, theme } = context
	let emits = outcomes.some((outcome) => outcome.outputFileName !== null)
	let named = outcomes.filter((outcome) => emits || !isClean(outcome))
	let folded = outcomes.length - named.length

	// Without a file to set them against, the verdict counts the clean ones.
	if (named.length === 0) {
		return []
	}

	let rows = columns(
		named.map((outcome) => batchRow(outcome, context)),
		{ alignEnd: [2] },
	)

	if (folded > 0) {
		rows.push(
			`${palette.worked(theme.symbols.success)} ${palette.context(
				pluralise(folded, "clean file"),
			)}`,
		)
	}

	return rows.map((row) => `${INDENT}${INDENT}${row}`)
}

// The line a batch ends with, and all that `--quiet` prints. A failure counts
// the errors and the files they are in.
function batchVerdict(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
	{ duration, verdict = null, workers }: BatchDetails,
): string {
	let { palette, theme } = context
	let diagnostics = outcomes.flatMap((outcome) => outcome.diagnostics)
	let { errors, warnings } = countDiagnostics(diagnostics)
	let failed = outcomes.filter((outcome) => !outcome.ok).length
	let bytes = outcomes.reduce(
		(total, outcome) => total + (outcome.bytes ?? 0),
		0,
	)
	let files = pluralise(outcomes.length, "file")
	let result: Verdict =
		failed > 0 ? "failed" : warnings > 0 ? "lookHere" : "worked"
	let mark = {
		worked: theme.symbols.success,
		lookHere: theme.symbols.warning,
		failed: theme.symbols.error,
	}[result]
	let lead =
		verdict === null
			? palette[result](mark)
			: `${palette.badge[result](
					failed > 0 ? verdict.failed : verdict.worked,
				)} `
	let failure = palette.failed(
		errors === 0 ? "failed" : pluralise(errors, "error"),
	)

	let parts = [
		failed > 0 ? `${failure} in ${failed} of ${files}` : files,
		failed > 0 || bytes === 0 ? "" : palette.measure(formatBytes(bytes)),
		palette.measure(formatDuration(duration)),
		context.verbose && workers > 1
			? palette.context(pluralise(workers, "worker"))
			: "",
		renderCounts(
			diagnostics.filter(({ severity }) => severity !== "error"),
			context,
		),
	].filter((part) => part !== "")

	return `${INDENT}${lead} ${parts.join(
		` ${palette.chrome(theme.symbols.bullet)} `,
	)}`
}

// What each module graph of a batch cost, the slowest first. Files that share
// modules compile together, so no time belongs to one of them.
function graphTimes(
	outcomes: Array<CompileOutcome>,
	groups: Array<Array<string>>,
	{ palette }: ReportContext,
): Array<string> {
	let durations = new Map(
		outcomes.map(({ inputFileName, duration }) => [
			inputFileName,
			duration,
		]),
	)
	let graphs = groups
		.map((fileNames) => ({
			fileNames,
			duration: fileNames.reduce(
				(total, fileName) => total + (durations.get(fileName) ?? 0),
				0,
			),
		}))
		.sort((left, right) => right.duration - left.duration)
	let rows = graphs.map(({ fileNames: [first = "", ...rest], duration }) => [
		palette.measure(formatDuration(duration)),
		`${palette.path(shownPath(first))}${
			rest.length === 0 ? "" : palette.context(` and ${rest.length} more`)
		}`,
	])

	return [
		`${INDENT}${INDENT}${palette.context("time per module graph")}`,
		...columns(rows, { alignEnd: [0] }).map(
			(row) => `${INDENT}${INDENT}${INDENT}${row}`,
		),
	]
}

type BatchDetails = {
	workers: number
	duration: number
	// The entries of each module graph, to name what each one cost.
	groups?: Array<Array<string>> | null
	// The badge. Without one a mark takes its place.
	verdict?: VerdictWords | null
}

// The report of a batch: the files that need a look, then the verdict.
export function renderBatchReport(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
	details: BatchDetails,
): string {
	let verdict = batchVerdict(outcomes, context, details)

	if (context.quiet) {
		return verdict
	}

	return [
		batchRows(outcomes, context),
		details.groups ? graphTimes(outcomes, details.groups, context) : [],
		[verdict],
	]
		.filter((block) => block.length > 0)
		.map((block) => block.join("\n"))
		.join("\n\n")
}
