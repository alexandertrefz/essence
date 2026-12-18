import { printableText } from "@essence-lang/compiler/helpers"
import {
	type BenchmarkRecord,
	differenceOf,
	ELSEWHERE_RATIO,
	formatNanoseconds,
	formatTimes,
	IMPROVEMENT_RATIO,
	REGRESSION_RATIO,
	rowLabel,
	type TestRecord,
	testDisplayPath,
	type TestRun,
} from "@essence-lang/compiler/testing"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import { wrap } from "./help"
import { bar, columns, padEnd, visibleLength, widest } from "./layout"
import { shownPath } from "./paths"
import {
	pluralise,
	type ReportContext,
	type VerdictWords,
	verdicts,
} from "./report"
import {
	byModule,
	indentAt,
	isMeasured,
	suiteHeadings,
	symbolFor,
} from "./testReport"
import type { Theme } from "./theme"

// What `essence test --bench` says of its benchmarks: the badge, the table of their
// times, and how the suites that hold the same one compare. The runner has judged
// each time against its baseline already. Here it is only shown.

const INDENT = "  "
const GAP = 2

type Measured = TestRecord & { benchmark: BenchmarkRecord }

// #region The badge

// The words of the badge. A run where only benchmarks ran is about benchmarks, and
// so is one that nothing but a slower benchmark fails.
export function testWords(
	{ tests }: TestRun,
	{
		recorded,
		hasOtherFailure,
	}: {
		// How many baselines the run wrote.
		recorded: number
		// Whether something fails the run that is not a test.
		hasOtherFailure: boolean
	},
): VerdictWords {
	let ran = tests.filter(
		({ state }) => state === "passed" || state === "failed",
	)
	let failed = ran.filter(({ state }) => state === "failed")
	let isAboutBenchmarks = ran.length > 0 && ran.every(isMeasured)

	return {
		...verdicts.test,
		...(isAboutBenchmarks
			? {
					// With no baseline to hold them to, nothing was compared.
					worked:
						recorded === ran.length
							? "BASELINES RECORDED"
							: "BENCHMARKS PASSED",
				}
			: {}),
		...(failed.length > 0 && failed.every(isMeasured) && !hasOtherFailure
			? { failed: "BENCHMARKS FAILED" }
			: {}),
	}
}

// #endregion

// #region The table

// The times of one column, with their decimal points and their units in line.
function timeCells(
	times: Array<number | null>,
	{ symbols }: Theme,
): Array<string> {
	let parts = times.map((time) => {
		let [number = "", unit = ""] =
			time === null ? [symbols.skip] : formatNanoseconds(time).split(" ")
		let [whole = "", decimals] = number.split(".")

		return {
			whole,
			decimals: decimals === undefined ? "" : `.${decimals}`,
			unit,
		}
	})
	let decimals = widest(parts.map((part) => part.decimals))
	let units = widest(parts.map(({ unit }) => unit))

	return parts.map(
		(part) =>
			`${part.whole}${padEnd(part.decimals, decimals)} ${padEnd(part.unit, units)}`,
	)
}

function percentOf(ratio: number): string {
	let percent = Math.round((ratio - 1) * 100)

	return `${percent > 0 ? "+" : ""}${percent}%`
}

// How far a time is from its baseline. Within the band it is a percentage, and past
// it a verdict in words, so the two differ without colour too.
function changeCell(
	{ ratio, status }: BenchmarkRecord,
	{ palette }: ReportContext,
): string {
	if (ratio === null) {
		return palette.context("recorded")
	}

	if (status === "matched") {
		return palette.context(percentOf(ratio))
	}

	let words =
		ratio > 1
			? `${formatTimes(ratio)} slower`
			: `${formatTimes(1 / ratio)} faster`

	// A time within the band is only recorded to say where it is from.
	if (ratio <= REGRESSION_RATIO && ratio >= IMPROVEMENT_RATIO) {
		words = percentOf(ratio)
	}

	switch (status) {
		case "regressed":
			return palette.failed(words)
		case "improved":
			return palette.worked(words)
		case "written":
			return palette.context(`${words}, recorded`)
	}
}

// The scale of the bars, in powers of ten. A bar has one step for each power, so
// the steps can be counted, and the axis over them names where each one starts.
type Scale = { low: number; high: number; pitch: number }

// The cells from one step to the next. At the widest, each has room for its name.
const WIDEST_PITCH = 7
const LEAST_PITCH = 3

function rangeOf(times: Array<number>): { low: number; high: number } {
	let low = Math.floor(Math.log10(Math.min(...times)))

	return {
		low,
		high: Math.max(low + 1, Math.ceil(Math.log10(Math.max(...times)))),
	}
}

function barWidth({ low, high, pitch }: Scale): number {
	return (high - low) * pitch - 1
}

function stepsOf({ low, high }: Scale): Array<number> {
	return Array.from({ length: high - low }, (_, index) => low + index)
}

// The names of the steps, over every one of them or over every second, third and
// so on, where they would touch.
function axis(scale: Scale): string {
	let names = stepsOf(scale).map((power) =>
		formatNanoseconds(10 ** power).replace(".00", ""),
	)
	let every = Math.ceil((widest(names) + 1) / scale.pitch)

	return names
		.filter((_, index) => index % every === 0)
		.map((name) => padEnd(name, every * scale.pitch))
		.join("")
		.trimEnd()
}

function logBar(time: number, scale: Scale, theme: Theme): string {
	let length = scale.pitch - 1
	let steps = stepsOf(scale).map((power) =>
		padEnd(bar(theme, Math.log10(time) - power, length), length),
	)
	let drawn = steps.join(" ").trimEnd()

	// The least time may be where the scale starts, and still gets a mark.
	return drawn === ""
		? (theme.symbols.barPartials[0] ?? theme.symbols.bar)
		: drawn
}

type Layout = {
	// How wide the column of the names is.
	names: number
	// Whether every name has a line of its own, over its numbers.
	isStacked: boolean
	// Null where there are no bars.
	scale: Scale | null
}

// A few long names may each take a line of their own. Where it would be more than
// one in this many, all of them do, so that the rows stay alike.
const LONG_NAMES = 4

// Fits the names and the bars beside the numbers. A name is never cut, and the bars
// go before the names have to stand apart.
function fit(
	names: Array<number>,
	times: Array<number>,
	// What is left beside the numbers.
	room: number,
): Layout {
	let widestName = Math.max(...names)
	let holds = (width: number): boolean =>
		names.filter((name) => name > width).length * LONG_NAMES <= names.length
	// A single bar has nothing to be compared with.
	let range = times.length < 2 ? null : rangeOf(times)

	if (range !== null) {
		for (let pitch = WIDEST_PITCH; pitch >= LEAST_PITCH; pitch -= 1) {
			let scale = { ...range, pitch }
			let left = room - GAP - barWidth(scale)

			if (left >= widestName || (pitch === LEAST_PITCH && holds(left))) {
				return {
					names: Math.min(widestName, left),
					isStacked: false,
					scale,
				}
			}
		}
	}

	return {
		names: Math.max(0, Math.min(widestName, room)),
		isStacked: !holds(room),
		scale: null,
	}
}

// Every benchmark the run measured, under its file and its suites as in the tree.
// Empty where it measured none.
export function renderBenchmarks(
	run: TestRun,
	context: ReportContext,
): Array<string> {
	let { palette, terminal, theme } = context
	let tests = [...byModule(run.tests.filter(isMeasured)).values()].flat()

	if (tests.length === 0) {
		return []
	}

	let results = tests.map(({ benchmark }) => benchmark)
	let origins = foreignOrigins(results, theme)
	let times = results.map(({ nanoseconds }) => nanoseconds)
	let names = tests.map((test) => nameCell(test, context))
	let numbers = [
		["This run", ...timeCells(times, theme).map(palette.measure)],
		[
			"Baseline",
			...timeCells(
				results.map(({ baseline }) => baseline),
				theme,
			).map((time, index) =>
				palette.context(`${time}${origins.marks[index]}`),
			),
		],
		["Change", ...results.map((result) => changeCell(result, context))],
	]
	let title = `${INDENT}Benchmark`
	let layout = fit(
		[title, ...names].map(visibleLength),
		times,
		terminal.width -
			numbers.reduce((sum, cells) => sum + GAP + widest(cells), 0),
	)
	let { scale } = layout
	let standsApart = (name: string): boolean =>
		visibleLength(name) > layout.names ||
		(layout.isStacked && name !== title)
	let bars =
		scale === null
			? []
			: [
					axis(scale),
					...times.map((time) =>
						palette.bar(logBar(time, scale, theme)),
					),
				]
	let [header = "", ...rows] = columns(
		[title, ...names].map((name, row) => [
			standsApart(name) ? "" : name,
			...numbers.map((cells) => cells[row] ?? ""),
			...(scale === null ? [] : [bars[row] ?? ""]),
		]),
		{ gap: GAP, least: [layout.names], alignEnd: [1, 2, 3] },
	)
	let headings = headingsOf(tests, context)

	return [
		palette.context(header),
		...rows.flatMap((row, index) => {
			let name = names[index] ?? ""

			return [
				...(headings[index] ?? []),
				...(standsApart(name) ? [name] : []),
				row,
			]
		}),
		...renderLegend(results, origins, scale !== null, context),
		...renderComparisons(run, context),
	]
}

function nameCell(test: Measured, context: ReportContext): string {
	return `${indentAt(test.suitePath.length)}${symbolFor(test, context)} ${
		rowLabel(test) ?? printableText(test.name)
	}`
}

// The headings over each test. The first of a file has the file's, and each has
// those of the suites that the test before it was not in.
function headingsOf(
	tests: Array<Measured>,
	context: ReportContext,
): Array<Array<string>> {
	return [...byModule(tests)].flatMap(([module, held]) =>
		held.map((test, index) => [
			...(index === 0
				? [`${INDENT}${context.palette.path(module)}`]
				: []),
			...suiteHeadings(
				held[index - 1]?.suitePath ?? [],
				test.suitePath,
				context,
			),
		]),
	)
}

// The baselines that were recorded elsewhere. Each such place has a mark, which stands
// after its times and before its name under the table. So a table without any has no
// mark and no column for one.
type Origins = { marks: Array<string>; places: Array<string> }

function foreignOrigins(
	results: Array<BenchmarkRecord>,
	{ unicode }: Theme,
): Origins {
	let places: Array<string> = []
	let found = results.map((result) => {
		let difference = differenceOf(result)
		let { baselineOrigin } = result

		// One that this run replaced is from here now.
		if (
			difference === null ||
			baselineOrigin === null ||
			result.status === "written"
		) {
			return null
		}

		let { machine, runtime } = baselineOrigin
		let place = !difference.runtime
			? `another machine: ${machine}`
			: !difference.machine
				? `another version: ${runtime}`
				: `another machine and version: ${machine} with ${runtime}`

		if (!places.includes(place)) {
			places.push(place)
		}

		return places.indexOf(place)
	})
	let markOf = (index: number): string => markNumber(index + 1, unicode)
	let width = widest(places.map((_, index) => markOf(index)))

	return {
		marks: found.map((index) =>
			places.length === 0
				? ""
				: ` ${padEnd(index === null ? "" : markOf(index), width)}`,
		),
		places: places.map((place, index) => `${markOf(index)} from ${place}`),
	}
}

function markNumber(number: number, unicode: boolean): string {
	return unicode
		? [...String(number)]
				.map((digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)])
				.join("")
		: `[${number}]`
}

// How to read the table. The band is the runner's own.
function renderLegend(
	results: Array<BenchmarkRecord>,
	{ places }: Origins,
	hasBars: boolean,
	{ palette, terminal }: ReportContext,
): Array<string> {
	let improved = results.filter(({ status }) => status === "improved").length
	let notes = [
		...(results.some(
			(result) => result.ratio !== null && differenceOf(result) === null,
		)
			? [
					`A change from ${percentOf(IMPROVEMENT_RATIO)} to ${percentOf(
						REGRESSION_RATIO,
					)} counts as noise.`,
				]
			: []),
		...places,
		...(places.length === 0
			? []
			: [
					`Against a baseline from elsewhere, only over ${ELSEWHERE_RATIO}× slower fails.`,
				]),
		...(hasBars
			? ["The bars are on a log scale: each step is 10× the time."]
			: []),
	]
		.flatMap((note) =>
			wrap(note, terminal.width - GAP, INDENT).map((line, index) =>
				index === 0 ? line : `${INDENT}${line}`,
			),
		)
		.map((line) => palette.context(line))
	let hint =
		improved === 0
			? places.length === 0
				? []
				: [
						`${INDENT}${palette.context(
							"To record the times of this machine instead, run",
						)}`,
						`${INDENT}${palette.typeable("essence test --bench --update")}`,
					]
			: [
					`${INDENT}${palette.context(
						`${pluralise(improved, "benchmark")} got faster. To hold ${
							improved === 1 ? "it" : "them"
						} to the new time, run`,
					)}`,
					`${INDENT}${palette.typeable("essence test --bench --update")}`,
				]
	let lines = [...notes, ...hint]

	return lines.length === 0 ? [] : ["", ...lines]
}

// #endregion

// #region The same benchmark in several suites

type Comparison = Extract<TestEvent, { kind: "benchmark-comparison" }>

// A table's rows share a last step, which is the table's name and not a suite.
function suitesOf({ row, suitePath }: TestRecord): Array<string> {
	return row === null ? suitePath : suitePath.slice(0, -1)
}

// The benchmarks that several suites of one file hold under one name, each with the
// fastest first. Two files may use a name for different things, so nothing is
// compared across them.
export function compareBenchmarks({ tests }: TestRun): Array<Comparison> {
	let groups = new Map<string, Array<Measured>>()

	for (let test of tests.filter(isMeasured)) {
		// Outside every suite there is nothing to call it by.
		if (suitesOf(test).length === 0) {
			continue
		}

		let key = JSON.stringify([test.module, test.name, rowLabel(test)])
		let group = groups.get(key)

		if (group === undefined) {
			groups.set(key, [test])
		} else {
			group.push(test)
		}
	}

	return [...groups.values()].flatMap((group): Array<Comparison> => {
		let suites = new Set(
			group.map((test) => JSON.stringify(suitesOf(test))),
		)
		let [fastest, ...others] = group.toSorted(
			(one, other) =>
				one.benchmark.nanoseconds - other.benchmark.nanoseconds,
		)

		// Rows of one table may render alike, and then no suite has one answer.
		if (
			fastest === undefined ||
			others.length === 0 ||
			suites.size < group.length
		) {
			return []
		}

		return [
			{
				schema: 1,
				kind: "benchmark-comparison",
				module: fastest.module,
				name: fastest.name,
				row: rowLabel(fastest) === null ? null : fastest.row,
				fastest: comparedOf(fastest),
				others: others.map((test) => {
					let ratio =
						test.benchmark.nanoseconds /
						fastest.benchmark.nanoseconds

					return {
						...comparedOf(test),
						ratio,
						status: ratio > REGRESSION_RATIO ? "slower" : "similar",
					}
				}),
			},
		]
	})
}

function comparedOf(test: Measured): Comparison["fastest"] {
	return {
		id: test.id,
		suitePath: suitesOf(test),
		nanoseconds: test.benchmark.nanoseconds,
	}
}

// The suites by name, without the outer ones that they all are in.
function suiteNames(paths: Array<Array<string>>): Array<string> {
	let [first = []] = paths
	let most = Math.min(...paths.map((path) => path.length)) - 1
	let shared = 0

	while (
		shared < most &&
		paths.every((path) => path[shared] === first[shared])
	) {
		shared += 1
	}

	return paths.map((path) => testDisplayPath(path.slice(shared)))
}

// A sentence for each suite but the fastest. Within the band that a baseline may
// move in, it names no winner.
function sentencesOf(
	{ fastest, others }: Comparison,
	{ palette }: ReportContext,
): Array<string> {
	let [winner = "", ...losers] = suiteNames(
		[fastest, ...others].map(({ suitePath }) => suitePath),
	).map(palette.strong)

	return others.map(({ ratio, status }, index) =>
		status === "similar"
			? `${winner} is about as fast as ${losers[index]}`
			: `${winner} is ${palette.measure(
					`${formatTimes(ratio)} faster`,
				)} than ${losers[index]}`,
	)
}

function renderComparisons(
	run: TestRun,
	context: ReportContext,
): Array<string> {
	let { palette, terminal } = context
	let comparisons = compareBenchmarks(run)

	if (comparisons.length === 0) {
		return []
	}

	// The table names the file already, unless it has several.
	let hasFiles =
		new Set(run.tests.filter(isMeasured).map(({ module }) => module)).size >
		1
	let blocks = comparisons.map((comparison, index) => ({
		heading:
			hasFiles && comparison.module !== comparisons[index - 1]?.module
				? [
						`${INDENT}${palette.path(
							comparison.module === null
								? "(no module)"
								: shownPath(comparison.module),
						)}`,
					]
				: [],
		name: `${indentAt(0)}${printableText(comparison.name)}${
			comparison.row === null ? "" : ` (row ${comparison.row + 1})`
		}`,
		sentences: sentencesOf(comparison, context),
	}))
	let names = widest(blocks.map(({ name }) => name))
	let isStacked =
		names + GAP + widest(blocks.flatMap(({ sentences }) => sentences)) >
		terminal.width

	return [
		"",
		`${INDENT}${palette.context("The same benchmark in several suites")}`,
		...blocks.flatMap(({ heading, name, sentences }) => [
			...heading,
			...(isStacked
				? [name, ...sentences.map((line) => `${indentAt(1)}${line}`)]
				: columns(
						sentences.map((line, index) => [
							index === 0 ? name : "",
							line,
						]),
						{ least: [names] },
					)),
		]),
	]
}

// #endregion
