import { appendFile, stat } from "node:fs/promises"

import { printableText } from "@essence-lang/compiler/helpers"
import {
	type CoverageRatio,
	isReported,
	percentageOf,
	testTitle,
} from "@essence-lang/compiler/testing"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import type { CLIContext } from "./context"
import { type RunCoverage, shortfallWords } from "./coverageMinimum"
import { typedCommand } from "./crash"
import { repositoryPath } from "./githubActions"
import type { MutantCounts } from "./mutationReport"
import { formatDuration, pluralise, type VerdictWords } from "./report"
import type { TestRecord, TestRun } from "./testReport"
import type { Verdict } from "./theme"

// What a run of tests leaves on the page of a GitHub Actions run, as Markdown in the
// file that `GITHUB_STEP_SUMMARY` names. See "GitHub Actions" in DEVELOPMENT.md.

// GitHub drops the whole summary of a step that is larger than this.
export const LARGEST_SUMMARY = 1024 * 1024

const MOST_LISTED = 50
const MOST_SLOW = 5
const LONGEST_NAME = 200

const marks: Record<Verdict, string> = {
	worked: "✅",
	failed: "❌",
	lookHere: "⚠️",
}

// #region Markdown

// Text from the program or the command line, shown as it is. Every sign that
// Markdown or HTML could read is an entity, which neither of them reads.
export function codeSpan(text: string): string {
	let characters = [...printableText(text).toWellFormed()]
	let shown =
		characters.length > LONGEST_NAME
			? `${characters.slice(0, LONGEST_NAME - 1).join("")}…`
			: characters.join("")

	return `<code>${shown.replace(
		/[!-+.:-@[-`{-~]/g,
		(sign) => `&#${sign.charCodeAt(0)};`,
	)}</code>`
}

type Table = {
	heading: string
	// A column is aligned to the right where its name ends in a colon.
	columns: Array<string>
	rows: Array<Array<string>>
	// What the rows are, for the line that says how many are left out.
	things: string
	// How many rows are wanted at most, however many fit.
	most?: number
}

function row(cells: Array<string>): string {
	return `| ${cells.join(" | ")} |\n`
}

function bytesOf(text: string): number {
	return Buffer.byteLength(text)
}

// A table with as many of its rows as fit.
function renderTable(
	{ heading, columns, rows, things, most = rows.length }: Table,
	room: number,
): string {
	let omitted = (count: number): string =>
		`\n${count} more ${things} left out.\n`
	let text = [
		`\n#### ${heading}\n\n`,
		row(columns.map((column) => column.replace(/:$/, ""))),
		row(columns.map((column) => (column.endsWith(":") ? "---:" : "---"))),
	].join("")
	let left = room - bytesOf(text) - bytesOf(omitted(rows.length))
	let shown = 0

	for (let cells of rows.slice(0, most)) {
		let line = row(cells)

		left -= bytesOf(line)

		if (left < 0) {
			break
		}

		text += line
		shown += 1
	}

	return shown === 0
		? ""
		: shown === rows.length
			? text
			: text + omitted(rows.length - shown)
}

// #endregion

// #region The file

// One section. Its heading names the command and the folder, since every run of a
// job appends to the same page.
type Section = {
	verdict: Verdict
	words: string
	// One row of numbers, by the name of each.
	numbers: Array<[name: string, number: string]>
	lines: Array<string>
	tables: Array<Table>
}

function renderSection(
	context: CLIContext,
	{ verdict, words, numbers, lines, tables }: Section,
	room: number,
): string {
	let folder = repositoryPath(process.cwd())
	let place = folder === "" ? "" : ` in ${codeSpan(folder)}`
	let text = [
		`### ${marks[verdict]} ${words[0]}${words.slice(1).toLowerCase()} · ${codeSpan(typedCommand(context))}${place}\n\n`,
		...(numbers.length === 0
			? []
			: [
					row(numbers.map(([name]) => name)),
					row(numbers.map(() => "---:")),
					row(numbers.map(([, number]) => number)),
				]),
		...lines.map((line) => `\n${line}\n`),
	].join("")

	for (let table of tables) {
		if (table.rows.length > 0) {
			text += renderTable(table, room - bytesOf(text))
		}
	}

	return text
}

// Appends a section where GitHub reads one. A file that can not be written is a
// warning, not a failed run.
async function append(context: CLIContext, section: Section): Promise<void> {
	let { jobSummary } = context.capabilities

	if (jobSummary === null) {
		return
	}

	let { palette, terminal, theme } = context
	let warn = (problem: string): void =>
		terminal.err(
			`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(
				`no job summary was written: ${problem}`,
			)}`,
		)

	try {
		let size = await stat(jobSummary).then(
			(file) => file.size,
			() => 0,
		)
		// What another command left may not end its last line.
		let lead = size === 0 ? "" : "\n\n"
		let room = LARGEST_SUMMARY - size - lead.length
		let text = renderSection(context, section, room)

		if (bytesOf(text) > room) {
			warn("the step has filled its page already")

			return
		}

		await appendFile(jobSummary, lead + text)
	} catch (error) {
		warn(error instanceof Error ? error.message : String(error))
	}
}

// #endregion

// #region The sections

type NotCompiled = Pick<
	Extract<TestEvent, { kind: "not-compiled" }>,
	"entry" | "diagnostics"
>

export async function summariseTests(
	context: CLIContext,
	run: TestRun,
	{
		verdict,
		words,
		notCompiled,
		entries,
		coverage,
	}: {
		verdict: Verdict
		words: VerdictWords
		notCompiled: Array<NotCompiled>
		// How many files the run was about.
		entries: number
		coverage: RunCoverage | null
	},
): Promise<void> {
	let { counts } = run
	let left = counts.notFocused + counts.deselected

	await append(context, {
		verdict,
		words: words[verdict] ?? words.worked,
		numbers: [
			["Passed", `${counts.passed}`],
			["Failed", `${counts.failed}`],
			["Skipped", `${counts.skipped}`],
			...(left === 0
				? []
				: [["Left out", `${left}`] as [string, string]]),
			...(notCompiled.length === 0
				? []
				: [
						["Files not compiled", `${notCompiled.length}`] as [
							string,
							string,
						],
					]),
			["Time", formatDuration(run.duration)],
		],
		lines: [
			...(run.focused ? ["Only focused tests ran."] : []),
			...(run.cached === 0
				? []
				: [
						`${run.cached} of ${pluralise(entries, "file")} did not change, so the results are those of an earlier run.`,
					]),
			...(coverage?.check.shortfalls ?? []).map(
				(shortfall) =>
					`**Coverage too low:** ${shortfallWords(shortfall)}`,
			),
			...(coverage?.check.unchecked
				? [
						`The coverage minimum was not checked: ${coverage.check.unchecked}.`,
					]
				: []),
		],
		tables: [
			{
				heading: "Files that did not compile",
				columns: ["File", "First error"],
				rows: notCompiled.map(brokenRow),
				things: "files",
				most: MOST_LISTED,
			},
			failedTests(run.tests),
			slowestTests(run.tests),
			...(coverage === null ? [] : [coverageTable(coverage)]),
		],
	})
}

function brokenRow({ entry, diagnostics }: NotCompiled): Array<string> {
	let first = diagnostics.find(({ severity }) => severity === "error")

	return [
		codeSpan(repositoryPath(entry)),
		first === undefined ? "" : codeSpan(first.message),
	]
}

function nameCells(test: TestRecord): Array<string> {
	return [
		codeSpan(testTitle(test)),
		test.module === null ? "" : codeSpan(repositoryPath(test.module)),
	]
}

function failedTests(tests: Array<TestRecord>): Table {
	return {
		heading: "Failed tests",
		columns: ["Test", "File"],
		rows: tests.filter(({ state }) => state === "failed").map(nameCells),
		things: "failed tests",
		most: MOST_LISTED,
	}
}

// A benchmark runs many times to be measured, so its time says nothing of it.
function slowestTests(tests: Array<TestRecord>): Table {
	return {
		heading: "Slowest tests",
		columns: ["Test", "File", "Time:"],
		rows: tests
			.filter(
				({ benchmark, state }) =>
					benchmark === null &&
					(state === "passed" || state === "failed"),
			)
			.sort((left, right) => right.duration - left.duration)
			.slice(0, MOST_SLOW)
			.map((test) => [...nameCells(test), formatDuration(test.duration)]),
		things: "tests",
	}
}

// The total comes first, so that it stays where the files do not all fit.
function coverageTable({ check, summary }: RunCoverage): Table {
	let share = (ratio: CoverageRatio): string => {
		let percentage = percentageOf(ratio)

		return percentage === null
			? "–"
			: `${percentage}% (${ratio.covered}/${ratio.total})`
	}
	let cells = ({ lines, branches, cases }: typeof check.totals) =>
		[lines, branches, cases].map(share)
	let files = summary.files.filter(isReported)

	return {
		heading: "Coverage",
		columns: ["File", "Lines:", "Branches:", "Cases:"],
		rows:
			files.length === 0
				? []
				: [
						["**All files**", ...cells(check.totals)],
						...files.map((file) => [
							file.module === null
								? ""
								: codeSpan(repositoryPath(file.module)),
							...cells(file),
						]),
					],
		things: "files",
	}
}

export async function summariseMutation(
	context: CLIContext,
	{
		verdict,
		words,
		counts = null,
		unjudged = 0,
		reason = null,
	}: {
		verdict: Verdict
		words: string
		// Null for a run that judged nothing.
		counts?: MutantCounts | null
		unjudged?: number
		// Why it judged nothing.
		reason?: string | null
	},
): Promise<void> {
	await append(context, {
		verdict,
		words,
		numbers:
			counts === null
				? []
				: [
						["Killed", `${counts.killed}`],
						["Hung", `${counts.hung}`],
						["Survived", `${counts.survived}`],
						["Not reached by a test", `${counts.uncovered}`],
						["Did not compile", `${counts.invalid}`],
						["Left by --mutation-limit", `${unjudged}`],
					],
		lines: reason === null ? [] : [reason],
		tables: [],
	})
}

// #endregion
