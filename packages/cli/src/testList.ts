import {
	type ListedModule,
	type ListedTest,
	mayContain,
} from "@essence-lang/compiler/testing/manifest"
import type { common } from "@essence-lang/interfaces"
import {
	type DeselectionReason,
	pathOf,
	type RegisteredTest,
	type Registry,
	registryOf,
	selectTests,
	type TestModule,
} from "@essence-lang/runtime/Testing"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import type { CommandSpec } from "./commands"
import { planCompilation, printDiagnostics, runCompilation } from "./compile"
import type { CLIContext } from "./context"
import {
	type Crash,
	crashesOf,
	crashEvent,
	crashForJSON,
	printCrashes,
} from "./crash"
import { searchForTestFiles } from "./discovery"
import { notCompiledEvent } from "./json"
import { type ListCache, openListCache } from "./listCache"
import type { CompileOutcome, TestListing } from "./pipeline"
import { diagnosticPolicyFor } from "./projectOptions"
import { renderNotCompiled, verdicts } from "./report"
import {
	claimRegistries,
	resolveContracts,
	resolveFilters,
	type TestFilters,
} from "./test"
import { renderHints, renderList, renderListSummary } from "./testListReport"
import { renderNoTests } from "./testReport"

// `essence test --list`: the tests that a run with the same flags would run, without a
// run. The files are checked, and no bundle is made or loaded. See "Listing the tests"
// in DEVELOPMENT.md.

// #region The selection

// What a run would do with a test. `undecided` is for a name that only the running
// program can fill in, where the filter may or may not match it then.
export type ListState = "selected" | "undecided" | "skipped" | "deselected"

export type ListedRecord = {
	id: string
	// Null where only a run knows it.
	name: string | null
	// The name as the source writes it.
	template: string
	module: string | null
	// As the report of a run places it, so a row stands under its template.
	suitePath: Array<string>
	row: number | null
	tags: Array<string>
	focused: boolean
	benchmark: boolean
	position: common.Position
	state: ListState
	// Why a test is skipped or left out.
	reason: string | null
}

export type TestList = {
	tests: Array<ListedRecord>
	focused: boolean
	// How many tests the filter names, whatever else leaves them out.
	matched: number
}

type Listed = { inputFileName: string; modules: Array<ListedModule> }

function nameOf({ name, pieces }: ListedTest): string | null {
	return pieces === null
		? name
		: pieces.every((piece) => typeof piece === "string")
			? pieces.join("")
			: null
}

// The runner decides, as it does for a run. It is handed the names, so it renders none.
export async function selectListed(
	entries: Array<Listed>,
	chosen: TestFilters,
): Promise<TestList> {
	let filters = chosen.exact
		? { ...chosen, modules: entries.map((entry) => entry.inputFileName) }
		: chosen
	let suites = claimRegistries(
		entries.map(({ modules }) => ({
			modules: modules.map(
				({ module, tests }): TestModule => ({
					module,
					tests,
					spans: [],
					run: () => {
						throw new Error("A list runs no test")
					},
				}),
			),
		})),
	)
	let select = (registry: Registry, focusedElsewhere: boolean) => {
		let names = new Map<string, string>()

		for (let { entry } of registry.tests) {
			let name = nameOf(entry as ListedTest)

			if (name !== null) {
				names.set(entry.id, name)
			}
		}

		return selectTests(registry, { ...filters, focusedElsewhere }, names)
	}
	let first = await Promise.all(
		suites.map(({ registry }) => select(registry, false)),
	)
	// One focused test silences the files that have none.
	let focused = first.some((selection) => selection.focused)
	let tests: Array<ListedRecord> = []

	for (let { registry } of suites) {
		let { selections } = await select(registry, focused)
		// A run reports every skipped test. The list leaves out those that the filters
		// would leave out too, so this asks for all as if none were skipped.
		let unskipped = await select(withoutSkips(registry), focused)

		for (let [index, selection] of selections.entries()) {
			let asked = unskipped.selections[index]!
			let state =
				selection.state === "run"
					? ("selected" as const)
					: asked.state === "deselected"
						? isUndecided(selection.test, asked.reason, filters)
							? ("undecided" as const)
							: ("deselected" as const)
						: ("skipped" as const)

			tests.push(
				recordOf(
					selection.test,
					state,
					state === "skipped"
						? selection.test.entry.skipped
						: asked.state === "deselected"
							? asked.reason
							: null,
				),
			)
		}
	}

	return {
		tests,
		focused,
		matched: first.reduce((total, { matched }) => total + matched, 0),
	}
}

// A skipped test's own focus narrows nothing, so it is taken away as well.
function withoutSkips(registry: Registry): Registry {
	return registryOf(
		registry.modules.map((module) => ({
			...module,
			tests: module.tests.map((entry) =>
				entry.skipped === null
					? entry
					: { ...entry, skipped: null, focused: false },
			),
		})),
	)
}

// The filter is asked last, so nothing else has left such a test out.
function isUndecided(
	{ entry }: RegisteredTest,
	reason: DeselectionReason,
	{ exact, filter }: TestFilters,
): boolean {
	let { pieces, suitePath } = entry as ListedTest

	return (
		reason === "filter" &&
		filter !== null &&
		!exact &&
		pieces !== null &&
		nameOf(entry as ListedTest) === null &&
		mayContain(
			[suitePath.map((suite) => `${suite}/`).join(""), ...pieces],
			filter,
		)
	)
}

function recordOf(
	{ entry, module }: RegisteredTest,
	state: ListState,
	reason: string | null,
): ListedRecord {
	return {
		id: entry.id,
		name: nameOf(entry as ListedTest),
		template: entry.name,
		module: module.module,
		suitePath: pathOf(entry),
		row: entry.row,
		tags: entry.tags,
		focused: entry.focused,
		benchmark: entry.benchmark,
		position: entry.position,
		state,
		reason,
	}
}

// #endregion

// #region The events

type Facts = Omit<ListedRecord, "state" | "reason">

// What `--list --json` writes, a line for each, besides `not-compiled` and `crash`.
export type ListEvent =
	| { schema: 1; kind: "list-start"; tests: number; focused: boolean }
	// It would run.
	| ({ schema: 1; kind: "list-test" } & Facts)
	// It may run, if the running program fills in a name that the filter matches.
	| ({ schema: 1; kind: "list-undecided" } & Facts)
	| ({ schema: 1; kind: "list-skip"; reason: string | null } & Facts)
	| ({ schema: 1; kind: "list-deselected"; reason: string | null } & Facts)
	| {
			schema: 1
			kind: "list-end"
			selected: number
			undecided: number
			skipped: number
			deselected: number
			focused: boolean
			notCompiled: number
	  }

export function countStates(
	tests: Array<ListedRecord>,
): Record<ListState, number> {
	let counts = { selected: 0, undecided: 0, skipped: 0, deselected: 0 }

	for (let { state } of tests) {
		counts[state] += 1
	}

	return counts
}

function eventOf({ state, reason, ...facts }: ListedRecord): ListEvent {
	switch (state) {
		case "selected":
			return { schema: 1, kind: "list-test", ...facts }
		case "undecided":
			return { schema: 1, kind: "list-undecided", ...facts }
		case "skipped":
			return { schema: 1, kind: "list-skip", ...facts, reason }
		case "deselected":
			return { schema: 1, kind: "list-deselected", ...facts, reason }
	}
}

function writeEvents(
	context: CLIContext,
	{ focused, tests }: TestList,
	broken: Array<CompileOutcome>,
	crashes: Array<Crash>,
): void {
	let counts = countStates(tests)
	let crash = crashForJSON(context, crashes)
	let lines = [
		...[
			{
				schema: 1,
				kind: "list-start",
				tests: counts.selected,
				focused,
			} satisfies ListEvent,
			...broken.map(notCompiledEvent),
		].map((event) => JSON.stringify(event)),
		...(crash === null ? [] : [crashEvent(crash)]),
		...tests.map((test) => JSON.stringify(eventOf(test))),
		JSON.stringify({
			schema: 1,
			kind: "list-end",
			...counts,
			focused,
			notCompiled: broken.length,
		} satisfies ListEvent),
	]

	context.terminal.out(lines.join("\n"))
}

// #endregion

// #region The command

// The tests of every file, and the files that did not compile. Only a file that has
// changed, or that imports one that has, is checked.
async function readListings(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	cache: ListCache,
	contracts: boolean,
): Promise<{ entries: Array<Listed>; broken: Array<CompileOutcome> }> {
	let known = new Map<string, Array<ListedModule>>()

	for (let file of files) {
		let modules = cache.read(file)

		if (modules !== null) {
			known.set(file, modules)
		}
	}

	let changed = files.filter((file) => !known.has(file))
	let broken: Array<CompileOutcome> = []

	if (changed.length > 0) {
		let plan = await planCompilation(context, command, changed, {
			emit: false,
			tests: true,
			contracts,
			listsTests: true,
		})

		try {
			let { outcomes } = await runCompilation(context, plan, {
				foldsFollowOn: !context.options.json,
			})
			let listings = outcomes.flatMap(
				({ inputFileName, listing }): Array<[string, TestListing]> =>
					listing === undefined ? [] : [[inputFileName, listing]],
			)

			broken = outcomes.filter(({ listing }) => listing === undefined)

			for (let [file, { modules }] of listings) {
				known.set(file, modules)
			}

			if (listings.length > 0) {
				await cache.write(listings)
			}
		} finally {
			await plan.dispatcher.dispose()
		}
	}

	return {
		entries: files.flatMap((file) => {
			let modules = known.get(file)

			return modules === undefined
				? []
				: [{ inputFileName: file, modules }]
		}),
		broken,
	}
}

function printBroken(context: CLIContext, broken: Array<CompileOutcome>): void {
	let { options, report, terminal } = context

	printDiagnostics(context, { outcomes: broken })

	if (!options.json) {
		for (let outcome of broken) {
			terminal.err(
				renderNotCompiled(outcome, "its tests are not listed", report),
			)
		}
	}
}

export async function runTestList(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
): Promise<number> {
	let { configuration, options, programName, report, terminal } = context
	let filters = resolveFilters(options, configuration.test.skipTags)
	let contracts = resolveContracts(options, configuration.test.contracts)
	let cache = openListCache({
		root: configuration.root ?? process.cwd(),
		contracts,
		policy: diagnosticPolicyFor(options, configuration),
	})
	let { tests: found } = await searchForTestFiles(files, command, {
		programName,
		root: configuration.root,
		exclude: configuration.exclude,
		contracts,
		holdsTests: (file) =>
			cache.read(file)?.some(({ module }) => module === file) === true,
	})
	let { entries, broken } = await readListings(
		context,
		command,
		found,
		cache,
		contracts,
	)
	let list = await selectListed(entries, filters)
	let crashes = crashesOf(broken)
	let exitCode = broken.length > 0 ? EXIT_FAILURE : EXIT_SUCCESS

	if (options.json) {
		printBroken(context, broken)
		writeEvents(context, list, broken, crashes)

		return exitCode
	}

	if (found.length === 0) {
		if (!options.quiet) {
			terminal.out(
				`\n${renderNoTests(files, report, { words: verdicts.list })}\n`,
			)
		}

		return exitCode
	}

	// The report of a failure goes to stderr as a whole, like that of a failed run.
	let print = broken.length > 0 ? terminal.err : terminal.out
	let rows = options.quiet
		? []
		: renderList(
				list,
				broken.map(({ inputFileName }) => inputFileName),
				filters,
				report,
			)

	if (rows.length > 0) {
		print(`\n${rows.join("\n")}`)
	}

	if (broken.length > 0) {
		terminal.err("")
		printBroken(context, broken)
	}

	if (!options.quiet) {
		let hints = renderHints(
			list,
			filters,
			{
				tags: [...filters.tags, ...options.skipTag],
				isWhole: broken.length === 0,
			},
			report,
		)

		if (hints.length > 0) {
			terminal.err(`\n${hints.join("\n")}`)
		}
	}

	if (!options.quiet || crashes.length > 0) {
		print(
			`\n${renderListSummary(list, report, {
				notCompiled: broken.length,
				hasCrashed: crashes.length > 0,
			})}`,
		)
		printCrashes(context, crashes, { print })
	}

	return exitCode
}

// #endregion
