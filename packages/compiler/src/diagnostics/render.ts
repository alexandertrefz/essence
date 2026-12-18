import * as path from "node:path"

import {
	type Cache,
	type Color,
	Colors,
	Config,
	type Help,
	Label,
	paint,
	Report,
	type ReportColors,
	Source,
} from "@essence-lang/ariadne"
import type { common } from "@essence-lang/interfaces"

import { countOf } from "../helpers/describe"
import { highlight } from "./highlight"
import { referencePage } from "./reference"

// The line a Help asks for, as its fix would write it.
export interface HelpPreview {
	// The Help's place among the Diagnostic's.
	help: number
	// Counted from 1.
	line: number
	text: string
	// Where the new text stands in `text`, in UTF-16 code units.
	added: Array<{ start: number; end: number }>
}

export interface RenderOptions {
	color?: boolean
	// Whether the terminal draws inverse video, as it may without color. It does
	// by default where there is color.
	inverse?: boolean
	// Makes a text open `url` when clicked. Whoever prints the report knows
	// whether its terminal draws links. Without this, every text is plain.
	link?: (url: URL, text: string) => string
	// Where a click on the `file:line:column` of a report leads. `null` leaves
	// it plain text.
	locationUrl?: (start: common.Cursor) => URL | null
	// The previews to show under a Diagnostic's Helps. The compiler has none of
	// its own, since the fixes belong to the Language Server.
	previews?: (diagnostic: common.Diagnostic) => Array<HelpPreview>
	// Whether the source is Essence, whose syntax is highlighted where there is
	// color. It is by default.
	highlight?: boolean
	// Whether `renderDiagnostics` closes with its tally, as it does by default.
	// Whoever prints a closing line of its own counts there instead.
	tally?: boolean
}

// Every color is the terminal's own: its default text, dim, or a named color.
// A report is then readable on a light and a dark background, and needs no more
// than 16 colors. They agree with the CLI's palette, which a spec there checks.
const reportColors: ReportColors = {
	error: Colors.red,
	warning: Colors.yellow,
	// A remark is not a verdict, so it takes no verdict's color.
	advice: null,
	// Terminals draw dim at about half the contrast, so beside the frame only
	// the words a reader needs least are dim. See `sourceStyles`.
	margin: Colors.dim,
	skippedMargin: Colors.dim,
	unimportant: null,
	note: null,
	// Not green, which says that something worked. The CLI's cyan is what can be
	// typed, as this text can.
	added: Colors.bold(Colors.cyan),
}

// Each secondary Label gets its own color, so an arrow can be followed from its
// span to its message. None is a verdict's color. Blue comes last because many
// dark themes draw it faintly.
const secondaryColors = [Colors.cyan, Colors.magenta, Colors.blue]

// What the Program held, as the CLI's palette draws a value and as a literal in
// the excerpt is drawn. Values share it, since no arrow crosses another.
const valueColor = Colors.magenta

// What a reader can pass over, as the CLI's palette draws a context.
const asideColor = Colors.dim

// The two sides of a difference. Readers know these colors from every other diff,
// so here alone red and green are no verdict.
const differenceColors = { left: Colors.red, right: Colors.green }

// Compiler Positions are 1-based with exclusive end columns, counted in UTF-16
// code units, so the report's Config reads offsets as "utf16".
//
// Of the Labels on one line, the rightmost hangs first, so no arrow crosses
// another. Their messages then read right to left.
function createConfig(options: RenderOptions): Config {
	return new Config({
		// So that a labelled span stands out from the highlighted source.
		boldLabels: true,
		codePosition: "after",
		color: options.color ?? true,
		colors: reportColors,
		indexType: "utf16",
		minimiseCrossings: true,
	})
}

// How every report names a file: the shorter of its own path and its path
// from the working directory, when it lies inside that. The CLI and the client
// share it, so a file has one name everywhere.
export function displayPath(fileName: string): string {
	let relative = path.relative(process.cwd(), fileName)

	if (relative === "" || relative.startsWith("..")) {
		return fileName
	}

	return relative.length < fileName.length ? relative : fileName
}

function toOffset(source: Source, cursor: common.Cursor): number {
	let line = source.line(
		Math.min(Math.max(cursor.line - 1, 0), source.lines.length - 1),
	)

	if (line === null) {
		return 0
	}

	let offset = line.utf16Offset + Math.max(cursor.column - 1, 0)

	return Math.min(offset, source.text.length)
}

// A Position past the end of the source, or inverted after clamping, still
// renders. Ariadne's `Label` throws on an inverted span.
function toSpan(
	source: Source,
	position: common.Position,
): { start: number; end: number } {
	let start = toOffset(source, position.start)

	return { start, end: Math.max(toOffset(source, position.end), start) }
}

function namedCache(source: Source, fileName: string): Cache<unknown> {
	return {
		fetch: () => source,
		display: () => fileName,
	}
}

function isSecondary(label: common.DiagnosticLabel): boolean {
	return label.kind === "secondary"
}

// Colors go out in source order, so two neighbours differ even where a report
// has more secondary Labels than there are colors.
function colorSecondaryLabels(
	labels: Array<common.DiagnosticLabel>,
): Map<common.DiagnosticLabel, Color> {
	let inSourceOrder = labels
		.filter((label) => isSecondary(label) && label.isValue !== true)
		.sort(
			({ position: { start: left } }, { position: { start: right } }) =>
				left.line - right.line || left.column - right.column,
		)

	return new Map(
		inSourceOrder.map((label, index) => [
			label,
			secondaryColors[index % secondaryColors.length],
		]),
	)
}

// A file is lexed once, however many Diagnostics it has.
const highlights = new WeakMap<Source, ReturnType<typeof highlight>>()

function highlightOf(
	source: Source,
	options: RenderOptions,
): ReturnType<typeof highlight> | undefined {
	if (options.color === false || options.highlight === false) {
		return undefined
	}

	let known = highlights.get(source) ?? highlight(source.text)

	highlights.set(source, known)

	return known
}

// The code as a link to its section of the reference.
function linkedCode(
	code: common.DiagnosticCode,
	{ link }: RenderOptions,
): string {
	let page = referencePage(code)

	return link === undefined || page === null ? code : link(page, code)
}

// The location of a Diagnostic as a link into the file.
function linkedLocation(
	text: string,
	{ position }: common.Diagnostic,
	{ link, locationUrl }: RenderOptions,
): string {
	let url = position === null ? null : (locationUrl?.(position.start) ?? null)

	return link === undefined || url === null ? text : link(url, text)
}

// The notes with the values in them drawn as a value is. The lines of a difference
// take the colors of its sides, and what changed is in inverse video.
function drawnNotes(
	{ notes, noteMarks = [] }: common.Diagnostic,
	config: Config,
	{ inverse = config.color }: RenderOptions,
): Array<string> {
	return notes.map((text, index) => {
		let edges = noteMarks
			.filter(({ note }) => note === index)
			.flatMap(({ start, end, kind }) => [
				{ at: start, kind, step: 1 },
				{ at: end, kind, step: -1 },
			])
			.sort((left, right) => left.at - right.at)
		let open = { value: 0, left: 0, right: 0, changed: 0 }
		let drawn = ""
		let position = 0

		for (let { at, kind, step } of edges) {
			let color = config.filterColor(
				open.left > 0
					? differenceColors.left
					: open.right > 0
						? differenceColors.right
						: open.value > 0
							? valueColor
							: null,
			)

			drawn += paintLines(
				text.slice(position, at),
				open.changed > 0 && inverse ? Colors.inverse(color) : color,
			)
			position = at
			open[kind] += step
		}

		return drawn + text.slice(position)
	})
}

// By the line, so that no style runs into the margin.
function paintLines(text: string, color: Color | null): string {
	return text
		.split("\n")
		.map((line) => paint(line, color))
		.join("\n")
}

function previewedHelps(
	diagnostic: common.Diagnostic,
	{ previews }: RenderOptions,
): Array<Help> {
	let shown = previews?.(diagnostic) ?? []

	return diagnostic.helps.map((message, index) => {
		let preview = shown.find(({ help }) => help === index)

		return preview === undefined ? message : { message, preview }
	})
}

export function renderDiagnostic(
	diagnostic: common.Diagnostic,
	source: Source,
	fileName: string,
	options: RenderOptions = {},
): string {
	let config = createConfig(options)
	let severityColor =
		diagnostic.severity === "error"
			? config.errorColor()
			: diagnostic.severity === "warning"
				? config.warningColor()
				: config.adviceColor()
	let labelColors = colorSecondaryLabels(diagnostic.labels)
	let labels: Array<Label> = []
	let primaryOffset = 0

	if (diagnostic.position !== null) {
		primaryOffset = toSpan(source, diagnostic.position).start
	}

	// A Diagnostic with a Position always has a Label, as its Type requires.
	for (let label of diagnostic.labels) {
		let isPrimary = !isSecondary(label) && label.isQuiet !== true
		// The color of the arrow, and of the message where it shares it.
		let color = label.isQuiet
			? asideColor
			: label.isValue
				? valueColor
				: (labelColors.get(label) ?? severityColor)
		let message =
			label.isQuiet || label.isValue
				? paint(label.message, config.filterColor(color))
				: label.message

		labels.push(
			new Label(toSpan(source, label.position), {
				message:
					label.aside === undefined
						? message
						: `${message} ${paint(
								label.aside,
								config.filterColor(asideColor),
							)}`,
				color: color ?? undefined,
				// The primary Label wins where spans overlap.
				priority: isPrimary ? 1 : 0,
			}),
		)
	}

	let report = new Report({
		kind: { name: diagnostic.severity, color: severityColor },
		span: { start: primaryOffset, end: primaryOffset },
		code: linkedCode(diagnostic.code, options),
		highlight: highlightOf(source, options),
		wrapLocation: (text) => linkedLocation(text, diagnostic, options),
		message: diagnostic.message,
		labels,
		notes: drawnNotes(diagnostic, config, options),
		helps: previewedHelps(diagnostic, options),
		config,
	})

	return report.render(namedCache(source, fileName))
}

export function renderDiagnostics(
	diagnostics: Array<common.Diagnostic>,
	sourceText: string,
	fileName: string,
	options: RenderOptions = {},
): string {
	let source = new Source(sourceText)

	// A blank line between reports, so that the next one is easy to find.
	let reports = diagnostics
		.map((diagnostic) =>
			renderDiagnostic(diagnostic, source, fileName, options),
		)
		.join("\n")

	return options.tally === false
		? reports
		: `${reports}${renderSummary(diagnostics, options)}`
}

// The tally goes under the reports, where it tells a reader who has scrolled
// whether that was all of them.
function renderSummary(
	diagnostics: Array<common.Diagnostic>,
	options: RenderOptions,
): string {
	if (diagnostics.length === 0) {
		return ""
	}

	let config = createConfig(options)
	let errors = diagnostics.filter(
		(diagnostic) => diagnostic.severity === "error",
	).length
	let remarks = diagnostics.filter(
		(diagnostic) => diagnostic.severity === "information",
	).length
	let warnings = diagnostics.length - errors - remarks
	let counts: Array<string> = []

	if (errors > 0) {
		counts.push(paint(countOf(errors, "error"), config.errorColor()))
	}

	if (warnings > 0) {
		counts.push(paint(countOf(warnings, "warning"), config.warningColor()))
	}

	if (remarks > 0) {
		counts.push(paint(countOf(remarks, "remark"), config.adviceColor()))
	}

	return `\n${paint("───", config.marginColor())} ${counts.join(", ")}\n`
}
