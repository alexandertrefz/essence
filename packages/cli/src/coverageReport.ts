import {
	caseNameOf,
	type CoverageRatio,
	type CoverageSummary,
	type FileCoverage,
	hasCoverage,
	isReported,
	type MissedPoint,
	percentageOf,
	unrunLines,
	type UnrunLines,
} from "@essence-lang/compiler/testing"
import type { common } from "@essence-lang/interfaces"

import { columns, link, widest } from "./layout"
import type { ReportContext } from "./report"
import { moduleLabel } from "./testReport"

// What `essence test --coverage` prints: how much of each file ran, and by name
// what did not.

const INDENT = "  "

// The most rows a list of one file takes, unless `--verbose` asks for all of it.
const MOST_GAPS = 8

// What of a file did not run, as labels.
type Gaps = { unrun: Array<string>; untaken: Array<string>; isCut: boolean }

// A row per file, then a line per `choice` Case that no test built. The gaps of a
// file are columns beside its numbers where the window is wide enough for every
// row, and lines under them otherwise. A dash marks a ratio of nothing.
export function renderCoverage(
	summary: CoverageSummary,
	context: ReportContext,
): Array<string> {
	if (!hasCoverage(summary)) {
		return []
	}

	let { palette, terminal } = context
	let files = summary.files.filter(isReported)
	let gaps = files.map((file) => gapsOf(file, context))
	let header = ["File", "Lines", "Branches", "Cases"]
	let rows = files.map((file) => [
		moduleLabel(file.module),
		palette.measure(percentageLabel(file.lines, context)),
		palette.measure(percentageLabel(file.branches, context)),
		palette.measure(countLabel(file.cases, context)),
	])
	let table = besideTheirFile(header, rows, gaps)

	if (widest(table) + INDENT.length > terminal.width) {
		table = underTheirFile(header, rows, gaps, context)
	}

	let lines = table.map((line, index) =>
		index === 0 ? palette.context(`${INDENT}${line}`) : `${INDENT}${line}`,
	)

	if (gaps.some((each) => each.isCut)) {
		lines.push(
			`${INDENT}${palette.typeable("--verbose")} ${palette.context(
				"lists all that did not run",
			)}`,
		)
	}

	for (let choice of summary.choices) {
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
			let cells = lists.map(({ of }) => of(gaps[index]!))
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
			let { unrun, untaken } = gaps[index]!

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
	let ellipsis = context.theme.unicode ? "…" : "..."

	return [
		...gaps.slice(0, shown).map(labelOf),
		context.palette.context(`${ellipsis} ${countOf(gaps.slice(shown))}`),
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

function percentageLabel(ratio: CoverageRatio, context: ReportContext): string {
	let percentage = percentageOf(ratio)

	return percentage === null ? dash(context) : `${percentage}%`
}

function countLabel(
	{ covered, total }: CoverageRatio,
	context: ReportContext,
): string {
	return total === 0 ? dash(context) : `${covered}/${total}`
}

function dash({ theme }: ReportContext): string {
	return theme.unicode ? "–" : "-"
}
