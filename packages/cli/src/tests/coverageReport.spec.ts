import { describe, expect, it } from "bun:test"

import {
	type CoverageSummary,
	type CoveredPointRecord,
	fileCoverageOf,
} from "@essence-lang/compiler/testing"

import { renderCoverage } from "../coverageReport"
import type { ReportContext } from "../report"
import { createTerminal } from "../terminal"
import { createPalette, createTheme, stripAnsi } from "../theme"

// The table of `essence test --coverage`, drawn without a run.

function contextFor({
	width = 100,
	color = false,
	unicode = true,
	...overrides
}: Partial<ReportContext> & {
	width?: number
	color?: boolean
	unicode?: boolean
} = {}): ReportContext {
	let theme = createTheme(color, unicode)

	return {
		terminal: { ...createTerminal(), width },
		theme,
		palette: createPalette(theme),
		hyperlinks: false,
		locationTarget: () => null,
		verbose: false,
		quiet: false,
		diagnostics: "full",
		...overrides,
	}
}

function point(
	line: number,
	count: number,
	{
		kind = "statement",
		label = "",
		scope = "",
		refinement = false,
	}: Partial<CoveredPointRecord> = {},
): CoveredPointRecord {
	return {
		kind,
		label,
		scope,
		position: { start: { line, column: 3 }, end: { line, column: 9 } },
		refinement,
		tag: null,
		count,
	}
}

function summaryOf(
	files: Record<string, Array<CoveredPointRecord>>,
): CoverageSummary {
	return {
		files: Object.entries(files).map(([name, points]) =>
			fileCoverageOf(name, points),
		),
		choices: [],
	}
}

const standings = summaryOf({
	"Season.es": [point(1, 1, { scope: "play" })],
	"Standings.es": [
		point(80, 4, { scope: "Standing::compare" }),
		point(89, 0, { scope: "Standing::toString" }),
		point(116, 1, { scope: "rateOf" }),
		point(117, 0, {
			kind: "branch",
			label: "else",
			scope: "rateOf",
			refinement: true,
		}),
		point(119, 0, { scope: "rateOf" }),
		point(123, 0, { scope: "rateOf" }),
		// The line of an `if` without an `else` ran, and its `else` did not.
		point(130, 2, { scope: "seedOf" }),
		point(130, 0, { kind: "branch", label: "else", scope: "seedOf" }),
	],
})

// Gaps of two lines, each with an arm that no value took, and a line that ran before
// each.
function gappy(gaps: number): CoverageSummary {
	return summaryOf({
		"Gappy.es": Array.from({ length: gaps }, (_, index) => [
			point(index * 10 + 1, 1, { scope: "f" }),
			point(index * 10 + 2, 0, { scope: "f" }),
			point(index * 10 + 3, 0, {
				kind: "case",
				label: `case ${index}`,
				scope: "f",
			}),
		]).flat(),
	})
}

describe("the coverage table", () => {
	it("names the lines not run apart from the branches not taken", () => {
		expect(renderCoverage(standings, contextFor())).toEqual([
			"  File          Lines  Branches  Cases  Not run                Not taken",
			"  Season.es     100%   –         –",
			"  Standings.es  42%    0%        –      89 Standing::toString  117 rateOf › else (guarded)",
			"                                        117–123 rateOf         130 seedOf › else",
		])
	})

	it("puts the lists under their file where they do not fit beside it", () => {
		let lines = renderCoverage(standings, contextFor({ width: 60 }))

		expect(lines).toEqual([
			"  File          Lines  Branches  Cases",
			"  Season.es     100%   –         –",
			"  Standings.es  42%    0%        –",
			"    not run    89 Standing::toString",
			"               117–123 rateOf",
			"    not taken  117 rateOf › else (guarded)",
			"               130 seedOf › else",
		])
	})

	it("has no column for a list that every file leaves empty", () => {
		let whole = summaryOf({ "Season.es": [point(1, 1)] })
		let untested = summaryOf({ "Season.es": [point(1, 1), point(4, 0)] })

		expect(renderCoverage(whole, contextFor())[0]).toBe(
			"  File       Lines  Branches  Cases",
		)
		// Outside of every Function there is no scope to name.
		expect(renderCoverage(untested, contextFor())).toEqual([
			"  File       Lines  Branches  Cases  Not run",
			"  Season.es  50%    –         –      4",
		])
	})

	it("cuts a long list and counts what it leaves out", () => {
		let whole = renderCoverage(gappy(8), contextFor())
		let cut = renderCoverage(gappy(12), contextFor())

		expect(whole).toHaveLength(1 + 8)
		expect(cut).toHaveLength(1 + 8 + 1)
		// Two lines in each of the five gaps left out.
		expect(cut[8]).toMatch(/ … 10 more lines +… 5 more$/)
		expect(cut[9]).toBe("  --verbose lists all that did not run")

		let verbose = renderCoverage(gappy(12), contextFor({ verbose: true }))

		expect(verbose).toHaveLength(1 + 12)
		expect(verbose.at(-1)).toContain("112–113 f")
	})

	it("reads the same in ASCII", () => {
		let lines = [
			...renderCoverage(standings, contextFor({ unicode: false })),
			...renderCoverage(gappy(12), contextFor({ unicode: false })),
		].join("\n")

		expect(lines).toContain("117-123 rateOf")
		expect(lines).toContain("117 rateOf > else (guarded)")
		expect(lines).toContain("... 10 more lines")
		expect(lines).toMatch(/^[\x20-\x7e\n]*$/)
	})

	it("links a line to the editor without moving a column", () => {
		let linked = renderCoverage(
			standings,
			contextFor({
				hyperlinks: true,
				locationTarget: (fileName, line, column) =>
					new URL(`vscode://file/${fileName}:${line}:${column}`),
			}),
		)

		expect(linked[2]).toContain(
			"\x1b]8;;vscode://file/Standings.es:89:3\x1b\\89\x1b]8;;\x1b\\",
		)
		expect(linked.map(stripAnsi)).toEqual(
			renderCoverage(standings, contextFor()),
		)
	})
})
