import {
	caseNameOf,
	type CoverageRatio,
	type CoverageSummary,
	type CoverageTotals,
	type FileCoverage,
	hasCoverage,
	isReported,
	type MissedPoint,
	percentageOf,
	totalCoverage,
	unrunLines,
	type UnrunLines,
} from "@essence-lang/compiler/testing"
import type { common } from "@essence-lang/interfaces"

import {
	type CoverageCheck,
	type CoverageMeasure,
	reaches,
} from "./coverageMinimum"
import { bar, columns, link, padStart, widest } from "./layout"
import type { ReportContext } from "./report"
import { moduleLabel } from "./testReport"
import type { Verdict } from "./theme"

// What `essence test --coverage` prints: how much of each file ran, and by name
// what did not.

const INDENT = "  "

// The most rows a list of one file takes, unless `--verbose` asks for all of it.
const MOST_GAPS = 8

const BAR_WIDTH = 8

// What of a file did not run, as labels.
type Gaps = { unrun: Array<string>; untaken: Array<string>; isCut: boolean }

// A row that is of no file has none.
const noGaps: Gaps = { unrun: [], untaken: [], isCut: false }

// What has a line of the table: a file, or many of them folded into one.
type Row = { name: string; numbers: CoverageTotals }

// A row per file and one for all of them, then a line per `choice` Case that no
// test built. The gaps of a file are columns beside its numbers where the window is
// wide enough for every row, and lines under them otherwise. A window that is too
// narrow for the numbers alone has them without bars. A dash marks a ratio of nothing.
export function renderCoverage(
	summary: CoverageSummary,
	context: ReportContext,
	check: CoverageCheck,
): Array<string> {
	if (!hasCoverage(summary)) {
		return []
	}

	let { palette, terminal } = context
	let files = summary.files.filter(isReported)
	let tested = files.filter(({ untested }) => !untested)
	let untested = untestedRows(
		files.filter((file) => file.untested),
		context,
	)
	let listed = [...tested.map(rowOfFile), ...untested.rows]
	let gaps = tested.map((file) => gapsOf(file, context))
	let header = ["File", "Lines", "Branches", "Cases"]
	let fits = (table: Array<string>): boolean =>
		widest(table) + INDENT.length <= terminal.width
	let drawn = rowsOf(listed, context, check, true)
	let rows = fits(columns([header, ...drawn]))
		? drawn
		: rowsOf(listed, context, check, false)
	let table = besideTheirFile(header, rows, [...gaps, ...untested.beside])

	if (!fits(table)) {
		table = underTheirFile(
			header,
			rows,
			[...gaps, ...untested.under],
			context,
		)
	}

	let lines = table.map((line, index) =>
		index === 0 ? palette.context(`${INDENT}${line}`) : `${INDENT}${line}`,
	)

	if (untested.isCut || gaps.some((each) => each.isCut)) {
		lines.push(
			`${INDENT}${palette.typeable("--verbose")} ${palette.context(
				"lists all that did not run",
			)}`,
		)
	}

	if (check.unchecked !== null) {
		lines.push(
			palette.context(`${INDENT}minimum not checked: ${check.unchecked}`),
		)
	}

	let untestedModules = new Set(
		summary.files.flatMap((file) => (file.untested ? file.module : [])),
	)

	for (let choice of summary.choices) {
		// Its row says already that no test comes near it.
		if (untestedModules.has(choice.module)) {
			continue
		}

		for (let entry of choice.cases) {
			if (entry.constructed) {
				continue
			}

			lines.push(
				palette.context(
					`${INDENT}Choice ${choice.name}: ${caseNameOf(
						entry.tag,
					)} never constructed by a test`,
				),
			)
		}
	}

	return lines
}

function rowOfFile(file: FileCoverage): Row {
	return { name: moduleLabel(file.module), numbers: file }
}

// The files that no test reaches. They stand after the others, the longest first,
// since that one lowers the total the most. Many are cut as a list of gaps is. Why
// they are at 0% stands beside each of them, or once under them all.
function untestedRows(
	files: Array<FileCoverage>,
	context: ReportContext,
): {
	rows: Array<Row>
	beside: Array<Gaps>
	under: Array<Gaps>
	isCut: boolean
} {
	let sorted = files.toSorted(
		(left, right) =>
			right.lines.total - left.lines.total ||
			right.branches.total - left.branches.total,
	)
	let hasMore = isCut(sorted, context)
	let shown = hasMore ? sorted.slice(0, MOST_GAPS - 1) : sorted
	let folded = sorted.slice(shown.length)
	let rows = shown.map(rowOfFile)
	let gapOf = (words: string): Gaps => ({
		...noGaps,
		unrun: [context.palette.context(words)],
	})

	if (hasMore) {
		rows.push({
			name: context.palette.context(
				`${ellipsis(context)} ${folded.length} more files`,
			),
			numbers: totalCoverage({ files: folded, choices: [] }),
		})
	}

	return {
		rows,
		beside: rows.map((_, index) =>
			gapOf(
				index < shown.length
					? "no test reaches it"
					: "no test reaches them",
			),
		),
		under: rows.map((_, index) =>
			index < rows.length - 1
				? noGaps
				: gapOf(
						files.length === 1
							? "no test reaches it"
							: `no test reaches these ${files.length} files`,
					),
		),
		isCut: hasMore,
	}
}

// The numbers of each file, of all together, and the minimum they are held to.
function rowsOf(
	files: Array<Row>,
	context: ReportContext,
	check: CoverageCheck,
	hasBars: boolean,
): Array<Array<string>> {
	let { palette } = context
	let isChecked = check.result === "met" || check.result === "short"
	let { minimum, totals } = check
	let rowOf = (
		name: string,
		numbers: CoverageTotals,
		// What a number below its minimum means. Only the total fails a run.
		below: Verdict,
	): Array<string> => {
		let share = (measure: CoverageMeasure): string => {
			let least = isChecked ? minimum[measure] : null

			return shareLabel(numbers[measure], context, {
				hasBars,
				verdict:
					least === null
						? null
						: reaches(numbers[measure], least)
							? "worked"
							: below,
			})
		}

		return [
			name,
			share("lines"),
			share("branches"),
			palette.measure(countLabel(numbers.cases, context)),
		]
	}
	let minimumOf = (measure: CoverageMeasure): string =>
		minimum[measure] === null
			? ""
			: palette.context(
					padStart(
						`${minimum[measure]}%`,
						hasBars ? BAR_WIDTH + " 100%".length : 0,
					),
				)

	return [
		...files.map(({ name, numbers }) =>
			rowOf(
				name,
				numbers,
				// A file on its own is the total.
				files.length > 1 ? "lookHere" : "failed",
			),
		),
		...(files.length > 1 ? [rowOf("Total", totals, "failed")] : []),
		...(isChecked
			? [
					[
						palette.context("Minimum"),
						minimumOf("lines"),
						minimumOf("branches"),
						"",
					],
				]
			: []),
	]
}

// A list that is empty for every file takes no column.
function besideTheirFile(
	header: Array<string>,
	rows: Array<Array<string>>,
	gaps: Array<Gaps>,
): Array<string> {
	let lists = [
		{ name: "Not run", of: ({ unrun }: Gaps) => unrun },
		{ name: "Not taken", of: ({ untaken }: Gaps) => untaken },
	].filter(({ of }) => gaps.some((each) => of(each).length > 0))
	let blank = header.map(() => "")

	return columns([
		[...header, ...lists.map(({ name }) => name)],
		...rows.flatMap((row, index) => {
			let own = gaps[index] ?? noGaps
			let cells = lists.map(({ of }) => of(own))
			let height = Math.max(1, ...cells.map((list) => list.length))

			return Array.from({ length: height }, (_, line) => [
				...(line === 0 ? row : blank),
				...cells.map((list) => list[line] ?? ""),
			])
		}),
	])
}

function underTheirFile(
	header: Array<string>,
	rows: Array<Array<string>>,
	gaps: Array<Gaps>,
	{ palette }: ReportContext,
): Array<string> {
	let [first = "", ...table] = columns([header, ...rows])
	let named = (name: string, list: Array<string>): Array<Array<string>> =>
		list.map((gap, index) => [
			palette.context(index === 0 ? name : ""),
			gap,
		])

	return [
		first,
		...table.flatMap((row, index) => {
			let { unrun, untaken } = gaps[index] ?? noGaps

			return [
				row,
				...columns(
					[
						...named("not run", unrun),
						...named("not taken", untaken),
					],
					// As wide for a file with one of the lists as for one with both.
					{ least: ["not taken".length] },
				).map((line) => `${INDENT}${line}`),
			]
		}),
	]
}

function gapsOf(file: FileCoverage, context: ReportContext): Gaps {
	let unrun = unrunLines(file)
	let { missed } = file

	return {
		unrun: listOf(
			unrun,
			context,
			(lines) => linesLabel(lines, file, context),
			(left) =>
				`${left.reduce((sum, { lines }) => sum + lines, 0)} more lines`,
		),
		untaken: listOf(
			missed,
			context,
			(point) => missedLabel(point, file, context),
			(left) => `${left.length} more`,
		),
		isCut: isCut(unrun, context) || isCut(missed, context),
	}
}

function isCut(gaps: Array<unknown>, { verbose }: ReportContext): boolean {
	return !verbose && gaps.length > MOST_GAPS
}

// A long list is cut, and its last row says how much is left out.
function listOf<Gap>(
	gaps: Array<Gap>,
	context: ReportContext,
	labelOf: (gap: Gap) => string,
	countOf: (left: Array<Gap>) => string,
): Array<string> {
	if (!isCut(gaps, context)) {
		return gaps.map(labelOf)
	}

	let shown = MOST_GAPS - 1

	return [
		...gaps.slice(0, shown).map(labelOf),
		context.palette.context(
			`${ellipsis(context)} ${countOf(gaps.slice(shown))}`,
		),
	]
}

function linesLabel(
	{ start, end, scope }: UnrunLines,
	file: FileCoverage,
	context: ReportContext,
): string {
	let range =
		start.line === end
			? String(start.line)
			: `${start.line}${dash(context)}${end}`

	return placed(range, start, scope, file, context)
}

// A missed branch whose condition refines a value is marked as guarded, since
// nothing else in the file reaches its path.
function missedLabel(
	{ kind, label, position, refinement, scope }: MissedPoint,
	file: FileCoverage,
	context: ReportContext,
): string {
	let separator = context.theme.unicode ? "›" : ">"
	let where = scope === "" ? "" : `${scope} ${separator} `
	let mark = refinement && kind === "branch" ? " (guarded)" : ""

	return placed(
		String(position.start.line),
		position.start,
		`${where}${label}${mark}`,
		file,
		context,
	)
}

// The line leads, as it is what the reader goes to, and opens it where it can.
function placed(
	line: string,
	{ line: start, column }: common.Cursor,
	what: string,
	{ module }: FileCoverage,
	context: ReportContext,
): string {
	let url =
		module === null ? null : context.locationTarget(module, start, column)
	let place = url === null ? line : link(context, url, line)

	return what === "" ? place : `${place} ${context.palette.context(what)}`
}

// A percentage with its bar. Held to a minimum, both have the colour of how that
// went, and quiet ones otherwise.
function shareLabel(
	ratio: CoverageRatio,
	context: ReportContext,
	{ hasBars, verdict }: { hasBars: boolean; verdict: Verdict | null },
): string {
	let { palette, theme } = context
	let percentage = percentageOf(ratio)

	if (percentage === null) {
		return dash(context)
	}

	let number = palette[verdict ?? "measure"](`${percentage}%`)

	if (!hasBars) {
		return number
	}

	let filled = bar(theme, percentage / 100, BAR_WIDTH)
	let empty = theme.symbols.barEmpty.repeat(BAR_WIDTH - filled.length)

	return `${palette[verdict ?? "bar"](filled)}${palette.chrome(empty)} ${padStart(
		number,
		"100%".length,
	)}`
}

function countLabel(
	{ covered, total }: CoverageRatio,
	context: ReportContext,
): string {
	return total === 0 ? dash(context) : `${covered}/${total}`
}

function ellipsis({ theme }: ReportContext): string {
	return theme.unicode ? "…" : "..."
}

function dash({ theme }: ReportContext): string {
	return theme.unicode ? "–" : "-"
}
