import { displayPath } from "@essence-lang/compiler/diagnostics/render"
import { countOf } from "@essence-lang/compiler/helpers"

import type { Refusal } from "./index"

// What a run over files found, and how it is written down. Nothing here prints or
// asks about the terminal: the caller hands in how a text is styled.

// Why a file was left as it was. Reading it is the caller's work, so `format`
// itself never answers `unreadable`.
export type FileRefusal = Omit<Refusal, "kind"> & {
	kind: Refusal["kind"] | "unreadable"
}

export type FormattedFile = {
	// The whole path, or `<stdin>`.
	fileName: string
	// Whether formatting changes it. A check leaves it as it is.
	changed: boolean
	refusal: FileRefusal | null
}

export type FormatRun = {
	files: Array<FormattedFile>
	// Whether the run only looked, and wrote nothing.
	check: boolean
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
		path: Paint
		// The result of the run. It stands once, on the line that closes the report.
		badge: { worked: Paint; failed: Paint }
	}
	symbols: {
		success: string
		error: string
		changed: string
		bullet: string
	}
	shownPath: (fileName: string) => string
	// Left out by a caller that shows no times.
	formatDuration?: (milliseconds: number) => string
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
			path: asWritten,
			badge: { worked: asWritten, failed: asWritten },
		},
		symbols: { success: "✔", error: "✖", changed: "✎", bullet: "·" },
		shownPath: displayPath,
		quiet: false,
		verbose: false,
	}
}

// The lines of a report, by the stream they belong to.
export type Report = { out: Array<string>; err: Array<string> }

const INDENT = "  "

// What became of a file, in the order a closing line counts it.
const states = {
	wouldChange: { one: "would change", many: "would change" },
	broken: { one: "does not parse", many: "do not parse" },
	unreadable: { one: "could not be read", many: "could not be read" },
	refused: { one: "could not be formatted", many: "could not be formatted" },
	formatted: { one: "formatted", many: "formatted" },
} as const

type State = keyof typeof states

function stateOf({ changed, refusal }: FormattedFile): State {
	if (refusal === null) {
		return changed ? "wouldChange" : "formatted"
	}

	return refusal.kind === "syntax"
		? "broken"
		: refusal.kind === "unreadable"
			? "unreadable"
			: "refused"
}

function painterOf(state: State, { palette }: ReportStyle): Paint {
	return state === "formatted"
		? palette.worked
		: state === "wouldChange"
			? palette.lookHere
			: palette.failed
}

function symbolOf(state: State, { symbols }: ReportStyle): string {
	return state === "formatted"
		? symbols.success
		: state === "wouldChange"
			? symbols.changed
			: symbols.error
}

// A syntax error is reported where the parser found it. A form the formatter does
// not lay out yet is named. Any other refusal is a formatter bug, and says so.
function refusalLines(
	fileName: string,
	{ diagnostics, kind, message }: FileRefusal,
	{ palette, programName, shownPath }: ReportStyle,
): Array<string> {
	let file = shownPath(fileName)

	if (kind === "syntax") {
		return diagnostics
			.filter(({ severity }) => severity === "error")
			.map(({ message, position }) => {
				let place =
					position === null
						? ""
						: `:${position.start.line}:${position.start.column}`

				return `${palette.path(file)}${place}: ${palette.failed(message)}`
			})
	}

	let consequence = {
		unreadable: "",
		unsupported: " The file was left unchanged.",
		unsafe: ` The file was left unchanged; this is a bug in ${programName}.`,
	}[kind]

	return [
		`${palette.path(file)}: ${palette.failed(message)}${palette.context(consequence)}`,
	]
}

// The rows of a check over several files. Those that are formatted share the last
// one, so that a large project does not print a row for each.
function checkRows(
	files: Array<FormattedFile>,
	style: ReportStyle,
): Array<string> {
	let { palette, programName, shownPath, symbols, verbose } = style
	let formatted = files.filter((file) => stateOf(file) === "formatted")
	let folded = verbose || formatted.length === 1 ? [] : formatted
	let named = files.filter((file) => !folded.includes(file))
	let rows = named.map((file): [State, string] => [
		stateOf(file),
		palette.path(shownPath(file.fileName)),
	])

	// Every file is formatted, which the closing line says.
	if (named.every((file) => stateOf(file) === "formatted") && !verbose) {
		return []
	}

	if (folded.length > 0) {
		rows.push([
			"formatted",
			palette.context(countOf(folded.length, "file")),
		])
	}

	let width = Math.max(...rows.map(([state]) => states[state].one.length))

	return [
		`${INDENT}${palette.strong(`${programName} --check`)} ${palette.chrome(
			symbols.bullet,
		)} ${palette.context(countOf(files.length, "file"))}`,
		"",
		...rows.map(([state, what]) => {
			let { one } = states[state]
			let paint = painterOf(state, style)
			let gap = " ".repeat(width - one.length + INDENT.length)

			return `${INDENT}${INDENT}${paint(
				`${symbolOf(state, style)} ${one}`,
			)}${gap}${what}`
		}),
		"",
	]
}

// How many files are in each state, so that the numbers add up to all of them.
// The first one names the total.
function countedStates(
	files: Array<FormattedFile>,
	style: ReportStyle,
): Array<string> {
	let counts = (Object.keys(states) as Array<State>)
		.map((state) => ({
			state,
			count: files.filter((file) => stateOf(file) === state).length,
		}))
		.filter(({ count }) => count > 0)

	return counts.map(({ state, count }, index) => {
		let words = states[state][count === 1 ? "one" : "many"]
		let total = index === 0 ? ` of ${countOf(files.length, "file")}` : ""
		let paint =
			state === "formatted"
				? style.palette.context
				: painterOf(state, style)

		return paint(`${count}${total} ${words}`)
	})
}

function checkClosing(
	{ duration, files }: FormatRun,
	style: ReportStyle,
): string {
	let { formatDuration, palette, shownPath, symbols } = style
	let hasPassed = files.every((file) => stateOf(file) === "formatted")
	let badge = hasPassed
		? palette.badge.worked("FORMAT CHECK PASSED")
		: palette.badge.failed("FORMAT CHECK FAILED")
	let [only] = files
	let parts: Array<string>

	if (files.length === 1 && only !== undefined) {
		let state = stateOf(only)
		let name = palette.path(shownPath(only.fileName))

		parts = [
			hasPassed
				? name
				: `${name} ${painterOf(state, style)(states[state].one)}`,
		]
	} else {
		parts = hasPassed
			? [countOf(files.length, "file")]
			: countedStates(files, style)
	}

	if (formatDuration !== undefined) {
		parts.push(palette.measure(formatDuration(duration)))
	}

	return `${INDENT}${badge}  ${parts.join(
		` ${palette.chrome(symbols.bullet)} `,
	)}`
}

// A check that failed is an error as a whole, so nothing of it goes to stdout.
function renderCheck(run: FormatRun, style: ReportStyle): Report {
	let { files } = run
	let refusals = files.flatMap(({ fileName, refusal }) =>
		refusal === null ? [] : refusalLines(fileName, refusal, style),
	)
	let lines = [
		...(files.length === 1 || style.quiet ? [] : checkRows(files, style)),
		...refusals,
		...(refusals.length > 0 ? [""] : []),
		checkClosing(run, style),
	]

	return files.every((file) => stateOf(file) === "formatted")
		? { out: lines, err: [] }
		: { out: [], err: lines }
}

export function renderReport(run: FormatRun, style: ReportStyle): Report {
	let { check, files } = run

	if (check) {
		return renderCheck(run, style)
	}

	let err = files.flatMap(({ fileName, refusal }) =>
		refusal === null ? [] : refusalLines(fileName, refusal, style),
	)
	let changed = files.filter((file) => file.changed)

	// Silent after a refusal, since a count of formatted files under it would read
	// as success.
	return {
		out:
			err.length > 0
				? []
				: [
						`Formatted ${changed.length} of ${countOf(files.length, "file")}.`,
					],
		err,
	}
}
