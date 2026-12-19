import { closestMatch, printableText } from "@essence-lang/compiler/helpers"
import { rowLabel } from "@essence-lang/compiler/testing"
import {
	nameOfKey,
	relativeKeyOf,
} from "@essence-lang/compiler/testing/identity"

import { shownPath } from "./paths"
import { pluralise, type ReportContext, verdicts } from "./report"
import { filterOption } from "./rerun"
import type { TestFilters } from "./test"
import type { ListedRecord, TestList } from "./testList"
import {
	alignMetadata,
	badgeFor,
	byModule,
	deselectionWord,
	joined,
	linesOfModule,
	type TreeLine,
} from "./testReport"

// What a person reads of `essence test --list`. It is the tree of the report, with the
// text that the filter matched underlined. A line at the end counts what was left out.

const INDENT = "  "

// #region The text that matched

type Range = { start: number; end: number }

// Every place of the filter in a text, with those that overlap as one.
export function rangesOf(text: string, filter: string): Array<Range> {
	let ranges: Array<Range> = []

	if (filter === "") {
		return ranges
	}

	for (
		let start = text.indexOf(filter);
		start !== -1;
		start = text.indexOf(filter, start + 1)
	) {
		let last = ranges.at(-1)
		let end = start + filter.length

		if (last !== undefined && start <= last.end) {
			last.end = end
		} else {
			ranges.push({ start, end })
		}
	}

	return ranges
}

// Draws the matched parts of a text apart from the rest. Each part is escaped on its
// own, since an escape is longer than what it stands for.
export function drawMatches(
	text: string,
	ranges: Array<Range>,
	matched: (text: string) => string,
	paint: (text: string) => string = (text) => text,
): string {
	let drawn = ""
	let position = 0

	for (let { start, end } of ranges) {
		drawn += paint(printableText(text.slice(position, start)))
		drawn += matched(paint(printableText(text.slice(start, end))))
		position = end
	}

	return drawn + paint(printableText(text.slice(position)))
}

// Where the filter matched, for the tests of one file. A match can begin in the name of
// a suite and end in that of a test, so both have a part of it.
type Marks = {
	// In the last of these steps.
	last: (steps: Array<string>) => Array<Range>
	matches: (steps: Array<string>) => boolean
}

function marksOf(
	tests: Array<ListedRecord>,
	{ exact, filter }: TestFilters,
): Marks {
	let byPath = new Map<string, Array<Range>>()
	let keyOf = (steps: Array<string>): string => JSON.stringify(steps)
	let add = (steps: Array<string>, ranges: Array<Range>): void => {
		let start = 0

		for (let [index, step] of steps.entries()) {
			let end = start + step.length
			let key = keyOf(steps.slice(0, index + 1))
			let held = byPath.get(key) ?? []

			held.push(
				...ranges.flatMap((range) => {
					let from = Math.max(range.start, start)
					let to = Math.min(range.end, end)

					return from < to
						? [{ start: from - start, end: to - start }]
						: []
				}),
			)
			byPath.set(key, held)
			// The steps are joined by one `/`.
			start = end + 1
		}
	}

	for (let test of filter === null ? [] : tests) {
		let suites =
			test.row === null ? test.suitePath : test.suitePath.slice(0, -1)
		let key = relativeKeyOf(test.id)

		// The key of a test names it whole.
		if (key === filter) {
			let steps = [...suites, nameOfKey(key, test.row)]
			let length = steps.join("/").length

			add(steps, [{ start: 0, end: length }])

			continue
		}

		for (let name of exact
			? []
			: new Set([test.template, test.name ?? test.template])) {
			let steps = [...suites, name]

			add(steps, rangesOf(steps.join("/"), filter!))
		}
	}

	let rangesAt = (steps: Array<string>): Array<Range> =>
		merged(byPath.get(keyOf(steps)) ?? [])

	return {
		last: rangesAt,
		matches: (steps) =>
			steps.some(
				(_, index) => rangesAt(steps.slice(0, index + 1)).length,
			),
	}
}

// Two tests of a suite can mark different parts of its name.
function merged(ranges: Array<Range>): Array<Range> {
	let all: Array<Range> = []

	for (let range of ranges.toSorted(
		(left, right) => left.start - right.start,
	)) {
		let last = all.at(-1)

		if (last !== undefined && range.start <= last.end) {
			last.end = Math.max(last.end, range.end)
		} else {
			all.push({ ...range })
		}
	}

	return all
}

// #endregion

// #region The tree

function isListed(
	{ state }: ListedRecord,
	{ verbose }: ReportContext,
): boolean {
	return state !== "deselected" || verbose
}

function suitesOf({ row, suitePath }: ListedRecord): Array<string> {
	return row === null ? suitePath : suitePath.slice(0, -1)
}

function lineOf(
	[test, ...others]: Array<ListedRecord>,
	written: string,
	{ palette, theme }: ReportContext,
): TreeLine {
	let { benchmark, focused, reason, state } = test!
	let count =
		others.length === 0
			? ""
			: palette.context(pluralise(others.length + 1, "row"))
	let joinedWith = (...parts: Array<string>): string =>
		joined([count, ...parts], { palette, theme } as ReportContext)

	switch (state) {
		case "selected":
			return {
				label: `${palette.chrome(theme.symbols.bullet)} ${written}`,
				metadata: joinedWith(
					benchmark ? palette.context("benchmark") : "",
					focused ? palette.context("focused") : "",
				),
			}
		case "undecided":
			return {
				label: `${palette.chrome(theme.symbols.bullet)} ${written}`,
				metadata: joinedWith(
					palette.context("may match once a run fills in its name"),
				),
				isProse: true,
			}
		case "skipped":
			return {
				label: `${palette.context(theme.symbols.skip)} ${written}`,
				metadata: joinedWith(
					palette.context(`skipped: ${reason ?? "no reason given"}`),
				),
				isProse: true,
			}
		case "deselected":
			return {
				label: `${palette.context(theme.symbols.skip)} ${written}`,
				metadata: joinedWith(palette.context(deselectionWord(reason))),
			}
	}
}

// The tree of the list. The files that did not compile come last, next to their errors.
export function renderList(
	{ tests }: TestList,
	broken: Array<string>,
	filters: TestFilters,
	context: ReportContext,
): Array<string> {
	let { palette, terminal, theme } = context

	return alignMetadata(
		[
			...[...byModule(tests)].flatMap(([module, its]) =>
				linesOfFile(module, its, filters, context),
			),
			...broken.map((file) => ({
				label: `${INDENT}${palette.failed(theme.symbols.fail)} ${palette.path(shownPath(file))}`,
				metadata: palette.failed("did not compile"),
				isProse: true,
			})),
		],
		terminal.width,
	)
}

function linesOfFile(
	module: string,
	tests: Array<ListedRecord>,
	filters: TestFilters,
	context: ReportContext,
): Array<TreeLine> {
	let { palette } = context
	let marks = marksOf(
		tests.filter(({ state }) => state !== "deselected"),
		filters,
	)
	let draw = (steps: Array<string>, state: ListedRecord["state"]): string =>
		drawMatches(
			steps.at(-1) ?? "",
			marks.last(steps),
			palette.matched,
			state === "skipped" || state === "deselected"
				? palette.context
				: undefined,
		)

	return linesOfModule(module, tests, context, {
		isListed,
		heading: (suites) =>
			drawMatches(
				suites.at(-1) ?? "",
				marks.last(suites),
				palette.matched,
				palette.strong,
			),
		// A row is shown where only its own name matched, so that the match is seen.
		isFolded: ([first, ...others], { verbose }) =>
			!verbose &&
			first !== undefined &&
			first.row !== null &&
			isListed(first, context) &&
			others.every(({ state }) => state === first.state) &&
			(filters.filter === null ||
				filters.exact ||
				first.state === "undecided" ||
				marks.matches([...suitesOf(first), first.template])),
		tableLine: (rows) =>
			lineOf(
				rows,
				draw(
					[...suitesOf(rows[0]!), rows[0]!.template],
					rows[0]!.state,
				),
				context,
			),
		testLine: (test) => {
			let name = test.name ?? test.template
			// A row stands under its template, which says the rest.
			let label = rowLabel({ ...test, name })

			return lineOf(
				[test],
				label ?? draw([...suitesOf(test), name], test.state),
				context,
			)
		},
	})
}

// #endregion

// #region What is said of it

// Says what is likely wrong with a filter or a tag that picked nothing.
export function renderHints(
	{ matched, tests }: TestList,
	{ exact, filter }: TestFilters,
	{ isWhole, tags }: { tags: Array<string>; isWhole: boolean },
	{ palette, theme }: ReportContext,
): Array<string> {
	let known = [...new Set(tests.flatMap((test) => test.tags))]
	let warn = (claim: string, meant: string | null): string =>
		[
			`${INDENT}${palette.lookHere(theme.symbols.warning)} ${palette.context(claim)}`,
			...(meant === null
				? []
				: [
						`${palette.chrome(theme.symbols.bullet)} ${palette.context("did you mean")} ${palette.typeable(meant)}${palette.context("?")}`,
					]),
		].join(" ")
	let hints = tags
		.filter((tag) => !known.includes(tag))
		.map((tag) =>
			warn(
				`no ${isWhole ? "" : "listed "}test carries tag "${tag}"`,
				closestMatch(tag, known),
			),
		)

	if (
		filter !== null &&
		matched === 0 &&
		!tests.some(({ state }) => state === "undecided")
	) {
		let meant = closestName(tests, filter, exact)

		hints.push(
			warn(
				`no ${isWhole ? "" : "listed "}test ${exact ? "is called" : "matches"} "${printableText(filter)}"`,
				meant === null ? null : filterOption(meant).join(" "),
			),
		)
	}

	return hints
}

// The text in the names that is closest to a filter which is in none of them.
export function closestName(
	tests: Array<ListedRecord>,
	filter: string,
	exact: boolean,
): string | null {
	if (exact) {
		return closestMatch(
			filter,
			tests.map(({ id }) => relativeKeyOf(id)),
		)
	}

	let paths = new Set(
		tests.flatMap((test) =>
			[test.template, ...(test.name === null ? [] : [test.name])].map(
				(name) => [...suitesOf(test), name].join("/"),
			),
		),
	)
	let lower = filter.toLowerCase()
	let parts = new Set<string>()
	let words = filter.split(/\s+/).length

	for (let path of paths) {
		let at = path.toLowerCase().indexOf(lower)

		// A filter is matched as it is typed, also its capitals.
		if (at !== -1) {
			return path.slice(at, at + filter.length)
		}

		// As many words in a row as the filter has. A part of a suite's path has a
		// slash in it.
		for (let text of filter.includes("/") ? [path] : path.split("/")) {
			let each = text.split(" ")

			for (let first = 0; first + words <= each.length; first++) {
				parts.add(each.slice(first, first + words).join(" "))
			}
		}
	}

	return closestMatch(
		filter,
		[...parts].filter(
			(part) => Math.abs(part.length - filter.length) <= filter.length,
		),
	)
}

export function renderListSummary(
	{ tests }: TestList,
	context: ReportContext,
	{ hasCrashed, notCompiled }: { hasCrashed: boolean; notCompiled: number },
): string {
	let { palette } = context
	let count = (state: ListedRecord["state"], reason?: string): number =>
		tests.filter(
			(test) =>
				test.state === state &&
				(reason === undefined || test.reason === reason),
		).length
	let selected = count("selected")
	let ifAny = (number: number, words: string): string =>
		number === 0 ? "" : palette.context(`${number} ${words}`)
	let parts = [
		selected === 0
			? ""
			: `${palette.measure(`${selected}`)} of ${pluralise(tests.length, "test")} selected`,
		ifAny(count("undecided"), "may match"),
		notCompiled === 0
			? ""
			: palette.failed(
					`${pluralise(notCompiled, "file")} did not compile`,
				),
		ifAny(count("skipped"), "skipped"),
		...["not-focused", "filter", "tag", "bench"].map((reason) =>
			ifAny(count("deselected", reason), deselectionWord(reason)),
		),
	]
	let verdict =
		notCompiled > 0
			? ("failed" as const)
			: selected === 0
				? ("lookHere" as const)
				: null

	return `${INDENT}${badgeFor(
		verdict,
		context,
		hasCrashed ? verdicts.crash : verdicts.list,
	)}${joined(parts, context)}`
}

// #endregion
