import type { HelpPreview } from "@essence-lang/compiler/diagnostics/render"
import type { ImportedNames } from "@essence-lang/compiler/modules"
import type { common, parser } from "@essence-lang/interfaces"

import type { CodeActionEdit } from "./index"
import { quickFixesFor } from "./index"

// The line a Help's Quick Fix would write, for a report in a terminal. See
// "Previews" in DEVELOPMENT.md.

type Range = { start: number; end: number }

// A line after the edits, and where in it their text stands.
type EditedLine = { line: number; text: string; added: Array<Range> }

// `{}` where a value or a body is still to be written. See "Holes" in
// DEVELOPMENT.md.
const hole = /\{\s*\}/

// The edits applied to the one line they all stand on, or `null` for a fix that
// takes more than that line to show.
function editedLine(
	edits: Array<CodeActionEdit>,
	lines: Array<string>,
): EditedLine | null {
	let line = edits[0]?.range.start.line

	if (
		line === undefined ||
		edits.some(
			({ range, newText, filePath, createFile }) =>
				range.start.line !== line ||
				range.end.line !== line ||
				newText.includes("\n") ||
				filePath !== undefined ||
				createFile === true,
		)
	) {
		return null
	}

	let written = (lines[line - 1] ?? "").replace(/\r$/, "")
	let text = ""
	let position = 0
	let added: Array<Range> = []

	for (let { range, newText } of [...edits].sort(
		(left, right) => left.range.start.column - right.range.start.column,
	)) {
		text += written.slice(position, range.start.column - 1)
		position = range.end.column - 1

		let start = text.length + newText.length - newText.trimStart().length

		text += newText

		if (newText.trim() !== "") {
			added.push({ start, end: start + newText.trim().length })
		}
	}

	return { line, text: text + written.slice(position), added }
}

// The code a Help quotes. A `…` in it stands for anything.
function quotedCode(help: string): Array<string> {
	return [...help.matchAll(/'([^']+)'/g)]
		.map((match) => match[1]!)
		.filter((code) => code !== "…")
}

function escaped(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
}

// Every place the quoted code stands in the line, as its literal pieces. A word
// counts only whole, so `nam` is not found in `name`.
function occurrences(code: string, text: string): Array<Array<Range>> {
	let pieces = code.split("…")
	let pattern = new RegExp(
		(/^\w/.test(code) ? "(?<!\\w)" : "") +
			pieces.map((piece) => `(${escaped(piece)})`).join(".*") +
			(/\w$/.test(code) ? "(?!\\w)" : ""),
		"dg",
	)

	return [...text.matchAll(pattern)].map((match) =>
		match
			.indices!.slice(1)
			.filter((range) => range !== undefined)
			.map(([start, end]) => ({ start, end }))
			.filter(({ start, end }) => start < end),
	)
}

function covers(outer: Range, inner: Range): boolean {
	return outer.start <= inner.start && outer.end >= inner.end
}

// Whether a quoted piece and the text a fix wrote are about the same thing. A
// lone sign such as `.` inside a longer text says nothing, and a hole has to be
// the Help's own.
function confirms(piece: Range, added: Range, text: string): boolean {
	return (
		covers(piece, added) ||
		(covers(added, piece) &&
			!hole.test(text.slice(added.start, added.end)) &&
			/\w|../.test(text.slice(piece.start, piece.end)))
	)
}

// Whether the line says the quoted code, and says it where the fix wrote.
function says(code: string, { text, added }: EditedLine): boolean {
	return occurrences(code, text).some((pieces) => {
		let whole = { start: pieces[0]!.start, end: pieces.at(-1)!.end }

		return (
			pieces.some((piece) =>
				added.some((range) => confirms(piece, range, text)),
			) &&
			added.every((range) => covers(whole, range) || covers(range, whole))
		)
	})
}

// Whether a fix does what the Help asks. Where the Help spells more than the fix
// wrote, as `Optional<…>#Value` does for a fix that writes `Optional`, it does not.
function answers(help: string, edited: EditedLine): boolean {
	let quoted = quotedCode(help)
	let spelled = quoted.filter((code) =>
		edited.added.some(({ start, end }) =>
			code.includes(edited.text.slice(start, end)),
		),
	)

	return (
		quoted.some((code) => says(code, edited)) &&
		spelled.every((code) => says(code, edited))
	)
}

// The previews of one Diagnostic. A fix that answers two Helps, or a Help two
// fixes answer, is left out, since either could be the wrong pair.
function previewsOf(
	helps: Array<string>,
	fixes: Array<Array<CodeActionEdit>>,
	lines: Array<string>,
): Array<HelpPreview> {
	let byHelp = new Map<number, Array<EditedLine>>()

	for (let edits of fixes) {
		let edited = editedLine(edits, lines)

		if (edited === null) {
			continue
		}

		let answered = helps.flatMap((help, index) =>
			answers(help, edited) ? [index] : [],
		)

		if (answered.length === 1) {
			let found = byHelp.get(answered[0]!) ?? []

			found.push(edited)
			byHelp.set(answered[0]!, found)
		}
	}

	return [...byHelp].flatMap(([help, found]) =>
		found.length === 1 ? [{ help, ...found[0]! }] : [],
	)
}

// What each Diagnostic's Helps would write, from the analysis the compile made.
// Diagnostics without a preview are absent. A fix that needs a Workspace, such as
// an import, is not asked for.
export function helpPreviews(
	documentText: string,
	analysis: {
		program: parser.Program
		enrichedProgram: common.typed.Program
		imported: ImportedNames | null
	},
	diagnostics: Array<common.Diagnostic>,
): Map<common.Diagnostic, Array<HelpPreview>> {
	let lines = documentText.split("\n")
	let previews = new Map<common.Diagnostic, Array<HelpPreview>>()

	for (let diagnostic of diagnostics) {
		if (diagnostic.position === null || diagnostic.helps.length === 0) {
			continue
		}

		let fixes = quickFixesFor({
			...analysis,
			diagnostic,
			lines,
			imports: null,
		})
		let found = previewsOf(
			diagnostic.helps,
			fixes.map((fix) => fix.edits),
			lines,
		)

		if (found.length > 0) {
			previews.set(diagnostic, found)
		}
	}

	return previews
}
