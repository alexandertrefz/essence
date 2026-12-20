import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { parentPort, workerData } from "node:worker_threads"

import {
	type EssenceFrame,
	stackReader,
	stopBundler,
} from "@essence-lang/compiler/bundler"
import { compileToMemory } from "@essence-lang/compiler/embed"
import type { ModuleHost } from "@essence-lang/compiler/modules"
import { defaultOptimiserOptions } from "@essence-lang/compiler/optimiser"
import {
	benchmarkOrigin,
	collectSnapshots,
	readBenchmarks,
	readSnapshots,
	removeStagingDirectory,
	type SourceRewrite,
	writeSnapshots,
} from "@essence-lang/compiler/testing"
import { writeInlineSnapshots } from "@essence-lang/formatter/snapshots"
import { stackOf } from "@essence-lang/runtime/errorText"
import {
	type entryPoints,
	pathOf,
	type Registry,
	type TestEvent,
} from "@essence-lang/runtime/Testing"

import type {
	TestEntry,
	TestSite,
	TestStack,
	TestWorkerData,
	TestWorkerRequest,
	TestWorkerResponse,
} from "./testProtocol"

// The Worker end of the test session. It compiles each entry, stages the
// bundle, imports it and runs it. Only rendered events cross back, since a
// value's Type key is a Symbol of one realm. `buildServer.js` bundles this
// entry on its own. See "Why a Worker" in DEVELOPMENT.md.

// How many distinct bundles one Worker loads before it asks to be replaced.
// None can be unloaded, and an editing session compiles new ones constantly.
const BUNDLE_LIMIT = 128

// How long esbuild's service outlives the last run. It keeps the memory it grew
// until it stops, so a burst of edits reuses it warm and an idle window gives
// the memory back. See "The test session's esbuild" in
// packages/vscode-extension/DEVELOPMENT.md.
const BUNDLER_GRACE_IN_MILLISECONDS = 15_000

type TestEntryPoints = typeof entryPoints
type LoadedTestBundle = { $tests?: TestEntryPoints }

let { staging, bundlerGrace = BUNDLER_GRACE_IN_MILLISECONDS } =
	workerData as TestWorkerData
// Counts down to stopping esbuild's service, from the end of the last run.
let bundlerIdle: ReturnType<typeof setTimeout> | null = null
// Keyed by staged file, as `import()` caches a Module, so a bundle run again
// does not count toward `BUNDLE_LIMIT`.
let loaded = new Set<string>()

// Descriptor 0 is the Server's LSP input. Tests, and a Module's statements run
// as its bundle loads, read an empty input instead.
let fileSystem = process.getBuiltinModule("node:fs")
let readSync = fileSystem.readSync as (...values: Array<unknown>) => number

fileSystem.readSync = ((descriptor: unknown, ...rest: Array<unknown>) =>
	descriptor === 0
		? 0
		: readSync(descriptor, ...rest)) as typeof fileSystem.readSync

// The file a bundle is staged as, in a directory of its own.
const BUNDLE_NAME = "tests.mjs"

// An engine keeps ten frames of a stack by default, and the calls between a test
// and what threw are often the runtime's.
Error.stackTraceLimit = 50

// A bundle is named for its hash, so unchanged sources reuse the Module this
// Worker already imported.
function stage(hash: string, code: string): string {
	let directory = path.join(staging, hash)
	let file = path.join(directory, BUNDLE_NAME)

	mkdirSync(directory, { recursive: true, mode: 0o700 })
	writeFileSync(file, code)

	return file
}

// An overlay wins over disk: an unsaved buffer is the file's only true
// version, and maybe its only one.
function hostOf(overlays: Record<string, string>): ModuleHost {
	return {
		readFile(filePath: string): string | undefined {
			let overlay = overlays[filePath]

			if (overlay !== undefined) {
				return overlay
			}

			try {
				return readFileSync(filePath, "utf-8")
			} catch {
				return undefined
			}
		},
	}
}

function rendered(error: unknown): string {
	return error instanceof Error ? stackOf(error) : String(error)
}

// The tests of one Module, read off its manifest rather than off a run, even
// for a narrowed run, since a tree lists what exists.
function sitesOf(registry: Registry, entry: string): Array<TestSite> {
	return registry.tests.map(({ entry: test }) => ({
		id: test.id,
		name: test.name,
		row: test.row,
		// The runtime's own rule: a table test's rows report under their shared
		// template.
		suitePath: pathOf(test),
		file: entry,
		range: test.position,
		keywordRange: test.keywordPosition,
		tags: test.tags,
		focused: test.focused,
		skipped: test.skipped,
		benchmark: test.benchmark,
	}))
}

// Where each test that threw was. The map of a bundle is read only here, since
// most runs throw nothing.
async function stacksOf(
	events: Array<TestEvent>,
	sites: Array<TestSite>,
	bundle: string,
	code: string,
): Promise<Array<TestStack>> {
	let thrown = events.flatMap((event) =>
		event.kind === "test-fail" && event.error !== null
			? [{ id: event.id, name: event.name, error: event.error }]
			: [],
	)

	if (thrown.length === 0) {
		return []
	}

	let read = await stackReader(
		code,
		`${path.basename(path.dirname(bundle))}/${BUNDLE_NAME}`,
	)

	return thrown.flatMap(({ id, name, error }) => {
		let site = sites.find((each) => each.id === id)
		let frames = read(error)

		// An error without a place of its own, such as a slower benchmark.
		if (site === undefined || frames.length === 0) {
			return []
		}

		let { range, file } = site
		let inTest = (frame: EssenceFrame) =>
			frame.file === file &&
			frame.line >= range.start.line &&
			frame.line <= range.end.line
		let labelled = frames.map((frame) => ({
			label: frame.name ?? (inTest(frame) ? name : "function literal"),
			file: frame.file,
			line: frame.line,
			column: frame.column,
		}))
		let { start } = site.keywordRange

		// A deep recursion pushes the test off the stack the engine keeps.
		return [
			{
				id,
				frames: frames.some(inTest)
					? labelled
					: [...labelled, { label: name, file, ...start }],
			},
		]
	})
}

async function runEntry(
	request: Extract<TestWorkerRequest, { kind: "run" }>,
	entry: TestEntry,
): Promise<TestWorkerResponse> {
	// What the entry's run came to. A run that stopped early has nothing but
	// its `problem`, or `compiled` where only the tests were missing.
	let answer = ({
		events = [],
		sites = [],
		focused = false,
		compiled = false,
		problem = null,
		rewrites = [],
		stacks = [],
	}: {
		events?: Array<TestEvent>
		sites?: Array<TestSite>
		focused?: boolean
		compiled?: boolean
		problem?: string | null
		rewrites?: Array<SourceRewrite>
		stacks?: Array<TestStack>
	}): TestWorkerResponse => ({
		kind: "entry",
		run: request.run,
		entry: entry.filePath,
		events,
		sites,
		focused,
		compiled,
		problem,
		rewrites,
		stacks,
	})
	// The project's own filters under the run's, so each project of a workspace
	// runs as its author asked.
	let filters = { ...request.filters, skipTags: entry.skipTags }
	let bundle: string
	let code: string

	try {
		let emitted = await compileToMemory(entry.filePath, {
			host: hostOf(request.overlays),
			tests: true,
			// Part of the compile mode and so of `bundleHash`, as `tests` is: the goals
			// are a suite synthesized from unchanged sources.
			contracts: entry.contracts,
			// Part of the Optimiser's Options and so of `bundleHash`, so instrumented and
			// plain bundles never share a staged name.
			...(request.coverage
				? {
						optimisation: {
							...defaultOptimiserOptions,
							coverage: true,
						},
					}
				: {}),
		})

		if (emitted.code === "") {
			// What stopped it, in one line. The analysis publishes the Diagnostics.
			return answer({
				problem:
					emitted.diagnostics
						.map(
							(diagnostic) =>
								`[${diagnostic.code}] ${diagnostic.message}`,
						)
						.join("; ") || "the compile stopped",
			})
		}

		code = emitted.code
		bundle = stage(emitted.bundleHash, code)
	} catch (error) {
		return answer({ problem: rendered(error) })
	}

	try {
		let module = (await import(
			pathToFileURL(bundle).href
		)) as LoadedTestBundle
		let tests = module.$tests

		loaded.add(bundle)

		if (tests === undefined) {
			return answer({ compiled: true })
		}

		// This Module's tests only, so a file several entries import reports once.
		// Every section is exactly one entry's.
		let registry = tests.registryOf(
			tests
				.registry()
				.modules.filter((each) => each.module === entry.filePath),
		)
		let selection = {
			...filters,
			...(request.ids.length > 0 ? { ids: request.ids } : {}),
		}
		let events: Array<TestEvent> = []
		// The stored snapshots of every Module of the bundle, read here, since
		// only the Worker has a filesystem.
		let modules = registry.modules.flatMap((each) =>
			each.module === null ? [] : [each.module],
		)
		let stored = await readSnapshots(modules)
		// A session measures only a benchmark it is asked for by id, and only then
		// is there a baseline to hold it to.
		let measures = registry.tests.some(
			({ entry: test }) =>
				test.benchmark && request.ids.includes(test.id),
		)

		await tests.run(registry, {
			// The bundle's own start and end events are dropped: one cycle may cover
			// several entries, and its counts travel on the notification.
			sink: (event) => {
				if (event.kind === "run-start" || event.kind === "run-end") {
					return
				}

				events.push(event)
			},
			filters: selection,
			// A bundle without counters answers with nothing, at no cost.
			coverage: request.coverage,
			// The same instrumented run attributes coverage to tests, one
			// `test-coverage` event per test per Module, which lets a change re-run only
			// the tests it reached.
			coverageByTest: request.coverage,
			snapshots: stored,
			...(measures
				? {
						benchmarks: await readBenchmarks(modules),
						origin: benchmarkOrigin(),
					}
				: {}),
			...(request.replay === null ? {} : request.replay),
			update: request.update,
		})

		// Only where the run was asked to record: a session runs on every keystroke,
		// and must not change files under a reader who is typing.
		let written = request.update
			? await writeSnapshots({
					snapshots: collectSnapshots(events),
					sources: sourcesOf(request.overlays, modules),
					stored,
					inline: () => Promise.resolve(writeInlineSnapshots),
					// Companion files are written here; a source comes back as an edit, since
					// its buffer may be unsaved.
					writeSources: false,
				})
			: null

		let sites = sitesOf(registry, entry.filePath)

		return answer({
			events,
			sites,
			stacks: await stacksOf(events, sites, bundle, code),
			focused: (await tests.select(registry, filters)).focused,
			compiled: true,
			problem:
				written === null || written.problems.length === 0
					? null
					: written.problems.join("; "),
			rewrites: written?.sources ?? [],
		})
	} catch (error) {
		return answer({ compiled: true, problem: rendered(error) })
	}
}

// What each Module of the run says: its unsaved buffer or its file. A rewrite
// is spliced into the text the run compiled, or it lands on the wrong line.
function sourcesOf(
	overlays: Record<string, string>,
	modules: Array<string>,
): Map<string, string> {
	let sources = new Map<string, string>()

	for (let module of modules) {
		let overlay = overlays[module]

		if (overlay !== undefined) {
			sources.set(module, overlay)

			continue
		}

		try {
			sources.set(module, readFileSync(module, "utf8"))
		} catch {}
	}

	return sources
}

function send(message: TestWorkerResponse): void {
	parentPort?.postMessage(message)
}

async function handle(request: TestWorkerRequest): Promise<void> {
	// No countdown runs while a request is in flight.
	if (bundlerIdle !== null) {
		clearTimeout(bundlerIdle)
		bundlerIdle = null
	}

	if (request.kind === "close") {
		removeStagingDirectory(staging)
		parentPort?.close()

		return
	}

	for (let entry of request.entries) {
		send(await runEntry(request, entry))
	}

	// Unreferenced, so the countdown never keeps the Worker alive.
	bundlerIdle = setTimeout(() => {
		bundlerIdle = null
		void stopBundler()
	}, bundlerGrace)
	bundlerIdle.unref()

	send({
		kind: "done",
		run: request.run,
		exhausted: loaded.size >= BUNDLE_LIMIT,
	})
}

// One request at a time, in arrival order. A bundle is imported once, so two
// runs of it at once would share its runtime's output sink and coverage span.
let queue: Promise<void> = Promise.resolve()

parentPort?.on("message", (request: TestWorkerRequest) => {
	queue = queue.then(() => handle(request)).catch(() => {})
})

send({ kind: "ready" })
