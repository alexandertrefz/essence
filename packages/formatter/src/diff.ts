import { alignLines, isBlank, type LineBlock } from "./alignment"
import type { ReportStyle } from "./report"

// What formatting changes in a source, as a diff. A program gets the plain form of
// `diff -u`, which `patch` and `git apply` read. A person gets the same lines with
// their whitespace drawn, since that is mostly what changed.

// How many unchanged lines stand around a change, as in `diff -u`.
const CONTEXT = 3

// Below this many lines, a fold would hide little and cost a line of its own.
const LEAST_FOLDED = 3

const TAB_WIDTH = 4

// A line with the line break that ends it. The last one may have none.
function linesOf(text: string): Array<string> {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

type Change = {
	// The lines this block holds on both sides, and where each side starts.
	before: Array<string>
	after: Array<string>
	beforeAt: number
	afterAt: number
	isSame: boolean
}

function changesOf(
	source: string,
	result: string,
	filePath?: string,
): Array<Change> {
	let before = linesOf(source)
	let after = linesOf(result)
	let plain = (lines: Array<string>) =>
		lines.map((line) => line.replace(/\n$/, ""))
	let blocks: Array<LineBlock> = alignLines(
		plain(before),
		plain(after),
		filePath,
	)

	return blocks.map(({ before: own, after: other }) => {
		let was = before.slice(own.from, own.to)
		let is = after.slice(other.from, other.to)

		return {
			before: was,
			after: is,
			beforeAt: own.from,
			afterAt: other.from,
			isSame: was.length === 1 && is.length === 1 && was[0] === is[0],
		}
	})
}

// The changes with the lines around them, apart from each other where more than
// that is unchanged.
function hunksOf(changes: Array<Change>): Array<Array<Change>> {
	let hunks: Array<Array<Change>> = []
	let end = 0

	for (let [index, change] of changes.entries()) {
		if (change.isSame) {
			continue
		}

		let start = Math.max(0, index - CONTEXT)
		let last = hunks.at(-1)

		if (last === undefined || start > end) {
			last = []
			hunks.push(last)
			end = start
		}

		let until = Math.min(changes.length, index + CONTEXT + 1)

		last.push(...changes.slice(end, until))
		end = Math.max(end, until)
	}

	return hunks
}

// A name as Git writes it. One with a character that would end it is quoted, and a
// tab ends one with a space in it.
function headerName(side: "a" | "b", fileName: string): string {
	let name = `${side}/${fileName.replaceAll("\\", "/").replace(/^\/+/, "")}`

	// oxlint-disable-next-line no-control-regex
	if (/["\x00-\x1f]/.test(name)) {
		return JSON.stringify(name)
	}

	return name.includes(" ") ? `${name}\t` : name
}

// `12,4`, or `12` alone for one line. A side without lines names the line before.
function headerRange(at: number, count: number): string {
	return count === 1 ? `${at + 1}` : `${count === 0 ? at : at + 1},${count}`
}

function marked(sign: string, lines: Array<string>): string {
	return lines
		.map((line) =>
			line.endsWith("\n")
				? `${sign}${line}`
				: `${sign}${line}\n\\ No newline at end of file\n`,
		)
		.join("")
}

// Ends in a line break, so that the diffs of several files make one patch. Empty
// where nothing changes.
export function unifiedDiff(
	fileName: string,
	source: string,
	result: string,
	filePath?: string,
): string {
	let hunks = hunksOf(changesOf(source, result, filePath))

	if (hunks.length === 0) {
		return ""
	}

	let text = `--- ${headerName("a", fileName)}\n+++ ${headerName("b", fileName)}\n`

	for (let hunk of hunks) {
		let [first] = hunk
		let before = hunk.flatMap((change) => change.before)
		let after = hunk.flatMap((change) => change.after)

		text += `@@ -${headerRange(first!.beforeAt, before.length)} +${headerRange(
			first!.afterAt,
			after.length,
		)} @@\n`

		let removed: Array<string> = []
		let added: Array<string> = []
		let flush = (): void => {
			text += marked("-", removed) + marked("+", added)
			removed = []
			added = []
		}

		for (let change of hunk) {
			if (change.isSame) {
				flush()
				text += marked(" ", change.before)
			} else {
				removed.push(...change.before)
				added.push(...change.after)
			}
		}

		flush()
	}

	return text
}

type DrawnLine = { number: number | null; sign: string; text: string }

// The diff of one file for a person, one text for each line of the screen. The
// numbers are those of the source, so a line that comes new has none.
export function drawnDiff(
	source: string,
	result: string,
	style: ReportStyle,
	filePath?: string,
): Array<string> {
	let { palette, symbols } = style
	let hunks = hunksOf(changesOf(source, result, filePath)).map((hunk) =>
		drawnHunk(hunk, style),
	)
	let width = Math.max(
		...hunks.flat().map(({ number }) => `${number ?? ""}`.length),
	)

	return hunks.flatMap((hunk, index) => [
		...(index === 0 ? [] : [""]),
		...hunk.map(({ number, sign, text }) => {
			let gutter = `    ${`${number ?? ""}`.padStart(width)} `

			return sign === ""
				? `${gutter}${palette.context(`${symbols.ellipsis} ${text}`)}`
				: `${palette.chrome(gutter)}${text}`
		}),
	])
}

function drawnHunk(hunk: Array<Change>, style: ReportStyle): Array<DrawnLine> {
	let { palette } = style
	let lines: Array<DrawnLine> = []
	let removed = (change: Change, drawsAll: boolean): Array<DrawnLine> =>
		change.before.map((line, index) => ({
			number: change.beforeAt + index + 1,
			sign: "-",
			text: palette.removed(
				`- ${drawn(line, drawsAll, style)}`.trimEnd(),
			),
		}))
	let added = (change: Change, drawsAll: boolean): Array<DrawnLine> =>
		change.after.map((line) => ({
			number: null,
			sign: "+",
			text: palette.added(`+ ${drawn(line, drawsAll, style)}`.trimEnd()),
		}))

	for (let index = 0; index < hunk.length; index += 1) {
		let change = hunk[index]!

		if (change.isSame) {
			lines.push({
				number: change.beforeAt + 1,
				sign: " ",
				text: `  ${withSpaces(withoutBreak(change.before[0]!))}`.trimEnd(),
			})

			continue
		}

		// The spaces inside a line are drawn only where they are what changed.
		let drawsAll =
			change.before.length === 1 &&
			change.after.length === 1 &&
			change.before[0]!.trim() !== change.after[0]!.trim()

		lines.push(...removed(change, drawsAll), ...added(change, drawsAll))

		let alike = alikeFrom(hunk, index)

		if (alike.lines >= LEAST_FOLDED) {
			lines.push({ number: null, sign: "", text: foldedWords(alike) })
			index += alike.blocks
		}
	}

	return lines
}

type Alike = {
	// How many of the blocks that follow are left out, and how many lines of them
	// changed. The others are blank, and stay as they are.
	blocks: number
	lines: number
	blanks: number
	isIndentation: boolean
}

// The lines after this one that change the same way, with the blank ones between
// them. Any other line ends the run.
function alikeFrom(hunk: Array<Change>, index: number): Alike {
	let way = wayOf(hunk[index]!)
	let alike: Alike = {
		blocks: 0,
		lines: 0,
		blanks: 0,
		isIndentation: way?.isIndentation === true,
	}

	if (way === null) {
		return alike
	}

	let blanks = 0

	for (let next = index + 1; next < hunk.length; next += 1) {
		let change = hunk[next]!

		if (change.isSame && isBlank(change.before[0]!)) {
			blanks += 1
		} else if (wayOf(change)?.name === way.name) {
			alike.lines += 1
			alike.blanks += blanks
			alike.blocks = next - index
			blanks = 0
		} else {
			break
		}
	}

	return alike
}

function foldedWords({ blanks, isIndentation, lines }: Alike): string {
	let what = isIndentation ? "re-indented" : "changed"
	let between =
		blanks === 0
			? ""
			: `, and ${blanks} blank ${blanks === 1 ? "line" : "lines"} between them`

	return `${lines} more lines ${what} the same way${between}`
}

// How a line changed that only differs at its ends, so that two can be compared. Two
// depths of one indentation are the same way: four spaces for each tab.
function wayOf({
	after,
	before,
	isSame,
}: Change): { name: string; isIndentation: boolean } | null {
	let [was = ""] = before
	let [is = ""] = after

	if (
		isSame ||
		before.length !== 1 ||
		after.length !== 1 ||
		was.trim() !== is.trim() ||
		isBlank(was)
	) {
		return null
	}

	let own = /^\s*/.exec(was)![0]
	let other = /^\s*/.exec(is)![0]
	let perTab =
		/^ +$/.test(own) && /^\t+$/.test(other) ? own.length / other.length : 0
	let ends = JSON.stringify([/\s*$/.exec(was)![0], /\s*$/.exec(is)![0]])
	let isWhole = perTab > 0 && Number.isInteger(perTab)
	let indentation =
		own === other
			? "none"
			: isWhole
				? `${perTab} spaces`
				: JSON.stringify([own, other])

	return {
		name: `${indentation} ${ends}`,
		isIndentation: own !== other && was.trimStart() === is.trimStart(),
	}
}

function withoutBreak(line: string): string {
	return line.replace(/\r?\n$/, "")
}

// Tabs as the spaces they stand for, so that a line looks like it does in an editor.
function withSpaces(line: string): string {
	let text = ""

	for (let character of line) {
		text +=
			character === "\t"
				? " ".repeat(TAB_WIDTH - (text.length % TAB_WIDTH))
				: character
	}

	return text
}

// A changed line with its whitespace drawn: at both ends, and inside it where that
// is asked for.
function drawn(
	line: string,
	drawsAll: boolean,
	{ symbols }: ReportStyle,
): string {
	let text = line.replace(/\n$/, "")
	let words = text.trim()
	let start = text.length - text.trimStart().length
	let result = ""
	let add = (part: string, isDrawn: boolean): void => {
		for (let character of part) {
			let toNextStop = TAB_WIDTH - 1 - (result.length % TAB_WIDTH)

			if (character === "\t") {
				result += `${isDrawn ? symbols.tab : " "}${" ".repeat(toNextStop)}`
			} else if (character === "\r") {
				result += symbols.carriageReturn
			} else {
				result +=
					character === " " && isDrawn ? symbols.space : character
			}
		}
	}

	add(text.slice(0, start), true)
	add(words, drawsAll)
	add(text.slice(start + words.length), true)

	return line.endsWith("\n") ? result : `${result} (no final line break)`
}
