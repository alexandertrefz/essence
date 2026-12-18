import { ANSI_PATTERN, stripAnsi } from "@essence-lang/ariadne"

import type { Capabilities } from "./capabilities"
import type { Theme } from "./theme"

// Where text sits on a line, shared by every report. Widths count what the
// reader sees, so a style or a link never moves a column.

// The space between two columns, unless a report asks for another.
const GAP = 2

// The string terminator that ends an OSC sequence, and the OSC 8 that opens a
// link. Opening a link to nowhere closes the one before it.
export const ST = "\x1b\\"
const LINK = "\x1b]8;;"

export function visibleLength(text: string): number {
	return stripAnsi(text).length
}

// The characters that take two cells: those of East Asian scripts, and emoji.
const WIDE =
	/[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303e\uff01-\uff60\uffe0-\uffe6]/gu

// The most cells a text can take on the screen, for text that a person typed and for the
// names of files. A line that wraps where it was not expected to can not be erased.
export function cellsOf(text: string): number {
	let plain = stripAnsi(text)

	return (
		plain.length +
		(plain.match(WIDE) ?? []).filter((each) => each.length === 1).length
	)
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" })
// Emoji that a terminal draws as a picture, and the scripts of East Asia.
const TWO_CELLS =
	/^(?:\p{Emoji_Presentation}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303e\uff01-\uff60\uffe0-\uffe6])|\ufe0f/u
const NO_CELLS = /^[\p{Mark}\p{Cf}]+$/u

// The characters as a reader counts them, each with the cells it takes. For a mark that
// has to stand under a word, where `cellsOf` may count too many.
export function drawnCharacters(
	text: string,
): Array<{ character: string; cells: number }> {
	return [...GRAPHEMES.segment(text)].map(({ segment: character }) => ({
		character,
		cells: TWO_CELLS.test(character) ? 2 : NO_CELLS.test(character) ? 0 : 1,
	}))
}

export function widest(texts: Array<string>): number {
	return texts.reduce(
		(width, text) => Math.max(width, visibleLength(text)),
		0,
	)
}

// Styles a text a word at a time, so that it can be wrapped afterwards. `less` ends
// every style with its line.
export function eachWord(text: string, draw: (word: string) => string): string {
	return text.replace(/\S+/g, draw)
}

export function padEnd(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleLength(text)))
}

export function padStart(text: string, width: number): string {
	return " ".repeat(Math.max(0, width - visibleLength(text))) + text
}

// Cuts a text to a width and ends it in an ellipsis. Every escape past the cut is
// kept, so a style or a link that is open there is still closed.
export function truncate(text: string, width: number): string {
	if (width <= 1 || visibleLength(text) <= width) {
		return text
	}

	let result = ""
	let room = width - 1
	let position = 0
	let end = { index: text.length, 0: "" }

	for (let { index, 0: escape } of [...text.matchAll(ANSI_PATTERN), end]) {
		let words = text.slice(position, index)

		if (room >= 0) {
			result += words.slice(0, room)
			room -= words.length

			if (room < 0) {
				result += "…"
			}
		}

		result += escape
		position = index + escape.length
	}

	return result
}

// Rows of cells, each column as wide as its widest cell. No line ends in spaces,
// so a row may leave its last cells empty.
export function columns(
	rows: Array<Array<string>>,
	{
		gap = GAP,
		alignEnd = [],
		least = [],
	}: {
		gap?: number
		// The least width of each column, for rows that are drawn one at a time.
		least?: Array<number>
		// The columns set against their right edge, as numbers are.
		alignEnd?: Array<number>
	} = {},
): Array<string> {
	let count = rows.reduce((most, row) => Math.max(most, row.length), 0)
	let widths = Array.from({ length: count }, (_, column) =>
		Math.max(
			least[column] ?? 0,
			widest(rows.map((row) => row[column] ?? "")),
		),
	)

	return rows.map((row) =>
		row
			.map((cell, column) =>
				alignEnd.includes(column)
					? padStart(cell, widths[column])
					: padEnd(cell, widths[column]),
			)
			.join(" ".repeat(gap))
			.trimEnd(),
	)
}

// A line with `right` set against the right edge. Where both do not fit, `right`
// follows after a gap rather than being lost.
export function spread(left: string, right: string, width: number): string {
	if (right === "") {
		return left
	}

	let room = width - visibleLength(left) - visibleLength(right)

	return `${left}${" ".repeat(Math.max(GAP, room))}${right}`
}

// The filled part of a bar `width` cells long, unstyled. It is exact to an eighth
// of a cell where the theme has partial blocks, and to a cell in ASCII.
export function bar({ symbols }: Theme, share: number, width: number): string {
	let steps = symbols.barPartials.length + 1
	// `0 / 0` is no share at all.
	let within = share > 0 ? Math.min(1, share) : 0
	let filled = Math.round(within * width * steps)
	let partial = filled % steps

	return (
		symbols.bar.repeat(Math.floor(filled / steps)) +
		(partial === 0 ? "" : symbols.barPartials[partial - 1])
	)
}

// A text that opens `url` when clicked, or the text alone where the terminal does
// not draw links. A `URL` holds no character that could end the sequence early.
export function link(
	{ hyperlinks }: Pick<Capabilities, "hyperlinks">,
	url: URL,
	text: string,
): string {
	return hyperlinks && text !== ""
		? `${LINK}${url.href}${ST}${text}${LINK}${ST}`
		: text
}
