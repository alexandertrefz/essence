import { existsSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import * as path from "node:path"

import { testTitle } from "@essence-lang/compiler/testing"

import type { CLIContext } from "./context"
import { type RunCoverage, shortfallWords } from "./coverageMinimum"
import { failureText } from "./githubTests"
import { shownPath } from "./paths"
import type { CompileOutcome } from "./pipeline"
import {
	renderDiagnosticsFor,
	renderNotCompiled,
	type ReportContext,
} from "./report"
import { rerunOptionsOf } from "./rerun"
import {
	createFailureRenderer,
	type FocusedTest,
	focusedTestsDiagnostic,
	renderFocusedTests,
	type SourceLookup,
	type TestRecord,
	type TestRun,
} from "./testReport"
import { createPalette, createTheme, stripAnsi } from "./theme"

// The file that `--reporter junit` writes for the test tab of a CI host. See "The JUnit
// report" in DEVELOPMENT.md.

// #region XML

// What the format has no way to write, not even as a reference. Half of a surrogate
// pair is none either, and `toWellFormed` has taken those out.
// oxlint-disable-next-line no-control-regex
const FORBIDDEN = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g

const ENTITIES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
}

// A forbidden character is spelled as a report spells it, such as `\u{1B}`.
function escapeXML(text: string, references: RegExp): string {
	return text
		.toWellFormed()
		.replace(
			FORBIDDEN,
			(character) =>
				`\\u{${character.charCodeAt(0).toString(16).toUpperCase()}}`,
		)
		.replace(
			references,
			(character) =>
				ENTITIES[character] ?? `&#${character.charCodeAt(0)};`,
		)
}

// A reader turns a carriage return into a line break, unless it is a reference.
export function xmlText(text: string): string {
	return escapeXML(text, /[&<>\r]/g)
}

// And any whitespace of an attribute into a space.
export function xmlAttribute(text: string): string {
	return escapeXML(text, /[&<>"\t\n\r]/g)
}

type Attributes = Record<string, string | number>

function element(
	name: string,
	attributes: Attributes,
	// An array holds the lines of other elements, and a text stands as it is.
	content: Array<string> | string = "",
): Array<string> {
	let head = [
		name,
		...Object.entries(attributes).map(
			([key, value]) => `${key}="${xmlAttribute(`${value}`)}"`,
		),
	].join(" ")

	return content.length === 0
		? [`<${head}/>`]
		: typeof content === "string"
			? [`<${head}>${xmlText(content)}</${name}>`]
			: [`<${head}>`, ...content, `</${name}>`]
}

// #endregion

// #region The cases

type Outcome = "passed" | "failure" | "error" | "skipped"

type Case = {
	name: string
	outcome: Outcome
	// In milliseconds.
	duration: number
	// What the elements of the case say.
	details: Array<string>
}

type Suite = {
	name: string
	// The file of its cases, or null where they are of none.
	file: string | null
	cases: Array<Case>
}

// The folder that a host counts the paths of files from. It has checked out the
// repository that the command runs in.
function repositoryRoot(from: string): string {
	for (let folder = from; ; folder = path.dirname(folder)) {
		if (existsSync(path.join(folder, ".git"))) {
			return folder
		}

		if (folder === path.dirname(folder)) {
			return from
		}
	}
}

// Jenkins takes what stands before the last dot for a package. So the folders are
// packages, and the file is the class.
export function classNameOf(file: string): string {
	return file
		.replace(/\.es$/, "")
		.split("/")
		.map((part) => part.replaceAll(".", "_"))
		.join(".")
}

function outputElements({ output }: TestRecord): Array<string> {
	let textOf = (stream: "output" | "error"): string =>
		stripAnsi(
			output
				.filter((chunk) => chunk.stream === stream)
				.map(({ text }) => text)
				.join(""),
		)
	let both = [
		{ name: "system-out", text: textOf("output") },
		{ name: "system-err", text: textOf("error") },
	]

	return both.flatMap(({ name, text }) =>
		text === "" ? [] : element(name, {}, text),
	)
}

// GitLab reads the text of these elements alone, and Azure shows the message first.
// So the text has everything, and the message the short of it.
function failed(
	kind: "failure" | "error",
	type: string,
	message: string,
	text: string,
): Array<string> {
	return element(kind, { message, type }, text)
}

function skipped(reason: string): Array<string> {
	return element("skipped", { message: reason }, reason)
}

// A test that a filter left out is no part of the run. One that a focused test
// silenced is, since nobody asked to leave it out.
function caseOf(
	test: TestRecord,
	reportOf: (test: TestRecord) => string,
): Array<Case> {
	let { duration, reason, state } = test
	let common = { name: testTitle(test), duration }

	switch (state) {
		case "passed":
			return [
				{ ...common, outcome: "passed", details: outputElements(test) },
			]
		case "failed":
			return [
				{
					...common,
					outcome: "failure",
					details: [
						...failed(
							"failure",
							"test-failed",
							failureText(test),
							reportOf(test),
						),
						...outputElements(test),
					],
				},
			]
		case "skipped":
			return [
				{
					...common,
					outcome: "skipped",
					details: skipped(reason ?? "no reason given"),
				},
			]
		case "not-focused":
			return [
				{
					...common,
					outcome: "skipped",
					details: skipped("only focused tests ran"),
				},
			]
		case "deselected":
			return []
	}
}

// A file whose tests could not run has one case, so that it never looks like a pass.
function notCompiledCase(outcome: CompileOutcome, plain: ReportContext): Case {
	let first = outcome.diagnostics.find(({ severity }) => severity === "error")
	let closing = renderNotCompiled(
		outcome,
		"its tests did not run",
		plain,
	).trim()

	return {
		name: "did not compile",
		outcome: "error",
		duration: 0,
		details: failed(
			"error",
			first?.code ?? "not-compiled",
			first?.message ?? closing,
			[renderDiagnosticsFor(outcome, plain, { tally: false }), closing]
				.filter((part) => part !== null)
				.join("\n\n"),
		),
	}
}

// GitLab drops a test that has the name of another one in its file.
export function distinctNames(cases: Array<Case>): Array<Case> {
	let taken = new Set<string>()

	return cases.map((each) => {
		let name = each.name

		for (let count = 2; taken.has(name); count += 1) {
			name = `${each.name} (${count})`
		}

		taken.add(name)

		return { ...each, name }
	})
}

// #endregion

// #region The document

type Details = {
	started: Date
	notCompiled: Array<CompileOutcome>
	sourceOf: SourceLookup
	// The focused tests, and the coverage, that fail the run.
	focused: Array<FocusedTest>
	coverage: Pick<RunCoverage, "check"> | null
}

export function renderJUnit(
	context: CLIContext,
	run: TestRun,
	{ started, notCompiled, sourceOf, focused, coverage }: Details,
): string {
	let theme = createTheme(false, true)
	// A host shows the text in a page, where no link of a terminal leads anywhere.
	let plain: ReportContext = {
		...context.report,
		theme,
		palette: createPalette(theme),
		hyperlinks: false,
		locationTarget: () => null,
		diagnostics: "full",
	}
	let root = repositoryRoot(process.cwd())
	let fileOf = (fileName: string): string =>
		path.relative(root, path.resolve(fileName)).split(path.sep).join("/")
	let suites = new Map<string | null, Suite>()
	let suiteOf = (file: string | null): Suite => {
		let key = file === null ? null : fileOf(file)
		let held = suites.get(key)

		if (held === undefined) {
			held = { name: key ?? "(no module)", file: key, cases: [] }
			suites.set(key, held)
		}

		return held
	}
	let reportOf = createFailureRenderer(
		run,
		plain,
		sourceOf,
		rerunOptionsOf(context),
	)

	for (let outcome of notCompiled) {
		suiteOf(outcome.inputFileName).cases.push(
			notCompiledCase(outcome, plain),
		)
	}

	for (let test of run.tests) {
		// What it printed has an element of its own.
		let cases = caseOf(test, (each) =>
			reportOf({ ...each, output: [] }).join("\n"),
		)

		if (cases.length > 0) {
			suiteOf(test.module).cases.push(...cases)
		}
	}

	for (let [module, tests] of Map.groupBy(focused, ({ module }) => module)) {
		suiteOf(module).cases.push({
			name: "has focused tests",
			outcome: "failure",
			duration: 0,
			details: failed(
				"failure",
				"focused-tests-remain",
				focusedTestsDiagnostic(tests)!.message,
				renderFocusedTests(tests, plain, sourceOf).join("\n"),
			),
		})
	}

	let all = [...suites.values()]

	if (coverage !== null) {
		let words = coverage.check.shortfalls.map(shortfallWords).join("\n")

		all.push({
			name: "coverage",
			file: null,
			cases: [
				{
					name: "reaches the minimum",
					outcome: "failure",
					duration: 0,
					details: failed(
						"failure",
						"coverage-too-low",
						words,
						words,
					),
				},
			],
		})
	}

	return `${[
		'<?xml version="1.0" encoding="UTF-8"?>',
		...element(
			"testsuites",
			{
				name: `${context.programName} test`,
				...totalsOf(all.flatMap(({ cases }) => cases)),
				time: seconds(run.duration),
			},
			all.flatMap((suite) => renderSuite(suite, started)),
		),
	].join("\n")}\n`
}

function renderSuite(
	{ name, file, cases }: Suite,
	started: Date,
): Array<string> {
	let place: Attributes = {
		classname: file === null ? name : classNameOf(file),
		...(file === null ? {} : { file }),
	}

	return element(
		"testsuite",
		{
			name,
			...totalsOf(cases),
			time: seconds(
				cases.reduce((total, { duration }) => total + duration, 0),
			),
			timestamp: started.toISOString(),
		},
		distinctNames(cases).flatMap(({ name, duration, details }) =>
			element(
				"testcase",
				{ name, ...place, time: seconds(duration) },
				details,
			),
		),
	)
}

function totalsOf(cases: Array<Case>): Attributes {
	let count = (outcome: Outcome): number =>
		cases.filter((each) => each.outcome === outcome).length

	return {
		tests: cases.length,
		failures: count("failure"),
		errors: count("error"),
		skipped: count("skipped"),
	}
}

// Most tests take less than a millisecond, and some readers know no exponent.
function seconds(milliseconds: number): string {
	return (milliseconds / 1000).toFixed(6)
}

// #endregion

// #region The file

function warn(context: CLIContext, fileName: string, error: unknown): void {
	let { palette, terminal, theme } = context

	terminal.err(
		`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(
			`could not write ${shownPath(fileName)}: ${String(error)}`,
		)}`,
	)
}

// Takes away the report of an earlier run. A run that ends early would leave it, and
// the host would read it as the result of this one.
export async function removeJUnit({
	options,
}: Pick<CLIContext, "options">): Promise<void> {
	if (options.junit !== null) {
		// What can not be removed can not be written either, which is said then.
		await rm(options.junit, { force: true }).catch(() => {})
	}
}

// As for the coverage file, a failure to write it is a warning. The exit code still
// says how the run went.
export async function writeJUnit(
	context: CLIContext,
	run: TestRun,
	details: Details,
): Promise<void> {
	let { options, palette, terminal } = context

	if (options.junit === null) {
		return
	}

	let fileName = path.resolve(options.junit)

	try {
		await mkdir(path.dirname(fileName), { recursive: true })
		await writeFile(fileName, renderJUnit(context, run, details), "utf8")
	} catch (error) {
		warn(context, fileName, error)

		return
	}

	if (!options.json && !options.quiet) {
		terminal.out(
			`  ${palette.context("test report written to")} ${palette.path(shownPath(fileName))}`,
		)
	}
}

// #endregion
