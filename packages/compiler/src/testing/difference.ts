import type { common } from "@essence-lang/interfaces"
import type { ComparisonEvent, DiffLine } from "@essence-lang/runtime/Testing"

// What an assertion compared, as a Note that knows which of its words are values and
// which parts of them changed. The runtime says which lines differ. Which tokens do
// is worked out here, since only a report that draws them asks.

export type MarkedNote = {
	text: string
	marks: Array<Omit<common.NoteMark, "note">>
}

export function plainNote(text: string): MarkedNote {
	return { text, marks: [] }
}

type Range = { start: number; end: number }

// Whole words and numbers, runs of space, and anything else by the character.
const TOKENS = /[\p{L}\p{N}\p{M}_]+|\s+|./gsu

const IS_WORD = /^[\p{L}\p{N}]/u

// Comparing every token with every other is quadratic, so two long texts are
// compared from their ends alone.
const MOST_COMPARISONS = 250_000

const SIGNS: Record<DiffLine["kind"], string> = {
	same: "  ",
	left: "- ",
	right: "+ ",
}

// Both sides in one sentence.
export function comparedNote(
	kind: string,
	left: string,
	right: string,
): MarkedNote {
	let opening = `\`${kind}\` compared `
	let middle = `${opening}${left} with `
	let changed = changedRanges(left, right)

	return {
		text: `${middle}${right}`,
		marks: [
			...valueMarks(opening.length, left, changed.left),
			...valueMarks(middle.length, right, changed.right),
		],
	}
}

// The line over a difference: which comparison found it, and which side is which.
export function differenceHeading(kind: ComparisonEvent["kind"]): string {
	return kind === "snapshot"
		? "the difference from the snapshot, - what was recorded, + what this run held:"
		: `the difference \`${kind}\` found, - what it held, + what it was compared with:`
}

// One line each, under a heading. The signs tell the sides apart without colour.
export function differenceNote(
	heading: string,
	diff: Array<DiffLine>,
): MarkedNote {
	let changed = changedParts(diff)
	let note: MarkedNote = { text: heading, marks: [] }

	for (let [index, { kind, text }] of diff.entries()) {
		note.text += "\n"

		let start = note.text.length

		note.text += `${SIGNS[kind]}${text}`

		if (kind !== "same") {
			note.marks.push(
				{ start, end: note.text.length, kind },
				...changedMarks(
					start + SIGNS[kind].length,
					changed.get(index) ?? [],
				),
			)
		}
	}

	return note
}

function valueMarks(
	start: number,
	value: string,
	changed: Array<Range>,
): MarkedNote["marks"] {
	return [
		{ start, end: start + value.length, kind: "value" },
		...changedMarks(start, changed),
	]
}

function changedMarks(
	start: number,
	changed: Array<Range>,
): MarkedNote["marks"] {
	return changed.map((range) => ({
		start: start + range.start,
		end: start + range.end,
		kind: "changed",
	}))
}

// The changed parts of each line, by its index. Lines are compared in the order they
// stand, and only where each side has as many: otherwise no line says which other
// it became.
function changedParts(diff: Array<DiffLine>): Map<number, Array<Range>> {
	let parts = new Map<number, Array<Range>>()
	let index = 0

	while (index < diff.length) {
		let lefts = runOf("left", diff, index)
		let rights = runOf("right", diff, index + lefts.length)

		if (lefts.length === rights.length) {
			for (let [position, left] of lefts.entries()) {
				let right = rights[position]!
				let changed = changedRanges(diff[left]!.text, diff[right]!.text)

				parts.set(left, changed.left)
				parts.set(right, changed.right)
			}
		}

		index += Math.max(1, lefts.length + rights.length)
	}

	return parts
}

// The indices of the lines of one kind that stand together from `start` on.
function runOf(
	kind: DiffLine["kind"],
	diff: Array<DiffLine>,
	start: number,
): Array<number> {
	let end = start

	while (diff[end]?.kind === kind) {
		end += 1
	}

	return Array.from({ length: end - start }, (_, offset) => start + offset)
}

// The parts of two texts that the other does not have. Two texts without a word in
// common have none: there the whole is what changed, and marking it says nothing.
export function changedRanges(
	left: string,
	right: string,
): { left: Array<Range>; right: Array<Range> } {
	let leftTokens = left.match(TOKENS) ?? []
	let rightTokens = right.match(TOKENS) ?? []
	let kept = keptTokens(leftTokens, rightTokens)

	if (![...kept.left].some((index) => IS_WORD.test(leftTokens[index]!))) {
		return { left: [], right: [] }
	}

	return {
		left: rangesWithout(kept.left, leftTokens),
		right: rangesWithout(kept.right, rightTokens),
	}
}

// Which tokens of each side stand in the other too, in one order: those at both
// ends, and the longest common subsequence between them.
function keptTokens(
	left: Array<string>,
	right: Array<string>,
): { left: Set<number>; right: Set<number> } {
	let kept = { left: new Set<number>(), right: new Set<number>() }
	let keep = (leftIndex: number, rightIndex: number): void => {
		kept.left.add(leftIndex)
		kept.right.add(rightIndex)
	}
	let head = 0

	while (head < left.length && left[head] === right[head]) {
		keep(head, head)
		head += 1
	}

	let leftEnd = left.length
	let rightEnd = right.length

	while (
		leftEnd > head &&
		rightEnd > head &&
		left[leftEnd - 1] === right[rightEnd - 1]
	) {
		leftEnd -= 1
		rightEnd -= 1
		keep(leftEnd, rightEnd)
	}

	let rows = leftEnd - head
	let columns = rightEnd - head

	if (rows * columns > MOST_COMPARISONS) {
		return kept
	}

	// How many tokens two ends still share, from each pair of places on.
	let shared = Array.from({ length: rows + 1 }, () =>
		Array.from({ length: columns + 1 }, () => 0),
	)

	for (let row = rows - 1; row >= 0; row -= 1) {
		for (let column = columns - 1; column >= 0; column -= 1) {
			shared[row]![column] =
				left[head + row] === right[head + column]
					? shared[row + 1]![column + 1]! + 1
					: Math.max(
							shared[row + 1]![column]!,
							shared[row]![column + 1]!,
						)
		}
	}

	let row = 0
	let column = 0

	while (row < rows && column < columns) {
		if (left[head + row] === right[head + column]) {
			keep(head + row, head + column)
			row += 1
			column += 1
		} else if (shared[row + 1]![column]! >= shared[row]![column + 1]!) {
			row += 1
		} else {
			column += 1
		}
	}

	return kept
}

// The tokens that are not kept, joined where only a space lies between them.
function rangesWithout(kept: Set<number>, tokens: Array<string>): Array<Range> {
	let ranges: Array<Range> = []
	let offset = 0
	let gap = ""

	for (let [index, token] of tokens.entries()) {
		let last = ranges.at(-1)

		if (kept.has(index)) {
			gap += token
		} else if (last !== undefined && gap.trim() === "") {
			last.end = offset + token.length
			gap = ""
		} else {
			ranges.push({ start: offset, end: offset + token.length })
			gap = ""
		}

		offset += token.length
	}

	return ranges
}
