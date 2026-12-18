import { containsErrors } from "@essence-lang/compiler/diagnostics"
import {
	canonicalPath,
	isStdlibDocument,
} from "@essence-lang/compiler/documents"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import type { CommandSpec } from "./commands"
import {
	type CompileObserver,
	planCompilation,
	runCompilation,
} from "./compile"
import type { CLIContext } from "./context"
import {
	attributeDiagnostics,
	type CompileOutcome,
	foldFollowOnErrors,
} from "./pipeline"
import { createDependentsIndex } from "./watcher"

// The source files that no test reaches, for `essence test --coverage`. They are
// compiled as far as the counters and never run. See "Files that no test reaches" in
// DEVELOPMENT.md.

// What follows for such a file where it does not compile.
export const UNCOUNTED = "its lines are not counted"

// The files of the project that a run said nothing about. What a test reached is read
// off its events, so a file that compiled but never loaded is not lost. A file with
// errors that were reported already is left out.
export function untestedAmong(
	// Every source file the walk found.
	sources: Array<string>,
	events: Array<TestEvent>,
	outcomes: Array<CompileOutcome>,
): Array<string> {
	let known = new Set<string | null>()

	for (let event of events) {
		if (event.kind === "coverage") {
			known.add(event.module)
		}
	}

	for (let { inputFileName, modules, ok } of outcomes) {
		if (!ok) {
			known.add(canonicalPath(inputFileName))
		}

		for (let { diagnostics, fileName } of modules) {
			if (containsErrors(diagnostics)) {
				known.add(fileName)
			}
		}
	}

	return sources.filter(
		(fileName) => !known.has(fileName) && !isStdlibDocument(fileName),
	)
}

export async function countUntested(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	{
		contracts,
		observer,
		signal,
	}: {
		// As the tests were compiled, so that a file counts as it would with a test.
		contracts: boolean
		observer?: CompileObserver
		signal?: AbortSignal
	},
): Promise<Array<CompileOutcome>> {
	if (files.length === 0) {
		return []
	}

	let plan = await planCompilation(context, command, files, {
		emit: false,
		tests: true,
		contracts,
		countsCoverage: true,
		discovered: true,
	})

	try {
		let { outcomes } = await runCompilation(context, plan, {
			foldsFollowOn: !context.options.json,
			hidesProgress: true,
			observer,
			signal,
		})

		return outcomes
	} finally {
		await plan.dispatcher.dispose()
	}
}

// What a watch session knows of the files that no test reaches. A file is counted again
// once something in its graph was saved.
export type UntestedCounts = {
	// Forgets what these saved files reach.
	saved(fileNames: Array<string>): void
	// Counts those of the files that have no count, and forgets every other file.
	count(
		files: Array<string>,
		observer: (total: number) => CompileObserver,
	): Promise<{
		all: Array<CompileOutcome>
		// Those that were counted just now.
		fresh: Array<CompileOutcome>
		gone: Array<string>
	}>
	// The files that have a count.
	files(): Array<string>
	// Everything that the files import, and themselves.
	reached(): Array<string>
}

export function createUntestedCounts(
	countFiles: (
		files: Array<string>,
		observer: CompileObserver,
	) => Promise<Array<CompileOutcome>>,
): UntestedCounts {
	let counted = new Map<string, CompileOutcome>()
	let dependents = createDependentsIndex()
	let saves = new Set<string>()
	let forget = (fileNames: Array<string>): void => {
		for (let fileName of dependents.entriesFor(fileNames)) {
			counted.delete(fileName)
		}
	}

	return {
		saved(fileNames) {
			fileNames.forEach((fileName) => saves.add(fileName))
			forget(fileNames)
		},
		async count(files, observer) {
			let gone = [...counted.keys()].filter(
				(fileName) => !files.includes(fileName),
			)

			gone.forEach((fileName) => counted.delete(fileName))
			saves.clear()

			let missing = files.filter((fileName) => !counted.has(fileName))
			let fresh = await countFiles(missing, observer(missing.length))

			for (let outcome of fresh) {
				counted.set(outcome.inputFileName, outcome)
				dependents.record(
					outcome.inputFileName,
					outcome.modules.map(({ fileName }) => fileName),
				)
			}

			let all = [...counted.values()]

			// A save during the count may have come too late for it.
			forget([...saves])

			return { all, fresh, gone }
		},
		files: () => [...counted.keys()],
		reached: () => dependents.files(),
	}
}

// The outcomes of a run's tests, and after them those of untested files that did not
// compile. An error in a file that both reach is reported once.
export function withUntested(
	outcomes: Array<CompileOutcome>,
	uncounted: Array<CompileOutcome>,
): Array<CompileOutcome> {
	return uncounted.length === 0
		? outcomes
		: foldFollowOnErrors(attributeDiagnostics([...outcomes, ...uncounted]))
}

// What the files would have said of their coverage, had a test reached them and run
// nothing of theirs.
export function untestedEvents(
	outcomes: Array<CompileOutcome>,
): Array<TestEvent> {
	return outcomes.flatMap(
		({ coverage, inputFileName }): Array<TestEvent> =>
			!coverage
				? []
				: [
						{
							schema: 1,
							kind: "coverage",
							module: canonicalPath(inputFileName),
							...coverage,
							loaded: [],
							untested: true,
						},
					],
	)
}
