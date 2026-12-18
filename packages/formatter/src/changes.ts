import { countOf } from "@essence-lang/compiler/helpers"

import { alignLines, bare, isBlank, type LineBlock } from "./alignment"

// What formatting did to a source, in words. The result means the same and keeps
// every comment, which `format` checks. So what is left to say is which lines moved,
// and that is all these words claim.

type Counts = {
	reindented: number
	brokenUp: number
	joined: number
	rewrapped: number
	respaced: number
	commasAdded: number
	commasRemoved: number
	blanksAdded: number
	blanksRemoved: number
	trimmed: number
}

const BYTE_ORDER_MARK = "\uFEFF"

export function describeChanges(
	source: string,
	result: string,
	filePath?: string,
): Array<string> {
	// It counts as whitespace, so it would read as an indentation.
	let hasMark = source.startsWith(BYTE_ORDER_MARK)
	let before = linesOf(source.slice(hasMark ? 1 : 0).replace(/\r\n?/g, "\n"))
	let after = linesOf(result)
	let blocks = alignLines(before, after, filePath)
	let counts = countChanges(before, after, blocks)
	let sorted = new Set(blocks.flatMap((block) => block.sorted ?? []))
	let lines = (count: number, what: string): Array<string> =>
		count === 0 ? [] : [`${countOf(count, "line")} ${what}`]
	let some = (count: number, noun: string, what: string): Array<string> =>
		count === 0 ? [] : [`${countOf(count, noun)} ${what}`]

	return [
		...lines(counts.reindented, "re-indented"),
		...lines(counts.brokenUp, "broken up"),
		...lines(counts.joined, "joined"),
		...lines(counts.rewrapped, "re-wrapped"),
		...lines(counts.respaced, "re-spaced"),
		...[...sorted].map((section) => `${section} sorted`),
		...some(counts.commasAdded, "comma", "added"),
		...some(counts.commasRemoved, "comma", "removed"),
		...some(counts.blanksAdded, "blank line", "added"),
		...some(counts.blanksRemoved, "blank line", "removed"),
		...(counts.trimmed === 0
			? []
			: [`spaces removed from ${countOf(counts.trimmed, "line end")}`]),
		...(hasMark ? ["byte order mark removed"] : []),
		...(source.includes("\r") ? ["line endings changed to LF"] : []),
		...(source.endsWith("\n") || source.endsWith("\r")
			? []
			: ["final line break added"]),
	]
}

// Without the empty line that a final line break would leave.
function linesOf(text: string): Array<string> {
	return text.replace(/\n$/, "").split("\n")
}

function countChanges(
	before: Array<string>,
	after: Array<string>,
	blocks: Array<LineBlock>,
): Counts {
	let counts: Counts = {
		reindented: 0,
		brokenUp: 0,
		joined: 0,
		rewrapped: 0,
		respaced: 0,
		commasAdded: 0,
		commasRemoved: 0,
		blanksAdded: 0,
		blanksRemoved: 0,
		trimmed: 0,
	}
	let moved = { before: [] as Array<string>, after: [] as Array<string> }

	for (let block of blocks) {
		let was = before.slice(block.before.from, block.before.to)
		let is = after.slice(block.after.from, block.after.to)

		if (was.length === 1 && is.length === 1 && block.sorted === undefined) {
			countLine(was[0]!, is[0]!, counts)
		} else if (block.sorted !== undefined) {
			moved.before.push(...was)
			moved.after.push(...is)
		} else {
			countBlock(was, is, counts)
		}
	}

	countBlock(...withoutMoved(moved.before, moved.after, counts), counts)

	return counts
}

// What is left of sorted sections once each line that only moved is found again on
// the other side.
function withoutMoved(
	before: Array<string>,
	after: Array<string>,
	counts: Counts,
): [Array<string>, Array<string>] {
	let left = [...after]
	let rest = before.filter((line) => {
		let place = isBlank(line)
			? -1
			: left.findIndex((other) => bare(other) === bare(line))

		if (place !== -1) {
			countLine(line, left.splice(place, 1)[0]!, counts)
		}

		return place === -1
	})

	return [rest, left]
}

// Lines that became another number of lines, with the blank ones among them.
function countBlock(
	was: Array<string>,
	is: Array<string>,
	counts: Counts,
): void {
	let own = was.filter((line) => !isBlank(line)).length
	let other = is.filter((line) => !isBlank(line)).length
	let blanks = is.length - other - (was.length - own)

	counts.blanksAdded += Math.max(0, blanks)
	counts.blanksRemoved += Math.max(0, -blanks)

	if (own < other) {
		counts.brokenUp += own
	} else if (own > other) {
		counts.joined += own
	} else {
		counts.rewrapped += own
	}
}

// One line that stayed one. Each thing that changed in it is counted on its own.
function countLine(was: string, is: string, counts: Counts): void {
	if (was.trimEnd() !== was && is.trimEnd() === is) {
		counts.trimmed += 1
	}

	if (isBlank(was)) {
		return
	}

	if (indentationOf(was) !== indentationOf(is)) {
		counts.reindented += 1
	}

	let own = was.trim()
	let other = is.trim()
	let commas = commasIn(other) - commasIn(own)

	counts.commasAdded += Math.max(0, commas)
	counts.commasRemoved += Math.max(0, -commas)

	// A comma that moved past a space changed the spacing.
	if (
		own !== other &&
		(commas === 0 || own.replaceAll(",", "") !== other.replaceAll(",", ""))
	) {
		counts.respaced += 1
	}
}

function indentationOf(line: string): string {
	return line.slice(0, line.length - line.trimStart().length)
}

function commasIn(text: string): number {
	return text.split(",").length - 1
}
