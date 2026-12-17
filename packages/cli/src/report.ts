import {
	displayPath,
	renderDiagnostics,
} from "@essence-lang/compiler/diagnostics/render"
import type { common } from "@essence-lang/interfaces"

import { type CompileOutcome, ownDiagnostics, type StageName } from "./pipeline"
import type { Terminal } from "./terminal"
import type { Palette, Theme } from "./theme"
import { visibleLength } from "./theme"

// Every line the CLI prints about a finished compilation, rendered as strings so
// specs can assert on it without a terminal.

const BAR_WIDTH = 24
const INDENT = "  "

export type ReportContext = {
	terminal: Terminal
	theme: Theme
	palette: Palette
	verbose: boolean
	quiet: boolean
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
} {
	let errors = 0
	let warnings = 0

	for (let diagnostic of diagnostics) {
		// An Information is a remark, which neither fails nor warns.
		if (diagnostic.severity === "error") {
			errors += 1
		} else if (diagnostic.severity === "warning") {
			warnings += 1
		}
	}

	return { errors, warnings }
}

// Adds an `s` unless the caller gives the plural, as `entry` needs.
export function pluralise(
	count: number,
	singular: string,
	plural = `${singular}s`,
): string {
	return count === 1 ? `${count} ${singular}` : `${count} ${plural}`
}

function padVisible(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleLength(text)))
}

function padVisibleStart(text: string, width: number): string {
	return " ".repeat(Math.max(0, width - visibleLength(text))) + text
}

// Diagnostics go through the shared Ariadne renderer, so they look the same in
// the Language Server. Each Module gets a block against its own source, closed by
// its tally. The compilation's own Diagnostics render against the entry.
export function renderDiagnosticsFor(
	outcome: CompileOutcome,
	context: ReportContext,
): string | null {
	let blocks: Array<string> = []

	for (let module of outcome.modules) {
		if (module.diagnostics.length === 0) {
			continue
		}

		blocks.push(
			renderDiagnostics(
				module.diagnostics,
				module.sourceText,
				displayPath(module.fileName),
				{ color: context.theme.color },
			),
		)
	}

	let own = ownDiagnostics(outcome)

	if (own.length > 0) {
		blocks.push(
			renderDiagnostics(own, outcome.sourceText, outcome.inputFileName, {
				color: context.theme.color,
			}),
		)
	}

	if (blocks.length === 0) {
		return null
	}

	return blocks.join("").replace(/\n$/, "")
}

function stageBar(
	duration: number,
	longest: number,
	context: ReportContext,
): string {
	if (longest <= 0) {
		return ""
	}

	let filled = Math.round((duration / longest) * BAR_WIDTH)
	let { palette, theme } = context

	if (filled === 0) {
		return palette.chrome(theme.symbols.barEmpty)
	}

	return palette.measure(theme.symbols.bar.repeat(filled))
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
	let nameWidth = outcome.timings.reduce(
		(max, timing) => Math.max(max, timing.name.length),
		0,
	)
	let durations = outcome.timings.map((timing) =>
		formatDuration(timing.duration),
	)
	let durationWidth = durations.reduce(
		(max, text) => Math.max(max, text.length),
		0,
	)

	return outcome.timings.map((timing, index) => {
		let name = palette.context(padVisible(timing.name, nameWidth))
		let duration = padVisibleStart(durations[index], durationWidth)

		return `${INDENT}${INDENT}${name}  ${duration}  ${stageBar(
			timing.duration,
			longest,
			context,
		)}`
	})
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

function headline(outcome: CompileOutcome, context: ReportContext): string {
	let { palette, theme } = context
	let symbol = outcomeSymbol(outcome, context)
	let input = palette.path(displayPath(outcome.inputFileName))

	if (!outcome.ok) {
		let { errors } = countDiagnostics(outcome.diagnostics)
		let detail = errors === 0 ? "failed" : pluralise(errors, "error")

		return `${INDENT}${symbol} ${input} ${palette.failed(detail)}`
	}

	if (outcome.outputFileName === null) {
		return `${INDENT}${symbol} ${input} ${palette.context("no errors")}`
	}

	return `${INDENT}${symbol} ${input} ${palette.context(theme.symbols.arrow)} ${palette.path(
		displayPath(outcome.outputFileName),
	)}`
}

// A bundle in the cache is named by a hash nobody asked for. So `run` names the
// source instead, and says when the bundle was already there.
function cachedHeadline(
	outcome: CompileOutcome,
	context: ReportContext,
): string {
	let { palette, theme } = context
	let symbol = outcomeSymbol(outcome, context)
	let input = palette.path(displayPath(outcome.inputFileName))
	let reused = outcome.cached
		? ` ${palette.chrome(theme.symbols.bullet)} ${palette.context(
				"bundle reused",
			)}`
		: ""

	return `${INDENT}${symbol} ${palette.context("compiled")} ${input}${reused}`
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

	return `${INDENT}${INDENT}${palette.context(padVisible("output", 8))}${size}${gzip}`
}

function warningLine(
	outcome: CompileOutcome,
	context: ReportContext,
): string | null {
	let { warnings } = countDiagnostics(outcome.diagnostics)

	if (warnings === 0 || !outcome.ok) {
		return null
	}

	let { palette } = context

	return `${INDENT}${INDENT}${palette.context(padVisible("notes", 8))}${palette.lookHere(
		pluralise(warnings, "warning"),
	)}`
}

// The full report for a single file. Its stage breakdown is the only place the
// Compiler's own stage costs show.
export function renderSingleReport(
	outcome: CompileOutcome,
	context: ReportContext,
	outputInCache = false,
): string {
	let { palette } = context
	let lines: Array<string> = [
		outputInCache && outcome.ok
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

	let warnings = warningLine(outcome, context)

	if (warnings !== null) {
		lines.push(warnings)
	}

	lines.push(
		`${INDENT}${INDENT}${palette.context(padVisible("total", 8))}${palette.measure(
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
	let input = palette.path(displayPath(outcome.inputFileName))

	if (!outcome.ok) {
		let { errors } = countDiagnostics(outcome.diagnostics)

		return `${INDENT}${symbol} ${time}  ${input}  ${palette.failed(
			errors === 0 ? "failed" : pluralise(errors, "error"),
		)}`
	}

	let size =
		outcome.bytes === null
			? ""
			: `  ${palette.measure(formatBytes(outcome.bytes))}`
	let target =
		outcome.outputFileName === null
			? ""
			: ` ${palette.context(theme.symbols.arrow)} ${palette.path(
					displayPath(outcome.outputFileName),
				)}`

	return `${INDENT}${symbol} ${time}  ${input}${target}${size}  ${palette.context(
		formatDuration(outcome.duration),
	)}`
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

// The per-file table for a batch, aligned so a large or slow file stands out.
export function renderBatchReport(
	outcomes: Array<CompileOutcome>,
	context: ReportContext,
	details: { workers: number; duration: number },
): string {
	let { palette, theme } = context
	let succeeded = outcomes.filter((outcome) => outcome.ok)
	let failed = outcomes.filter((outcome) => !outcome.ok)
	let warnings = outcomes.reduce(
		(total, outcome) =>
			total + countDiagnostics(outcome.diagnostics).warnings,
		0,
	)

	// `check` writes no output, so the output columns are dropped.
	let emits = outcomes.some((outcome) => outcome.outputFileName !== null)
	let summary: Array<string> = []

	if (succeeded.length > 0) {
		summary.push(
			`${palette.worked(theme.symbols.success)} ${pluralise(
				succeeded.length,
				"file",
			)} ${emits ? "compiled" : "checked"}`,
		)
	}

	if (failed.length > 0) {
		summary.push(
			`${palette.failed(theme.symbols.error)} ${failed.length} failed`,
		)
	}

	if (warnings > 0) {
		summary.push(
			`${palette.lookHere(theme.symbols.warning)} ${pluralise(
				warnings,
				"warning",
			)}`,
		)
	}

	let lines: Array<string> = [
		`${INDENT}${summary.join(`  ${palette.chrome(theme.symbols.bullet)}  `)}`,
	]

	if (context.quiet) {
		return lines.join("\n")
	}

	lines.push("")

	let inputTexts = outcomes.map((outcome) =>
		displayPath(outcome.inputFileName),
	)
	let inputWidth = inputTexts.reduce(
		(max, text) => Math.max(max, text.length),
		0,
	)
	let outputTexts = outcomes.map((outcome) =>
		outcome.ok && outcome.outputFileName !== null
			? displayPath(outcome.outputFileName)
			: "",
	)
	let outputWidth = outputTexts.reduce(
		(max, text) => Math.max(max, text.length),
		0,
	)
	let sizeTexts = outcomes.map((outcome) =>
		outcome.bytes === null ? "" : formatBytes(outcome.bytes),
	)
	let sizeWidth = sizeTexts.reduce(
		(max, text) => Math.max(max, text.length),
		0,
	)

	for (let [index, outcome] of outcomes.entries()) {
		let symbol = outcomeSymbol(outcome, context)
		let input = padVisible(palette.path(inputTexts[index]), inputWidth)
		let duration = padVisibleStart(formatDuration(outcome.duration), 8)

		if (!outcome.ok) {
			let { errors } = countDiagnostics(outcome.diagnostics)

			lines.push(
				`${INDENT}${INDENT}${symbol} ${input}    ${palette.failed(
					errors === 0 ? "failed" : pluralise(errors, "error"),
				)}`,
			)

			continue
		}

		if (!emits) {
			lines.push(
				`${INDENT}${INDENT}${symbol} ${input}  ${palette.context(duration)}`,
			)

			continue
		}

		let output = padVisible(palette.path(outputTexts[index]), outputWidth)
		let size = padVisibleStart(palette.measure(sizeTexts[index]), sizeWidth)

		lines.push(
			`${INDENT}${INDENT}${symbol} ${input} ${palette.context(
				theme.symbols.arrow,
			)} ${output}  ${size}  ${palette.context(duration)}`,
		)
	}

	let totalBytes = outcomes.reduce(
		(total, outcome) => total + (outcome.bytes ?? 0),
		0,
	)

	lines.push("")

	let emitted =
		totalBytes > 0
			? `${palette.measure(formatBytes(totalBytes))} emitted across ${pluralise(
					succeeded.length,
					"file",
				)} `
			: `${pluralise(succeeded.length, "file")} checked `

	let workers =
		details.workers > 1
			? ` ${palette.chrome(
					`${theme.symbols.bullet} ${details.workers} workers`,
				)}`
			: ""

	lines.push(
		`${INDENT}${INDENT}${palette.context(emitted)}${palette.context("in")} ${palette.measure(
			formatDuration(details.duration),
		)}${workers}`,
	)

	return lines.join("\n")
}
