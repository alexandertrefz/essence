import {
	benchmarkHelps,
	benchmarkNotes,
	explainingValues,
	propertyNotes,
	testTitle,
} from "@essence-lang/compiler/testing"
import type { FailureEvent } from "@essence-lang/runtime/Testing"

import type { CLIContext } from "./context"
import { type RunCoverage, shortfallWords } from "./coverageMinimum"
import { onOneLine } from "./diagnosticFormats"
import {
	type Annotation,
	annotationOf,
	type FileReport,
	repositoryPath,
} from "./githubActions"
import { rerunOptionsOf } from "./rerun"
import {
	type FocusedTest,
	focusedTestsDiagnostic,
	moduleLabel,
	renderFocusedTests,
	renderTestFailures,
	type SourceLookup,
	testFailureDiagnostic,
	type TestRecord,
	type TestRun,
	withoutFrames,
} from "./testReport"

// Everything that fails a run of tests, as GitHub shows it: a group and annotations
// for each file. Files that did not compile have theirs already.
export function reportTestsToGitHub(
	context: CLIContext,
	run: TestRun,
	{
		sourceOf,
		focused,
		coverage,
		hasReports,
	}: {
		sourceOf: SourceLookup
		// The focused tests that fail the run.
		focused: Array<FocusedTest>
		// A coverage that fails the run.
		coverage: Pick<RunCoverage, "check"> | null
		// Whether the log gets the reports too. Under `--json` the events have them.
		hasReports: boolean
	},
): void {
	let { github, report } = context
	let { bullet } = report.theme.symbols
	let rerun = rerunOptionsOf(context)
	let failed = Map.groupBy(
		run.tests.filter((test) => test.state === "failed"),
		({ module }) => module,
	)
	let left = Map.groupBy(focused, ({ module }) => module)

	github?.report([
		...[...failed].map(
			([module, tests]): FileReport => ({
				title: `${moduleLabel(module)} ${bullet} ${tests.length} failed`,
				body: hasReports
					? renderTestFailures(
							run,
							report,
							sourceOf,
							rerun,
							(test) => test.module === module,
						).join("\n")
					: null,
				annotations: tests.map(failureAnnotation),
			}),
		),
		...[...left].map(
			([module, tests]): FileReport => ({
				title: `${moduleLabel(module)} ${bullet} ${tests.length} focused`,
				body: hasReports
					? renderFocusedTests(tests, report, sourceOf).join("\n")
					: null,
				annotations:
					module === null
						? []
						: [
								annotationOf(
									focusedTestsDiagnostic(tests)!,
									module,
								),
							],
			}),
		),
		...(coverage === null
			? []
			: [
					{
						title: "",
						body: null,
						annotations: [
							{
								kind: "error" as const,
								file: null,
								position: null,
								title: "coverage-too-low",
								text: coverage.check.shortfalls
									.map(shortfallWords)
									.join("\n"),
							},
						],
					},
				]),
	])
}

// One for each failed test, about the first assertion that failed. The report has
// the others.
function failureAnnotation(test: TestRecord): Annotation {
	return {
		kind: "error",
		file: test.module === null ? null : repositoryPath(test.module),
		// Nothing says where in its file a test stands that threw, or a benchmark that
		// got slower.
		position: placedFailure(test)?.span ?? null,
		title: "test-failed",
		text: failureText(test),
	}
}

function placedFailure(test: TestRecord): FailureEvent | undefined {
	return test.failures.find(({ span }) => span !== null)
}

// Why a test failed, for a place that does not show its source. So a value stands
// beside what it is the value of.
export function failureText(test: TestRecord): string {
	let failure = placedFailure(test)
	let diagnostic =
		failure === undefined ? null : testFailureDiagnostic(test, failure)

	if (failure !== undefined && diagnostic !== null) {
		return [
			diagnostic.message,
			...explainingValues(failure).map(
				({ span, value }) =>
					`Value: ${onOneLine(span.source)} is ${onOneLine(value)}`,
			),
			...diagnostic.helps.map((help) => `Help: ${help}`),
			...diagnostic.notes.map((note) => `Note: ${note}`),
		].join("\n")
	}

	return [
		`'${testTitle(test)}' failed`,
		...(test.benchmark?.status === "regressed"
			? [...benchmarkNotes(test), ...benchmarkHelps(test)]
			: [
					...propertyNotes(test),
					...(test.error === null ? [] : [withoutFrames(test.error)]),
				]),
	].join("\n")
}
