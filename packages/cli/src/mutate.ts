import { mkdir, rm } from "node:fs/promises"
import * as path from "node:path"
import { Worker } from "node:worker_threads"

import { canonicalPath } from "@essence-lang/compiler/documents"
import type { MutationSite } from "@essence-lang/compiler/mutation"
import {
	attributionOf,
	type CorpusStore,
	coveringPoints,
	type ModuleAttribution,
	readCorpus,
	readSnapshots,
	type SnapshotStore,
	type TestRun,
} from "@essence-lang/compiler/testing"
import { randomSeed, type TestEvent } from "@essence-lang/runtime/Testing"

import { EXIT_FAILURE, EXIT_FOCUSED, EXIT_SUCCESS } from "./actions"
import { optimiserOptionsFor } from "./args"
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
import { discoverTestFiles } from "./discovery"
import { reportTestsToGitHub } from "./githubTests"
import { GLOB_PATTERN } from "./inputs"
import { summariseMutation } from "./jobSummary"
import { notCompiledEvent } from "./json"
import type {
	MutantPhase,
	MutantStores,
	MutantWorkerRequest,
	MutantWorkerResponse,
} from "./mutantWorker"
import { MutationProgress } from "./mutationProgress"
import {
	type MutantRecord,
	renderMutatedFile,
	renderMutation,
	scoreOf,
	tallyMutants,
} from "./mutationReport"
import type { CompileOutcome } from "./pipeline"
import { workerFileName } from "./pool"
import { pluralise, verdicts } from "./report"
import { redirectOutput, redirectStdout, rendered } from "./running"
import { createStagingDirectory } from "./staging"
import { createOwnTerminal } from "./terminal"
import {
	claimRegistries,
	focusedTests,
	loadBundles,
	type LoadedSuite,
	resolveContracts,
	resolveFilters,
	runSuites,
} from "./test"
import {
	collectTestRun,
	type FocusedTest,
	renderFocusedTests,
	renderNoTests,
	type SourceLookup,
} from "./testReport"
import { MachineRefusal } from "./trace"

// The driver of `essence test --mutate`. Coverage says a line ran; a mutation
// run says whether a bug there would be caught. See "Mutation runs" in
// DEVELOPMENT.md.

// #region The attribution join

// The tests that reach a site, in the order the run met them, so reports and
// Workers see a stable list.
function coveringTests(
	site: MutationSite,
	attribution: Map<string, ModuleAttribution>,
	order: Map<string, number>,
): Array<string> {
	let held = site.module === null ? undefined : attribution.get(site.module)

	if (held === undefined) {
		return []
	}

	let found = new Set<string>()

	for (let point of coveringPoints(held.points, site.position)) {
		for (let id of held.tests[point] ?? []) {
			found.add(id)
		}
	}

	return [...found].sort(
		(left, right) =>
			(order.get(left) ?? 0) - (order.get(right) ?? 0) ||
			(left < right ? -1 : left > right ? 1 : 0),
	)
}

// #endregion

// #region Where a mutant runs

type MutantRun = Extract<MutantWorkerResponse, { kind: "ran" }>

type MutantRequest = Omit<
	Extract<MutantWorkerRequest, { kind: "run" }>,
	"kind" | "id"
>

// The mutant Worker, from the driver's side. It boots on the first mutant and
// is replaced whenever it reports its last bundle loaded, since a loaded Module
// is never unloaded.
type MutantRunner = {
	// `timeout` is per mutant, in milliseconds, and required so a run can never
	// hang. See `mutantTimeout`.
	run: (request: MutantRequest, timeout: number) => Promise<MutantRun>
	dispose: () => Promise<void>
}

// How long one mutant may run, in milliseconds, since a mutation can make a
// loop endless. The multiple of the baseline allows for a loaded machine, and
// the floor for fast tests.
const MINIMUM_MUTANT_TIMEOUT = 5_000
const MUTANT_TIMEOUT_FACTOR = 10

export function mutantTimeout(baselineMilliseconds: number): number {
	return Math.max(
		MINIMUM_MUTANT_TIMEOUT,
		MUTANT_TIMEOUT_FACTOR * baselineMilliseconds,
	)
}

// Whether a Worker that answered with this phase may run the next mutant. A
// load or run failure was caught inside it. A timeout, a death or a failed
// answer was not.
function keepsWorker(phase: MutantPhase | null): boolean {
	return phase === null || phase === "load" || phase === "run"
}

function createMutantRunner(stores: MutantStores): MutantRunner {
	// This module's URL says whether the package runs as sources or as
	// published. See `workerFileName`.
	let workerURL = new URL(
		workerFileName(import.meta.url, "mutantWorker"),
		import.meta.url,
	)
	let worker: Worker | null = null
	let next = 0

	// The stores belong to the whole run, so they cross once per Worker rather
	// than once per mutant.
	let boot = (): Worker => {
		let fresh = new Worker(workerURL)

		fresh.postMessage({
			kind: "init",
			...stores,
		} satisfies MutantWorkerRequest)

		return fresh
	}

	let discard = async (held: Worker): Promise<void> => {
		if (worker === held) {
			worker = null
		}

		await held.terminate()
	}

	let stop = async (): Promise<void> => {
		let held = worker

		worker = null

		await held?.terminate()
	}

	return {
		run: async (request, timeout) => {
			let id = next

			next += 1

			let running = worker ?? boot()

			worker = running

			let answer = await new Promise<MutantRun>((resolve) => {
				let timer: ReturnType<typeof setTimeout> | null = null
				let settled = false
				// Every way out of the wait comes here, and only the first one
				// counts. It also clears the timer and the listeners.
				let settle = (run: MutantRun): void => {
					if (settled) {
						return
					}

					settled = true

					if (timer !== null) {
						clearTimeout(timer)
					}

					running.off("message", onMessage)
					running.off("error", onError)
					running.off("exit", onExit)
					resolve(run)
				}
				let failed = (problem: string, phase: MutantPhase): void => {
					settle({
						kind: "ran",
						id,
						events: [],
						problem,
						phase,
						exhausted: !keepsWorker(phase),
					})
				}
				let onMessage = (message: MutantWorkerResponse): void => {
					if (message.kind === "ran" && message.id === id) {
						settle(message)
					}
				}
				// A Worker that dies took its mutant's run with it, so the mutant
				// counts as noticed. The next mutant boots a fresh Worker.
				let onError = (error: unknown): void => {
					failed(rendered(error), "worker")
				}
				// A Worker can exit without an `error`, from a native crash or a
				// `process.exit` in a mutated Module. Without this the wait never
				// settles.
				let onExit = (code: number): void => {
					failed(
						`the mutant's Worker exited with code ${code} before it answered`,
						"worker",
					)
				}

				running.on("message", onMessage)
				running.on("error", onError)
				running.on("exit", onExit)
				timer = setTimeout(() => {
					failed(
						`the mutant did not finish within ${timeout} ms`,
						"timeout",
					)
				}, timeout)
				running.postMessage({
					kind: "run",
					id,
					...request,
				} satisfies MutantWorkerRequest)
			})

			// Only terminating stops a hung mutant. It also recycles a Worker
			// that `keepsWorker` rejects or that loaded its last bundle.
			if (answer.exhausted) {
				await discard(running)
			}

			return answer
		},
		dispose: stop,
	}
}

// #endregion

// #region The run

type MutantStatus = MutantRecord["status"]

// The Modules a run mutates, from the paths on the command line; none means
// every Module. A glob scopes to its literal head, so `src/*.es` scopes to
// `src`. Paths are canonical, like the Module paths they are compared with.
export function mutationScope(
	patterns: Array<string>,
	workingDirectory: string,
): Array<string> {
	return patterns.map((pattern) => {
		let magic = pattern.search(GLOB_PATTERN)
		let literal =
			magic === -1
				? pattern
				: pattern.slice(0, pattern.lastIndexOf("/", magic) + 1)

		return canonicalPath(
			path.resolve(workingDirectory, literal === "" ? "." : literal),
		)
	})
}

export function isInScope(module: string, scope: Array<string>): boolean {
	return (
		scope.length === 0 ||
		scope.some(
			(each) =>
				module === each || module.startsWith(`${each}${path.sep}`),
		)
	)
}

// Every site in scope, once per Module, ordered by file name and then site id.
// A Module two entries reach yields the same sites twice, so repeats are dropped.
export function collectSites(
	outcomes: Array<CompileOutcome>,
	scope: Array<string>,
): Array<MutationSite> {
	let byModule = new Map<string, Map<number, MutationSite>>()

	for (let outcome of outcomes) {
		for (let site of outcome.mutations ?? []) {
			if (site.module === null || !isInScope(site.module, scope)) {
				continue
			}

			let held = byModule.get(site.module)

			if (held === undefined) {
				held = new Map()
				byModule.set(site.module, held)
			}

			if (!held.has(site.id)) {
				held.set(site.id, site)
			}
		}
	}

	return [...byModule.keys()]
		.sort()
		.flatMap((module) =>
			[...byModule.get(module)!.values()].sort(
				(left, right) => left.id - right.id,
			),
		)
}

// What a spec may change and a user may not. A spec that proves a hang is
// caught needs a wait under `MINIMUM_MUTANT_TIMEOUT`.
export type MutationInternals = {
	timeoutFor?: (baselineMilliseconds: number) => number
}

export async function runMutation(
	invoked: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	internals: MutationInternals = {},
): Promise<number> {
	let timeoutFor = internals.timeoutFor ?? mutantTimeout
	let { json, quiet } = invoked.options
	let isLive = invoked.capabilities.liveRegion && !json && !quiet
	// The baseline runs in this process, so its streams are the project's for a while.
	let terminal = isLive ? createOwnTerminal() : invoked.terminal
	let context: CLIContext = {
		...invoked,
		terminal,
		report: { ...invoked.report, terminal },
	}
	let { configuration } = context

	// Bound before stdout is pointed at stderr, so a Module's own output never
	// lands in the event stream.
	let writeEvent = process.stdout.write.bind(process.stdout)
	let emit = (event: TestEvent): void => {
		if (context.options.json) {
			writeEvent(`${JSON.stringify(event)}\n`)
		}
	}
	// Every early exit writes the baseline's events, then a `mutation-end` of
	// zeros, so a stream always ends with its tally. See "Mutation runs" in
	// DEVELOPMENT.md.
	let stopEarly = async (
		code: number,
		reason: string,
		baseline: Array<TestEvent> = [],
	): Promise<number> => {
		for (let event of baseline) {
			emit(event)
		}

		emit({ schema: 1, kind: "mutation-end", ...tallyMutants([]) })

		await summariseMutation(context, {
			verdict: code === EXIT_SUCCESS ? "lookHere" : "failed",
			words: "NO MUTANTS RAN",
			reason,
		})

		return code
	}
	let contracts = resolveContracts(
		context.options,
		configuration.test.contracts,
	)
	let filters = resolveFilters(context.options, configuration.test.skipTags)
	let inputFileNames = await discoverTestFiles(files, command, {
		programName: context.programName,
		root: configuration.root,
		exclude: configuration.exclude,
		contracts,
	})

	if (inputFileNames.length === 0) {
		if (!context.options.json && !context.options.quiet) {
			context.terminal.out("")
			context.terminal.out(renderNoTests(files, context.report))
			context.terminal.out("")
		}

		return stopEarly(EXIT_SUCCESS, "There are no tests.")
	}

	// The baseline always compiles with the coverage counters, which the
	// attribution join reads. It never prints a coverage report.
	let instrumented: CLIContext = {
		...context,
		options: { ...context.options, coverage: true },
	}
	// The mode the project's own `essence test` runs in, so generated goals
	// count as tests and can kill mutants.
	let plan = await planCompilation(instrumented, command, inputFileNames, {
		emit: true,
		cacheOutput: true,
		tests: true,
		contracts,
		enumerateMutations: true,
	})
	let staging = await createStagingDirectory("essence-mutate-")
	let held = path.join(staging, "baseline")
	// Assigned once the baseline has run, and disposed of by the `finally`.
	let runner: MutantRunner | null = null
	let restoreOutput = (): void => {}
	let progress = new MutationProgress(context, plan.inputFileNames, {
		isInWorkers: plan.dispatcher.groups !== null,
		strict: context.options.strict,
	})

	try {
		await mkdir(held)

		let compilation = await runCompilation(instrumented, plan, {
			holdIn: held,
			sourcemapMode: "inline",
			// As for `essence test`.
			foldsFollowOn: !context.options.json,
			observer: progress,
		})
		// The baseline must compile and pass, since every verdict rests on it.
		let notCompiled = compilation.outcomes
			.filter((outcome) => !outcome.ok || !outcome.heldFileName)
			.map(notCompiledEvent)
		let isBroken = notCompiled.length > 0

		if (isBroken) {
			progress.stop()
		}

		printDiagnostics(context, compilation)

		let crashed = crashesOf(compilation.outcomes)

		if (crashed.length > 0) {
			if (json) {
				writeEvent(`${crashEvent(crashForJSON(context, crashed)!)}\n`)
			} else {
				printBaselineCrashes(context, crashed)
			}

			return stopEarly(EXIT_FAILURE, "The compiler crashed.", notCompiled)
		}

		if (isBroken) {
			context.terminal.err(
				`  ${context.palette.failed(
					context.theme.symbols.fail,
				)} the project did not compile — a mutation run needs a baseline that does`,
			)

			return stopEarly(
				EXIT_FAILURE,
				"The project did not compile.",
				notCompiled,
			)
		}

		let sources = new Map<string, string>()

		for (let outcome of compilation.outcomes) {
			for (let module of outcome.modules) {
				sources.set(module.fileName, module.sourceText)
			}
		}

		let stored: Record<string, SnapshotStore> = await readSnapshots(
			sources.keys(),
		)
		let corpus = await readCorpus(sources.keys())
		let counterexamples: Record<string, CorpusStore> = corpus.stores

		runner = createMutantRunner({ snapshots: stored, counterexamples })

		// One seed for the baseline and every mutant.
		let seed = context.options.seed ?? randomSeed()
		let events: Array<TestEvent> = []

		progress.endCompile()
		context.github?.hold()

		// A live run prints it above the progress, until the end: a timer of the
		// baseline may still write while the mutants run.
		let restore = isLive
			? redirectOutput((text) => context.terminal.err(text))
			: redirectStdout()

		restoreOutput = restore

		let suites: Array<LoadedSuite>
		let focused: boolean

		try {
			let bundles = await loadBundles(
				compilation.outcomes.map((outcome) => ({
					inputFileName: outcome.inputFileName,
					bundle: outcome.heldFileName as string,
				})),
			)

			suites = claimRegistries(bundles)
			focused = (
				await runSuites(
					suites,
					suites,
					filters,
					(event) => events.push(event),
					{
						// Which points each test reached, for the attribution join.
						coverage: { byTest: true },
						snapshots: { stored },
						properties: {
							seed,
							cases: context.options.cases,
							counterexamples,
						},
					},
				)
			).focused
		} finally {
			if (!isLive) {
				restore()
			}
		}

		let baseline = collectTestRun(events)
		let sourceOf = (module: string | null): string | null =>
			module === null ? null : (sources.get(module) ?? null)

		if (baseline.counts.failed > 0) {
			progress.stop()
			context.terminal.err(
				`  ${context.palette.failed(
					context.theme.symbols.fail,
				)} ${context.palette.context(
					`${baseline.counts.failed} test${
						baseline.counts.failed === 1 ? "" : "s"
					} already fail — a mutation run needs a baseline that passes`,
				)}`,
			)

			annotateBaseline(context, baseline, sourceOf)

			return stopEarly(
				EXIT_FAILURE,
				"Some tests fail already, and a mutation run needs a baseline that passes.",
				events,
			)
		}

		// A focused baseline is refused under any filter. The silenced tests
		// would leave their sites looking unreached, and the score would be wrong.
		if (focused) {
			progress.stop()

			if (!context.options.json) {
				context.terminal.err("")

				for (let block of renderFocusedTests(
					focusedTests(suites),
					context.report,
					sourceOf,
				)) {
					context.terminal.err(block)
				}
			}

			annotateBaseline(context, baseline, sourceOf, focusedTests(suites))

			return stopEarly(EXIT_FOCUSED, "A test is still focused.", events)
		}

		let { attribution, durations } = foldBaseline(baseline, events)

		// Nothing reads the baseline's events past the folds, so they are freed
		// before the mutant loop.
		events.length = 0

		// The order the run met each test. A Worker runs a covering list in this
		// order and stops at the first kill, so the named killer is stable.
		let order = new Map<string, number>()
		let entryOf = new Map<string, string>()

		for (let suite of suites) {
			for (let test of suite.registry.tests) {
				order.set(test.entry.id, order.size)
				entryOf.set(test.entry.id, suite.inputFileName)
			}
		}

		let scope = mutationScope(files, process.cwd())
		let sites = collectSites(compilation.outcomes, scope)
		let mutants: Array<MutantRecord> = []
		let compiled = 0
		let crashes: Array<Crash> = []
		// Each verdict is streamed as it is reached. The human report reads
		// `mutants` once at the end.
		let record = (mutant: MutantRecord): void => {
			mutants.push(mutant)
			emit({ schema: 1, kind: "mutant", ...mutant })
		}

		// Every site is joined first, so that the progress knows how many to expect.
		let joined = sites.map((site) => ({
			site,
			covering: coveringTests(site, attribution, order),
		}))
		let covered = joined.filter(
			({ covering }) => covering.length > 0,
		).length
		// The limit counts compiled mutants only, so every uncovered site is
		// recorded whatever the limit. Sites past it are counted as unjudged. See
		// "Mutation runs" in DEVELOPMENT.md.
		let total = Math.min(covered, context.options.mutationLimit ?? covered)
		let unjudged = covered - total

		progress.plan({ total, uncovered: sites.length - covered, unjudged })

		for (let [index, { site, covering }] of joined.entries()) {
			if (covering.length === 0) {
				record(recordOf(site, "uncovered", null, 0))
			} else if (compiled < total) {
				compiled += 1
				progress.judging(site)

				let verdict = await judge({
					site,
					covering,
					entryOf,
					plan,
					context,
					staging,
					index: compiled,
					runner,
					seed,
					durations,
					timeoutFor,
					contracts,
					crashes,
				})

				record(verdict)
				progress.record(verdict)
			}

			// The sites of a file follow each other, so its report is complete here.
			if (joined[index + 1]?.site.module !== site.module) {
				progress.finishFile(
					renderMutatedFile(
						site.module,
						mutants.filter(({ module }) => module === site.module),
						sourceOf(site.module),
						context.report,
					),
				)
			}
		}

		let counts = tallyMutants(mutants, sites.length)

		emit({ schema: 1, kind: "mutation-end", ...counts })

		// A score is information, so only `--strict` fails a run with survivors.
		let hasFailed = context.options.strict && counts.survived > 0

		// Under `--json`, stdout carries only the event stream.
		if (!context.options.json && !context.options.quiet) {
			let report = renderMutation(mutants, context.report, sourceOf, {
				unjudged,
				strict: context.options.strict,
			})

			progress.replace((printed) => {
				let rest = report.slice(printed).join("\n")

				// A run that fails goes to stderr as a whole, as any `essence test`.
				if (hasFailed) {
					context.terminal.err(rest)
				} else {
					context.terminal.out(rest)
				}
			})
		}

		await summariseMutation(context, {
			...scoreOf(counts, context.options.strict),
			counts,
			unjudged,
		})

		// The mutants count as invalid, so the score stands. The crash is still a bug.
		printMutantCrashes(context, crashes)

		return hasFailed ? EXIT_FAILURE : EXIT_SUCCESS
	} finally {
		// Whatever ended the run, nothing is left on the screen that still moves.
		progress.stop()
		restoreOutput()
		await runner?.dispose()
		await plan.dispatcher.dispose()
		await rm(staging, { recursive: true, force: true })
	}
}

// Shows GitHub the tests that a baseline is refused for.
function annotateBaseline(
	context: CLIContext,
	baseline: TestRun,
	sourceOf: SourceLookup,
	focused: Array<FocusedTest> = [],
): void {
	reportTestsToGitHub(context, baseline, {
		sourceOf,
		focused,
		coverage: null,
		hasReports: false,
	})
}

function printBaselineCrashes(
	context: CLIContext,
	crashes: Array<Crash>,
): void {
	let { palette, terminal } = context

	terminal.err("")
	terminal.err(
		`  ${palette.badge.failed(verdicts.crash.failed)}  a mutation run needs a project that compiles`,
	)
	printCrashes(context, crashes)
}

function printMutantCrashes(context: CLIContext, crashes: Array<Crash>): void {
	if (crashes.length === 0) {
		return
	}

	let { palette, terminal, theme } = context

	terminal.err("")
	terminal.err(
		`  ${palette.lookHere(
			theme.symbols.warning,
		)} the compiler crashed on ${pluralise(crashes.length, "mutant")}`,
	)
	printCrashes(context, crashes)
}

// What the run needs from the baseline: which tests reach which point, and how
// long each test took.
function foldBaseline(
	baseline: TestRun,
	events: Array<TestEvent>,
): {
	attribution: Map<string, ModuleAttribution>
	durations: Map<string, number>
} {
	return {
		attribution: attributionOf(events),
		durations: new Map(
			baseline.tests.map((test) => [test.id, test.duration]),
		),
	}
}

// A site and its verdict, as the event and the report read it.
function recordOf(
	site: MutationSite,
	status: MutantStatus,
	killedBy: string | null,
	tests: number,
): MutantRecord {
	return {
		module: site.module,
		position: site.position,
		operator: site.operator,
		description: site.description,
		status,
		killedBy,
		tests,
	}
}

// Compiles and runs one mutant. Every entry holding a covering test is
// recompiled with the mutation and runs its own share of the covering tests.
async function judge(work: {
	site: MutationSite
	covering: Array<string>
	entryOf: Map<string, string>
	plan: Awaited<ReturnType<typeof planCompilation>>
	context: CLIContext
	staging: string
	index: number
	runner: MutantRunner
	seed: string
	// Each covering test's baseline duration, which the mutant's wait is
	// measured against.
	durations: Map<string, number>
	timeoutFor: (baselineMilliseconds: number) => number
	// Must match the baseline, whose covering tests may be generated goals.
	contracts: boolean
	// Where the compiler threw on a mutant, added to.
	crashes: Array<Crash>
}): Promise<MutantRecord> {
	let byEntry = new Map<string, Array<string>>()

	for (let id of work.covering) {
		let entry = work.entryOf.get(id)

		if (entry === undefined) {
			continue
		}

		let held = byEntry.get(entry)

		if (held === undefined) {
			byEntry.set(entry, [id])
		} else {
			held.push(id)
		}
	}

	let verdict = (
		status: MutantStatus,
		killedBy: string | null = null,
	): MutantRecord =>
		recordOf(work.site, status, killedBy, work.covering.length)
	let step = 0

	for (let [entry, ids] of byEntry) {
		// A fresh directory per mutant, emitted into directly, for the reason
		// `loadBundles` needs one per run.
		let directory = path.join(
			work.staging,
			"mutants",
			`${work.index}-${step}`,
		)

		step += 1

		await mkdir(directory, { recursive: true })

		let outcome = await work.plan.dispatcher.compile({
			inputFileName: entry,
			outputFileName: path.join(directory, "mutant.mjs"),
			minify: false,
			sourcemap: false,
			// Without the coverage counters, which only the baseline needs.
			optimisation: optimiserOptionsFor(work.context.options),
			tests: true,
			contracts: work.contracts,
			mutation: {
				module: work.site.module as string,
				site: work.site.id,
			},
		})

		// A mutant that does not compile is invalid, not killed: the tests never
		// saw it.
		if (!outcome.ok || outcome.outputFileName === null) {
			let refused = outcome.diagnostics.find(
				({ code }) => code === "file-system-error",
			)

			// No mutant can be judged on a full disk, for example.
			if (refused !== undefined) {
				throw new MachineRefusal({
					message: refused.message,
					help: refused.helps.join(" "),
				})
			}

			work.crashes.push(...crashesOf([outcome]))

			return verdict("invalid")
		}

		let answer = await work.runner.run(
			{
				bundle: outcome.outputFileName,
				ids,
				seed: work.seed,
				cases: work.context.options.cases,
			},
			work.timeoutFor(
				ids.reduce(
					(total, id) => total + (work.durations.get(id) ?? 0),
					0,
				),
			),
		)

		// A hung mutant counts as caught, since a run that never ends is
		// noticed. Any other problem, such as a failed load or a dead Worker, is
		// a kill with no killer to name.
		if (answer.phase !== null) {
			return verdict(answer.phase === "timeout" ? "hung" : "killed")
		}

		let failure = answer.events.find((event) => event.kind === "test-fail")

		if (failure !== undefined && failure.kind === "test-fail") {
			return verdict("killed", failure.id)
		}
	}

	return verdict("survived")
}

// #endregion
