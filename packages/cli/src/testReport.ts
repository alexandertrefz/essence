import { Source } from "@essence-lang/ariadne"
import { renderDiagnostic } from "@essence-lang/compiler/diagnostics/render"
import { printableText } from "@essence-lang/compiler/helpers"
import { canonicalPath } from "@essence-lang/compiler/modules"
import {
	benchmarkHelps,
	benchmarkNotes,
	type BenchmarkRecord,
	type FocusedTest,
	focusedTestsDiagnostic,
	type PropertyRecord,
	propertyNotes,
	rowLabel,
	type TestRecord,
	type TestRun,
	testDisplayPath,
	testFailureDiagnostic,
	testTitle,
} from "@essence-lang/compiler/testing"

import type { TestReporter } from "./args"
import { diagnosticOptions } from "./diagnosticFormats"
import { cellsOf, columns, spread, visibleLength, widest } from "./layout"
import { shortestPaths, shownPath } from "./paths"
import type { ReportContext } from "./report"
import {
	formatDuration,
	pluralise,
	renderBatchHeading,
	type VerdictWords,
	verdicts,
} from "./report"
import { createRerun, type RerunOptions } from "./rerun"
import type { Verdict } from "./theme"

// Everything a person reads about a test run, rendered as strings so specs can
// assert on it without a terminal. The fold of the events and the failure
// Diagnostics are the Compiler's, which the Language Server shares.
//
// The Compiler's test-run helpers are re-exported here for the command line.
export {
	type BenchmarkRecord,
	collectBenchmarks,
	collectCorpusChanges,
	collectCoverage,
	collectSnapshots,
	collectTestRun,
	type CoverageSummary,
	emptyCoverage,
	emptyRun,
	type FocusedTest,
	focusedTestsDiagnostic,
	type PropertyRecord,
	readBenchmarks,
	readCorpus,
	readSnapshots,
	type SnapshotRecord,
	type TestCounts,
	type TestRecord,
	type TestRun,
	type TestState,
	testFailureDiagnostic,
	toCoverageJson,
	toLcov,
	writeBenchmarks,
	writeCorpus,
	writeSnapshots,
} from "@essence-lang/compiler/testing"

const INDENT = "  "

// #region The tree

export function moduleLabel(module: string | null): string {
	return module === null ? "(no module)" : shownPath(module)
}

export function symbolFor(test: TestRecord, context: ReportContext): string {
	let { palette, theme } = context

	switch (test.state) {
		case "passed":
			return palette.worked(theme.symbols.pass)
		case "failed":
			return palette.failed(theme.symbols.fail)
		default:
			return palette.context(theme.symbols.skip)
	}
}

export function deselectionWord(reason: string | null): string {
	switch (reason) {
		case "not-focused":
			return "not focused"
		case "tag":
			return "left out by tag"
		case "bench":
			return "only with --bench"
		default:
			return "filtered out"
	}
}

// A line of the tree: a name on the left, and what there is to say about it in a
// column on the right.
export type TreeLine = {
	label: string
	metadata: string
	// Whether the metadata is a sentence. It may be long, so the column is not made
	// wider for it.
	isProse?: boolean
}

// From here on a test says how long it took, in milliseconds. Most tests take less
// than one, and a person starts to notice a wait at about a tenth of a second.
const SLOW_TEST = 100

// A benchmark is run many times to be measured, so its time says nothing of it.
function isSlow({ benchmark, duration }: TestRecord): boolean {
	return benchmark === null && duration >= SLOW_TEST
}

export function joined(
	parts: Array<string>,
	{ palette, theme }: ReportContext,
): string {
	return parts
		.filter((part) => part !== "")
		.join(` ${palette.chrome(theme.symbols.bullet)} `)
}

function skipReason(
	{ reason }: TestRecord,
	{ palette }: ReportContext,
): string {
	return palette.context(`skipped: ${reason ?? "no reason given"}`)
}

function testLine(test: TestRecord, context: ReportContext): TreeLine {
	let { palette } = context
	// A table row whose name does not tell it from its siblings is labelled as
	// a row instead.
	let written = rowLabel(test) ?? printableText(test.name)

	if (test.state !== "passed" && test.state !== "failed") {
		return {
			label: `${symbolFor(test, context)} ${palette.context(written)}`,
			metadata:
				test.state === "skipped"
					? skipReason(test, context)
					: palette.context(deselectionWord(test.reason)),
			isProse: test.state === "skipped",
		}
	}

	return {
		label: `${symbolFor(test, context)} ${written}`,
		metadata: joined(
			[
				// Shown whether the property held or not.
				test.property === null
					? ""
					: palette.context(casesOf(test.property)),
				isSlow(test)
					? palette.lookHere(formatDuration(test.duration))
					: context.verbose
						? palette.context(formatDuration(test.duration))
						: "",
			],
			context,
		),
	}
}

// Whether the benchmark table shows the test. The tree then leaves it out. A
// benchmark whose body failed has no time to show, so it stays in the tree.
export function isMeasured(
	test: TestRecord,
): test is TestRecord & { benchmark: BenchmarkRecord } {
	return (
		test.benchmark !== null &&
		(test.state === "passed" || test.benchmark.status === "regressed")
	)
}

// The cases a property drew, and apart from them the stored counterexamples it
// replayed first. The drawn count stays the same for a `--seed` replay as the
// corpus grows.
function casesOf(property: PropertyRecord): string {
	let drawn = pluralise(property.cases, "case")

	return property.replayed === 0
		? drawn
		: `${drawn} · ${property.replayed} replayed`
}

// Deselected tests are only counted in the summary, unless `--verbose` asks
// for them.
function isListed(test: TestRecord, context: ReportContext): boolean {
	if (test.state === "not-focused" || test.state === "deselected") {
		return context.verbose
	}

	return true
}

function commonPrefix(left: Array<string>, right: Array<string>): number {
	let index = 0

	while (
		index < left.length &&
		index < right.length &&
		left[index] === right[index]
	) {
		index += 1
	}

	return index
}

// What places a test in the tree.
type Placed = Pick<TestRecord, "module" | "suitePath" | "row">

// The tests with the rows of each table test together. A table numbers its rows
// in order, so a number that does not go up starts another table.
function groupRows<Test extends Placed>(
	tests: Array<Test>,
): Array<Array<Test>> {
	let groups: Array<Array<Test>> = []

	for (let test of tests) {
		let group = groups.at(-1)
		let last = group?.at(-1)

		if (
			group !== undefined &&
			last !== undefined &&
			last.row !== null &&
			test.row !== null &&
			test.row > last.row &&
			last.suitePath.length === test.suitePath.length &&
			commonPrefix(last.suitePath, test.suitePath) ===
				test.suitePath.length
		) {
			group.push(test)
		} else {
			groups.push([test])
		}
	}

	return groups
}

// Whether a table is one line. That line can only stand for rows that all ended
// alike. A failed row has something of its own to say, and so do the few rows that
// a filter picked.
function isFolded(rows: Array<TestRecord>, context: ReportContext): boolean {
	let [first] = rows

	return (
		!context.verbose &&
		first !== undefined &&
		first.row !== null &&
		(first.state === "passed" || first.state === "skipped") &&
		rows.every(
			(row) => row.state === first.state && row.reason === first.reason,
		)
	)
}

// A whole table, under its name as it is written. Its time is that of all rows,
// once one of them is slow.
function tableLine(rows: Array<TestRecord>, context: ReportContext): TreeLine {
	let { palette } = context
	let [first] = rows as [TestRecord]
	let hasRun = first.state === "passed"
	let written = printableText(first.suitePath.at(-1) ?? first.name)
	let duration = rows.reduce((total, row) => total + row.duration, 0)

	return {
		label: `${symbolFor(first, context)} ${
			hasRun ? written : palette.context(written)
		}`,
		metadata: joined(
			[
				palette.context(pluralise(rows.length, "row")),
				hasRun ? "" : skipReason(first, context),
				rows.some(isSlow)
					? palette.lookHere(formatDuration(duration))
					: "",
			],
			context,
		),
		isProse: !hasRun,
	}
}

export function renderTestTree(
	run: TestRun,
	context: ReportContext,
): Array<string> {
	return alignMetadata(
		[...byModule(run.tests.filter((test) => !isMeasured(test)))].flatMap(
			([module, tests]) =>
				linesOfModule(module, tests, context, {
					isListed,
					isFolded,
					tableLine,
					testLine,
				}),
		),
		context.terminal.width,
	)
}

// What a tree says of its tests. A run and `--list` each have their own.
export type TreeWords<Test extends Placed> = {
	isListed: (test: Test, context: ReportContext) => boolean
	isFolded: (rows: Array<Test>, context: ReportContext) => boolean
	tableLine: (rows: Array<Test>, context: ReportContext) => TreeLine
	testLine: (test: Test, context: ReportContext) => TreeLine
	// The suites down to the one whose heading this is.
	heading?: (suites: Array<string>) => string
}

// A Module's tests arrive in source order, so a suite heading is printed where
// a test's suite path stops matching the previous one's.
export function linesOfModule<Test extends Placed>(
	module: string,
	tests: Array<Test>,
	context: ReportContext,
	{ heading, isFolded, isListed, tableLine, testLine }: TreeWords<Test>,
): Array<TreeLine> {
	let { palette } = context
	let lines: Array<TreeLine> = []

	if (tests.some((test) => isListed(test, context))) {
		lines.push({ label: `${INDENT}${palette.path(module)}`, metadata: "" })

		let path: Array<string> = []
		let add = (suitePath: Array<string>, line: TreeLine): void => {
			lines.push(
				...suiteHeadings(path, suitePath, context, heading).map(
					(label) => ({ label, metadata: "" }),
				),
			)

			path = suitePath
			lines.push({
				...line,
				label: `${indentAt(suitePath.length)}${line.label}`,
			})
		}

		for (let group of groupRows(tests)) {
			if (isFolded(group, context)) {
				let [first] = group as [Test]

				add(first.suitePath.slice(0, -1), tableLine(group, context))

				continue
			}

			for (let test of group) {
				if (isListed(test, context)) {
					add(test.suitePath, testLine(test, context))
				}
			}
		}
	}

	return lines
}

// The headings of the suites that a test is in and the test before it was not.
export function suiteHeadings(
	previous: Array<string>,
	suitePath: Array<string>,
	{ palette }: ReportContext,
	heading = (suites: Array<string>): string =>
		palette.strong(printableText(suites.at(-1) ?? "")),
): Array<string> {
	let shared = commonPrefix(previous, suitePath)

	return suitePath
		.slice(shared)
		.map(
			(_, index) =>
				`${indentAt(shared + index)}${heading(suitePath.slice(0, shared + index + 1))}`,
		)
}

// The tests of each file, in the order the files were met.
export function byModule<Test extends Pick<TestRecord, "module">>(
	tests: Array<Test>,
): Map<string, Array<Test>> {
	let modules = new Map<string, Array<Test>>()

	for (let test of tests) {
		let key = moduleLabel(test.module)
		let existing = modules.get(key)

		if (existing === undefined) {
			modules.set(key, [test])
		} else {
			existing.push(test)
		}
	}

	return modules
}

export function indentAt(depth: number): string {
	return INDENT.repeat(depth + 2)
}

// Sets the metadata against one right edge. It is as close to the names as the
// widest line lets it be, and never past the window's own.
export function alignMetadata(
	lines: Array<TreeLine>,
	width: number,
): Array<string> {
	let edge = lines.reduce(
		(edge, { label, metadata, isProse = false }) =>
			metadata === "" || isProse
				? edge
				: Math.max(edge, cellsOf(spread(label, metadata, 0))),
		0,
	)

	// A name can have characters that take two cells.
	return lines.map(({ label, metadata }) =>
		spread(
			label,
			metadata,
			Math.min(edge, width) - cellsOf(label) + visibleLength(label),
		),
	)
}

// #endregion

// #region The other reporters

// What lists the tests of a run, where `--reporter` does not say. A tree of all
// tests is the most there is to read, so it has to fit on the screen. `height` is
// null for a pipe, which has no screen to fit on.
export function chooseReporter({
	requested,
	verbose,
	ci,
	rows,
	height,
}: {
	requested: TestReporter | null
	verbose: boolean
	ci: boolean
	// The rows of the report with the tree in it.
	rows: number
	height: number | null
}): TestReporter {
	if (requested !== null) {
		return requested
	}

	// Only the tree has room for what `--verbose` adds.
	if (verbose) {
		return "tree"
	}

	return ci ? "dots" : height === null || rows <= height ? "tree" : "files"
}

// What became of the tests of a file, as the closing line counts them.
function tally(tests: Array<TestRecord>, context: ReportContext): string {
	let { palette } = context
	let count = (
		state: TestRecord["state"],
		word: string,
		paint: (text: string) => string = palette.context,
	): string => {
		let number = tests.filter((test) => test.state === state).length

		return number === 0 ? "" : paint(`${number} ${word}`)
	}
	let duration = tests.reduce((total, test) => total + test.duration, 0)

	return joined(
		[
			count("passed", "passed", (text) => text),
			count("failed", "failed", palette.failed),
			count("skipped", "skipped"),
			count("not-focused", "not focused"),
			count("deselected", "deselected"),
			tests.some(isSlow)
				? palette.lookHere(formatDuration(duration))
				: context.verbose
					? palette.context(formatDuration(duration))
					: "",
		],
		context,
	)
}

// A file as its row shows it: how it ended, or what is drawn while it runs.
type TestFileRow = { fileName: string } & (
	| { tests: Array<TestRecord>; hasCompiled: boolean }
	| { mark: string; detail: string }
)

// How wide the names of the files are. It follows from the names alone, so a row
// drawn while the tests run stands where the report will put it.
export function testFilesLayout(
	fileNames: Array<string>,
	{ theme }: ReportContext,
): number {
	return (
		visibleLength(`${theme.symbols.pass} `) +
		widest(fileNames.map(shownPath))
	)
}

export function renderTestFileRow(
	file: TestFileRow,
	context: ReportContext,
	layout: number,
): string {
	let { palette } = context
	let { detail, mark } =
		"mark" in file ? file : resultOf(file.tests, file.hasCompiled, context)
	let [line = ""] = columns(
		[[`${mark} ${palette.path(shownPath(file.fileName))}`, detail]],
		{ least: [layout] },
	)

	return `${INDENT}${INDENT}${line}`
}

function resultOf(
	tests: Array<TestRecord>,
	hasCompiled: boolean,
	context: ReportContext,
): { mark: string; detail: string } {
	let { palette, theme } = context
	let { fail, pass, skip } = theme.symbols

	if (!hasCompiled) {
		return {
			mark: palette.failed(fail),
			detail: palette.failed("did not compile"),
		}
	}

	let states = new Set(tests.map((test) => test.state))

	return {
		mark: states.has("failed")
			? palette.failed(fail)
			: states.has("passed")
				? palette.worked(pass)
				: palette.context(skip),
		detail:
			tests.length === 0
				? palette.context("no tests")
				: tally(tests, context),
	}
}

// One line for each file. A file with a failed test has its tree below them, since
// the tests beside a failed one help to place it. `trees` is printed apart, so
// that the errors of a file that does not compile can stand between the two.
export function renderTestFiles(
	run: TestRun,
	context: ReportContext,
	{
		heading = null,
		files = null,
		notCompiled = [],
	}: {
		// The command, as the line over the files names it.
		heading?: string | null
		// The files the run was about, each of which has a line. Without them, only a
		// file with a test that ran or was skipped has one.
		files?: Array<string> | null
		// The files that did not compile.
		notCompiled?: Array<string>
	} = {},
): { rows: Array<string>; trees: Array<string> } {
	let modules = new Map<string | null, Array<TestRecord>>()

	for (let test of run.tests) {
		let held = modules.get(test.module)

		if (held === undefined) {
			modules.set(test.module, [test])
		} else {
			held.push(test)
		}
	}

	let broken = new Set(notCompiled.map((name) => canonicalPath(name)))
	let asked = (files ?? []).map((name) => canonicalPath(name))
	let listed = [...modules]
		.filter(([, tests]) => tests.some((test) => isListed(test, context)))
		.map(([module]) => module ?? "")
	let names = [...new Set([...asked, ...listed, ...broken])]
	let failed = run.tests.filter(
		(test) => test.state === "failed" && !isMeasured(test),
	)
	let opened = new Set(failed.map((test) => test.module))
	// Only of the files asked for, since no other is known while they compile.
	let layout = testFilesLayout(files === null ? names : asked, context)

	return {
		rows:
			names.length === 0
				? []
				: [
						...renderBatchHeading(
							heading,
							files === null ? names.length : asked.length,
							context,
						),
						...names.map((fileName) =>
							renderTestFileRow(
								{
									fileName,
									tests: modules.get(fileName) ?? [],
									hasCompiled: !broken.has(fileName),
								},
								context,
								layout,
							),
						),
					],
		trees: renderTestTree(
			{
				...run,
				tests: run.tests.filter((test) => opened.has(test.module)),
			},
			context,
		),
	}
}

// One character for each test, for a log that nobody scrolls through.
export function renderTestDots(
	run: TestRun,
	context: ReportContext,
): Array<string> {
	let { palette, terminal, theme } = context
	let tests = run.tests.filter((test) => isListed(test, context))
	let width = Math.max(1, terminal.width - INDENT.length)
	let lines: Array<string> = []

	for (let start = 0; start < tests.length; start += width) {
		let dots = tests
			.slice(start, start + width)
			.map((test) =>
				test.state === "passed"
					? palette.worked(theme.symbols.dot)
					: symbolFor(test, context),
			)

		lines.push(`${INDENT}${dots.join("")}`)
	}

	return lines
}

// #endregion

// #region The summary

type SummaryDetails = {
	// How many snapshots the run wrote to disk.
	snapshots?: number
	// Whether every entry came from the bundle cache, so the duration includes
	// no compile.
	cacheWarm?: boolean
	// How many benchmark baselines the run wrote to disk.
	baselines?: number
	// How many entries the run compiled, which the replayed count is shown
	// against. Zero leaves that note off.
	entries?: number
	// How many files did not compile, so that the counts never read as a success.
	notCompiled?: number
	// How many of the counted results are those of an earlier run, which a watch
	// session keeps for a file that does not compile.
	earlier?: number
	// What the badge says, which is more than the counts know: a file that does not
	// compile fails a run too. Null where the badge stands elsewhere.
	verdict?: Verdict | null
	// What does not reach `test.coverage.minimum`, and by how much it misses it.
	shortfalls?: Array<string>
	// The words of the badge, where the run was not about tests alone or failed for
	// another reason than its tests.
	words?: VerdictWords
}

// The line a run ends on.
export function renderTestSummary(
	run: TestRun,
	context: ReportContext,
	{
		snapshots = 0,
		cacheWarm = false,
		baselines = 0,
		entries = 0,
		notCompiled = 0,
		earlier = 0,
		verdict = null,
		shortfalls = [],
		words = verdicts.test,
	}: SummaryDetails = {},
): string {
	let { palette } = context
	let { counts } = run
	let ifAny = (count: number, words: string): string =>
		count === 0 ? "" : palette.context(words)
	let parts = joined(
		[
			counts.passed === 0
				? ""
				: palette.worked(`${counts.passed} passed`),
			counts.failed === 0
				? ""
				: palette.failed(`${counts.failed} failed`),
			ifAny(earlier, `${earlier} from an earlier run`),
			notCompiled === 0
				? ""
				: palette.failed(
						`${pluralise(notCompiled, "file")} did not compile`,
					),
			...shortfalls.map(palette.failed),
			ifAny(counts.skipped, `${counts.skipped} skipped`),
			ifAny(counts.notFocused, `${counts.notFocused} not focused`),
			ifAny(counts.deselected, `${counts.deselected} deselected`),
			ifAny(snapshots, `${pluralise(snapshots, "snapshot")} written`),
			ifAny(baselines, `${pluralise(baselines, "baseline")} written`),
			palette.measure(formatDuration(run.duration)),
			cacheWarm ? palette.context("compile cache warm") : "",
			ifAny(
				entries === 0 ? 0 : run.cached,
				`${run.cached} of ${pluralise(entries, "entry", "entries")} cached`,
			),
		],
		context,
	)

	return `${INDENT}${badgeFor(verdict, context, words)}${parts}`
}

export function badgeFor(
	verdict: Verdict | null,
	{ palette }: ReportContext,
	words: VerdictWords = verdicts.test,
): string {
	return verdict === null
		? ""
		: `${palette.badge[verdict](words[verdict] ?? words.worked)}${INDENT}`
}

// The line a run without tests ends on. It names what was searched, so a
// mistyped path shows.
export function renderNoTests(
	patterns: Array<string>,
	context: ReportContext,
	{
		hasBadge = true,
		isWaiting = false,
		words = verdicts.test,
	}: {
		hasBadge?: boolean
		// Those of the badge.
		words?: VerdictWords
		// Whether the command stays up for the first one.
		isWaiting?: boolean
	} = {},
): string {
	let { palette } = context
	let where = patterns.map((pattern) => palette.path(pattern)).join(", ")
	let none = isWaiting ? "no tests yet" : "no tests"
	let said =
		patterns.length === 0
			? palette.context(`${none} under the working directory`)
			: `${palette.context(`${none} in`)} ${where}`

	return `${INDENT}${badgeFor(hasBadge ? "lookHere" : null, context, words)}${said}`
}

// #endregion

// #region Failures

function indented(text: string, prefix: string): Array<string> {
	return text
		.replace(/\n$/, "")
		.split("\n")
		.map((line) => `${prefix}${line}`)
}

// What a test wrote while it ran, which the runtime captures so it shows with
// the failure.
function renderOutput(test: TestRecord, context: ReportContext): Array<string> {
	if (test.output.length === 0) {
		return []
	}

	let { palette } = context
	let text = test.output.map((chunk) => chunk.text).join("")

	return [
		`${INDENT}${palette.context("output")}`,
		...indented(text, `${INDENT}${INDENT}`).map((line) =>
			palette.chrome(line),
		),
	]
}

// Drops the stack frames, which name a staged bundle that is already gone.
// `--verbose` keeps them for reporting Compiler bugs.
export function withoutFrames(error: string): string {
	let lines = error.split("\n")
	let frames = lines.findIndex((line) => /^\s+at\s/.test(line))

	return frames === -1 ? error : lines.slice(0, frames).join("\n")
}

export type SourceLookup = (module: string | null) => string | null

// What opens a failed test: its file, which one it is, and the command that runs it
// alone.
function renderFailureHeading(
	test: TestRecord,
	{ palette, theme }: ReportContext,
	fileName: string | null,
	command: string | null,
): Array<string> {
	let { step } = theme.symbols
	let file =
		fileName === null
			? ""
			: `${palette.path(fileName)} ${palette.chrome(step)} `

	return [
		`${INDENT}${palette.badge.failed("FAIL")} ${file}${palette.strong(testTitle(test, step))}`,
		...(command === null ? [] : [`${INDENT}${palette.typeable(command)}`]),
	]
}

// Every failure of a run. Without its Module's source, a failure is reported
// without the excerpt.
export function renderTestFailures(
	run: TestRun,
	context: ReportContext,
	sourceOf: SourceLookup,
	// What the rerun commands repeat of the run. Without it there are none.
	rerun: RerunOptions | null = null,
	// Which failed tests are wanted.
	isWanted: (test: TestRecord) => boolean = () => true,
): Array<string> {
	let reportOf = createFailureRenderer(run, context, sourceOf, rerun)

	return run.tests
		.filter((test) => test.state === "failed" && isWanted(test))
		.flatMap((test, index) =>
			index === 0 ? reportOf(test) : ["", ...reportOf(test)],
		)
}

// The report of one failed test of a run.
export function createFailureRenderer(
	run: TestRun,
	context: ReportContext,
	sourceOf: SourceLookup,
	rerun: RerunOptions | null,
): (test: TestRecord) => Array<string> {
	let commandOf = rerun === null ? () => null : createRerun(run.tests, rerun)
	// Over every file of the run, so that a file has one name whichever tests fail.
	let names = shortestPaths(
		run.tests.flatMap(({ module }) =>
			module === null ? [] : [shownPath(module)],
		),
	)
	let nameOf = ({ module }: TestRecord): string | null =>
		module === null ? null : (names.get(shownPath(module)) ?? null)

	return (test) =>
		[
			renderFailureHeading(test, context, nameOf(test), commandOf(test)),
			...renderFailedTest(test, context, sourceOf(test.module)),
		].flatMap((block, index) => (index === 0 ? block : ["", ...block]))
}

// What is known of one failed test, as blocks that stand apart.
function renderFailedTest(
	test: TestRecord,
	context: ReportContext,
	sourceText: string | null,
): Array<Array<string>> {
	let { palette } = context
	let quiet = (text: string): string => `${INDENT}${palette.context(text)}`
	let blocks = test.failures.map((failure) => {
		let diagnostic = testFailureDiagnostic(test, failure)

		return diagnostic === null || sourceText === null
			? [quiet(`this ${failure.form} failed`)]
			: [
					renderDiagnostic(
						diagnostic,
						new Source(sourceText),
						moduleLabel(test.module),
						diagnosticOptions(context, test.module),
					).replace(/\n$/, ""),
				]
	})

	// A regressed benchmark failed no assertion, so it has no Diagnostic. Its
	// notes and helps come from the Functions the Diagnostic uses, and its `error`
	// repeats what they say.
	if (test.benchmark?.status === "regressed") {
		blocks.push(
			[...benchmarkNotes(test), ...benchmarkHelps(test)].map(quiet),
		)
	} else if (test.error !== null) {
		// A property test that stopped with an error still names the values it
		// stopped on, which a Diagnostic would otherwise carry.
		blocks.push([
			quiet("stopped with an error"),
			...propertyNotes(test).map(quiet),
			...indented(
				context.verbose ? test.error : withoutFrames(test.error),
				`${INDENT}${INDENT}`,
			).map((line) => palette.chrome(line)),
		])
	}

	let output = renderOutput(test, context)

	return output.length === 0 ? blocks : [...blocks, output]
}

// #endregion

// #region Focus

// Grouped by file, in the order the runner met them, as the tree is.
export function renderFocusedTests(
	tests: Array<FocusedTest>,
	context: ReportContext,
	sourceOf: SourceLookup,
): Array<string> {
	let byModule = new Map<string | null, Array<FocusedTest>>()

	for (let test of tests) {
		let existing = byModule.get(test.module)

		if (existing === undefined) {
			byModule.set(test.module, [test])
		} else {
			existing.push(test)
		}
	}

	let lines: Array<string> = []

	for (let [module, focused] of byModule) {
		let diagnostic = focusedTestsDiagnostic(focused)
		let sourceText = sourceOf(module)

		if (diagnostic === null || sourceText === null) {
			lines.push(
				`${INDENT}${context.palette.failed(
					context.theme.symbols.fail,
				)} ${focused
					.map((test) =>
						testDisplayPath([...test.suitePath, test.name]),
					)
					.join(", ")} ${context.palette.context("is focused")}`,
			)

			continue
		}

		lines.push(
			renderDiagnostic(
				diagnostic,
				new Source(sourceText),
				moduleLabel(module),
				diagnosticOptions(context, module),
			).replace(/\n$/, ""),
		)
	}

	return lines
}

// #endregion

type ReportDetails = SummaryDetails & {
	// What the rerun commands repeat of the run. See `renderTestFailures`.
	rerun?: RerunOptions | null
}

// The whole human-facing report, in the order it is printed.
export function renderTestReport(
	run: TestRun,
	context: ReportContext,
	sourceOf: SourceLookup,
	{ rerun = null, ...details }: ReportDetails = {},
): { tree: Array<string>; failures: string; summary: string } {
	return {
		tree: renderTestTree(run, context),
		failures: renderTestFailures(run, context, sourceOf, rerun).join("\n"),
		summary: renderTestSummary(run, context, details),
	}
}
