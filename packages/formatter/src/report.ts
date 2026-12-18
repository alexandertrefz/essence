import { displayPath } from "@essence-lang/compiler/diagnostics/render"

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
		failed: Paint
		context: Paint
		path: Paint
	}
	shownPath: (fileName: string) => string
	// Whether only what went wrong and the closing line are printed.
	quiet: boolean
}

// The words alone, as `esfmt` prints them everywhere and the CLI in a pipe.
export function plainStyle(programName: string): ReportStyle {
	let asWritten: Paint = (text) => text

	return {
		programName,
		palette: {
			failed: asWritten,
			context: asWritten,
			path: asWritten,
		},
		shownPath: displayPath,
		quiet: false,
	}
}

// The lines of a report, by the stream they belong to.
export type Report = { out: Array<string>; err: Array<string> }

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

export function renderReport(
	{ check, files }: FormatRun,
	style: ReportStyle,
): Report {
	let { palette, quiet, shownPath } = style
	let err = files.flatMap(({ fileName, refusal }) =>
		refusal === null ? [] : refusalLines(fileName, refusal, style),
	)
	let changed = files.filter((file) => file.changed)

	if (check) {
		return {
			out: quiet
				? []
				: changed.map(({ fileName }) =>
						palette.path(shownPath(fileName)),
					),
			err:
				changed.length === 0
					? err
					: [
							...err,
							"",
							`${changed.length} of ${files.length} files are not formatted.`,
						],
		}
	}

	// Silent after a refusal, since a count of formatted files under it would read
	// as success.
	return {
		out:
			err.length > 0
				? []
				: [
						`Formatted ${changed.length} of ${files.length} ${
							files.length === 1 ? "file" : "files"
						}.`,
					],
		err,
	}
}
