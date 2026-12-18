import { describe, expect, it } from "bun:test"

import type { BenchmarkOrigin, TestEvent } from "@essence-lang/runtime/Testing"

import {
	compareBenchmarks,
	renderBenchmarks,
	testWords,
} from "../benchmarkReport"
import type { ReportContext } from "../report"
import { createTerminal } from "../terminal"
import {
	collectTestRun,
	renderTestFiles,
	renderTestReport,
	renderTestTree,
} from "../testReport"
import { createPalette, createTheme } from "../theme"

// Every time here is fixed, and so is every status: the runner judges a time, and
// the report only shows what it said.

type Entry = {
	suite?: string
	name: string
	module?: string
	row?: number
	time: number | null
	baseline?: number | null
	status?: "written" | "matched" | "regressed" | "improved"
	from?: BenchmarkOrigin | null
}

const here: BenchmarkOrigin = {
	machine: "Apple M3 Max (darwin arm64)",
	runtime: "Bun 1.4.5",
}

function eventsOf(entries: Array<Entry>): Array<TestEvent> {
	return entries.flatMap((entry): Array<TestEvent> => {
		let { baseline = null, module = "/Store.es", name, row = null } = entry
		let suitePath = entry.suite === undefined ? [] : [entry.suite]
		let id = [module, ...suitePath, name, row ?? ""].join("/")
		let status = entry.status ?? (baseline === null ? "written" : "matched")
		let head = { schema: 1 as const, id, name }

		return [
			{ ...head, kind: "test-start", suitePath, module, row },
			...(entry.time === null
				? []
				: [
						{
							...head,
							kind: "benchmark" as const,
							module,
							key: name,
							nanoseconds: entry.time,
							iterations: 1,
							samples: 7,
							baseline,
							ratio:
								baseline === null
									? null
									: entry.time / baseline,
							status,
							origin: here,
							baselineOrigin: entry.from ?? null,
						},
					]),
			status === "regressed"
				? {
						...head,
						kind: "test-fail",
						duration: 1,
						expectations: 1,
						failures: [],
						error: "slower",
					}
				: {
						...head,
						kind: "test-pass",
						duration: 1,
						expectations: 1,
					},
		]
	})
}

const runOf = (entries: Array<Entry>) => collectTestRun(eventsOf(entries))

function contextOf({
	width = 100,
	color = false,
	unicode = true,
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
	}
}

const entries: Array<Entry> = [
	{ suite: "Dictionary", name: "reads", time: 30_100, baseline: 35_000 },
	{
		suite: "Dictionary",
		name: "counts",
		time: 95_000,
		baseline: 67_800,
		status: "regressed",
	},
	{
		suite: "Dictionary",
		name: "sets",
		time: 812,
		baseline: 1_900,
		status: "improved",
	},
	{ suite: "Dictionary", name: "prints", time: 488_000 },
	{ suite: "List", name: "walks", time: 40_000_000, baseline: 36_000_000 },
]

describe("the table of the benchmarks", () => {
	it("shows this run, the baseline, the change and a bar", () => {
		expect(renderBenchmarks(runOf(entries), contextOf())).toEqual([
			"  Benchmark      This run  Baseline       Change  100 ns 1 µs   10 µs  100 µs 1 ms   10 ms",
			"  /Store.es",
			"    Dictionary",
			"      ✓ reads    30.10 µs  35.00 µs         -14%  ██████ ██████ ██▉",
			"      ✗ counts   95.00 µs  67.80 µs  1.4× slower  ██████ ██████ █████▉",
			"      ✓ sets    812    ns   1.90 µs  2.3× faster  █████▌",
			"      ✓ prints  488.00 µs   –           recorded  ██████ ██████ ██████ ████▏",
			"    List",
			"      ✓ walks    40.00 ms  36.00 ms         +11%  ██████ ██████ ██████ ██████ ██████ ███▋",
			"",
			"  A change from -20% to +25% counts as noise.",
			"  The bars are on a log scale: each step is 10× the time.",
			"  1 benchmark got faster. To hold it to the new time, run",
			"  essence test --bench --update",
		])
	})

	it("colors a change by what the runner said of it", () => {
		let context = contextOf({ color: true })
		let { palette } = context
		let drawn = renderBenchmarks(runOf(entries), context).join("\n")

		expect(drawn).toContain(palette.failed("1.4× slower"))
		expect(drawn).toContain(palette.worked("2.3× faster"))
		expect(drawn).toContain(palette.context("-14%"))
		expect(drawn).toContain(palette.context("recorded"))
		expect(drawn).toContain(
			palette.typeable("essence test --bench --update"),
		)
	})

	it("says that a time past the band was accepted", () => {
		let [, , row] = renderBenchmarks(
			runOf([
				{
					name: "reads",
					time: 2_000,
					baseline: 1_000,
					status: "written",
				},
			]),
			contextOf(),
		)

		expect(row).toBe(
			"    ✓ reads   2.00 µs   1.00 µs  2.0× slower, recorded",
		)
	})

	it("draws no bar for a benchmark that stands alone", () => {
		expect(
			renderBenchmarks(
				runOf([{ name: "reads", time: 2_000, baseline: 2_000 }]),
				contextOf(),
			),
		).toEqual([
			"  Benchmark  This run  Baseline  Change",
			"  /Store.es",
			"    ✓ reads   2.00 µs   2.00 µs      0%",
			"",
			"  A change from -20% to +25% counts as noise.",
		])
	})

	it("gives a long name a line of its own rather than cutting it", () => {
		let long = "writes a hundred Dictionaries from one that is shared"
		let run = runOf([
			...["a", "b", "c", "d"].map((name) => ({ name, time: 1_000 })),
			{ name: long, time: 2_000 },
		])
		let lines = renderBenchmarks(run, contextOf({ width: 60 }))

		expect(lines).toContain(`    ✓ ${long}`)
		expect(lines[lines.indexOf(`    ✓ ${long}`) + 1]).toMatch(
			/^ +2\.00 µs +– +recorded/,
		)
		expect(
			lines.filter((line) => /✓ [abcd] +1\.00 µs/.test(line)),
		).toHaveLength(4)
	})

	it("stacks every row once many names are too long", () => {
		let names = ["one", "two"].map(
			(word) => `reads every entry of the Dictionary ${word}`,
		)
		let lines = renderBenchmarks(
			runOf(
				[...names, "short"].map((name) => ({
					name,
					time: 30_000,
					baseline: 30_000,
				})),
			),
			contextOf({ width: 50 }),
		)

		expect(lines).toContain("    ✓ short")
		expect(lines.every((line) => line.length <= 50)).toBe(true)
	})

	it("fits 60 columns, and reads without Unicode", () => {
		for (let unicode of [true, false]) {
			let lines = renderBenchmarks(
				runOf(entries),
				contextOf({ width: 60, unicode }),
			)

			expect(lines.filter((line) => line.length > 60)).toEqual([])
		}

		expect(
			renderBenchmarks(
				runOf(entries),
				contextOf({ width: 100, unicode: false }),
			)[4],
		).toBe(
			"      x counts   95.00 µs  67.80 µs  1.4× slower  ###### ###### ######",
		)
	})

	it("keeps the fastest of them visible where the scale starts", () => {
		let lines = renderBenchmarks(
			runOf([
				{ name: "a", time: 1_000 },
				{ name: "b", time: 100_000 },
			]),
			contextOf(),
		)

		expect(lines[2]).toMatch(/recorded {2}▏$/)
		expect(lines[3]).toMatch(/recorded {2}██████ ██████$/)
	})

	it("has a line for each row of a table", () => {
		let rows = [0, 1].map((row) => ({
			suite: "sorts",
			name: "sorts",
			row,
			time: 2_000 + row,
		}))

		expect(renderBenchmarks(runOf(rows), contextOf()).slice(2, 5)).toEqual([
			"    sorts",
			expect.stringMatching(/^ {6}✓ row 1 +2\.00 µs/),
			expect.stringMatching(/^ {6}✓ row 2 +2\.00 µs/),
		])
	})

	it("takes the place of the tree's lines, under every reporter", () => {
		let run = runOf(entries)
		let context = contextOf()

		expect(renderTestTree(run, context)).toEqual([])
		expect(
			renderTestFiles(run, context, { heading: "essence test" }),
		).toEqual({
			rows: [
				"  essence test · 1 file",
				"",
				"    ✗ /Store.es  4 passed · 1 failed",
			],
			trees: [],
		})
	})

	it("leaves a benchmark whose body failed to the tree", () => {
		let run = collectTestRun([
			...eventsOf([{ name: "reads", time: 1_000 }]),
			{
				schema: 1,
				kind: "test-start",
				id: "/Store.es/counts",
				name: "counts",
				suitePath: [],
				module: "/Store.es",
				row: null,
			},
			{
				schema: 1,
				kind: "test-fail",
				id: "/Store.es/counts",
				name: "counts",
				duration: 1,
				expectations: 1,
				failures: [],
				error: null,
			},
		])

		expect(renderTestTree(run, contextOf())).toEqual([
			"  /Store.es",
			"    ✗ counts",
		])
		expect(renderBenchmarks(run, contextOf()).join("\n")).not.toContain(
			"counts",
		)
	})

	it("has nothing to say of a run that measured nothing", () => {
		expect(
			renderBenchmarks(
				runOf([{ name: "adds", time: null }]),
				contextOf(),
			),
		).toEqual([])
	})
})

describe("a baseline from elsewhere", () => {
	const server = {
		machine: "Intel Xeon 8370C (linux x64)",
		runtime: "Bun 1.4.5",
	}
	const foreign: Array<Entry> = [
		{ name: "reads", time: 1_800, baseline: 1_000, from: server },
		{
			name: "counts",
			time: 5_000,
			baseline: 1_000,
			from: server,
			status: "regressed",
		},
		{
			name: "sets",
			time: 1_000,
			baseline: 1_000,
			from: { ...here, runtime: "Bun 1.4.4" },
		},
		{ name: "walks", time: 1_000, baseline: 1_000, from: here },
		{ name: "prints", time: 1_000, baseline: 1_000 },
	]

	it("is marked, and the mark is explained under the table", () => {
		expect(renderBenchmarks(runOf(foreign), contextOf())).toEqual([
			"  Benchmark   This run   Baseline       Change  1 µs",
			"  /Store.es",
			"    ✓ reads    1.80 µs  1.00 µs ¹         +80%  █▌",
			"    ✗ counts   5.00 µs  1.00 µs ¹  5.0× slower  ████▎",
			"    ✓ sets     1.00 µs  1.00 µs ²           0%  ▏",
			"    ✓ walks    1.00 µs  1.00 µs             0%  ▏",
			"    ✓ prints   1.00 µs  1.00 µs             0%  ▏",
			"",
			"  A change from -20% to +25% counts as noise.",
			"  ¹ from another machine: Intel Xeon 8370C (linux x64)",
			"  ² from another version: Bun 1.4.4",
			"  Against a baseline from elsewhere, only over 4× slower fails.",
			"  The bars are on a log scale: each step is 10× the time.",
			"  To record the times of this machine instead, run",
			"  essence test --bench --update",
		])
	})

	it("is not marked where it is from here or does not say", () => {
		let lines = renderBenchmarks(runOf(foreign.slice(3)), contextOf())

		expect(lines.slice(2, 4)).toEqual([
			"    ✓ walks    1.00 µs   1.00 µs      0%  ▏",
			"    ✓ prints   1.00 µs   1.00 µs      0%  ▏",
		])
		expect(lines.join("\n")).not.toContain("elsewhere")
	})

	it("is not marked once an update has replaced it", () => {
		let lines = renderBenchmarks(
			runOf([
				{
					name: "reads",
					time: 1_100,
					baseline: 1_000,
					from: server,
					status: "written",
				},
			]),
			contextOf(),
		)

		expect(lines).toEqual([
			"  Benchmark  This run  Baseline          Change",
			"  /Store.es",
			"    ✓ reads   1.10 µs   1.00 µs  +10%, recorded",
		])
	})

	it("fits 60 columns, and reads without Unicode", () => {
		let elsewhere = { ...server, runtime: "Bun 1.4.4" }
		let lines = renderBenchmarks(
			runOf([
				{
					name: "reads",
					time: 1_800,
					baseline: 1_000,
					from: elsewhere,
				},
			]),
			contextOf({ width: 60, unicode: false }),
		)

		expect(lines.filter((line) => line.length > 60)).toEqual([])
		expect(lines[2]).toBe(
			"    ✓ reads   1.80 µs  1.00 µs [1]    +80%".replace("✓", "+"),
		)
		expect(lines.join(" ").replaceAll(/\s+/g, " ")).toContain(
			"[1] from another machine and version: Intel Xeon 8370C (linux x64) with Bun 1.4.4",
		)
	})
})

describe("the badge of a run with benchmarks", () => {
	const test: Entry = { name: "adds", time: null }
	const held: Entry = { name: "reads", time: 1_000, baseline: 1_000 }
	const slower: Entry = {
		name: "counts",
		time: 3_000,
		baseline: 1_000,
		status: "regressed",
	}
	const fresh: Entry = { name: "sets", time: 1_000 }
	const wordsOf = (
		run: Array<Entry>,
		recorded = 0,
		hasOtherFailure = false,
	) => testWords(runOf(run), { recorded, hasOtherFailure })

	it("is about benchmarks where nothing else ran", () => {
		expect(wordsOf([held]).worked).toBe("BENCHMARKS PASSED")
		expect(wordsOf([held, fresh], 1).worked).toBe("BENCHMARKS PASSED")
		expect(wordsOf([held, test]).worked).toBe("TESTS PASSED")
		expect(wordsOf([test]).worked).toBe("TESTS PASSED")
		expect(wordsOf([]).lookHere).toBe("NO TESTS RAN")
	})

	it("claims no comparison where baselines were only recorded", () => {
		expect(wordsOf([fresh], 1).worked).toBe("BASELINES RECORDED")
		// A store that could not be written recorded nothing.
		expect(wordsOf([fresh], 0).worked).toBe("BENCHMARKS PASSED")
	})

	it("blames the benchmarks only where nothing else failed", () => {
		expect(wordsOf([slower, held]).failed).toBe("BENCHMARKS FAILED")
		expect(wordsOf([slower, test]).failed).toBe("BENCHMARKS FAILED")
		expect(wordsOf([slower], 0, true).failed).toBe("TESTS FAILED")

		let failing = collectTestRun([
			...eventsOf([slower, test]),
			{
				schema: 1,
				kind: "test-fail",
				id: "/Store.es/adds/",
				name: "adds",
				duration: 1,
				expectations: 1,
				failures: [],
				error: null,
			},
		])

		expect(
			testWords(failing, { recorded: 0, hasOtherFailure: false }).failed,
		).toBe("TESTS FAILED")
	})

	it("stands at the start of the last line", () => {
		let run = runOf([held])
		let { summary } = renderTestReport(run, contextOf(), () => null, {
			verdict: "worked",
			words: testWords(run, { recorded: 0, hasOtherFailure: false }),
		})

		expect(summary).toStartWith("  BENCHMARKS PASSED  1 passed")
	})
})

describe("the same benchmark in several suites", () => {
	const linesOf = (
		run: Array<Entry>,
		options?: Parameters<typeof contextOf>[0],
	) => {
		let lines = renderBenchmarks(runOf(run), contextOf(options))
		let start = lines.indexOf("  The same benchmark in several suites")

		return start === -1 ? [] : lines.slice(start + 1)
	}
	const pair: Array<Entry> = [
		{ suite: "Dictionary", name: "reads", time: 50_000 },
		{ suite: "A List of entries", name: "reads", time: 3_700_000 },
	]

	it("says which suite is faster, and by how much", () => {
		expect(linesOf(pair)).toEqual([
			"    reads  Dictionary is 74× faster than A List of entries",
		])
		// The order in the file does not matter.
		expect(linesOf(pair.toReversed())).toEqual(linesOf(pair))
	})

	it("names no winner within the noise", () => {
		expect(
			linesOf([
				{ suite: "A", name: "reads", time: 1_000 },
				{ suite: "B", name: "reads", time: 1_250 },
			]),
		).toEqual(["    reads  A is about as fast as B"])
		expect(
			linesOf([
				{ suite: "A", name: "reads", time: 1_000 },
				{ suite: "B", name: "reads", time: 1_260 },
			]),
		).toEqual(["    reads  A is 1.3× faster than B"])
	})

	it("holds the fastest of several against each other one", () => {
		let run = [
			{ suite: "Scan-path keys", name: "builds", time: 28_000 },
			{ suite: "Record keys", name: "builds", time: 220 },
			{ suite: "Choice keys", name: "builds", time: 200 },
			...pair,
		]

		expect(linesOf(run)).toEqual([
			"    builds  Choice keys is about as fast as Record keys",
			"            Choice keys is 140× faster than Scan-path keys",
			"    reads   Dictionary is 74× faster than A List of entries",
		])
		expect(linesOf(run, { width: 50 })).toEqual([
			"    builds",
			"      Choice keys is about as fast as Record keys",
			"      Choice keys is 140× faster than Scan-path keys",
			"    reads",
			"      Dictionary is 74× faster than A List of entries",
		])
	})

	it("compares nothing across files, or outside a suite", () => {
		expect(
			linesOf([
				{ suite: "A", name: "reads", time: 1_000 },
				{
					suite: "B",
					name: "reads",
					time: 9_000,
					module: "/Other.es",
				},
				{ name: "reads", time: 9_000 },
			]),
		).toEqual([])
	})

	it("names the file where the run measured several", () => {
		expect(
			linesOf([
				...pair,
				...pair.map((entry) => ({ ...entry, module: "/Other.es" })),
			]),
		).toEqual([
			"  /Store.es",
			"    reads  Dictionary is 74× faster than A List of entries",
			"  /Other.es",
			"    reads  Dictionary is 74× faster than A List of entries",
		])
	})

	it("matches the rows of two tables by what they render as", () => {
		let table = (suite: string, time: number) =>
			["reads 10", "reads 20"].flatMap((name, row) => {
				let id = `/Store.es/${suite}/reads {size}/${row}`
				let head = { schema: 1 as const, id, name }

				return [
					{
						...head,
						kind: "test-start" as const,
						suitePath: [suite, "reads {size}"],
						module: "/Store.es",
						row,
					},
					{
						...head,
						kind: "benchmark" as const,
						module: "/Store.es",
						key: id,
						nanoseconds: time * (row + 1),
						iterations: 1,
						samples: 7,
						baseline: null,
						ratio: null,
						status: "written" as const,
						origin: here,
						baselineOrigin: null,
					},
					{
						...head,
						kind: "test-pass" as const,
						duration: 1,
						expectations: 1,
					},
				]
			})
		let lines = renderBenchmarks(
			collectTestRun([...table("A", 1_000), ...table("B", 3_000)]),
			contextOf(),
		)

		expect(lines.slice(-2)).toEqual([
			"    reads 10  A is 3.0× faster than B",
			"    reads 20  A is 3.0× faster than B",
		])
	})

	it("leaves the outer suites that all are in out of the names", () => {
		let run = runOf(pair)

		for (let test of run.tests) {
			test.suitePath = ["containers", ...test.suitePath]
		}

		expect(renderBenchmarks(run, contextOf()).at(-1)).toBe(
			"    reads  Dictionary is 74× faster than A List of entries",
		)
	})

	it("tells a tool the same as an event", () => {
		expect(compareBenchmarks(runOf(pair))).toEqual([
			{
				schema: 1,
				kind: "benchmark-comparison",
				module: "/Store.es",
				name: "reads",
				row: null,
				fastest: {
					id: "/Store.es/Dictionary/reads/",
					suitePath: ["Dictionary"],
					nanoseconds: 50_000,
				},
				others: [
					{
						id: "/Store.es/A List of entries/reads/",
						suitePath: ["A List of entries"],
						nanoseconds: 3_700_000,
						ratio: 74,
						status: "slower",
					},
				],
			},
		])
	})
})
