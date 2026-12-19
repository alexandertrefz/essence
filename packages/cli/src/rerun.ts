import * as path from "node:path"

import {
	nameOfKey,
	relativeKeyOf,
	shellWord,
	type TestRecord,
} from "@essence-lang/compiler/testing"
import { DEFAULT_CASES, matchesFilter } from "@essence-lang/runtime/Testing"

import type { CLIContext } from "./context"
import { shownPath } from "./paths"

// The command that runs one failed test again, and no other.

export type RerunOptions = {
	programName: string
	// What the run was told that decides whether the test runs at all.
	flags: Array<string>
	// How many cases a property test runs when the command line does not say.
	cases: number
}

export function rerunOptionsOf({
	configuration,
	options,
	programName,
}: Pick<
	CLIContext,
	"configuration" | "options" | "programName"
>): RerunOptions {
	let { contracts, noContracts, bench, tag } = options
	// A tag the project skips runs only when it is named. `--tag` picks a test by
	// any of them, and no event says by which.
	let tags = tag.some((each) => configuration.test.skipTags.includes(each))
		? tag
		: []

	return {
		programName,
		flags: [
			...(bench ? ["--bench"] : []),
			...(contracts ? ["--contracts"] : []),
			...(noContracts ? ["--no-contracts"] : []),
			...tags.flatMap((each) => ["--tag", each]),
		],
		cases: configuration.test.cases ?? DEFAULT_CASES,
	}
}

// The commands of a run's tests, or null for a test without a file. `tests` is every
// test of the run, so it holds whatever the test's own file imports.
export function createRerun(
	tests: Array<TestRecord>,
	{ cases, flags, programName }: RerunOptions,
): (test: TestRecord) => string | null {
	// A skipped test never runs, whatever names it.
	let known = tests
		.filter((test) => test.state !== "skipped")
		.map((test) => ({ test, matched: matchedParts(test) }))

	return (test) => {
		if (test.module === null) {
			return null
		}

		let property = test.property
		let seeded = property !== null && property.counterexample !== null

		return [
			programName,
			"test",
			fileWord(test.module),
			...flags,
			...(seeded ? ["--seed", property!.seed] : []),
			...(seeded && property!.requested !== cases
				? ["--cases", String(property!.requested)]
				: []),
			...filterWords(test, known),
		].join(" ")
	}
}

type Known = { test: TestRecord; matched: ReturnType<typeof matchedParts> }

// The shortest filter that names this test alone, by the runner's own rule.
function filterWords(test: TestRecord, known: Array<Known>): Array<string> {
	let { entry } = matchedParts(test)
	let enough = [test.name, [...entry.suitePath, test.name].join("/")].find(
		(filter) =>
			known.every(
				(other) =>
					other.test.id === test.id ||
					!matchesFilter(other.matched, { filter }),
			),
	)

	return enough === undefined
		? ["--exact", ...filterOption(entry.key)]
		: filterOption(enough)
}

// A value that opens with a dash would read as an option of its own.
export function filterOption(filter: string): Array<string> {
	return filter.startsWith("-")
		? [`--filter=${shellWord(filter)}`]
		: ["-f", shellWord(filter)]
}

// A test's events as the runner's filter reads a test. A row's suites end in the
// name its table was written under.
function matchedParts(test: TestRecord) {
	let key = relativeKeyOf(test.id)

	return {
		entry: {
			key,
			name: nameOfKey(key, test.row),
			suitePath:
				test.row === null
					? test.suitePath
					: test.suitePath.slice(0, -1),
		},
		module: test.module,
		rendered: test.name,
	}
}

// A file as a person types it. A shell expands `~` only outside quotes.
function fileWord(module: string): string {
	let shown = shownPath(module).split(path.sep).join("/")

	if (shown.startsWith("~/")) {
		return `~/${shellWord(shown.slice(2))}`
	}

	return shellWord(shown.startsWith("-") ? `./${shown}` : shown)
}
