import { referencePage } from "@essence-lang/compiler/diagnostics/reference"
import type { common } from "@essence-lang/interfaces"

import { type Crash, crashesOf, renderCrashPlace } from "./crash"
import {
	type DiagnosticFile,
	type DiagnosticFormat,
	renderDiagnosticFiles,
} from "./diagnosticFormats"
import type { LocationTarget } from "./editor"
import {
	bar,
	cellsOf,
	columns,
	link,
	truncate,
	visibleLength,
	widest,
} from "./layout"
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
	// Whether the command builds nothing. A file it could not finish is then
	// `not checked` rather than `not built`.
	checksOnly?: boolean
}

// The words of the badge a command ends with. A command that goes on to something
// else, as `run` and `watch` do, has none.
export type VerdictWords = {
	worked: string
	failed: string
	// For a yellow badge that says something else than a green one.
	lookHere?: string
}

export const verdicts = {
	build: { worked: "BUILD SUCCESSFUL", failed: "BUILD FAILED" },
	check: { worked: "CHECK PASSED", failed: "CHECK FAILED" },
	test: {
		worked: "TESTS PASSED",
		failed: "TESTS FAILED",
		lookHere: "NO TESTS RAN",
	},
	// Of `--list`, which judges no test. So it has a badge only where the list is not
	// what was asked for.
	list: {
		worked: "TESTS LISTED",
		failed: "LIST INCOMPLETE",
		lookHere: "NO TESTS SELECTED",
	},
	// Of a run whose tests passed, where `test.coverage.minimum` was not reached.
	coverage: { worked: "TESTS PASSED", failed: "COVERAGE TOO LOW" },
	clean: { worked: "CACHE CLEANED", failed: "CACHE NOT CLEANED" },
	doctor: { worked: "READY TO BUILD", failed: "NOT READY TO BUILD" },
	// Of any run in which the toolchain itself threw.
	crash: { worked: "COMPILER CRASHED", failed: "COMPILER CRASHED" },
} as const satisfies Record<string, VerdictWords>

// The result of the tests. `hasFailed` is for what fails a run without a failed
// test, such as a file that does not compile.
export function testVerdict(
	{ passed, failed }: { passed: number; failed: number },
	hasFailed: boolean,
): Verdict {
	return hasFailed || failed > 0
		? "failed"
		: passed === 0
			? "lookHere"
			: "worked"
}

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
	let files = diagnosticFilesOf(outcome)

	return files.length === 0
		? null
		: renderDiagnosticFiles(context.diagnostics, files, context, {
				tally,
			}).replace(/\n$/, "")
}

// The files of an outcome that have something to report.
export function diagnosticFilesOf(
	outcome: CompileOutcome,
): Array<DiagnosticFile> {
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

	return files
}

// The counts of a file without colour.
export function countWords(diagnostics: Array<common.Diagnostic>): string {
	let same = (text: string): string => text

	return renderCounts(diagnostics, {
		palette: { failed: same, lookHere: same },
	})
}

// The counts of a file, such as `2 errors, 1 warning`, each in the colour of its
// severity. Empty where there is nothing to count.
function renderCounts(
	diagnostics: Array<common.Diagnostic>,
	{ palette }: { palette: Pick<Palette, "failed" | "lookHere"> },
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

// A few names as a phrase, such as `Table.es and 2 more`.
export function nameFiles(names: Array<string>): string {
	if (names.length < 3) {
		return names.join(" and ")
	}

	return `${names[0]} and ${names.length - 1} more`
}

function isCrash({ stack }: common.Diagnostic): boolean {
	return stack !== undefined
}

function withoutCrashes(
	diagnostics: Array<common.Diagnostic>,
): Array<common.Diagnostic> {
	return diagnostics.filter((diagnostic) => !isCrash(diagnostic))
}

// What a failed file's line says: its counts, and which imports did not compile
// where that was folded. An entry can be left with no error of its own, so it
// then says that it was not built, or not checked.
export function renderFailureDetail(
	outcome: CompileOutcome,
	context: ReportContext,
): string {
	let { palette, theme } = context
	let { brokenBy = [] } = outcome
	let diagnostics = withoutCrashes(outcome.diagnostics)
	let counts = renderCounts(diagnostics, context)

	if (diagnostics.length < outcome.diagnostics.length) {
		let crash = palette.failed("compiler crashed")

		return counts === "" ? crash : `${crash}, ${counts}`
	}

	if (brokenBy.length === 0) {
		return counts === "" ? palette.failed("failed") : counts
	}

	let { errors } = countDiagnostics(diagnostics)
	let verdict = [
		...(errors === 0
			? [palette.failed(context.checksOnly ? "not checked" : "not built")]
			: []),
		...(counts === "" ? [] : [counts]),
	].join(", ")

	return `${verdict} ${palette.chrome(theme.symbols.bullet)} ${palette.context(
		`${nameFiles(brokenBy.map(shownPath))} did not compile`,
	)}`
}

// The warning of a command that goes on without a file that did not compile. It
// names the imports that stopped it, where that error was folded.
export function renderNotCompiled(
	{ inputFileName, diagnostics, brokenBy = [] }: CompileOutcome,
	consequence: string,
	{ palette, theme }: ReportContext,
): string {
	let reason =
		brokenBy.length === 0
			? ""
			: `, because of ${nameFiles(brokenBy.map(shownPath))}`

	let file = shownPath(inputFileName)
	let claim = diagnostics.some(isCrash)
		? `the compiler crashed on ${file}`
		: `${file} did not compile${reason}`

	return `${INDENT}${palette.lookHere(theme.symbols.warning)} ${palette.context(
		`${claim} — ${consequence}`,
	)}`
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

// What a file's line opens with: the badge of a command that ends there, or a mark.
// A warning turns either yellow.
function outcomeLead(
	outcome: CompileOutcome,
	context: ReportContext,
	verdict: VerdictWords | null,
): string {
	if (verdict === null) {
		return outcomeSymbol(outcome, context)
	}

	let { badge } = context.palette

	if (!outcome.ok) {
		return `${badge.failed(verdict.failed)} `
	}

	let { warnings } = countDiagnostics(outcome.diagnostics)

	return `${(warnings > 0 ? badge.lookHere : badge.worked)(verdict.worked)} `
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

// What the line of a crash opens with, as `outcomeLead` does for any other.
function crashLead(
	{ palette, theme }: ReportContext,
	verdict: VerdictWords | null,
): string {
	return verdict === null
		? `${palette.failed(theme.symbols.error)} compiler crashed`
		: `${palette.badge.failed(verdicts.crash.failed)} `
}

// Where the crashes of a run were. `total` is how many files it compiled.
function renderCrashed(crashes: Array<Crash>, total: number): string {
	let files = [...new Set(crashes.map(({ fileName }) => fileName ?? ""))]

	return files.length === 1
		? renderCrashPlace(crashes[0]!.stage, files)
		: `in ${files.length} of ${pluralise(total, "file")}`
}

// The line a failed compile ends with. Its counts are the only ones, and those of
// each code follow where there is more than one Diagnostic to count.
function renderFailure(
	outcome: CompileOutcome,
	context: ReportContext,
	verdict: VerdictWords | null,
): Array<string> {
	let { palette } = context
	let diagnostics = withoutCrashes(outcome.diagnostics)
	let lead = outcomeLead(outcome, context, verdict)
	let input = palette.path(shownPath(outcome.inputFileName))
	let detail = renderFailureDetail(outcome, context)
	let crashes = crashesOf([outcome])

	return [
		crashes.length > 0
			? `${INDENT}${crashLead(context, verdict)} ${renderCrashed(crashes, 1)}`
			: `${INDENT}${lead} ${input} ${detail}`,
		...(diagnostics.length > 1 &&
		!context.quiet &&
		context.diagnostics === "full"
			? renderCodeCounts(diagnostics, context)
			: []),
	]
}

// How much an output grew or shrank, or nothing where that is not worth reporting.
// Only growth asks for a look.
export function renderSizeChange(
	{ sizeChange = null }: CompileOutcome,
	{ palette, theme }: ReportContext,
): string {
	if (sizeChange === null) {
		return ""
	}

	let size = formatBytes(Math.abs(sizeChange))

	return sizeChange > 0
		? palette.lookHere(`${theme.symbols.grew} ${size}`)
		: palette.context(`${theme.symbols.shrank} ${size}`)
}

// The one line of a compile that worked. A bundle in the cache is named by a hash
// nobody asked for, so `run` names only the source and says nothing of a size.
function renderSuccess(
	outcome: CompileOutcome,
	context: ReportContext,
	{
		outputInCache,
		verdict,
	}: { outputInCache: boolean; verdict: VerdictWords | null },
): string {
	let { palette, theme } = context
	let lead = outcomeLead(outcome, context, verdict)
	let input = palette.path(shownPath(outcome.inputFileName))
	let file = outputInCache
		? `${palette.context("compiled")} ${input}`
		: outcome.outputFileName === null
			? input
			: `${input} ${palette.context(theme.symbols.arrow)} ${palette.path(
					shownPath(outcome.outputFileName),
				)}`
	let parts = [file]

	if (!context.quiet) {
		if (!outputInCache && outcome.bytes !== null) {
			let size = palette.measure(formatBytes(outcome.bytes))
			let change = renderSizeChange(outcome, context)

			parts.push(change === "" ? size : `${size} ${change}`)

			if (outcome.gzipBytes !== null) {
				parts.push(
					palette.context(`${formatBytes(outcome.gzipBytes)} gzip`),
				)
			}
		}

		// It stands beside the time, since it is why the time is short.
		if (outcome.cached) {
			parts.push(palette.context("bundle reused"))
		}

		parts.push(palette.measure(formatDuration(outcome.duration)))
	}

	let counts = renderCounts(outcome.diagnostics, context)

	if (counts !== "") {
		parts.push(counts)
	}

	return `${INDENT}${lead} ${parts.join(
		` ${palette.chrome(theme.symbols.bullet)} `,
	)}`
}

// The report of a single file. A compile that worked is one line, and `--verbose`
// puts the time of each stage above it. `verdict` is null for a command that goes
// on to something else.
export function renderSingleReport(
	outcome: CompileOutcome,
	context: ReportContext,
	{
		outputInCache = false,
		verdict = null,
	}: { outputInCache?: boolean; verdict?: VerdictWords | null } = {},
): string {
	let { palette } = context

	if (outcome.ok) {
		let stages =
			context.verbose && !context.quiet
				? renderStageBreakdown(outcome, context)
				: []

		return [
			...stages,
			...(stages.length > 0 ? [""] : []),
			renderSuccess(outcome, context, { outputInCache, verdict }),
		].join("\n")
	}

	let lines = renderFailure(outcome, context, verdict)

	if (context.quiet) {
		return lines.join("\n")
	}

	let stopped = outcome.diagnostics.some(isCrash)
		? null
		: stoppedLine(outcome)

	if (stopped !== null) {
		lines.push(`${INDENT}${INDENT}${palette.context(stopped)}`)
	}

	return lines.join("\n")
}

// Why a rebuild starts: the files that were saved, and the entries they reach. The
// entries are left out where they are the very files that were saved.
export function renderChangeLine(
	changed: Array<string>,
	entries: Array<string>,
	{ palette, theme }: ReportContext,
	doing = "rebuilding",
): string {
	let saved = changed.map(shownPath)
	let rebuilt = entries.map(shownPath)
	let name = (names: Array<string>) => nameFiles(names.map(palette.path))
	let change = `${INDENT}${palette.chrome(theme.symbols.changed)} ${name(
		saved,
	)} ${palette.context("changed")}`

	return rebuilt.every((entry) => saved.includes(entry))
		? change
		: `${change} ${palette.context(
				`${theme.symbols.arrow} ${doing}`,
			)} ${name(rebuilt)}`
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

	if (!outcome.ok) {
		return `${INDENT}${symbol} ${time}  ${input}  ${renderFailureDetail(
			outcome,
			context,
		)}`
	}

	let counts = renderCounts(outcome.diagnostics, context)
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
	let hint = keys ? `  ${renderKeyHints(again, { palette, theme })}` : ""

	return `${INDENT}${palette.chrome(theme.symbols.bullet)} ${palette.context(
		"watching for changes",
	)}${hint}`
}

function renderKeyHints(
	again: string,
	{ palette, theme }: Pick<ReportContext, "palette" | "theme">,
): string {
	return [
		["r", again],
		["c", "clear"],
		["q", "quit"],
	]
		.map(
			([key, action]) =>
				`${palette.typeable(key!)} ${palette.context(action!)}`,
		)
		.join(` ${palette.chrome(theme.symbols.bullet)} `)
}

// The line a watching command keeps under its log: how the session stands, when it
// last ran and the keys. It opens with the badge, since a narrow window cuts off
// the end. Where it says why the last run was, the time follows if it fits.
export function renderWatchStatus(
	{
		verdict,
		ranAt,
		reason,
	}: { verdict: Verdict; ranAt: string; reason?: string },
	{ words, again }: { words: VerdictWords; again: string },
	context: ReportContext,
	keys: boolean,
): string {
	let { palette, terminal, theme } = context
	let badge = `${INDENT}${palette.badge[verdict](words[verdict] ?? words.worked)}`

	if (reason !== undefined) {
		let line = `${badge}  ${reason}`
		let timed = `${line} ${palette.chrome(theme.symbols.bullet)} ${palette.context(ranAt)}`

		return cellsOf(timed) <= terminal.width ? timed : line
	}

	return [
		badge,
		palette.context(ranAt),
		...(keys ? [renderKeyHints(again, context)] : []),
	].join("  ")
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
export function isClean(outcome: CompileOutcome): boolean {
	return outcome.ok && outcome.diagnostics.length === 0
}

type BatchFile = Pick<CompileOutcome, "inputFileName" | "outputFileName">

// How wide each column of a batch is. It follows from the names alone, so a row
// drawn while the batch compiles stands where the report will put it.
export type BatchLayout = { emits: boolean; widths: Array<number> }

// The widest text `formatBytes` writes, such as `999.9 kB`.
const SIZE_WIDTH = 8
const GZIP = " gzip"
// Only some files of a `check` have a row. So a long path that may have none does
// not push the counts of the others off the screen.
const CHECKED_NAME_WIDTH = 40

export function batchLayout(
	files: Array<BatchFile>,
	{ theme }: ReportContext,
): BatchLayout {
	let emits = files.some((file) => file.outputFileName !== null)
	let mark = visibleLength(`${theme.symbols.success} `)
	let names = widest(files.map((file) => shownPath(file.inputFileName)))

	if (!emits) {
		return {
			emits,
			widths: [mark + Math.min(names, CHECKED_NAME_WIDTH)],
		}
	}

	let outputs = widest(
		files.map(({ outputFileName }) =>
			outputFileName === null ? "" : shownPath(outputFileName),
		),
	)

	return {
		emits,
		widths: [
			mark + names,
			visibleLength(`${theme.symbols.arrow} `) + outputs,
			SIZE_WIDTH,
			SIZE_WIDTH + GZIP.length,
		],
	}
}

function batchLine(cells: Array<string>, { widths }: BatchLayout): string {
	let [line = ""] = columns([cells], { alignEnd: [2, 3], least: widths })

	return `${INDENT}${INDENT}${line}`
}

// The row of a file that has compiled.
export function renderBatchRow(
	outcome: CompileOutcome,
	context: ReportContext,
	layout: BatchLayout,
): string {
	let { palette, theme } = context
	let name = `${outcomeSymbol(outcome, context)} ${palette.path(
		shownPath(outcome.inputFileName),
	)}`

	if (!outcome.ok) {
		return batchLine([name, renderFailureDetail(outcome, context)], layout)
	}

	let counts = renderCounts(outcome.diagnostics, context)

	if (outcome.outputFileName === null) {
		return batchLine([name, counts], layout)
	}

	let output = palette.path(shownPath(outcome.outputFileName))
	let { bytes, gzipBytes } = outcome

	return batchLine(
		[
			name,
			`${palette.context(theme.symbols.arrow)} ${output}`,
			bytes === null ? "" : palette.measure(formatBytes(bytes)),
			gzipBytes === null
				? ""
				: palette.context(`${formatBytes(gzipBytes)}${GZIP}`),
			// Last, since a size column keeps its width while the batch runs.
			[renderSizeChange(outcome, context), counts]
				.filter((part) => part !== "")
				.join("  "),
		],
		layout,
	)
}

// The row of a file that is still to compile. `activity` is what is happening to
// it now, and null while it waits.
export function renderPendingRow(
	inputFileName: string,
	activity: { spinner: string; text: string } | null,
	{ palette, theme }: ReportContext,
	layout: BatchLayout,
): string {
	let name = shownPath(inputFileName)

	return batchLine(
		activity === null
			? [palette.chrome(`${theme.symbols.pending} ${name}`)]
			: [
					`${palette.context(activity.spinner)} ${palette.path(name)}`,
					palette.context(activity.text),
				],
		layout,
	)
}

// The clean files of a `check`, which have no row of their own.
export function renderCleanFiles(
	count: number,
	{ palette, theme }: ReportContext,
): string {
	return `${INDENT}${INDENT}${palette.worked(
		theme.symbols.success,
	)} ${palette.context(pluralise(count, "clean file"))}`
}

// The line over the rows, and the blank one under it.
export function renderBatchHeading(
	heading: string | null,
	count: number,
	{ palette, theme }: ReportContext,
): Array<string> {
	return heading === null
		? []
		: [
				`${INDENT}${palette.strong(heading)} ${palette.chrome(
					theme.symbols.bullet,
				)} ${palette.context(pluralise(count, "file"))}`,
				"",
			]
}

// The line a batch has while it compiles, where its verdict will stand.
export function renderProgressBar(
	{
		done,
		total,
		unit = "files",
		share,
		activity,
	}: {
		done: number
		total: number
		unit?: string
		// How much of the work is done, which moves between two files too.
		share: number
		activity: string
	},
	context: ReportContext,
): string {
	let { palette, terminal, theme } = context
	let filled = bar(theme, share, BAR_WIDTH)
	let empty = theme.symbols.barEmpty.repeat(BAR_WIDTH - filled.length)
	let count = `${palette.measure(`${done} of ${total}`)} ${unit}`
	let line = `${INDENT}${palette.bar(filled)}${palette.chrome(empty)}  ${count}`

	return truncate(
		activity === "" ? line : `${line}  ${activity}`,
		terminal.width,
	)
}

// The rows of a batch: every file of a build, and the files of a `check` that
// failed or have something to say. The clean files of a `check` share the last.
// Empty where no file has a row, since the verdict then counts them all.
function batchRows(
	outcomes: Array<CompileOutcome>,
	heading: string | null,
	context: ReportContext,
): Array<string> {
	let layout = batchLayout(outcomes, context)
	let named = outcomes.filter((outcome) => layout.emits || !isClean(outcome))
	let folded = outcomes.length - named.length

	return named.length === 0
		? []
		: [
				...renderBatchHeading(heading, outcomes.length, context),
				...named.map((outcome) =>
					renderBatchRow(outcome, context, layout),
				),
				...(folded === 0 ? [] : [renderCleanFiles(folded, context)]),
			]
}

// The line a batch ends with, and all that `--quiet` prints. A failure counts
// the errors and the files they are in. Where a broken import stopped a file, the
// errors are not in every file that failed, so the two are counted apart.
function batchVerdict(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
	{ duration, verdict = null, workers }: BatchDetails,
): string {
	let { palette, theme } = context
	let crashes = crashesOf(outcomes)
	let diagnostics = withoutCrashes(
		outcomes.flatMap((outcome) => outcome.diagnostics),
	)
	let { errors, warnings } = countDiagnostics(diagnostics)
	// The files that a crash alone stopped are counted apart.
	let failed = outcomes.filter(
		(outcome) =>
			!outcome.ok &&
			(crashes.length === 0 ||
				(outcome.brokenBy ?? []).length > 0 ||
				countDiagnostics(withoutCrashes(outcome.diagnostics)).errors >
					0),
	).length
	let bytes = outcomes.reduce(
		(total, outcome) => total + (outcome.bytes ?? 0),
		0,
	)
	let files = pluralise(outcomes.length, "file")
	let hasFailed = failed > 0 || crashes.length > 0
	let result: Verdict = hasFailed
		? "failed"
		: warnings > 0
			? "lookHere"
			: "worked"
	let mark = {
		worked: theme.symbols.success,
		lookHere: theme.symbols.warning,
		failed: theme.symbols.error,
	}[result]
	let lead =
		crashes.length > 0
			? crashLead(context, verdict)
			: verdict === null
				? palette[result](mark)
				: `${palette.badge[result](
						failed > 0 ? verdict.failed : verdict.worked,
					)} `
	let failure = palette.failed(
		errors === 0 ? "failed" : pluralise(errors, "error"),
	)

	let isStoppedByImport = outcomes.some(
		({ brokenBy = [] }) => brokenBy.length > 0,
	)
	let failureParts = isStoppedByImport
		? [failure, `${failed} of ${files} did not compile`]
		: [`${failure} in ${failed} of ${files}`]

	let parts = [
		...(crashes.length > 0
			? [renderCrashed(crashes, outcomes.length)]
			: []),
		...(failed > 0 ? failureParts : hasFailed ? [] : [files]),
		hasFailed || bytes === 0 ? "" : palette.measure(formatBytes(bytes)),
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
	// The command, as the line over the rows names it.
	heading?: string | null
}

// The report of a batch: the rows of its files, and what closes it. Its
// Diagnostics go between the two, so the rows stay where they were drawn while
// it compiled.
export function renderBatchReport(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
	details: BatchDetails,
): { rows: Array<string>; closing: string } {
	let verdict = batchVerdict(outcomes, context, details)

	if (context.quiet) {
		return { rows: [], closing: verdict }
	}

	let { groups = null, heading = null } = details
	let times = groups === null ? [] : graphTimes(outcomes, groups, context)

	return {
		rows: batchRows(outcomes, heading, context),
		closing: [...times, ...(times.length === 0 ? [] : [""]), verdict].join(
			"\n",
		),
	}
}
