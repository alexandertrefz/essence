import type { common } from "@essence-lang/interfaces"

import { stackOf } from "./errorText"
import { memoryFiles } from "./Files"
import {
	decode,
	encode,
	type EncodedValue,
	type Generator,
	GenerationFailure,
	generate,
	mutate,
	shrink,
} from "./Generators"
import {
	frozenClock,
	hasReadHostClock,
	hasTouchedHostFiles,
	recordingTerminal,
	refusingHttp,
	withHost,
} from "./Host"
import { anyIs } from "./internalHelpers"
import { materialise } from "./List"
import {
	type RandomnessType,
	below,
	createRandomness,
	entropySource,
	fraction,
	hasDrawnEntropy,
	nextWord,
	seedOf,
} from "./Randomness"
import { caseText, kindOf } from "./registry"
import { createString, type StringType } from "./String"
import {
	getStringRepresentation,
	hasReadHostInput,
	type OutputStream,
} from "./Terminal"
import { type AnyType, typeKeySymbol, unboxed } from "./type"

// The test runtime, which the Compiler calls for a `tests { … }` section and
// nothing else. See "The test runtime" in DEVELOPMENT.md.

// #region The manifest a Module registers

// The Compiler's Position, spelled here since the runtime does not depend on
// `@essence-lang/interfaces`. Lines and columns are 1-based.
export type Cursor = { line: number; column: number }
export type Range = { start: Cursor; end: Cursor }

// An instrumented point and its source text, so a reader can name what was
// recorded without the file. Emitted once per Module, indexed by point id.
export type Span = Range & { source: string }

// What the runner can read of a test without running it. `id` is the
// structural identity, and `name` the template. A rendered name arrives in
// `TestContext.names`.
export type TestManifestEntry = {
	id: string
	name: string
	// Whether the name has a hole, so the Module must run to render it. The
	// Compiler records it, since a plain name may hold a brace.
	interpolated: boolean
	// The row of a table test, or null for a test that runs once.
	row: number | null
	suitePath: Array<string>
	tags: Array<string>
	focused: boolean
	skipped: string | null
	// A benchmark runs only under `bench` or when named, since it runs its
	// body hundreds of times.
	benchmark: boolean
	// A synthesized contract goal's case budget, and null for a written test.
	// An explicit `--cases` wins.
	cases: number | null
	// The identity without the Module path, which keys what is stored beside
	// the file. The Compiler spells it.
	key: string
	position: Range
	keywordPosition: Range
}

// Where a test is reported. A table test's rows group under its template, as
// under a suite.
export function pathOf(entry: TestManifestEntry): Array<string> {
	return entry.row === null
		? entry.suitePath
		: [...entry.suitePath, entry.name]
}

// One Module's tests. `run` runs the setup a test can see and then the test
// its context names. See "Running a test without waiting" in DEVELOPMENT.md.
export type TestModule = {
	module: string | null
	spans: Array<Span>
	tests: Array<TestManifestEntry>
	run: (context: TestContext) => Ran
}

// A promise where a body completes something, and `undefined` otherwise. See
// "Running a test without waiting" in DEVELOPMENT.md.
export type Ran = void | Promise<void>

// Per bundle, filled as each Module is evaluated. See "The test runtime" in
// DEVELOPMENT.md.
const registered: Array<TestModule> = []

export function register(module: TestModule): TestModule {
	registered.push(module)

	return module
}

export type RegisteredTest = {
	module: TestModule
	entry: TestManifestEntry
	// Which `entry` call inside `module.run` this is.
	index: number
}

export type Registry = {
	modules: Array<TestModule>
	tests: Array<RegisteredTest>
	// By structural id. The last of two tests sharing an id wins rather than
	// throwing.
	byId: Map<string, RegisteredTest>
}

// Everything registered so far, asked after the bundle has loaded.
export function registry(): Registry {
	return registryOf(registered)
}

// The same index over Modules a caller holds.
export function registryOf(modules: Array<TestModule>): Registry {
	let tests: Array<RegisteredTest> = []
	let byId = new Map<string, RegisteredTest>()

	for (let module of modules) {
		module.tests.forEach((entry, index) => {
			let test = { module, entry, index }

			tests.push(test)
			byId.set(entry.id, test)
		})
	}

	return { modules: [...modules], tests, byId }
}

// #endregion

// #region Coverage

// What one counter counts: the Compiler's `CoveragePoint`, spelled here.
export type CoveragePoint = {
	kind: "statement" | "branch" | "case" | "construction"
	label: string
	scope: string
	position: Range
	refinement: boolean
	tag: string | null
}

// A Choice's declared Cases, so a report can name the ones nothing built.
export type CoverageChoice = {
	name: string
	cases: Array<string>
	position: Range
}

export type CoverageModule = {
	module: string | null
	points: Array<CoveragePoint>
	choices: Array<CoverageChoice>
}

// Counts a point, and answers the value it is handed.
export type CoverageCounter = {
	(point: number): void
	<Value extends AnyType>(point: number, value: Value): Value
}

type CoverageRecord = {
	module: CoverageModule
	counts: Array<number>
	// The counts loading left, which each later run resets to. See "Counting
	// coverage" in DEVELOPMENT.md.
	baseline: Array<number> | null
	// The span each point was last touched in.
	marks: Array<number>
}

// Per bundle, as the test registry is.
const covered: Array<CoverageRecord> = []

// The current span, one test long, and the points first touched in it. See
// "Counting coverage" in DEVELOPMENT.md.
let epoch = 0
let touched: Array<{ record: CoverageRecord; point: number }> = []

export function beginCoverageSpan(): void {
	epoch += 1
	touched.length = 0
}

export function touchedGround(): number {
	return touched.length
}

// The span's touches, which a reader never changes.
function coverageTouches(): Array<{ record: CoverageRecord; point: number }> {
	return touched
}

// Called as each instrumented Module is evaluated, answering a closure over
// its own counts.
export function counters(module: CoverageModule): CoverageCounter {
	let counts = module.points.map(() => 0)
	let marks = module.points.map(() => 0)
	let record: CoverageRecord = { module, counts, baseline: null, marks }

	covered.push(record)

	return ((point: number, value?: AnyType) => {
		// The first touch in this span.
		if (marks[point] !== epoch) {
			marks[point] = epoch
			touched.push({ record, point })
		}

		counts[point] = (counts[point] ?? 0) + 1

		return value
	}) as CoverageCounter
}

// What a run counted, per Module, at any moment of the run.
export type CoveredPoint = CoveragePoint & { count: number }

export type CoverageReport = {
	module: string | null
	points: Array<CoveredPoint>
	choices: Array<CoverageChoice>
	// The points that ran while the Module loaded, which no test's span holds.
	loaded: Array<number>
}

export function coverage(): Array<CoverageReport> {
	return covered.map((record) => ({
		module: record.module.module,
		points: record.module.points.map((point, index) => ({
			...point,
			count: record.counts[index] ?? 0,
		})),
		choices: record.module.choices,
		// A point counted in the baseline ran at load.
		loaded:
			record.baseline === null
				? []
				: record.baseline.flatMap((count, index) =>
						count > 0 ? [index] : [],
					),
	}))
}

// The first call records the baseline, and every later call resets to it.
export function beginCoverageRun(): void {
	for (let record of covered) {
		if (record.baseline === null) {
			record.baseline = [...record.counts]

			continue
		}

		for (let index = 0; index < record.counts.length; index += 1) {
			record.counts[index] = record.baseline[index] ?? 0
		}
	}
}

// #endregion

// #region The per-test context

// One recorded value: the point it was recorded at, and what stood there.
export type Trace = { point: number; value: AnyType }

// Which statement asserted: a test's `constant` asserts its Matcher matches.
export type AssertionForm = "expect" | "require" | "constant"

// What an `expect` or `require` recorded: whether it held, the values traced
// on the way, and the operands of an `is` to diff.
export type Expectation = {
	form: AssertionForm
	point: number
	passed: boolean
	traces: Array<Trace>
	comparison: RecordedComparison | null
	// A snapshot assertion's two texts, and null for any other assertion.
	snapshot: SnapshotComparison | null
}

export type SnapshotComparison = {
	name: string | null
	expected: string | null
	actual: string
}

// The operands of an assertion's top-level `is` or `isNot`, named by the
// points the Compiler traced them at.
export type Comparison = { kind: "is" | "isNot"; left: number; right: number }

export type RecordedComparison = {
	kind: "is" | "isNot"
	left: AnyType | undefined
	right: AnyType | undefined
}

export type OutputChunk = { stream: OutputStream; text: string }

// One Module's stored snapshots, by name. See "What a test keeps beside its
// file" in DEVELOPMENT.md.
export type SnapshotStore = Record<string, string>

// A stored value, under its Parameter's name rather than its position.
export type StoredValue = { name: string; data: EncodedValue }

export type StoredCounterexample = { values: Array<StoredValue> }

// One Module's stored counterexamples, by test key.
export type CorpusStore = Record<string, Array<StoredCounterexample>>

// What `matches snapshot` compares against. `slot` is the point a recorded
// value is written back into.
export type SnapshotSlot = {
	name: string | null
	recorded: string | null
	slot: number
}

// `written` passes, and the runner must write the snapshot down.
export type SnapshotStatus = "written" | "matched" | "mismatched"

export type RecordedSnapshot = {
	point: number
	slot: number
	name: string | null
	status: SnapshotStatus
	text: string
	recorded: string | null
}

// Where a time was measured, in words for a reader: the machine, such as `Apple M3
// Max (darwin arm64)`, and the JavaScript runtime with its version.
export type BenchmarkOrigin = { machine: string; runtime: string }

// What a benchmark is held to. A baseline recorded before origins were has none.
export type StoredBenchmark = {
	nanoseconds: number
	origin: BenchmarkOrigin | null
}

// One Module's stored benchmark baselines, by test key.
export type BenchmarkStore = Record<string, StoredBenchmark>

// `regressed` fails. `written` and `improved` pass.
export type BenchmarkStatus = "written" | "matched" | "regressed" | "improved"

// One measurement. `nanoseconds` is one run of the body in the median batch,
// rounded so it prints the same each time.
export type BenchmarkResult = {
	key: string
	nanoseconds: number
	iterations: number
	samples: number
	baseline: number | null
	ratio: number | null
	status: BenchmarkStatus
	// Where this run measured, and where the baseline was recorded. Each is null
	// where nobody said.
	origin: BenchmarkOrigin | null
	baselineOrigin: BenchmarkOrigin | null
}

export type TestContext = {
	// The `entry` to run. `-1` runs none, which renders the names.
	index: number
	// The rendered interpolated names, by entry index.
	names: Map<number, string>
	// The traces since the last assertion took them.
	traces: Array<Trace>
	// What the `//?` value comments recorded, kept for the whole test.
	probes: Array<Trace>
	expectations: Array<Expectation>
	// Every snapshot assertion, held or not, since a run may write one down.
	snapshots: Array<RecordedSnapshot>
	// The stores, and whether a mismatch replaces rather than fails. See
	// "What a test keeps beside its file" in DEVELOPMENT.md.
	stored: SnapshotStore
	benchStored: BenchmarkStore
	origin: BenchmarkOrigin | null
	updating: boolean
	row: number | null
	key: string
	// A coverage run does not measure, since its counters slow the body. The
	// body still runs once.
	measure: boolean
	// Off during measured batches, so the clock times the body alone. A failed
	// `require` still ends the run.
	recording: boolean
	// The run's seed, and `word`, the seed folded with the test's id. A test
	// replayed alone draws what the whole run drew for it.
	property: PropertySettings
	// What this context's property test did, or null.
	propertyResult: PropertyResult | null
	// What this context's benchmark measured, or null.
	benchmarkResult: BenchmarkResult | null
	// The clock in milliseconds, on the context so that a spec can drive it.
	clock: () => number
	output: Array<OutputChunk>
	// Where the running body's output starts in `output`, so `printed` leaves
	// the setup's out.
	bodyOutput: number
	// The bundle's coverage so far, the same for every context.
	coverage: () => Array<CoverageReport>
}

// `replays` are this test's stored counterexamples, run first. One that
// still fails ends the test before any case is drawn.
export type PropertySettings = {
	seed: string
	word: number
	cases: number
	replays: Array<StoredCounterexample>
}

export type PropertyCounterexample = { name: string; value: string }

export type PropertyResult = {
	// How many cases ran.
	cases: number
	// How many cases were asked for. Sizes grow over the whole run, so a replay
	// needs this as well as the seed.
	requested: number
	seed: string
	shrinks: number
	counterexample: Array<PropertyCounterexample> | null
	// Counted apart from `cases`, since a replay draws nothing.
	replayed: number
	// The stored entries that no longer decode, which the runner drops.
	stale: Array<number>
	// Whether the failure came from a replay rather than a draw.
	fromCorpus: boolean
	// The shrunk counterexample, encoded to store, or null where a Parameter
	// can not be written down.
	encoded: Array<StoredValue> | null
}

// The cases a property runs where nobody said.
export const DEFAULT_CASES = 100

// `performance.now`, or `Date.now` on a host without it. `Date.now` counts whole
// milliseconds, and most tests take less than one.
function defaultClock(): number {
	return typeof performance === "undefined" ? Date.now() : performance.now()
}

export function createContext(
	index: number,
	options: {
		stored?: SnapshotStore
		benchmarks?: BenchmarkStore
		origin?: BenchmarkOrigin
		updating?: boolean
		row?: number | null
		key?: string
		measure?: boolean
		property?: PropertySettings
		clock?: () => number
	} = {},
): TestContext {
	return {
		index,
		names: new Map(),
		traces: [],
		probes: [],
		expectations: [],
		snapshots: [],
		stored: options.stored ?? {},
		benchStored: options.benchmarks ?? {},
		origin: options.origin ?? null,
		updating: options.updating ?? false,
		row: options.row ?? null,
		key: options.key ?? "",
		measure: options.measure ?? true,
		recording: true,
		property: options.property ?? {
			seed: "",
			word: 0,
			cases: DEFAULT_CASES,
			replays: [],
		},
		propertyResult: null,
		benchmarkResult: null,
		clock: options.clock ?? defaultClock,
		output: [],
		bodyOutput: 0,
		coverage,
	}
}

// #endregion

// #region What the emitted JavaScript calls

// One suite's Scope over the tests `first` up to `last`. A Scope that holds no
// part of the run is stepped over, so a test runs only the setup it can see.
// The enumeration pass, `-1`, enters every Scope to render every name.
export function scope(
	context: TestContext,
	first: number,
	last: number,
	run: () => Ran,
): Ran {
	if (
		context.index === -1 ||
		(context.index >= first && context.index < last)
	) {
		return run()
	}
}

// One test, where it was written. Only an interpolated name is handed over.
export function entry(
	context: TestContext,
	index: number,
	name: StringType | null,
	run: () => Ran,
): Ran {
	if (name !== null) {
		context.names.set(index, name.value)
	}

	if (context.index === index) {
		context.bodyOutput = context.output.length

		return run()
	}
}

// What the running test's body has printed so far, read by `printed`. A
// property test cuts its output back after each case that holds, so a case
// reads its own.
export function printed(context: TestContext): StringType {
	return createString(
		context.output
			.slice(context.bodyOutput)
			.filter((chunk) => chunk.stream === "output")
			.map((chunk) => chunk.text)
			.join(""),
	)
}

// One table test's rows. A row's name is rendered when it is enumerated or run,
// and only the selected row runs.
export function rows<Value extends AnyType>(
	context: TestContext,
	first: number,
	values: Array<Value>,
	name: ((row: Value) => StringType) | null,
	run: (row: Value) => Ran,
): Ran {
	// At most one row runs, so there is at most one answer.
	let answered: Ran = undefined

	values.forEach((value, offset) => {
		let index = first + offset

		// The enumeration pass renders every name.
		if (context.index !== index && context.index !== -1) {
			return
		}

		if (name !== null) {
			context.names.set(index, name(value).value)
		}

		if (context.index === index) {
			context.bodyOutput = context.output.length
			answered = run(value)
		}
	})

	return answered
}

// One benchmark: `entry` with the measuring driver around the body.
export function benchmark(
	context: TestContext,
	index: number,
	name: StringType | null,
	run: () => void,
): void {
	entry(context, index, name, () => runBenchmark(context, run))
}

export function benchmarkRows<Value extends AnyType>(
	context: TestContext,
	first: number,
	values: Array<Value>,
	name: ((row: Value) => StringType) | null,
	run: (row: Value) => void,
): void {
	rows(context, first, values, name, (value) =>
		runBenchmark(context, () => run(value)),
	)
}

// One property test, its body run once per generated case. See "Running a
// property test" in DEVELOPMENT.md.
export type PropertyParameter = { name: string; generator: Generator }

export function properties(
	context: TestContext,
	index: number,
	name: StringType | null,
	parameters: Array<PropertyParameter>,
	run: (...values: Array<AnyType>) => void,
): void {
	if (name !== null) {
		context.names.set(index, name.value)
	}

	if (context.index !== index) {
		return
	}

	context.bodyOutput = context.output.length
	runProperty(context, parameters, run)
}

// The buffer lengths a case that held is cut back to.
type ContextMark = {
	traces: number
	probes: number
	expectations: number
	snapshots: number
	output: number
}

function markOf(context: TestContext): ContextMark {
	return {
		traces: context.traces.length,
		probes: context.probes.length,
		expectations: context.expectations.length,
		snapshots: context.snapshots.length,
		output: context.output.length,
	}
}

function rewind(context: TestContext, mark: ContextMark): void {
	context.traces.length = mark.traces
	context.probes.length = mark.probes
	context.expectations.length = mark.expectations
	context.snapshots.length = mark.snapshots
	context.output.length = mark.output
}

// How many candidates a shrink may try, which bounds a slow body.
const SHRINK_ATTEMPTS = 400

// The coverage-guided search. See "Running a property test" in
// DEVELOPMENT.md.
//
// How many cases are kept. A small pool follows where coverage went rather
// than mutating whatever was found first.
const GUIDED_POOL = 8
// The share of cases after the warm-up that step to a neighbour.
const GUIDED_SHARE = 0.5
// The share of the run drawn blind first, and at least one case.
const GUIDED_WARMUP = 0.25

function runProperty(
	context: TestContext,
	parameters: Array<PropertyParameter>,
	run: (...values: Array<AnyType>) => void,
): void {
	let settings = context.property
	let source = createRandomness(settings.word)
	let mark = markOf(context)
	let stale: Array<number> = []
	let failing: Array<AnyType> | null = null
	let fromCorpus = false
	let replayed = 0
	let ran = 0
	// The cases that reached new points, newest last. Empty for an
	// uninstrumented bundle.
	let pool: Array<Array<AnyType>> = []
	let warmup = Math.max(1, Math.floor(settings.cases * GUIDED_WARMUP))
	// Runs one case, and keeps it when it reached new points. Replays count
	// too, since a stored counterexample's neighbourhood is worth searching.
	let asked = (values: Array<AnyType>): boolean => {
		let reached = touchedGround()
		let outcome = holds(context, mark, run, values)

		if (touchedGround() > reached) {
			pool.push(values)

			if (pool.length > GUIDED_POOL) {
				pool.shift()
			}
		}

		return outcome
	}

	// The stored counterexamples first, in their stored order.
	for (let [index, replay] of settings.replays.entries()) {
		let values = decodeReplay(parameters, replay)

		// A stale entry is reported, since the runner writes the file.
		if (values === null) {
			stale.push(index)

			continue
		}

		replayed += 1

		if (!asked(values)) {
			failing = values
			fromCorpus = true

			break
		}
	}

	// Drawn only when every stored case held.
	for (let index = 0; failing === null && index < settings.cases; index++) {
		// The size grows with the case number, so an early failure is nearly
		// minimal already.
		let size =
			1 + Math.floor((index * 48) / Math.max(settings.cases - 1, 1))
		let values: Array<AnyType>

		try {
			// The coin is drawn only where the pool could serve, so an
			// unguided run draws what a blind search draws.
			values =
				index >= warmup &&
				pool.length > 0 &&
				fraction(source) < GUIDED_SHARE
					? neighbourOf(parameters, pool, source, size)
					: parameters.map((parameter) =>
							generate(parameter.generator, source, size),
						)
		} catch (thrown) {
			// A refinement nothing satisfies. The result is recorded first, so
			// the report still counts the cases that held.
			context.propertyResult = {
				cases: ran,
				requested: settings.cases,
				seed: settings.seed,
				shrinks: 0,
				counterexample: null,
				replayed,
				stale,
				fromCorpus: false,
				encoded: null,
			}

			throw thrown
		}

		ran += 1

		if (!asked(values)) {
			failing = values

			break
		}
	}

	if (failing === null) {
		context.propertyResult = {
			cases: ran,
			requested: settings.cases,
			seed: settings.seed,
			shrinks: 0,
			counterexample: null,
			replayed,
			stale,
			fromCorpus: false,
			encoded: null,
		}

		return
	}

	// A replayed failure is shrunk too, since the code may now fail on
	// something smaller.
	let shrunk = shrinkCase(context, mark, run, parameters, failing)

	context.propertyResult = {
		cases: ran,
		requested: settings.cases,
		seed: settings.seed,
		shrinks: shrunk.shrinks,
		counterexample: parameters.map((parameter, index) => ({
			name: parameter.name,
			value: render(shrunk.values[index]!),
		})),
		replayed,
		stale,
		fromCorpus,
		encoded: encodeCase(parameters, shrunk.values),
	}

	// The report is built from this last, unguarded run, so a throw or a
	// failed `require` ends the test as in any other.
	rewind(context, mark)
	run(...shrunk.values)
}

// A kept case with one Parameter moved to a neighbouring value, and the rest
// shared.
function neighbourOf(
	parameters: Array<PropertyParameter>,
	pool: Array<Array<AnyType>>,
	source: RandomnessType,
	size: number,
): Array<AnyType> {
	let values = [...(pool[below(source, pool.length)] ?? [])]
	let index = below(source, parameters.length)
	let parameter = parameters[index]
	let held = values[index]

	// A property without Parameters has no neighbour.
	if (parameter === undefined || held === undefined) {
		return values
	}

	values[index] = mutate(parameter.generator, held, source, size)

	return values
}

// A stored counterexample as values, matched by name. Any Parameter added,
// removed or renamed makes it stale.
function decodeReplay(
	parameters: Array<PropertyParameter>,
	replay: StoredCounterexample,
): Array<AnyType> | null {
	let stored = replay.values

	if (!Array.isArray(stored) || stored.length !== parameters.length) {
		return null
	}

	let byName = new Map(stored.map((value) => [value?.name, value?.data]))

	if (byName.size !== parameters.length) {
		return null
	}

	let values: Array<AnyType> = []

	for (let parameter of parameters) {
		let data = byName.get(parameter.name)

		if (data === undefined) {
			return null
		}

		let value = decode(parameter.generator, data)

		if (value === null) {
			return null
		}

		values.push(value)
	}

	return values
}

// The whole case written down, or nothing when one Parameter can not be.
function encodeCase(
	parameters: Array<PropertyParameter>,
	values: Array<AnyType>,
): Array<StoredValue> | null {
	let stored: Array<StoredValue> = []

	for (let [index, parameter] of parameters.entries()) {
		let data = encode(parameter.generator, values[index]!)

		if (data === null) {
			return null
		}

		stored.push({ name: parameter.name, data })
	}

	return stored
}

// One case, rewound first. It fails when an assertion failed or it threw,
// including a failed `require`.
function holds(
	context: TestContext,
	mark: ContextMark,
	run: (...values: Array<AnyType>) => void,
	values: Array<AnyType>,
): boolean {
	rewind(context, mark)

	try {
		run(...values)
	} catch (thrown) {
		if (thrown === requirementFailed) {
			return false
		}

		// A generation failure means no question was asked.
		if (thrown instanceof GenerationFailure) {
			throw thrown
		}

		return false
	}

	for (
		let index = mark.expectations;
		index < context.expectations.length;
		index++
	) {
		if (!context.expectations[index]!.passed) {
			return false
		}
	}

	return true
}

// The smallest failing case it can reach, one Parameter at a time. After each
// candidate that still fails it starts over, so a shrunk List's items shrink too.
function shrinkCase(
	context: TestContext,
	mark: ContextMark,
	run: (...values: Array<AnyType>) => void,
	parameters: Array<PropertyParameter>,
	failing: Array<AnyType>,
): { values: Array<AnyType>; shrinks: number } {
	let values = [...failing]
	let shrinks = 0
	let attempts = 0
	let improved = true

	while (improved && attempts < SHRINK_ATTEMPTS) {
		improved = false

		for (let [index, parameter] of parameters.entries()) {
			for (let candidate of shrink(parameter.generator, values[index]!)) {
				if (attempts >= SHRINK_ATTEMPTS) {
					break
				}

				attempts += 1

				let attempt = [...values]

				attempt[index] = candidate

				if (holds(context, mark, run, attempt)) {
					continue
				}

				values = attempt
				shrinks += 1
				improved = true

				break
			}
		}
	}

	return { values, shrinks }
}

// How a measurement is taken. See "Measuring a benchmark" in DEVELOPMENT.md.
const BENCHMARK_SAMPLES = 7
const BENCHMARK_BATCH_MILLISECONDS = 5
const BENCHMARK_MAX_ITERATIONS = 65536
const BENCHMARK_STEADY_BATCH_MILLISECONDS = 200
const BENCHMARK_SLOW_BATCH_MILLISECONDS = 1000
// The band a measurement may move in before it is reported.
export const REGRESSION_RATIO = 1.25
export const IMPROVEMENT_RATIO = 0.8
// The band of a baseline from elsewhere, either way. Two machines differ by less than
// this, and an algorithm that went wrong by more.
export const ELSEWHERE_RATIO = 4

// How a time was recorded elsewhere, or null where it was not. A baseline that does not
// say where it comes from is held to as one from here.
export function differenceOf({
	origin,
	baselineOrigin,
}: Pick<BenchmarkResult, "origin" | "baselineOrigin">): {
	machine: boolean
	runtime: boolean
} | null {
	if (origin === null || baselineOrigin === null) {
		return null
	}

	let machine = origin.machine !== baselineOrigin.machine
	let runtime = origin.runtime !== baselineOrigin.runtime

	return machine || runtime ? { machine, runtime } : null
}

function runBenchmark(context: TestContext, run: () => void): void {
	// A coverage run takes the body once, unmeasured.
	if (!context.measure) {
		run()

		return
	}

	let mark = markOf(context)

	// A body that does not hold is reported, not timed. Its last run is
	// unguarded, as in `runProperty`.
	if (!holds(context, mark, run, [])) {
		rewind(context, mark)
		run()

		return
	}

	let iterations = 1
	let elapsed: number
	let perRun: Array<number> = []
	let samples: number

	// Nothing is recorded while the clock runs, whatever the body does.
	context.recording = false

	try {
		elapsed = timeBatch(context, mark, run, iterations)

		while (
			elapsed < BENCHMARK_BATCH_MILLISECONDS &&
			iterations < BENCHMARK_MAX_ITERATIONS
		) {
			iterations *= 2
			elapsed = timeBatch(context, mark, run, iterations)
		}

		// Fewer samples for a slower body, whose batches barely jitter.
		samples =
			elapsed >= BENCHMARK_SLOW_BATCH_MILLISECONDS
				? 1
				: elapsed >= BENCHMARK_STEADY_BATCH_MILLISECONDS
					? 3
					: BENCHMARK_SAMPLES

		for (let sample = 0; sample < samples; sample++) {
			perRun.push(timeBatch(context, mark, run, iterations) / iterations)
		}
	} finally {
		context.recording = true
	}

	// At least one nanosecond, since no later run can be held to zero.
	let nanoseconds = Math.max(1, Math.round(median(perRun) * 1_000_000))
	// A table row's key already ends with its row.
	let storedKey = context.key
	let stored = context.benchStored[storedKey]
	// A stored zero can only be a damaged file, so it is recorded again.
	let baseline =
		stored !== undefined && stored.nanoseconds > 0
			? stored.nanoseconds
			: null
	let ratio = baseline === null ? null : nanoseconds / baseline
	let origins = {
		origin: context.origin,
		baselineOrigin: baseline === null ? null : (stored?.origin ?? null),
	}

	context.benchmarkResult = {
		key: storedKey,
		nanoseconds,
		iterations,
		samples,
		baseline,
		ratio,
		status: statusOf(ratio, origins, context.updating),
		...origins,
	}

	// The unguarded run the report is built from.
	rewind(context, mark)
	run()
}

function statusOf(
	ratio: number | null,
	origins: Pick<BenchmarkResult, "origin" | "baselineOrigin">,
	updating: boolean,
): BenchmarkStatus {
	if (ratio === null) {
		return "written"
	}

	let isFromElsewhere = differenceOf(origins) !== null
	let slowest = isFromElsewhere ? ELSEWHERE_RATIO : REGRESSION_RATIO
	let fastest = isFromElsewhere ? 1 / ELSEWHERE_RATIO : IMPROVEMENT_RATIO
	let isWithin = ratio <= slowest && ratio >= fastest

	// An update also takes over a time that does not say that it is from here.
	if (updating) {
		let isFromHere =
			origins.origin === null ||
			(origins.baselineOrigin !== null && !isFromElsewhere)

		return isWithin && isFromHere ? "matched" : "written"
	}

	return isWithin ? "matched" : ratio > slowest ? "regressed" : "improved"
}

// One batch, timed, with the context rewound before the clock starts.
function timeBatch(
	context: TestContext,
	mark: ContextMark,
	run: () => void,
	iterations: number,
): number {
	rewind(context, mark)

	let started = context.clock()

	for (let index = 0; index < iterations; index++) {
		run()
	}

	return context.clock() - started
}

// The lower middle of the samples, which for an odd count is the middle.
function median(values: Array<number>): number {
	let sorted = [...values].sort((left, right) => left - right)

	return sorted[(sorted.length - 1) >> 1] ?? 0
}

// Records a value at an instrumented point and answers it unchanged.
export function trace<Value extends AnyType>(
	context: TestContext,
	point: number,
	value: Value,
): Value {
	if (context.recording) {
		context.traces.push({ point, value })
	}

	return value
}

// The `//?` value comment, recorded where no assertion takes it. In a loop the
// last turn is reported.
export function probe<Value extends AnyType>(
	context: TestContext,
	point: number,
	value: Value,
): Value {
	if (context.recording) {
		context.probes.push({ point, value })
	}

	return value
}

// `expect` records and carries on, taking the traces its Expression left.
export function expected(
	context: TestContext,
	point: number,
	passed: boolean,
	comparison: Comparison | null,
): void {
	record(context, "expect", point, passed, comparison)
}

// What a failed `require` throws. A `return` inside an emitted arrow Function
// would not end the test. A private object, not an Error, so `runOne` can tell it
// from a throw.
const requirementFailed = { requirementFailed: true }

// `require` records as `expect` does, and a failure ends the test.
export function required(
	context: TestContext,
	point: number,
	passed: boolean,
	comparison: Comparison | null,
): void {
	record(context, "require", point, passed, comparison)

	if (!passed) {
		throw requirementFailed
	}
}

// A test's `constant` whose Matcher declined fails as a `require` does.
export function taken(
	context: TestContext,
	point: number,
	passed: boolean,
	comparison: Comparison | null,
): void {
	record(context, "constant", point, passed, comparison)

	if (!passed) {
		throw requirementFailed
	}
}

// `matches snapshot`, comparing the rendered text. A snapshot with nothing
// recorded passes and is written down, and so is a difference in an updating
// run.
export function snapshotted(
	context: TestContext,
	point: number,
	form: AssertionForm,
	snapshot: SnapshotSlot,
	text: StringType,
): void {
	let actual = text.value
	let name = storedName(snapshot.name, context.row)
	let expected =
		name === null ? snapshot.recorded : (context.stored[name] ?? null)
	let status: SnapshotStatus =
		expected === null
			? "written"
			: expected === actual
				? "matched"
				: context.updating
					? "written"
					: "mismatched"

	if (context.recording) {
		context.snapshots.push({
			point,
			slot: snapshot.slot,
			name,
			status,
			text: actual,
			recorded: expected,
		})
	}

	record(context, form, point, status !== "mismatched", null, {
		name,
		expected,
		actual,
	})

	if (status === "mismatched" && form === "require") {
		throw requirementFailed
	}
}

// A table test's row gets its own entry, since the rows share a body.
function storedName(name: string | null, row: number | null): string | null {
	if (name === null) {
		return null
	}

	return row === null ? name : `${name} [${row}]`
}

function record(
	context: TestContext,
	form: AssertionForm,
	point: number,
	passed: boolean,
	comparison: Comparison | null,
	snapshot: SnapshotComparison | null = null,
): void {
	if (!context.recording) {
		return
	}

	let traces = context.traces

	context.traces = []
	context.expectations.push({
		form,
		point,
		passed,
		traces,
		snapshot,
		comparison:
			comparison === null
				? null
				: {
						kind: comparison.kind,
						left: valueAt(traces, comparison.left),
						right: valueAt(traces, comparison.right),
					},
	})
}

// The last value traced at a point, the turn a failure is about.
function valueAt(traces: Array<Trace>, point: number): AnyType | undefined {
	for (let index = traces.length - 1; index >= 0; index -= 1) {
		if (traces[index]!.point === point) {
			return traces[index]!.value
		}
	}

	return undefined
}

// #endregion

// #region The structural diff

// One line of a difference: `left` is the receiver's, `right` what it was
// compared against. The reporter marks them.
export type DiffLine = { kind: "same" | "left" | "right"; text: string }

// What `Equatable::is` compared, as a difference. A Record is walked by member
// and a List by index, so the member that differs stands among those that match.
export function structuralDiff(
	left: AnyType | undefined,
	right: AnyType | undefined,
): Array<DiffLine> {
	if (left === undefined || right === undefined || anyIs(left, right)) {
		return []
	}

	return diffValue(left, right, "", "", "", 0)
}

// The deepest level a difference is taken apart at. Past it the two sides are
// shown whole, so a deep value's difference stays short.
const DEEPEST_DIFF = 16

function diffValue(
	left: AnyType,
	right: AnyType,
	indent: string,
	label: string,
	// The member's comma, handed in since an unequal pair is two lines that
	// both need it.
	suffix: string,
	depth: number,
): Array<DiffLine> {
	if (anyIs(left, right)) {
		return [
			{ kind: "same", text: `${indent}${label}${render(left)}${suffix}` },
		]
	}

	if (depth >= DEEPEST_DIFF) {
		return wholeSides(left, right, indent, label, suffix)
	}

	if (isRecord(left) && isRecord(right)) {
		return diffEntries(
			recordEntries(left),
			recordEntries(right),
			indent,
			`${label}{`,
			`}${suffix}`,
			depth,
		)
	}

	if (isList(left) && isList(right)) {
		return diffEntries(
			listEntries(left),
			listEntries(right),
			indent,
			`${label}[`,
			`]${suffix}`,
			depth,
			false,
		)
	}

	// A registered container says how it is taken apart, as a Dictionary does
	// by its keys.
	if (sameTag(left, right)) {
		let kind = kindOf(String(left[typeKeySymbol]))

		if (kind !== undefined) {
			return diffEntries(
				kind.parts(left, render),
				kind.parts(right, render),
				indent,
				`${label}${kind.open}`,
				`${kind.close}${suffix}`,
				depth,
			)
		}
	}

	if (isCase(left) && isCase(right) && sameTag(left, right)) {
		// The Case as a reader writes it, without the Module. Both sides carry
		// one tag, so nothing is lost.
		let tag = caseText(String(left[typeKeySymbol]))

		return diffEntries(
			recordEntries(left),
			recordEntries(right),
			indent,
			`${label}${tag} {`,
			`}${suffix}`,
			depth,
		)
	}

	return wholeSides(left, right, indent, label, suffix)
}

function wholeSides(
	left: AnyType,
	right: AnyType,
	indent: string,
	label: string,
	suffix: string,
): Array<DiffLine> {
	return [
		{ kind: "left", text: `${indent}${label}${render(left)}${suffix}` },
		{ kind: "right", text: `${indent}${label}${render(right)}${suffix}` },
	]
}

// Keys in the left side's order, then those only the right side has.
function diffEntries(
	left: Array<[string, AnyType]>,
	right: Array<[string, AnyType]>,
	indent: string,
	open: string,
	close: string,
	depth: number,
	// A List's indices pair its items but are not printed.
	keyed = true,
): Array<DiffLine> {
	let inner = `${indent}    `
	let labelled = (key: string): string => (keyed ? `${key} = ` : "")
	let leftByKey = new Map(left)
	let rightByKey = new Map(right)
	let keys = [
		...left.map(([key]) => key),
		...right.map(([key]) => key).filter((key) => !leftByKey.has(key)),
	]
	let lines: Array<DiffLine> = [{ kind: "same", text: `${indent}${open}` }]

	for (let key of keys) {
		if (!leftByKey.has(key)) {
			lines.push({
				kind: "right",
				text: `${inner}${labelled(key)}${render(rightByKey.get(key)!)},`,
			})

			continue
		}

		if (!rightByKey.has(key)) {
			lines.push({
				kind: "left",
				text: `${inner}${labelled(key)}${render(leftByKey.get(key)!)},`,
			})

			continue
		}

		lines.push(
			...diffValue(
				leftByKey.get(key)!,
				rightByKey.get(key)!,
				inner,
				labelled(key),
				",",
				depth + 1,
			),
		)
	}

	lines.push({ kind: "same", text: `${indent}${close}` })

	return lines
}

// A snapshot's difference: the common first and last lines, and the middle of
// each side reported whole.
export function lineDiff(left: string, right: string): Array<DiffLine> {
	let leftLines = left.split("\n")
	let rightLines = right.split("\n")
	let head = 0

	while (
		head < leftLines.length &&
		head < rightLines.length &&
		leftLines[head] === rightLines[head]
	) {
		head += 1
	}

	let tail = 0

	while (
		tail < leftLines.length - head &&
		tail < rightLines.length - head &&
		leftLines[leftLines.length - 1 - tail] ===
			rightLines[rightLines.length - 1 - tail]
	) {
		tail += 1
	}

	return [
		...leftLines.slice(0, head).map((text) => same(text)),
		...leftLines
			.slice(head, leftLines.length - tail)
			.map((text): DiffLine => ({ kind: "left", text })),
		...rightLines
			.slice(head, rightLines.length - tail)
			.map((text): DiffLine => ({ kind: "right", text })),
		...leftLines.slice(leftLines.length - tail).map((text) => same(text)),
	]
}

function same(text: string): DiffLine {
	return { kind: "same", text }
}

function render(value: AnyType): string {
	return getStringRepresentation(value)
}

function isRecord(value: AnyType): boolean {
	return typeof value !== "function" && value[typeKeySymbol] === "Record"
}

function isList(value: AnyType): boolean {
	return typeof value !== "function" && value[typeKeySymbol] === "List"
}

function isCase(value: AnyType): boolean {
	return (
		typeof value !== "function" &&
		String(value[typeKeySymbol]).includes("#")
	)
}

function sameTag(left: AnyType, right: AnyType): boolean {
	return (
		(left as { [typeKeySymbol]: string })[typeKeySymbol] ===
		(right as { [typeKeySymbol]: string })[typeKeySymbol]
	)
}

function recordEntries(value: AnyType): Array<[string, AnyType]> {
	return Object.entries(value as object) as Array<[string, AnyType]>
}

// A List's logical items, as `Terminal.inspect` reads them.
function listEntries(value: AnyType): Array<[string, AnyType]> {
	return materialise(value as never).map(
		(item, index) => [String(index), item] as [string, AnyType],
	)
}

// #endregion

// #region Events

// One newline-delimited JSON stream. A consumer ignores a `kind` it does not
// know, so a new kind breaks no reader.
export type TestEvent =
	| { schema: 1; kind: "run-start"; tests: number; focused: boolean }
	| {
			schema: 1
			kind: "test-start"
			id: string
			name: string
			suitePath: Array<string>
			module: string | null
			// The row of a table test from zero, so a reporter need not
			// parse the id.
			row: number | null
	  }
	| {
			schema: 1
			kind: "test-pass"
			id: string
			name: string
			duration: number
			expectations: number
	  }
	| {
			schema: 1
			kind: "test-fail"
			id: string
			name: string
			duration: number
			expectations: number
			failures: Array<FailureEvent>
			// A body that threw, which is a bug rather than a failed
			// assertion.
			error: string | null
	  }
	| {
			schema: 1
			kind: "test-skip"
			id: string
			name: string
			suitePath: Array<string>
			module: string | null
			reason: string
			row: number | null
	  }
	// A test that never started still carries where it stands, since the id
	// is opaque.
	| {
			schema: 1
			kind: "test-deselected"
			id: string
			name: string
			suitePath: Array<string>
			module: string | null
			reason: DeselectionReason
			row: number | null
	  }
	| {
			schema: 1
			kind: "expect"
			id: string
			form: AssertionForm
			passed: boolean
			span: Span | null
			values: Array<TracedValue>
			comparison: ComparisonEvent | null
	  }
	// What a `//?` value comment recorded, which is no assertion.
	| ({ schema: 1; kind: "probe"; id: string } & ProbedValue)
	// What one `matches snapshot` did, held or not. See "The event stream" in
	// DEVELOPMENT.md.
	| {
			schema: 1
			kind: "snapshot"
			id: string
			module: string | null
			name: string | null
			status: SnapshotStatus
			span: Span | null
			text: string
			recorded: string | null
	  }
	// What one property test's cases did, held or not.
	| {
			schema: 1
			kind: "property"
			id: string
			name: string
			module: string | null
			key: string
			cases: number
			requested: number
			seed: string
			shrinks: number
			counterexample: Array<PropertyCounterexample> | null
			replayed: number
			stale: Array<number>
			fromCorpus: boolean
			encoded: Array<StoredValue> | null
	  }
	// What one benchmark measured, held or not.
	| {
			schema: 1
			kind: "benchmark"
			id: string
			name: string
			module: string | null
			key: string
			nanoseconds: number
			iterations: number
			samples: number
			baseline: number | null
			ratio: number | null
			status: BenchmarkStatus
			// Where this run measured, and where the baseline was recorded.
			origin: BenchmarkOrigin | null
			baselineOrigin: BenchmarkOrigin | null
	  }
	| {
			schema: 1
			kind: "output"
			id: string
			stream: OutputStream
			text: string
	  }
	// One instrumented Module's counts, at the end of a run that asked.
	| {
			schema: 1
			kind: "coverage"
			module: string | null
			points: Array<CoveredPoint>
			choices: Array<CoverageChoice>
			// The points that ran at load. Absent reads as none.
			loaded?: Array<number>
			// That no test reaches the Module, so it never loaded and every count is
			// zero. The command line writes such events, never the runtime.
			untested?: true
	  }
	// The points one test touched in one Module, where the run attributes.
	| {
			schema: 1
			kind: "test-coverage"
			id: string
			module: string | null
			points: Array<number>
	  }
	// What a coverage run reached in all, and the minimum its project sets. The
	// command line writes it, before `run-end`.
	| {
			schema: 1
			kind: "coverage-total"
			lines: { covered: number; total: number }
			branches: { covered: number; total: number }
			cases: { covered: number; total: number }
			// Whole percentages, each null where the project sets none.
			minimum: { lines: number | null; branches: number | null }
			// Null without a minimum. A run of a part of the project is not checked.
			result: "met" | "short" | "not-checked" | null
			// What is below its minimum, and by how many lines or branches.
			short: Array<{ measure: "lines" | "branches"; missing: number }>
	  }
	// A file whose tests could not run, since it did not compile. The command line
	// writes it, after `run-start`.
	| {
			schema: 1
			kind: "not-compiled"
			entry: string
			diagnostics: Array<ReportedDiagnostic>
	  }
	// That the events which follow were replayed from a cached run. The
	// command line writes it, never the runtime.
	| { schema: 1; kind: "results-cached"; entry: string; tests: number }
	// One benchmark that several suites of a Module hold. The command line writes it,
	// before `run-end`, with the slower ones in order.
	| {
			schema: 1
			kind: "benchmark-comparison"
			module: string | null
			name: string
			row: number | null
			fastest: ComparedBenchmark
			others: Array<
				ComparedBenchmark & {
					ratio: number
					// `similar` is within the band a baseline may move in.
					status: "slower" | "similar"
				}
			>
	  }
	// One mutant and what became of it. The command line writes it. See "The
	// event stream" in DEVELOPMENT.md.
	| {
			schema: 1
			kind: "mutant"
			module: string | null
			position: Range
			operator: string
			description: string
			status: "killed" | "survived" | "uncovered" | "invalid" | "hung"
			killedBy: string | null
			tests: number
	  }
	// A mutation run's tally, in place of `run-end`.
	| {
			schema: 1
			kind: "mutation-end"
			sites: number
			killed: number
			survived: number
			uncovered: number
			invalid: number
			hung: number
	  }
	| {
			schema: 1
			kind: "run-end"
			passed: number
			failed: number
			skipped: number
			deselected: number
			duration: number
			focused: boolean
			// How many files did not compile. The command line adds it, since a
			// bundle only knows of itself.
			notCompiled?: number
	  }

// A Diagnostic as every JSON output of the command line has it. Without a
// Position, the places are null.
export type ReportedDiagnostic = {
	file: string
	severity: common.DiagnosticSeverity
	message: string
	code: string | null
	line: number | null
	column: number | null
	endLine: number | null
	endColumn: number | null
}

// One suite's measurement of a benchmark that others hold too.
export type ComparedBenchmark = {
	id: string
	suitePath: Array<string>
	nanoseconds: number
}

// A consumer should tolerate a reason it does not know.
export type DeselectionReason = "not-focused" | "tag" | "filter" | "bench"

export type TracedValue = { point: number; span: Span | null; value: string }

// What one `//?` line answered. It has a traced value's fields, and a separate
// name since a consumer keeps the two apart.
export type ProbedValue = { point: number; span: Span | null; value: string }

export type ComparisonEvent = {
	// A snapshot compares two texts, shown as lines.
	kind: "is" | "isNot" | "snapshot"
	left: string | null
	right: string | null
	diff: Array<DiffLine>
}

export type FailureEvent = {
	form: AssertionForm
	span: Span | null
	values: Array<TracedValue>
	comparison: ComparisonEvent | null
}

export type EventSink = (event: TestEvent) => void

// #endregion

// #region Selection

export type Filters = {
	// Matched against the suites and name joined by `/`, the written or
	// rendered name, or the whole key.
	filter?: string | null
	// Whether the filter is a test's whole key rather than a part of its name,
	// and then whose tests it may name. Every Module's without `modules`.
	exact?: boolean
	modules?: Array<string>
	tags?: Array<string>
	skipTags?: Array<string>
	// Where any ids are named, only those tests run.
	ids?: Array<string>
	// Whether benchmarks run. It adds to a run rather than replacing it.
	bench?: boolean
	// Whether another registry of the run holds a focused test. See
	// "Selecting tests" in DEVELOPMENT.md.
	focusedElsewhere?: boolean
}

export type Selection =
	| { test: RegisteredTest; state: "run" }
	| { test: RegisteredTest; state: "skip"; reason: string }
	| { test: RegisteredTest; state: "deselected"; reason: DeselectionReason }

// Whether a filter names a test. A runner asks the same of the tests it reports,
// to print a filter that names one of them alone.
export function matchesFilter(
	{
		entry,
		module,
		rendered,
	}: {
		entry: Pick<TestManifestEntry, "key" | "name" | "suitePath">
		module: string | null
		// The name as a run shows it, where its holes are filled.
		rendered: string | undefined
	},
	{
		filter = null,
		exact = false,
		modules,
	}: Pick<Filters, "filter" | "exact" | "modules">,
): boolean {
	if (filter === null) {
		return true
	}

	// The key is compared whole, since row 1's key starts row 10's.
	if (exact) {
		return (
			entry.key === filter &&
			(modules === undefined ||
				(module !== null && modules.includes(module)))
		)
	}

	return (
		entry.key === filter ||
		[entry.name, rendered].some(
			(name) =>
				name !== undefined &&
				[...entry.suitePath, name].join("/").includes(filter),
		)
	)
}

// What runs, is skipped or is deselected, the same for every runner. `focused`
// says whether the registry holds a focused test. Asynchronous, since rendering
// a name for a filter may wait on a setup.
export async function selectTests(
	registry: Registry,
	filters: Filters = {},
	// The rendered names, where the caller holds them already.
	rendered?: Map<string, string>,
): Promise<{
	selections: Array<Selection>
	focused: boolean
	// How many tests the filter matched, whatever narrowed them afterwards, so
	// an empty run can say why it is empty.
	matched: number
}> {
	let bench = filters.bench === true
	// A focused benchmark narrows nothing in a run that does not measure.
	let focused =
		(filters.focusedElsewhere ?? false) ||
		registry.tests.some(
			(test) =>
				test.entry.focused &&
				test.entry.skipped === null &&
				(bench || !test.entry.benchmark),
		)
	let tags = filters.tags ?? []
	let skipTags = filters.skipTags ?? []
	let filter = filters.filter ?? null
	let ids = filters.ids ?? []
	let names =
		filter === null || filters.exact === true
			? new Map<string, string>()
			: (rendered ?? (await renderedNames(registry)))
	let matches = ({ entry, module }: RegisteredTest): boolean =>
		matchesFilter(
			{ entry, module: module.module, rendered: names.get(entry.id) },
			filters,
		)

	let selections = registry.tests.map((test): Selection => {
		let entry = test.entry

		if (entry.skipped !== null) {
			return { test, state: "skip", reason: entry.skipped }
		}

		// Before focus, since naming a test is the narrowing.
		if (ids.length > 0) {
			return ids.includes(entry.id)
				? { test, state: "run" }
				: { test, state: "deselected", reason: "filter" }
		}

		// After the ids, since naming a benchmark asks for it to be measured.
		// Before focus, so the reason given is `bench`.
		if (entry.benchmark && !bench) {
			return { test, state: "deselected", reason: "bench" }
		}

		if (focused && !entry.focused) {
			return { test, state: "deselected", reason: "not-focused" }
		}

		// `--skip-tag` wins over `--tag`.
		if (skipTags.some((tag) => entry.tags.includes(tag))) {
			return { test, state: "deselected", reason: "tag" }
		}

		if (tags.length > 0 && !tags.some((tag) => entry.tags.includes(tag))) {
			return { test, state: "deselected", reason: "tag" }
		}

		if (!matches(test)) {
			return { test, state: "deselected", reason: "filter" }
		}

		return { test, state: "run" }
	})

	return {
		selections,
		focused,
		matched:
			filter === null
				? registry.tests.length
				: registry.tests.filter(matches).length,
	}
}

// #endregion

// #region The run

export type RunOptions = {
	sink: EventSink
	filters?: Filters
	// What durations are read from. `performance.now` unless a spec runs the clock.
	now?: () => number
	// The stores of every Module, by the Module's canonical path. See "What a
	// test keeps beside its file" in DEVELOPMENT.md.
	snapshots?: Record<string, SnapshotStore>
	benchmarks?: Record<string, BenchmarkStore>
	// Where this run measures, which a recorded baseline keeps.
	origin?: BenchmarkOrigin
	// `performance.now` unless a spec measures without the machine.
	clock?: () => number
	counterexamples?: Record<string, CorpusStore>
	// Whether a differing snapshot or baseline is replaced rather than
	// reported.
	update?: boolean
	// The run's seed as `--seed` reads it, made up where none is handed over.
	seed?: string
	// How many cases each property test runs. `DEFAULT_CASES` otherwise.
	cases?: number
	// Whether to reset the counts to the baseline first and report each
	// instrumented Module's coverage at the end.
	coverage?: boolean
	// Whether each test reports the points first touched in its span, which a
	// mutation run and an editor's "covered by" ask for.
	coverageByTest?: boolean
}

export type RunSummary = {
	passed: number
	failed: number
	skipped: number
	deselected: number
	duration: number
	focused: boolean
	failedIds: Array<string>
}

// A fresh seed as `--seed` reads it, so every run differs and a failed one can
// be repeated.
export function randomSeed(): string {
	return nextWord(entropySource).toString(16).padStart(8, "0")
}

// One test at a time, since the output sink and the coverage span are
// module-level. See "The test runtime" in DEVELOPMENT.md.
export async function runTests(
	registry: Registry,
	options: RunOptions,
): Promise<RunSummary> {
	let now = options.now ?? defaultClock
	let sink = options.sink

	if (options.seed === undefined) {
		options = { ...options, seed: randomSeed() }
	}

	// The rendered names, before the selection, since a filter matches them.
	let names = await renderedNames(registry)
	let { selections, focused } = await selectTests(
		registry,
		options.filters,
		names,
	)
	let running = selections.filter((selection) => selection.state === "run")
	let started = now()

	sink({ schema: 1, kind: "run-start", tests: running.length, focused })

	let summary: RunSummary = {
		passed: 0,
		failed: 0,
		skipped: 0,
		deselected: 0,
		duration: 0,
		focused,
		failedIds: [],
	}

	// After the enumeration, so its setup runs count with the load rather
	// than with the run.
	if (options.coverage === true) {
		beginCoverageRun()
	}

	for (let selection of selections) {
		let entry = selection.test.entry
		let name = names.get(entry.id) ?? entry.name

		if (selection.state === "skip") {
			summary.skipped += 1
			sink({
				schema: 1,
				kind: "test-skip",
				id: entry.id,
				name,
				suitePath: pathOf(entry),
				module: selection.test.module.module,
				reason: selection.reason,
				row: entry.row,
			})

			continue
		}

		if (selection.state === "deselected") {
			summary.deselected += 1
			sink({
				schema: 1,
				kind: "test-deselected",
				id: entry.id,
				name,
				suitePath: pathOf(entry),
				module: selection.test.module.module,
				reason: selection.reason,
				row: entry.row,
			})

			continue
		}

		await runOne(selection.test, name, sink, now, summary, options)
	}

	summary.duration = now() - started

	// Before `run-end`, so a consumer has every count when the run ends.
	if (options.coverage === true) {
		for (let report of coverage()) {
			sink({
				schema: 1,
				kind: "coverage",
				module: report.module,
				points: report.points,
				choices: report.choices,
				loaded: report.loaded,
			})
		}
	}

	sink({
		schema: 1,
		kind: "run-end",
		passed: summary.passed,
		failed: summary.failed,
		skipped: summary.skipped,
		deselected: summary.deselected,
		duration: summary.duration,
		focused,
	})

	return summary
}

// Runs the setup of each Module with an interpolated name, with `index: -1`, to
// render its names. Its output is dropped, and a setup that throws fails each
// test instead.
async function renderedNames(registry: Registry): Promise<Map<string, string>> {
	let names = new Map<string, string>()

	for (let module of registry.modules) {
		if (!module.tests.some((entry) => entry.interpolated)) {
			continue
		}

		let context = createContext(-1)

		try {
			// A setup that completes something writes the names after the
			// wait.
			await withHost(
				{
					terminal: recordingTerminal((text, stream) =>
						context.output.push({ stream, text }),
					),
					// Seeded, so a setup that draws never reads the machine.
					random: createRandomness(seedOf("names")),
					clock: frozenClock(),
					http: refusingHttp(),
					files: memoryFiles(new Map()),
				},
				() => module.run(context),
			)
		} catch {
			continue
		}

		module.tests.forEach((entry, index) => {
			let rendered = context.names.get(index)

			if (rendered !== undefined) {
				names.set(entry.id, rendered)
			}
		})
	}

	return names
}

async function runOne(
	test: RegisteredTest,
	name: string,
	sink: EventSink,
	now: () => number,
	summary: RunSummary,
	options: RunOptions,
): Promise<void> {
	let entry = test.entry
	let spans = test.module.spans
	let seed = options.seed ?? ""
	let context = createContext(test.index, {
		stored: (options.snapshots ?? {})[test.module.module ?? ""] ?? {},
		benchmarks: (options.benchmarks ?? {})[test.module.module ?? ""] ?? {},
		origin: options.origin,
		clock: options.clock,
		updating: options.update ?? false,
		row: entry.row,
		key: entry.key,
		// A counted body is not timed.
		measure: options.coverage !== true,
		property: {
			seed,
			// The run's seed folded with the test's id, so a test run alone
			// draws what the whole run drew for it.
			word: seedOf(`${seed}/${entry.id}`),
			cases: options.cases ?? entry.cases ?? DEFAULT_CASES,
			replays:
				((options.counterexamples ?? {})[test.module.module ?? ""] ??
					{})[entry.key] ?? [],
		},
	})

	sink({
		schema: 1,
		kind: "test-start",
		id: entry.id,
		name,
		suitePath: pathOf(entry),
		module: test.module.module,
		row: entry.row,
	})

	// The test's own coverage span, opened whether or not anything counts.
	beginCoverageSpan()

	let started = now()
	let error: string | null = null

	try {
		// Awaited inside the `try`, so a throw after a wait is reported as one
		// before it. The test runs with a recording terminal whose input is
		// empty, so a runner's own input is never read.
		await withHost(
			{
				terminal: recordingTerminal((text, stream) => {
					if (context.recording) {
						context.output.push({ stream, text })
					}
				}),
				// Seeded by the test's id alone, so a test draws the same values
				// at every run and its result can be remembered. A property
				// test is the way to draw new ones.
				random: createRandomness(seedOf(`random/${entry.id}`)),
				// Frozen at the epoch, so the time a test reads never moves.
				// One that needs another builds it with `Clock.frozen(at:)`.
				clock: frozenClock(),
				// A test reaches no other host. One that sends a request
				// passes in an `http` it built with `Http.answering(_:)`.
				http: refusingHttp(),
				// An empty store, so a test never touches the disk. One that
				// starts with files builds them with `Files.holding(_:)`.
				files: memoryFiles(new Map()),
			},
			() => test.module.run(context),
		)
	} catch (thrown) {
		// A failed `require` is not an error. Its recording is on the context.
		if (thrown !== requirementFailed) {
			// A `GenerationFailure` is written for a reader, so its stack is
			// left out. Anything else is a bug, and the stack is the evidence.
			error =
				thrown instanceof GenerationFailure
					? thrown.message
					: thrown instanceof Error
						? stackOf(thrown)
						: String(thrown)
		}
	}

	let duration = now() - started

	for (let chunk of context.output) {
		sink({
			schema: 1,
			kind: "output",
			id: entry.id,
			stream: chunk.stream,
			text: chunk.text,
		})
	}

	// The points this test touched, per Module, read off its span and sorted
	// so two runs write one event.
	if (options.coverageByTest === true && touchedGround() > 0) {
		let byRecord = new Map<CoverageRecord, Array<number>>()

		for (let entry of coverageTouches()) {
			let points = byRecord.get(entry.record)

			if (points === undefined) {
				byRecord.set(entry.record, [entry.point])
			} else {
				points.push(entry.point)
			}
		}

		for (let record of covered) {
			let points = byRecord.get(record)

			if (points !== undefined) {
				sink({
					schema: 1,
					kind: "test-coverage",
					id: entry.id,
					module: record.module.module,
					points: points.sort((left, right) => left - right),
				})
			}
		}
	}

	// One event per probed point, with the last value it held.
	for (let point of probedPoints(context.probes)) {
		sink({
			schema: 1,
			kind: "probe",
			id: entry.id,
			point,
			span: spans[point] ?? null,
			value: render(valueAt(context.probes, point)!),
		})
	}

	// Before the assertions, which are about the one smallest failing case.
	if (context.propertyResult !== null) {
		sink({
			schema: 1,
			kind: "property",
			id: entry.id,
			name,
			module: test.module.module,
			key: entry.key,
			cases: context.propertyResult.cases,
			requested: context.propertyResult.requested,
			seed: context.propertyResult.seed,
			shrinks: context.propertyResult.shrinks,
			counterexample: context.propertyResult.counterexample,
			replayed: context.propertyResult.replayed,
			stale: context.propertyResult.stale,
			fromCorpus: context.propertyResult.fromCorpus,
			encoded: context.propertyResult.encoded,
		})
	}

	// Before the assertions, which are about the one reported run.
	if (context.benchmarkResult !== null) {
		let measured = context.benchmarkResult

		sink({
			schema: 1,
			kind: "benchmark",
			id: entry.id,
			name,
			module: test.module.module,
			key: measured.key,
			nanoseconds: measured.nanoseconds,
			iterations: measured.iterations,
			samples: measured.samples,
			baseline: measured.baseline,
			ratio: measured.ratio,
			status: measured.status,
			origin: measured.origin,
			baselineOrigin: measured.baselineOrigin,
		})
	}

	// A snapshot event carries what a runner must write, pass or fail.
	for (let recorded of context.snapshots) {
		sink({
			schema: 1,
			kind: "snapshot",
			id: entry.id,
			module: test.module.module,
			name: recorded.name,
			status: recorded.status,
			span: spans[recorded.slot] ?? null,
			text: recorded.text,
			recorded: recorded.recorded,
		})
	}

	let failures: Array<FailureEvent> = []

	for (let expectation of context.expectations) {
		// Only a failed assertion has its values rendered.
		let event = expectation.passed
			? {
					form: expectation.form,
					span: spans[expectation.point] ?? null,
					values: [],
					comparison: null,
				}
			: failureOf(expectation, spans)

		sink({
			schema: 1,
			kind: "expect",
			id: entry.id,
			form: expectation.form,
			passed: expectation.passed,
			span: event.span,
			values: event.values,
			comparison: event.comparison,
		})

		if (!expectation.passed) {
			failures.push(event)
		}
	}

	// A regressed benchmark fails its test. See "Reporting a test" in
	// DEVELOPMENT.md.
	let regressed = context.benchmarkResult?.status === "regressed"

	if (failures.length === 0 && error === null && !regressed) {
		summary.passed += 1
		sink({
			schema: 1,
			kind: "test-pass",
			id: entry.id,
			name,
			duration,
			expectations: context.expectations.length,
		})

		return
	}

	// The reason, for a consumer that ignores the `benchmark` kind.
	if (regressed && error === null && context.benchmarkResult !== null) {
		let measured = context.benchmarkResult

		error = `${(measured.ratio ?? 0).toFixed(1)}× slower than its baseline (${
			measured.nanoseconds
		} ns, was ${measured.baseline} ns) — if the new time is right, record it: essence test --bench --update`
	}

	summary.failed += 1
	summary.failedIds.push(entry.id)
	sink({
		schema: 1,
		kind: "test-fail",
		id: entry.id,
		name,
		duration,
		expectations: context.expectations.length,
		failures,
		error,
	})
}

// The points a test probed, in the order first recorded.
function probedPoints(probes: Array<Trace>): Array<number> {
	let points: Array<number> = []

	for (let entry of probes) {
		if (!points.includes(entry.point)) {
			points.push(entry.point)
		}
	}

	return points
}

// The kinds whose every value prints as one fixed word.
const ONE_WORD_KINDS = new Set(["Future", "Started", "Randomness"])

// Whether a value prints as any other of its kind does, as a Function does. Under
// an Expression, `Function` would tell a reader nothing.
function rendersAlike(value: AnyType): boolean {
	let held = unboxed(value) as AnyType

	return (
		typeof (held as unknown) === "function" ||
		ONE_WORD_KINDS.has(String(held[typeKeySymbol]))
	)
}

// One failed assertion, rendered inside the bundle with its points resolved
// and its operands diffed.
function failureOf(expectation: Expectation, spans: Array<Span>): FailureEvent {
	// A snapshot failure is two texts, diffed by line.
	if (expectation.snapshot !== null) {
		let snapshot = expectation.snapshot

		return {
			form: expectation.form,
			span: spans[expectation.point] ?? null,
			values: [],
			comparison: {
				kind: "snapshot",
				left: snapshot.expected,
				right: snapshot.actual,
				diff: lineDiff(snapshot.expected ?? "", snapshot.actual),
			},
		}
	}

	return {
		form: expectation.form,
		span: spans[expectation.point] ?? null,
		values: expectation.traces
			.filter((entry) => !rendersAlike(entry.value))
			.map((entry) => ({
				point: entry.point,
				span: spans[entry.point] ?? null,
				value: render(entry.value),
			})),
		comparison:
			expectation.comparison === null
				? null
				: {
						kind: expectation.comparison.kind,
						left:
							expectation.comparison.left === undefined
								? null
								: render(expectation.comparison.left),
						right:
							expectation.comparison.right === undefined
								? null
								: render(expectation.comparison.right),
						diff: structuralDiff(
							expectation.comparison.left,
							expectation.comparison.right,
						),
					},
	}
}

// #endregion

// #region The way in

// What a bundle publishes under `$tests`. See "The boundary of a bundle" in
// DEVELOPMENT.md.
export const entryPoints = {
	registry,
	// For a runner inside a Worker. It reads no value, so either side may call
	// it.
	registryOf,
	run: runTests,
	select: selectTests,
	// The counts as plain data, asked inside the bundle.
	coverage,
	// Whether a Module read the host's input as the bundle loaded.
	hasReadHostInput,
	// Whether the bundle drew entropy. A `run` without a seed draws one, so a
	// runner that asks hands one over.
	hasDrawnEntropy,
	// Whether a Module read the host's clock as the bundle loaded.
	hasReadHostClock,
	// Whether a Module reached the host's files as the bundle loaded.
	hasTouchedHostFiles,
}

// #endregion
