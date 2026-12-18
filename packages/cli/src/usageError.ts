import { actsOnTerminal, printableText } from "@essence-lang/compiler/helpers"

import type { UsageError } from "./args"
import {
	argumentsOf,
	type Piece,
	type Reading,
	readCommandLine,
	shellCommand,
	shellPiece,
} from "./commandLine"
import type { CLIContext } from "./context"
import { renderUsageLine, wrap } from "./help"
import { toJSONUsageError } from "./json"
import { drawnCharacters, visibleLength } from "./layout"
import type { Palette, Theme } from "./theme"

// How a usage error is printed. The typed command has a mark under its wrong word, in the
// shape of a Diagnostic's label. The command that was meant follows.

const INDENT = "    "

type Marks = {
	line: string
	// Where the label's line leaves the mark.
	elbow: string
	corner: string
	ellipsis: string
}

function marksOf({ unicode }: Theme): Marks {
	return unicode
		? { line: "─", elbow: "┬", corner: "╰── ", ellipsis: "…" }
		: { line: "^", elbow: "^", corner: "`-- ", ellipsis: "..." }
}

// #region The typed command

type Part = { text: string; isWrong: boolean; isHidden: boolean }
type Word = { parts: Array<Part>; width: number }

function widthOf(text: string): number {
	return drawnCharacters(text).reduce((sum, { cells }) => sum + cells, 0)
}

function shorten(text: string, width: number, ellipsis: string): string {
	if (widthOf(text) <= width) {
		return text
	}

	let room = width - ellipsis.length
	let kept = ""

	for (let { character, cells } of drawnCharacters(text)) {
		room -= cells

		if (room < 0) {
			break
		}

		kept += character
	}

	return kept + ellipsis
}

function wordsOf(
	programName: string,
	{ pieces, wrong }: Reading,
	ellipsis: string,
	// The most cells that one wrong part may take.
	most: number,
): Array<Word> {
	let marked = new Set(wrong)
	let words = argumentsOf(pieces).map((argument) =>
		argument.flatMap((piece: Piece): Array<Part> => {
			let isWrong = marked.has(piece)
			let text = piece.isPublic
				? shellPiece(piece, argument.length === 1)
				: ellipsis
			let part = {
				text: isWrong ? shorten(text, most, ellipsis) : text,
				isWrong,
				isHidden: !piece.isPublic,
			}

			return piece.glue === "="
				? [{ text: "=", isWrong: false, isHidden: false }, part]
				: [part]
		}),
	)

	return [
		[{ text: programName, isWrong: false, isHidden: false }],
		...words,
	].map((parts) => ({
		parts,
		width: parts.reduce((sum, { text }) => sum + widthOf(text), 0),
	}))
}

// The words that fit: the wrong ones, the program and its command, and then the words
// closest to a wrong one.
function chooseWords(
	words: Array<Word>,
	width: number,
	ellipsis: string,
): Set<number> {
	let wrong = words.flatMap(({ parts }, index) =>
		parts.some(({ isWrong }) => isWrong) ? [index] : [],
	)
	let distance = (index: number): number =>
		index < 2
			? index - 2
			: Math.min(...wrong.map((each) => Math.abs(each - index)))
	let chosen = new Set<number>()
	let used = 0
	// The gaps after the command, between the wrong words and at the end.
	let spare = Math.min(wrong.length + 1, 3) * (ellipsis.length + 1)

	// Every file after the first can be wrong, so not even these have to fit.
	for (let index of wrong) {
		used += words[index]!.width + 1

		if (chosen.size > 0 && used + spare > width) {
			return chosen
		}

		chosen.add(index)
	}

	for (let index of words
		.keys()
		.toArray()
		.sort((left, right) => distance(left) - distance(right))) {
		if (chosen.has(index)) {
			continue
		}

		used += words[index]!.width + 1

		if (used + spare > width) {
			break
		}

		chosen.add(index)
	}

	return chosen
}

// The command line with the wrong words marked. `label` is null where it has no room, and
// then stands on a line of its own.
export function renderTypedCommand(
	programName: string,
	reading: Reading,
	label: string | null,
	{
		palette,
		theme,
		width,
	}: { palette: Palette; theme: Theme; width: number },
): { lines: Array<string>; isLabelled: boolean } {
	let marks = marksOf(theme)
	let room = width - INDENT.length
	let words = wordsOf(
		programName,
		reading,
		marks.ellipsis,
		Math.max(8, Math.floor(room / (reading.wrong.length > 1 ? 3 : 1.5))),
	)
	let chosen = chooseWords(words, room, marks.ellipsis)
	let typed = ""
	let mark = ""
	let at = 0
	let elbows: Array<number> = []
	let inGap = false
	let put = (text: string, drawn: string, under: string): void => {
		typed += drawn
		mark += under
		at += widthOf(text)
	}

	for (let [index, { parts }] of words.entries()) {
		let isGap =
			!chosen.has(index) ||
			parts.every(({ isHidden, isWrong }) => isHidden && !isWrong)

		if (isGap && inGap) {
			continue
		}

		if (index > 0) {
			put(" ", " ", " ")
		}

		inGap = isGap

		if (isGap) {
			put(
				marks.ellipsis,
				palette.context(marks.ellipsis),
				" ".repeat(marks.ellipsis.length),
			)

			continue
		}

		for (let { text, isWrong } of parts) {
			let cells = widthOf(text)

			if (isWrong) {
				let half = Math.floor((cells - 1) / 2)

				elbows.push(at + half)
				put(
					text,
					palette.failed(palette.strong(text)),
					marks.line.repeat(half) +
						(label === null || reading.wrong.length > 1
							? marks.line
							: marks.elbow) +
						marks.line.repeat(cells - half - 1),
				)
			} else {
				put(text, text, " ".repeat(cells))
			}
		}
	}

	let [elbow] = elbows
	let isLabelled =
		label !== null &&
		elbows.length === 1 &&
		elbow! + marks.corner.length + visibleLength(label) <= room

	if (!isLabelled) {
		mark = mark.replaceAll(marks.elbow, marks.line)
	}

	let underline = mark.trimEnd()
	let start = underline.search(/\S/)

	return {
		lines: [
			`${INDENT}${typed}`,
			`${INDENT}${underline.slice(0, start)}${palette.failed(underline.slice(start))}`,
			...(isLabelled
				? [
						`${INDENT}${" ".repeat(elbow!)}${palette.failed(marks.corner.trimEnd())} ${label}`,
					]
				: []),
		],
		isLabelled,
	}
}

// #endregion

// The same document with every character that acts on a terminal written as an escape.
// `JSON.stringify` writes out some of them as they are.
function escapeJSON(text: string): string {
	return text.replaceAll(/[^\n -~]/gu, (character) =>
		actsOnTerminal(character.codePointAt(0)!)
			? `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
			: character,
	)
}

export function printUsageError(
	context: CLIContext,
	error: UsageError,
	argv: Array<string>,
): void {
	let { palette, programName, terminal, theme } = context
	let reading = readCommandLine(argv, error, programName)
	let corrected =
		reading.corrected === null
			? null
			: shellCommand(programName, reading.corrected)

	if (context.options.json) {
		let document = toJSONUsageError(error.message, {
			command: error.command?.name ?? programName,
			version: context.version,
			suggestion: error.suggestion,
			wrong: reading.wrong.map(({ index, isPublic, text }) => ({
				argument: index,
				text: isPublic ? text : null,
			})),
			corrected,
		})

		terminal.out(escapeJSON(JSON.stringify(document, null, 2)))

		return
	}

	let { width } = terminal
	// A pipe gets each sentence on one line, for `grep`.
	let sentence = (text: string): Array<string> => {
		let shown = printableText(text)

		return terminal.isInteractive && visibleLength(shown) + 4 > width
			? wrap(shown, width - 4)
			: [shown]
	}
	let suggestion =
		error.suggestion === null ? null : printableText(error.suggestion)
	let typed =
		reading.wrong.length === 0
			? null
			: renderTypedCommand(programName, reading, suggestion, {
					palette,
					theme,
					width,
				})
	let [first, ...rest] = sentence(error.message)

	terminal.err("")
	terminal.err(`  ${palette.failed(theme.symbols.error)} ${first}`)

	for (let line of rest) {
		terminal.err(`    ${line}`)
	}

	if (suggestion !== null && typed?.isLabelled !== true) {
		for (let line of sentence(suggestion)) {
			terminal.err(`  ${palette.context(line)}`)
		}
	}

	if (typed !== null) {
		terminal.err("")

		for (let line of typed.lines) {
			terminal.err(line)
		}
	}

	terminal.err("")

	if (corrected !== null) {
		terminal.err(
			`  ${palette.context("Run:")}   ${palette.typeable(corrected)}`,
		)
	} else if (error.command !== null) {
		terminal.err(renderUsageLine(error.command, context.help))
	}

	terminal.err(
		`  ${palette.context("Help:")}  ${palette.typeable(
			error.command === null
				? `${programName} help`
				: `${programName} ${error.command.name} -h`,
		)}`,
	)
	terminal.err("")
}
