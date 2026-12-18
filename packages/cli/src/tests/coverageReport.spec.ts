import { describe, expect, it } from "bun:test"

import { defaultConfiguration } from "@essence-lang/compiler/configuration"
import {
	type CoverageSummary,
	type CoveredPointRecord,
	fileCoverageOf,
} from "@essence-lang/compiler/testing"

import { parseArguments } from "../args"
import {
	checkCoverage,
	type CoverageCheck,
	narrowsTheProject,
	shortfallWords,
} from "../coverageMinimum"
import { renderCoverage } from "../coverageReport"
import type { ReportContext } from "../report"
import { createTerminal } from "../terminal"
import { createPalette, createTheme, stripAnsi } from "../theme"

// The table of `essence test --coverage`, drawn without a run.

function contextFor({
	width = 110,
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

// Files that no test reaches, each with as many lines as its place in the list.
function untested(files: number): CoverageSummary {
	return {
		files: Array.from({ length: files }, (_, index) =>
			fileCoverageOf(
				`Untested${index + 1}.es`,
				Array.from({ length: index + 1 }, (_, line) =>
					point(line + 1, 0, { scope: "f" }),
				),
				true,
			),
		),
		choices: [],
	}
}

function together(...summaries: Array<CoverageSummary>): CoverageSummary {
	return {
		files: summaries.flatMap(({ files }) => files),
		choices: summaries.flatMap(({ choices }) => choices),
	}
}

// Without a minimum, unless a spec holds the run to one.
function drawn(
	summary: CoverageSummary,
	context: ReportContext,
	check: CoverageCheck = checkCoverage(
		summary,
		{ lines: null, branches: null },
		null,
	),
): Array<string> {
	return renderCoverage(summary, context, check)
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
		expect(drawn(standings, contextFor())).toEqual([
			"  File          Lines          Branches       Cases  Not run                Not taken",
			"  Season.es     ████████ 100%  –              –",
			"  Standings.es  ███▍░░░░  42%  ░░░░░░░░   0%  –      89 Standing::toString  117 rateOf › else (guarded)",
			"                                                     117–123 rateOf         130 seedOf › else",
			"  Total         ████░░░░  50%  ░░░░░░░░   0%  –",
		])
	})

	it("puts the lists under their file where they do not fit beside it", () => {
		let lines = drawn(standings, contextFor({ width: 60 }))

		expect(lines).toEqual([
			"  File          Lines          Branches       Cases",
			"  Season.es     ████████ 100%  –              –",
			"  Standings.es  ███▍░░░░  42%  ░░░░░░░░   0%  –",
			"    not run    89 Standing::toString",
			"               117–123 rateOf",
			"    not taken  117 rateOf › else (guarded)",
			"               130 seedOf › else",
			"  Total         ████░░░░  50%  ░░░░░░░░   0%  –",
		])
	})

	it("leaves the bars out where only the numbers fit", () => {
		let lines = drawn(standings, contextFor({ width: 40 }))

		expect(lines.slice(0, 3)).toEqual([
			"  File          Lines  Branches  Cases",
			"  Season.es     100%   –         –",
			"  Standings.es  42%    0%        –",
		])
		expect(lines.at(-1)).toBe("  Total         50%    0%        –")
	})

	it("has no column for a list that every file leaves empty", () => {
		let whole = summaryOf({ "Season.es": [point(1, 1)] })
		let untested = summaryOf({ "Season.es": [point(1, 1), point(4, 0)] })

		expect(drawn(whole, contextFor())[0]).toBe(
			"  File       Lines          Branches  Cases",
		)
		// Outside of every Function there is no scope to name.
		expect(drawn(untested, contextFor())).toEqual([
			"  File       Lines          Branches  Cases  Not run",
			"  Season.es  ████░░░░  50%  –         –      4",
		])
	})

	it("cuts a long list and counts what it leaves out", () => {
		let whole = drawn(gappy(8), contextFor())
		let cut = drawn(gappy(12), contextFor())

		expect(whole).toHaveLength(1 + 8)
		expect(cut).toHaveLength(1 + 8 + 1)
		// Two lines in each of the five gaps left out.
		expect(cut[8]).toMatch(/ … 10 more lines +… 5 more$/)
		expect(cut[9]).toBe("  --verbose lists all that did not run")

		let verbose = drawn(gappy(12), contextFor({ verbose: true }))

		expect(verbose).toHaveLength(1 + 12)
		expect(verbose.at(-1)).toContain("112–113 f")
	})

	it("has the files that no test reaches after the others, the longest first", () => {
		expect(
			drawn(together(untested(2), standings), contextFor()).slice(-4),
		).toEqual([
			"                                                     117–123 rateOf         130 seedOf › else",
			"  Untested2.es  ░░░░░░░░   0%  –              –      no test reaches it",
			"  Untested1.es  ░░░░░░░░   0%  –              –      no test reaches it",
			"  Total         ██▉░░░░░  36%  ░░░░░░░░   0%  –",
		])
	})

	it("says it once where the lists stand under their file", () => {
		let narrow = contextFor({ width: 60 })

		expect(drawn(untested(1), narrow).slice(1)).toEqual([
			"  Untested1.es  ░░░░░░░░   0%  –         –",
			"    not run    no test reaches it",
		])
		expect(
			drawn(together(standings, untested(2)), narrow).slice(-4),
		).toEqual([
			"  Untested2.es  ░░░░░░░░   0%  –              –",
			"  Untested1.es  ░░░░░░░░   0%  –              –",
			"    not run    no test reaches these 2 files",
			"  Total         ██▉░░░░░  36%  ░░░░░░░░   0%  –",
		])
	})

	it("folds many files that no test reaches, and counts them all", () => {
		let many = together(standings, untested(40))
		let lines = drawn(many, contextFor())

		// Those of the tested files, seven rows, the folded one, the total and the hint.
		expect(lines).toHaveLength(4 + 7 + 1 + 1 + 1)
		expect(lines[4]).toContain("Untested40.es")
		expect(lines.slice(-3)).toEqual([
			"  … 33 more files  ░░░░░░░░   0%  –              –      no test reaches them",
			"  Total            ░░░░░░░░   0%  ░░░░░░░░   0%  –",
			"  --verbose lists all that did not run",
		])
		expect(drawn(many, contextFor({ verbose: true }))).toHaveLength(
			4 + 40 + 1,
		)
		expect(drawn(untested(8), contextFor())).toHaveLength(1 + 8 + 1)
	})

	it("names no Case of a Choice in a file that no test reaches", () => {
		let summary = untested(1)

		summary.choices.push({
			name: "Colour",
			module: "Untested1.es",
			position: point(1, 0).position,
			cases: [{ tag: "Colour#Red", constructed: false }],
		})

		expect(drawn(summary, contextFor()).join("\n")).not.toContain("Colour")
	})

	it("reads the same in ASCII", () => {
		let lines = [
			...drawn(standings, contextFor({ unicode: false })),
			...drawn(gappy(12), contextFor({ unicode: false })),
		].join("\n")

		expect(lines).toContain("117-123 rateOf")
		expect(lines).toContain("117 rateOf > else (guarded)")
		expect(lines).toContain("... 10 more lines")
		expect(lines).toContain("###.....  42%")
		expect(lines).toMatch(/^[\x20-\x7e\n]*$/)
	})

	it("links a line to the editor without moving a column", () => {
		let linked = drawn(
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
		expect(linked.map(stripAnsi)).toEqual(drawn(standings, contextFor()))
	})
})

describe("the coverage minimum", () => {
	// 1250 lines, so a tenth of a percent is more than one of them.
	function ran(lines: number, total = 1250): CoverageSummary {
		return summaryOf({
			"Long.es": Array.from({ length: total }, (_, index) =>
				point(index + 1, index < lines ? 1 : 0),
			),
		})
	}

	let checked = (
		summary: CoverageSummary,
		minimum: { lines?: number; branches?: number },
		unchecked: string | null = null,
	): CoverageCheck =>
		checkCoverage(
			summary,
			{ lines: null, branches: null, ...minimum },
			unchecked,
		)

	it("does not round a shortfall away", () => {
		let short = checked(ran(1124), { lines: 90 })

		// 89.92%, where 1125 lines are 90%.
		expect(short.result).toBe("short")
		expect(short.shortfalls.map(shortfallWords)).toEqual([
			"lines 89.9%, 1 line short of 90%",
		])
		expect(checked(ran(1125), { lines: 90 }).result).toBe("met")
		expect(
			checked(ran(9_999, 10_000), { lines: 100 }).shortfalls.map(
				shortfallWords,
			),
		).toEqual(["lines 99.9%, 1 line short of 100%"])
	})

	it("holds the files to it together, and weighs them by their length", () => {
		let summary = summaryOf({
			"Long.es": Array.from({ length: 9 }, (_, index) =>
				point(index + 1, 1),
			),
			"Short.es": [point(1, 0)],
		})

		expect(checked(summary, { lines: 90 }).result).toBe("met")
		expect(checked(summary, { lines: 91 }).shortfalls).toMatchObject([
			{ measure: "lines", missing: 1 },
		])
	})

	it("checks only what has a minimum, and passes what has nothing in it", () => {
		expect(checked(standings, {}).result).toBeNull()
		expect(checked(standings, { lines: 50 }).result).toBe("met")
		expect(
			checked(standings, { lines: 90, branches: 80 }).shortfalls.map(
				shortfallWords,
			),
		).toEqual([
			"lines 50%, 4 lines short of 90%",
			"branches 0%, 2 branches short of 80%",
		])
		// No branch at all is none that was missed.
		expect(checked(ran(1, 1), { branches: 100 }).result).toBe("met")
	})

	it("says nothing about a run of a part of the project", () => {
		let check = checked(standings, { lines: 90 }, "only a part of it ran")
		let lines = drawn(standings, contextFor(), check)

		expect(check).toMatchObject({ result: "not-checked", shortfalls: [] })
		expect(lines.at(-1)).toBe(
			"  minimum not checked: only a part of it ran",
		)
		expect(lines.join("\n")).not.toContain("Minimum")
	})

	it("stands under the total, and colours what it is about", () => {
		let check = checked(standings, { lines: 60, branches: 0 })
		let lines = drawn(standings, contextFor(), check)

		expect(lines.slice(-2)).toEqual([
			"  Total         ████░░░░  50%  ░░░░░░░░   0%  –",
			"  Minimum                 60%             0%",
		])

		let [, season, standing, , total] = drawn(
			standings,
			contextFor({ color: true }),
			check,
		)
		let bar = (line: string | undefined) =>
			/\[(\d+)m█/.exec(line ?? "")?.[1]

		// Green for what reaches it, yellow for one file and red for the total.
		expect([season, standing, total].map(bar)).toEqual(["32", "33", "31"])
		expect(total).toContain("\x1b[31m50%\x1b[39m")
		// With one file, that file is the total.
		expect(
			bar(
				drawn(
					ran(1, 2),
					contextFor({ color: true }),
					checked(ran(1, 2), { lines: 60 }),
				)[1],
			),
		).toBe("31")
		// No verdict, no colour.
		expect(bar(drawn(standings, contextFor({ color: true }))[1])).toBe("2")
	})

	it("knows which command lines leave a part of the project out", () => {
		let configuration = defaultConfiguration()

		configuration.root = "/project"
		configuration.test.contracts = true

		let narrows = (...typed: Array<string>): boolean => {
			let { files, options } = parseArguments(["test", ...typed])

			return narrowsTheProject(files, options, configuration)
		}

		for (let whole of [
			[],
			["--bench"],
			["--seed", "1"],
			["--cases", "500"],
			["/project"],
		]) {
			expect(narrows(...whole)).toBe(false)
		}

		for (let part of [
			["Standings.es"],
			["/project/src"],
			["-f", "adds"],
			["--tag", "slow"],
			["--skip-tag", "slow"],
			["--no-contracts"],
			["--cases", "5"],
		]) {
			expect(narrows(...part)).toBe(true)
		}

		// Without a project file, a plain run is about the working directory.
		configuration.root = null

		expect(narrows(".")).toBe(false)
		expect(narrows("/project")).toBe(true)
	})
})
