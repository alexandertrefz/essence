import { parseDocument } from "@essence-lang/compiler/documents"
import type { common } from "@essence-lang/interfaces"

// Which line of the source became which line of the result. Formatting moves
// whitespace and commas and sorts the Module sections, and changes nothing else. So
// the two texts are walked side by side, and no general comparison is needed.

// Counted from 0, in the order of both texts. A line that only one side has is null
// on the other.
export type LinePair = { before: number | null; after: number | null }

export type Section = "imports" | "exports"

export type Alignment = {
	pairs: Array<LinePair>
	// The sections whose entries were put into order.
	sorted: Array<Section>
}

// Lines `from` up to `to`, of either text.
type Range = { from: number; to: number }

// Comparing every line with every other is quadratic, so two long sections that were
// sorted are told apart from their ends alone.
const MOST_COMPARISONS = 250_000

export function isBlank(line: string): boolean {
	return line.trim() === ""
}

// What is left of a text without all that formatting may move.
export function bare(text: string): string {
	return text.replace(/[\s,]+/g, "")
}

export function alignLines(
	before: Array<string>,
	after: Array<string>,
	filePath?: string,
): Alignment {
	let whole = {
		before: { from: 0, to: before.length },
		after: { from: 0, to: after.length },
	}

	if (holdsTheSame(before, whole.before, after, whole.after)) {
		return {
			pairs: walk(before, whole.before, after, whole.after),
			sorted: [],
		}
	}

	let pairs: Array<LinePair> = []
	let sorted: Array<Section> = []
	let last = { before: 0, after: 0 }
	let add = (own: Range, other: Range, section?: Section): void => {
		if (holdsTheSame(before, own, after, other)) {
			pairs.push(...walk(before, own, after, other))
		} else {
			pairs.push(...compare(before, own, after, other))

			if (section !== undefined) {
				sorted.push(section)
			}
		}

		last = { before: own.to, after: other.to }
	}

	for (let { section, own, other } of sectionsOf(before, after, filePath)) {
		add(
			{ from: last.before, to: own.from },
			{ from: last.after, to: other.from },
		)
		add(own, other, section)
	}

	add(
		{ from: last.before, to: before.length },
		{ from: last.after, to: after.length },
	)

	return { pairs, sorted }
}

function holdsTheSame(
	before: Array<string>,
	own: Range,
	after: Array<string>,
	other: Range,
): boolean {
	return (
		bare(before.slice(own.from, own.to).join("\n")) ===
		bare(after.slice(other.from, other.to).join("\n"))
	)
}

// The lines of each Module section on both sides. None are named where the sides
// do not have the same sections apart from each other.
function sectionsOf(
	before: Array<string>,
	after: Array<string>,
	filePath?: string,
): Array<{ section: Section; own: Range; other: Range }> {
	let own = sectionRanges(before, filePath)
	let other = sectionRanges(after, filePath)
	let sections = (["imports", "exports"] as const)
		.flatMap((section) => {
			let left = own[section]
			let right = other[section]

			return left === undefined || right === undefined
				? []
				: [{ section, own: left, other: right }]
		})
		.sort((left, right) => left.own.from - right.own.from)
	let standApart = sections.every(
		(each, index) =>
			index === 0 ||
			(sections[index - 1]!.own.to <= each.own.from &&
				sections[index - 1]!.other.to <= each.other.from),
	)

	return standApart ? sections : []
}

function sectionRanges(
	lines: Array<string>,
	filePath?: string,
): Partial<Record<Section, Range>> {
	let { program } = parseDocument(lines.join("\n"), filePath)
	let rangeOf = (section: { position: common.Position } | null) =>
		section === null
			? undefined
			: {
					from: section.position.start.line - 1,
					to: section.position.end.line,
				}

	return {
		imports: rangeOf(program.imports),
		exports: rangeOf(program.exports),
	}
}

// Two ranges that hold the same but for whitespace and commas. A line that starts
// and ends where a line of the other side does is that line.
function walk(
	before: Array<string>,
	own: Range,
	after: Array<string>,
	other: Range,
): Array<LinePair> {
	let pairs: Array<LinePair> = []
	let left = own.from
	let right = other.from

	while (left < own.to || right < other.to) {
		let gap = {
			left: blanksFrom(before, left, own.to),
			right: blanksFrom(after, right, other.to),
		}

		for (let index = 0; index < Math.max(gap.left, gap.right); index += 1) {
			pairs.push({
				before: index < gap.left ? left + index : null,
				after: index < gap.right ? right + index : null,
			})
		}

		left += gap.left
		right += gap.right

		let start = { left, right }
		// How much more the left side has read than the right.
		let lead = 0
		let readLeft = (): void => {
			lead += bare(before[left]!).length
			left += 1
		}
		let readRight = (): void => {
			lead -= bare(after[right]!).length
			right += 1
		}

		if (left < own.to) {
			readLeft()
		}

		if (right < other.to) {
			readRight()
		}

		// Both sides hold the same, so the one behind always has more to read.
		while (lead !== 0) {
			if (lead < 0) {
				readLeft()
			} else {
				readRight()
			}
		}

		pairs.push(
			...(left - start.left === 1 && right - start.right === 1
				? [{ before: start.left, after: start.right }]
				: apart(
						{ from: start.left, to: left },
						{ from: start.right, to: right },
					)),
		)
	}

	return pairs
}

function blanksFrom(lines: Array<string>, from: number, to: number): number {
	let end = from

	while (end < to && isBlank(lines[end]!)) {
		end += 1
	}

	return end - from
}

// What went, and then what came.
function apart(own: Range, other: Range): Array<LinePair> {
	return [
		...Array.from({ length: own.to - own.from }, (_, index) => ({
			before: own.from + index,
			after: null,
		})),
		...Array.from({ length: other.to - other.from }, (_, index) => ({
			before: null,
			after: other.from + index,
		})),
	]
}

// Two ranges whose lines changed places: the longest run of lines that both have in
// one order, and the rest on its own.
function compare(
	before: Array<string>,
	own: Range,
	after: Array<string>,
	other: Range,
): Array<LinePair> {
	let left = before.slice(own.from, own.to).map(bare)
	let right = after.slice(other.from, other.to).map(bare)
	let head: Array<LinePair> = []
	let tail: Array<LinePair> = []
	let start = 0

	while (
		start < left.length &&
		start < right.length &&
		left[start] === right[start]
	) {
		head.push({ before: own.from + start, after: other.from + start })
		start += 1
	}

	let leftEnd = left.length
	let rightEnd = right.length

	while (
		leftEnd > start &&
		rightEnd > start &&
		left[leftEnd - 1] === right[rightEnd - 1]
	) {
		leftEnd -= 1
		rightEnd -= 1
		tail.unshift({
			before: own.from + leftEnd,
			after: other.from + rightEnd,
		})
	}

	let rows = leftEnd - start
	let columns = rightEnd - start
	let middle: Array<LinePair> = []
	let from = { left: start, right: start }
	let until = (leftTo: number, rightTo: number): void => {
		middle.push(
			...apart(
				{ from: own.from + from.left, to: own.from + leftTo },
				{ from: other.from + from.right, to: other.from + rightTo },
			),
		)
		from = { left: leftTo, right: rightTo }
	}

	for (let [row, column] of rows * columns > MOST_COMPARISONS
		? []
		: commonLines(
				left.slice(start, leftEnd),
				right.slice(start, rightEnd),
			)) {
		until(start + row, start + column)
		middle.push({
			before: own.from + start + row,
			after: other.from + start + column,
		})
		from = { left: start + row + 1, right: start + column + 1 }
	}

	until(leftEnd, rightEnd)

	return [...head, ...middle, ...tail]
}

// The longest common subsequence, as the places of its lines on both sides.
function commonLines(
	left: Array<string>,
	right: Array<string>,
): Array<[number, number]> {
	// How many lines two ends still share, from each pair of places on.
	let shared = Array.from({ length: left.length + 1 }, () =>
		Array.from({ length: right.length + 1 }, () => 0),
	)

	for (let row = left.length - 1; row >= 0; row -= 1) {
		for (let column = right.length - 1; column >= 0; column -= 1) {
			shared[row]![column] =
				left[row] === right[column]
					? shared[row + 1]![column + 1]! + 1
					: Math.max(
							shared[row + 1]![column]!,
							shared[row]![column + 1]!,
						)
		}
	}

	let found: Array<[number, number]> = []
	let row = 0
	let column = 0

	while (row < left.length && column < right.length) {
		if (left[row] === right[column]) {
			found.push([row, column])
			row += 1
			column += 1
		} else if (shared[row + 1]![column]! >= shared[row]![column + 1]!) {
			row += 1
		} else {
			column += 1
		}
	}

	return found
}
