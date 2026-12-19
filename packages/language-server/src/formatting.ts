import { format } from "@essence-lang/formatter"
import {
	alignLines,
	bare,
	type LineBlock,
} from "@essence-lang/formatter/alignment"

// The shape LSP wants, kept structural so this module needs nothing from
// `vscode-languageserver`.
type FormattingEdit = {
	range: {
		start: { line: number; character: number }
		end: { line: number; character: number }
	}
	newText: string
}

// The message of an `unsafe` refusal, a formatter bug worth reporting. A
// syntax refusal stays silent: the Diagnostics already say what is wrong.
type FormattingResult = {
	edits: Array<FormattingEdit> | null
	warning: string | null
}

// In the protocol's 0-based line and character.
function positionAt(
	source: string,
	offset: number,
): { line: number; character: number } {
	let line = 0
	let lineStart = 0

	for (let index = 0; index < offset; index++) {
		if (source[index] === "\n") {
			line++
			lineStart = index + 1
		}
	}

	return { line, character: offset - lineStart }
}

// One edit over the changed middle of the document, trimming the common
// prefix and suffix, so a one-line fix does not replace the whole buffer.
function narrowedEdit(source: string, formatted: string): FormattingEdit {
	let limit = Math.min(source.length, formatted.length)
	let prefix = 0

	while (prefix < limit && source[prefix] === formatted[prefix]) {
		prefix++
	}

	// The suffix must not overlap the prefix when one text contains the other.
	let suffix = 0

	while (
		suffix < limit - prefix &&
		source[source.length - 1 - suffix] ===
			formatted[formatted.length - 1 - suffix]
	) {
		suffix++
	}

	return {
		range: {
			start: positionAt(source, prefix),
			end: positionAt(source, source.length - suffix),
		},
		newText: formatted.slice(prefix, formatted.length - suffix),
	}
}

// `edits` is null while the document does not parse and when it is formatted
// already, so format-on-save neither fails nor dirties a clean buffer.
// `formatter` lets a spec produce an `unsafe` refusal.
export function findFormattingEdits(
	source: string,
	filePath?: string,
	formatter: typeof format = format,
): FormattingResult {
	return formattingOf(source, filePath, formatter, (formatted) => [
		narrowedEdit(source, formatted),
	])
}

// The same for the lines of a selection, counted from 0 with the last one
// included. See "Format Selection" in DEVELOPMENT.md.
export function findRangeFormattingEdits(
	source: string,
	lines: { from: number; to: number },
	filePath?: string,
	formatter: typeof format = format,
): FormattingResult {
	return formattingOf(source, filePath, formatter, (formatted) => {
		let before = source.split(/\r\n|\r|\n/)
		let after = formatted.split("\n")
		let blocks = alignLines(before, after, filePath)
		let chosen = selectedBlocks(before, after, blocks, lines)

		if (chosen.size === 0) {
			return null
		}

		// Each line changed on its own leaves the rest as it was, unless a comma
		// crossed the edge of the selection. Then the text has another result.
		let partly = blocks.flatMap((block) =>
			chosen.has(block)
				? after.slice(block.after.from, block.after.to)
				: before.slice(block.before.from, block.before.to),
		)

		return formatter(partly.join("\n"), { filePath, verify: false })
			.text === formatted
			? joined(chosen).map((block) => blockEdit(before, after, block))
			: null
	})
}

function formattingOf(
	source: string,
	filePath: string | undefined,
	formatter: typeof format,
	editsTo: (formatted: string) => Array<FormattingEdit> | null,
): FormattingResult {
	let result = formatter(source, { filePath })

	if (result.refusal !== null) {
		return {
			edits: null,
			warning:
				result.refusal.kind === "unsafe"
					? result.refusal.message
					: null,
		}
	}

	return {
		edits: result.changed ? editsTo(result.text) : null,
		warning: null,
	}
}

// The changed blocks that stand whole inside the selection. Lines that change
// places in a sorted section are one change, since half of it would lose some.
function selectedBlocks(
	before: Array<string>,
	after: Array<string>,
	blocks: Array<LineBlock>,
	lines: { from: number; to: number },
): Set<LineBlock> {
	let textsOf = (block: LineBlock) => [
		before.slice(block.before.from, block.before.to).join("\n"),
		after.slice(block.after.from, block.after.to).join("\n"),
	]
	let isSelected = ({ before: { from, to } }: LineBlock): boolean =>
		from === to
			? (from === 0 || from - 1 >= lines.from) &&
				(from === before.length || from <= lines.to) &&
				from - 1 <= lines.to
			: from >= lines.from && to - 1 <= lines.to
	let isMoved = (block: LineBlock): boolean => {
		let [was, is] = textsOf(block)

		return block.sorted !== undefined && bare(was!) !== bare(is!)
	}
	let split = new Set(
		blocks
			.filter((block) => isMoved(block) && !isSelected(block))
			.map((block) => block.sorted),
	)

	return new Set(
		blocks.filter((block) => {
			let [was, is] = textsOf(block)
			let hasSameLines =
				block.before.to - block.before.from ===
				block.after.to - block.after.from

			return (
				!(hasSameLines && was === is) &&
				isSelected(block) &&
				!(isMoved(block) && split.has(block.sorted))
			)
		}),
	)
}

// Lines that only come or go are written with the block beside them, so that no
// two edits meet in one line break.
function joined(blocks: Iterable<LineBlock>): Array<LineBlock> {
	let result: Array<LineBlock> = []
	let isOneSided = ({ before, after }: LineBlock): boolean =>
		before.from === before.to || after.from === after.to

	for (let block of blocks) {
		let last = result.at(-1)

		if (
			last !== undefined &&
			last.before.to === block.before.from &&
			last.after.to === block.after.from &&
			(isOneSided(last) || isOneSided(block))
		) {
			result[result.length - 1] = {
				before: { from: last.before.from, to: block.before.to },
				after: { from: last.after.from, to: block.after.to },
			}
		} else {
			result.push(block)
		}
	}

	return result
}

function blockEdit(
	before: Array<string>,
	after: Array<string>,
	block: LineBlock,
): FormattingEdit {
	let { from, to } = block.before
	let is = after.slice(block.after.from, block.after.to)

	if (from < to && is.length > 0) {
		let edit = narrowedEdit(
			before.slice(from, to).join("\n"),
			is.join("\n"),
		)

		return {
			range: {
				start: {
					...edit.range.start,
					line: edit.range.start.line + from,
				},
				end: { ...edit.range.end, line: edit.range.end.line + from },
			},
			newText: edit.newText,
		}
	}

	// Lines that come or go take the line break behind them along, or the one
	// before them at the end of the text.
	if (to < before.length) {
		return {
			range: {
				start: { line: from, character: 0 },
				end: { line: to, character: 0 },
			},
			newText: is.map((line) => `${line}\n`).join(""),
		}
	}

	let endOf = (line: number) => ({ line, character: before[line]!.length })

	return {
		range: { start: endOf(from - 1), end: endOf(to - 1) },
		newText: is.map((line) => `\n${line}`).join(""),
	}
}
