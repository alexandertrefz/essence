import { stripVTControlCharacters } from "node:util"

import {
	displayPath,
	renderDiagnostics,
} from "@essence-lang/compiler/diagnostics/render"
import { countOf } from "@essence-lang/compiler/helpers"

import { drawnDiff, unifiedDiff } from "./diff"
import type { Refusal } from "./index"

// What a run over files found, and how it is written down. Nothing here prints or
// asks about the terminal: the caller hands in how a text is styled.

// Why a file was left as it was. `format` itself neither reads nor writes one.
export type FileRefusal = Omit<Refusal, "kind"> & {
	kind: Refusal["kind"] | "unreadable" | "unwritable"
}

export type FormattedFile = {
	// The whole path, or `<stdin>`.
	fileName: string
	// What it held, which its Diagnostics point into.
	source: string
	// Whether formatting changes it. A check leaves it as it is.
	changed: boolean
	// What formatting did to it, such as `3 lines re-indented`.
	changes: Array<string>
	// The text that formatting makes of it, or the source where nothing changes.
	result: string
	refusal: FileRefusal | null
}

// Whether a run writes, or only looks. A check fails for a file that would change. A
// preview only shows what would.
export type FormatMode = "write" | "check" | "preview"

export type FormatRun = {
	files: Array<FormattedFile>
	mode: FormatMode
	// In milliseconds.
	duration: number
}

type Paint = (text: string) => string

// How a report looks. `essence format` hands in the parts of the CLI's theme.
export type ReportStyle = {
	programName: string
	palette: {
		worked: Paint
		failed: Paint
		// For a file that formatting would change: one command away from done.
		lookHere: Paint
		context: Paint
		chrome: Paint
		strong: Paint
		measure: Paint
		removed: Paint
		added: Paint
		path: Paint
		// The result of the run. It stands once, on the line that closes the report.
		badge: { worked: Paint; failed: Paint; lookHere: Paint }
	}
	// The words of the badge where the formatter threw on a file.
	crashed?: string
	symbols: {
		success: string
		error: string
		changed: string
		bullet: string
		ellipsis: string
		space: string
		tab: string
		carriageReturn: string
	}
	shownPath: (fileName: string) => string
	// The reports of the files that were refused.
	renderDiagnostics: (files: Array<FormattedFile>) => string
	// Left out by a caller that shows no times.
	formatDuration?: (milliseconds: number) => string
	// How wide a line may be. Without it, as in a pipe, each file keeps one line.
	width?: number
	// Whether only what went wrong and the closing line are printed.
	quiet: boolean
	// Whether a formatted file has a row of its own.
	verbose: boolean
}

// The words alone, as `esfmt` prints them everywhere.
export function plainStyle(programName: string): ReportStyle {
	let asWritten: Paint = (text) => text

	return {
		programName,
		palette: {
			worked: asWritten,
			failed: asWritten,
			lookHere: asWritten,
			context: asWritten,
			chrome: asWritten,
			strong: asWritten,
			measure: asWritten,
			removed: asWritten,
			added: asWritten,
			path: asWritten,
			badge: {
				worked: asWritten,
				failed: asWritten,
				lookHere: asWritten,
			},
		},
		symbols: {
			success: "✔",
			error: "✖",
			changed: "✎",
			bullet: "·",
			ellipsis: "…",
			space: "·",
			tab: "→",
			carriageReturn: "␍",
		},
		shownPath: displayPath,
		renderDiagnostics: (files) =>
			files
				.map(({ fileName, refusal, source }) =>
					renderDiagnostics(
						refusal?.diagnostics ?? [],
						source,
						displayPath(fileName),
						{ color: false, tally: false },
					),
				)
				// Each report ends in a line break, so this leaves a blank line.
				.join("\n"),
		quiet: false,
		verbose: false,
	}
}

// The lines of a report, by the stream they belong to.
export type Report = { out: Array<string>; err: Array<string> }

const INDENT = "  "

// What became of a file, in the order a closing line counts it. `many` is for more
// than one file.
const states = {
	wouldChange: { one: "would change", many: "would change" },
	broken: { one: "does not parse", many: "do not parse" },
	unreadable: { one: "could not be read", many: "could not be read" },
	refused: { one: "could not be formatted", many: "could not be formatted" },
	unwritable: { one: "could not be written", many: "could not be written" },
	written: { one: "formatted", many: "formatted" },
	formatted: { one: "already formatted", many: "already formatted" },
} as const

type State = keyof typeof states

const refusedStates: Record<FileRefusal["kind"], State> = {
	syntax: "broken",
	unreadable: "unreadable",
	unsupported: "refused",
	unsafe: "refused",
	unwritable: "unwritable",
}

function stateOf(
	{ changed, refusal }: FormattedFile,
	{ mode }: FormatRun,
): State {
	if (refusal !== null) {
		return refusedStates[refusal.kind]
	}

	return !changed ? "formatted" : mode === "write" ? "written" : "wouldChange"
}

// A run that only looks has nothing to set a formatted file apart from but one that
// is not.
function wordsFor(state: State, count: number, { mode }: FormatRun): string {
	return state === "formatted" && mode !== "write"
		? "formatted"
		: states[state][count === 1 ? "one" : "many"]
}

function painterOf(state: State, { palette }: ReportStyle): Paint {
	return state === "formatted" || state === "written"
		? palette.worked
		: state === "wouldChange"
			? palette.lookHere
			: palette.failed
}

function symbolOf(state: State, { symbols }: ReportStyle): string {
	return state === "formatted"
		? symbols.success
		: state === "wouldChange" || state === "written"
			? symbols.changed
			: symbols.error
}

// The parts of a line with a bullet between them. A line that is wider than the
// window goes on below its first part, rather than wrapping in the middle of one.
function joinParts(
	lead: string,
	parts: Array<string>,
	{ palette, symbols, width = Infinity }: ReportStyle,
): string {
	let bullet = ` ${palette.chrome(symbols.bullet)} `
	let indent = " ".repeat(INDENT.length * 3)
	let lines = [lead]

	for (let [index, part] of parts.entries()) {
		let line = lines.at(-1)!
		let longer = index === 0 ? `${line}${part}` : `${line}${bullet}${part}`

		if (index > 0 && stripVTControlCharacters(longer).length > width) {
			lines.push(`${indent}${part}`)
		} else {
			lines[lines.length - 1] = longer
		}
	}

	return lines.join("\n")
}

function changesIn(
	{ changes }: FormattedFile,
	{ palette }: ReportStyle,
): Array<string> {
	return changes.map((change) => palette.context(change))
}

// The rows of a run over several files. Those that were formatted already are one row
// of a check and none of a run that writes, whose closing line counts them.
function fileRows(run: FormatRun, style: ReportStyle): Array<string> {
	let { files, mode } = run
	let check = mode !== "write"
	let { palette, programName, shownPath, symbols, verbose } = style
	let isFormatted = (file: FormattedFile) =>
		stateOf(file, run) === "formatted"
	let formatted = files.filter(isFormatted)

	// The closing line then says it of all of them.
	if (formatted.length === files.length && !verbose) {
		return []
	}

	let isNamed = (file: FormattedFile) =>
		verbose || !isFormatted(file) || (check && formatted.length === 1)
	let rows = files
		.filter(isNamed)
		.map((file): [State, Array<string>] => [
			stateOf(file, run),
			[palette.path(shownPath(file.fileName)), ...changesIn(file, style)],
		])

	if (check && !verbose && formatted.length > 1) {
		rows.push([
			"formatted",
			[palette.context(countOf(formatted.length, "file"))],
		])
	}

	let width = Math.max(
		...rows.map(([state]) => wordsFor(state, 1, run).length),
	)

	return [
		`${INDENT}${palette.strong(
			check ? `${programName} --check` : programName,
		)} ${palette.chrome(symbols.bullet)} ${palette.context(
			countOf(files.length, "file"),
		)}`,
		"",
		...rows.map(([state, parts]) => {
			let words = wordsFor(state, 1, run)
			let gap = " ".repeat(width - words.length + INDENT.length)

			let verdict = painterOf(
				state,
				style,
			)(`${symbolOf(state, style)} ${words}`)

			return joinParts(`${INDENT}${INDENT}${verdict}${gap}`, parts, style)
		}),
		"",
	]
}

// How many files are in each state, so that the numbers add up to all of them.
// The first one names the total.
function countedStates(run: FormatRun, style: ReportStyle): Array<string> {
	let { files } = run
	let counts = (Object.keys(states) as Array<State>)
		.map((state) => ({
			state,
			count: files.filter((file) => stateOf(file, run) === state).length,
		}))
		.filter(({ count }) => count > 0)
	let hasWritten = counts.some(({ state }) => state === "written")

	return counts.map(({ state, count }, index) => {
		let total = countOf(files.length, "file")
		let subject =
			index > 0
				? `${count}`
				: count === files.length
					? total
					: `${count} of ${total}`
		let isFormatted = state === "formatted"
		// Right after the files that were formatted, it need not say so again.
		let words =
			isFormatted && hasWritten
				? `already ${count === 1 ? "was" : "were"}`
				: wordsFor(state, count, run)
		let paint =
			index > 0 && isFormatted
				? style.palette.context
				: isFormatted || state === "written"
					? style.palette.path
					: painterOf(state, style)

		return paint(`${subject} ${words}`)
	})
}

// The words of the badge. Only a preview works and still has something to look at.
const badges: Record<
	FormatMode,
	{ worked: string; failed: string; lookHere: string }
> = {
	write: {
		worked: "FORMAT SUCCESSFUL",
		failed: "FORMAT FAILED",
		lookHere: "",
	},
	check: {
		worked: "FORMAT CHECK PASSED",
		failed: "FORMAT CHECK FAILED",
		lookHere: "",
	},
	preview: {
		worked: "ALREADY FORMATTED",
		failed: "FORMAT FAILED",
		lookHere: "NOT FORMATTED",
	},
}

// The line that answers whether it worked, and all that `--quiet` leaves.
function closingLine(
	run: FormatRun,
	style: ReportStyle,
	// Says what changed itself, so that this line need not.
	showsDiff: boolean,
): string {
	let { duration, files, mode } = run
	let looksOnly = mode !== "write"
	let { formatDuration, palette, shownPath } = style
	let words = badges[mode]
	let badge = !succeeded(run)
		? palette.badge.failed(
				files.some((file) => file.refusal?.trace !== undefined)
					? (style.crashed ?? words.failed)
					: words.failed,
			)
		: files.some((file) => stateOf(file, run) === "wouldChange")
			? palette.badge.lookHere(words.lookHere)
			: palette.badge.worked(words.worked)
	let [only] = files
	let parts = countedStates(run, style)

	if (files.length === 1 && only !== undefined) {
		let state = stateOf(only, run)
		let path = palette.path(shownPath(only.fileName))
		let words = wordsFor(state, 1, run)

		parts = [
			// The badge says it of a file that was formatted just now.
			state === "written" || (state === "formatted" && looksOnly)
				? path
				: state === "formatted"
					? `${path} ${words}`
					: `${path} ${painterOf(state, style)(words)}`,
			...(showsDiff ? [] : changesIn(only, style)),
		]
	} else if (
		files.every((file) => looksOnly && !file.changed && !file.refusal)
	) {
		parts = [countOf(files.length, "file")]
	}

	if (formatDuration !== undefined) {
		parts.push(palette.measure(formatDuration(duration)))
	}

	return joinParts(`${INDENT}${badge}  `, parts, style)
}

// Whether every file is in the state that was asked for.
export function succeeded({ files, mode }: FormatRun): boolean {
	return files.every(
		({ changed, refusal }) =>
			refusal === null && !(mode === "check" && changed),
	)
}

// What the refused files are refused for. A report over several lines ends in a line
// break, which leaves a blank line before what follows.
function refusalReports(
	files: Array<FormattedFile>,
	{ renderDiagnostics }: ReportStyle,
): Array<string> {
	let refused = files.filter((file) => file.refusal !== null)

	let reports = refused.length === 0 ? "" : renderDiagnostics(refused)

	// A caller that has written them elsewhere answers with nothing.
	return reports === "" ? [] : [reports]
}

// The diff of every file that changes, as one patch that `git apply` reads.
export function renderPatch({ files }: FormatRun): string {
	return files.map(patchOf).join("")
}

export function patchOf({ fileName, result, source }: FormattedFile): string {
	return unifiedDiff(displayPath(fileName), source, result, fileName)
}

// The same diffs for a person, each under the name of its file.
export function renderDiffs({ files }: FormatRun, style: ReportStyle): string {
	let { palette, shownPath, symbols } = style
	let changed = files.filter((file) => file.changed)

	return [
		`${INDENT}${palette.context(
			`A space is drawn as ${symbols.space} and a tab as ${symbols.tab}`,
		)}`,
		...changed.flatMap((file) => [
			"",
			joinParts(
				`${INDENT}${palette.lookHere(symbols.changed)} `,
				[
					palette.path(shownPath(file.fileName)),
					...changesIn(file, style),
				],
				style,
			),
			"",
			...drawnDiff(file.source, file.result, style, file.fileName),
		]),
		"",
	].join("\n")
}

// A run that failed is an error as a whole, so nothing of it goes to stdout. Where a
// diff was shown, it stands for the rows.
export function renderReport(
	run: FormatRun,
	style: ReportStyle,
	{ showsDiff = false }: { showsDiff?: boolean } = {},
): Report {
	let { files } = run
	let hasRows = files.length > 1 && !style.quiet && !showsDiff
	let lines = [
		...(hasRows ? fileRows(run, style) : []),
		...refusalReports(files, style),
		closingLine(run, style, showsDiff),
	]

	return succeeded(run) ? { out: lines, err: [] } : { out: [], err: lines }
}
