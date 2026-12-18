import type {
	CoverageMinimum,
	ProjectConfiguration,
} from "@essence-lang/compiler/configuration"
import { canonicalPath } from "@essence-lang/compiler/modules"
import {
	collectCoverage,
	type CoverageRatio,
	type CoverageSummary,
	type CoverageTotals,
	totalCoverage,
} from "@essence-lang/compiler/testing"
import { DEFAULT_CASES, type TestEvent } from "@essence-lang/runtime/Testing"

import type { OptionValues } from "./args"
import type { CLIContext } from "./context"
import { pluralise } from "./report"

// Holds the coverage of a run to `test.coverage.minimum`. See "The coverage
// minimum" in DEVELOPMENT.md.

export type CoverageMeasure = keyof CoverageMinimum

const measures: Array<CoverageMeasure> = ["lines", "branches"]
const units = {
	lines: { one: "line", many: "lines" },
	branches: { one: "branch", many: "branches" },
}

export type Shortfall = {
	measure: CoverageMeasure
	ratio: CoverageRatio
	minimum: number
	// How many more lines or branches would reach the minimum.
	missing: number
}

export type CoverageCheck = {
	totals: CoverageTotals
	minimum: CoverageMinimum
	// Null where the project sets no minimum.
	result: "met" | "short" | "not-checked" | null
	// Why there is nothing to say about the whole project.
	unchecked: string | null
	shortfalls: Array<Shortfall>
}

export type RunCoverage = { summary: CoverageSummary; check: CoverageCheck }

// Counted in whole lines, so no rounding lets a total pass.
function missingFrom(
	{ covered, total }: CoverageRatio,
	minimum: number,
): number {
	return Math.max(0, Math.ceil((total * minimum) / 100) - covered)
}

export function reaches(ratio: CoverageRatio, minimum: number): boolean {
	return missingFrom(ratio, minimum) === 0
}

export function checkCoverage(
	summary: CoverageSummary,
	minimum: CoverageMinimum,
	// Why the run says nothing about the whole project, or null where it does.
	unchecked: string | null,
): CoverageCheck {
	let totals = totalCoverage(summary)
	let check = { totals, minimum, unchecked: null, shortfalls: [] }

	if (measures.every((measure) => minimum[measure] === null)) {
		return { ...check, result: null }
	}

	if (unchecked !== null) {
		return { ...check, unchecked, result: "not-checked" }
	}

	let shortfalls = measures.flatMap((measure): Array<Shortfall> => {
		let least = minimum[measure]
		let ratio = totals[measure]

		return least === null || reaches(ratio, least)
			? []
			: [
					{
						measure,
						ratio,
						minimum: least,
						missing: missingFrom(ratio, least),
					},
				]
	})

	return {
		...check,
		shortfalls,
		result: shortfalls.length > 0 ? "short" : "met",
	}
}

// What was missed and by how much. The percentage is rounded down to a tenth, so
// 89.96% reads as 89.9% and never as the 90% it did not reach.
export function shortfallWords({
	measure,
	minimum,
	missing,
	ratio: { covered, total },
}: Shortfall): string {
	let reached = Math.floor((covered * 1000) / total) / 10
	let { one, many } = units[measure]

	return `${measure} ${reached}%, ${pluralise(
		missing,
		one,
		many,
	)} short of ${minimum}%`
}

export function coverageTotalEvent({
	totals,
	minimum,
	result,
	shortfalls,
}: CoverageCheck): TestEvent {
	return {
		schema: 1,
		kind: "coverage-total",
		...totals,
		minimum,
		result,
		short: shortfalls.map(({ measure, missing }) => ({ measure, missing })),
	}
}

// What a `--coverage` run reached, or null for any other run. Only a run of the whole
// project is held to the minimum: a total that is low because tests were left out is
// no shortfall.
export function coverageOfRun(
	events: Array<TestEvent>,
	{ configuration, options }: Pick<CLIContext, "configuration" | "options">,
	{
		files,
		leavesOut,
		hasBroken,
	}: {
		files: Array<string>
		// Whether a `focused` test, or a filter typed in a watch session, leaves tests out.
		leavesOut: boolean
		// Whether a file did not compile.
		hasBroken: boolean
	},
): RunCoverage | null {
	if (!options.coverage) {
		return null
	}

	let summary = collectCoverage(events)
	let isPartial =
		leavesOut || narrowsTheProject(files, options, configuration)

	return {
		summary,
		check: checkCoverage(
			summary,
			configuration.test.coverage.minimum,
			hasBroken
				? "not every file compiled"
				: isPartial
					? "only a part of the tests ran"
					: null,
		),
	}
}

// Whether the command line leaves out tests that a plain `essence test` runs, or
// cases of them. `test.skipTags` leaves none out, since it says what a plain run is.
export function narrowsTheProject(
	// The files and directories the command was given.
	files: Array<string>,
	options: Pick<
		OptionValues,
		"filter" | "tag" | "skipTag" | "contracts" | "noContracts" | "cases"
	>,
	{ root, test }: Pick<ProjectConfiguration, "root" | "test">,
): boolean {
	// Where a plain run starts its walk.
	let start = canonicalPath(root ?? process.cwd())
	let isWhole =
		files.length === 0 ||
		files.some((file) => canonicalPath(file) === start)
	let usual = test.cases ?? DEFAULT_CASES

	return (
		!isWhole ||
		options.filter !== undefined ||
		options.tag.length > 0 ||
		options.skipTag.length > 0 ||
		(options.noContracts && test.contracts) ||
		(options.cases ?? usual) < usual
	)
}
