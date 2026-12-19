import * as path from "node:path"
import { gzipSync } from "node:zlib"

import {
	analyseEnriched,
	analyseLinkedModules,
} from "@essence-lang/compiler/analysis"
import type { BundleOutput } from "@essence-lang/compiler/bundler"
import { type CompileMode, modeOf } from "@essence-lang/compiler/compileMode"
import {
	containsErrors,
	internalError,
	placelessDiagnostic,
} from "@essence-lang/compiler/diagnostics"
import {
	defaultPolicy,
	type DiagnosticPolicy,
	underPolicy,
} from "@essence-lang/compiler/diagnostics/policy"
import { readError } from "@essence-lang/compiler/diagnostics/readError"
import type { HelpPreview } from "@essence-lang/compiler/diagnostics/render"
import {
	enrichDocument,
	isStdlibDocument,
	parseDocument,
} from "@essence-lang/compiler/documents"
import {
	capabilityNeeds,
	definedCapabilityNames,
	missingCapabilities,
} from "@essence-lang/compiler/embed/capabilities"
import {
	canonicalPath,
	type ExportSurface,
	type LinkedModule,
} from "@essence-lang/compiler/modules"
import type { MutationSite } from "@essence-lang/compiler/mutation"
import {
	defaultOptimiserOptions,
	type OptimiserOptions,
} from "@essence-lang/compiler/optimiser"
import type { EmitTarget } from "@essence-lang/compiler/rewriter/emitTarget"
import type { ModuleSources } from "@essence-lang/compiler/rewriter/moduleSources"
import type { uncountedCoverage } from "@essence-lang/compiler/testing/instrumentCoverage"
import type { ListedModule } from "@essence-lang/compiler/testing/manifest"
import type { common } from "@essence-lang/interfaces"

import {
	type Bundle,
	bundleCacheDirectory,
	bundleKey,
	type CachedBundle,
	holdBundle,
	readBundle,
	scratchBundlePath,
	writeBundle,
	writeScratchBundle,
} from "./cache"
import { recordOutputSize } from "./outputSizes"
import { type CompileSession, createCompileSession } from "./session"
import { systemFailureOf } from "./trace"

// The Compiler pipeline for both the in-process and the worker path, so both
// report the same timings, sizes and stopping stages. The Bundler and the
// emitter are imported dynamically, so `esc check` and a cached build never
// load them.

const stageNames = [
	"read",
	"parse",
	"enrich",
	"validate",
	"simplify",
	"optimise",
	"generate",
	"bundle",
	"write",
] as const

export type StageName = (typeof stageNames)[number]

export const stageLabels: Record<StageName, string> = {
	read: "reading",
	parse: "parsing",
	enrich: "inferring types",
	validate: "validating",
	simplify: "simplifying",
	optimise: "optimising",
	generate: "generating",
	bundle: "bundling",
	write: "writing",
}

type StageTiming = {
	name: StageName
	duration: number
}

// The compile mode changes what is enriched from the same sources, so it joins
// `bundleKey`. The Session carries it into the Enricher, so a request with a
// mode is compiled through a Session opened with it.
export type CompileRequest = CompileMode & {
	inputFileName: string
	// Null for a compile that emits nothing, as `check` does. `esc run` without
	// `--out` names a `holdIn` instead.
	outputFileName: string | null
	// Writes the bundle into the bundle cache under its sources' key, and holds it in
	// this directory of the caller's own. See `holdBundle`.
	holdIn?: string
	minify: boolean
	sourcemap: boolean
	// `linked` writes the map beside the output, `inline` inside it. Read only
	// when `sourcemap` is set.
	sourcemapMode?: "linked" | "inline"
	// Maps the standard library's bodies as well, as `essence dap` asks.
	mapsLibrary?: boolean
	// Keeps the bundle's names in a debugger's reach, as `essence dap` asks.
	debuggable?: boolean
	// Absent means every pass. It travels to a worker with the request.
	optimisation?: OptimiserOptions
	// Absent means a bundle. It changes the emitted bytes but not the sources,
	// so `bundleKey` names it.
	emit?: EmitTarget
	// A bundle for a JavaScript host to load: it carries the runtime bridge and
	// a Descriptor is written beside it. It joins the key too.
	embed?: boolean
	// Asks every Module which mutations it admits, for the baseline of
	// `essence test --mutate`. See `CompileOutcome.mutations`.
	enumerateMutations?: boolean
	// Stops once the sources are judged, and answers the tests of every Module in
	// `CompileOutcome.listing`. Nothing is emitted, so nothing can run.
	listsTests?: boolean
	// Stops where the coverage counters go in, and answers the entry's own table in
	// `CompileOutcome.coverage`. Nothing is emitted, so nothing can run.
	countsCoverage?: boolean
	// The one mutation this compile applies, by Module and site id. Sites are
	// enumerated and applied after simplifying and before optimising, so an id
	// names the same Node. A mutated compile bypasses the bundle cache.
	mutation?: { module: string; site: number }
	// Asks for what each Help's Quick Fix would write, for a report that shows it.
	// See `CompiledModule.previews`.
	previewFixes?: boolean
	// How the run weighs its warnings. Absent leaves every one as reported.
	diagnosticPolicy?: DiagnosticPolicy
}

// One file of the compiled graph, with the text its Diagnostics are rendered
// against. A Diagnostic names no file: the collection it is in does.
export type CompiledModule = {
	fileName: string
	sourceText: string
	diagnostics: Array<common.Diagnostic>
	// The lines the Helps of a Diagnostic ask for, when the request asks. A
	// Diagnostic without one is absent.
	previews?: ReadonlyMap<common.Diagnostic, Array<HelpPreview>>
	// The JavaScript files its `from javascript` groups name, by path, which
	// the bundle's key and a watcher read too.
	javascript?: ReadonlyMap<string, string>
}

// INVARIANT: `diagnostics` holds every Module's, in Module order, then the
// compilation's own, such as an unreadable entry or a Compiler that threw.
// `ownDiagnostics` reads that tail.
export type CompileOutcome = {
	inputFileName: string
	// The cache's own file for a compile that holds its bundle.
	outputFileName: string | null
	// The bundle in the directory `holdIn` named, which is the one to load or run. The
	// cached one may be gone by then.
	heldFileName?: string | null
	ok: boolean
	sourceText: string
	modules: Array<CompiledModule>
	diagnostics: Array<common.Diagnostic>
	timings: Array<StageTiming>
	duration: number
	bytes: number | null
	gzipBytes: number | null
	// How many bytes the output grew by, below zero where it shrank, where that is
	// worth reporting. See `recordOutputSize`.
	sizeChange?: number | null
	failedStage: StageName | null
	// Whether this entry's bundle came from the bundle cache.
	cached: boolean
	// The mutation sites of every Module the entry reaches, when asked. A
	// shared Module yields the same sites under each entry, so callers key them
	// by Module.
	mutations?: Array<MutationSite>
	// The tests that the entry's bundle would hold, when asked.
	listing?: TestListing
	// What the entry would count under `--coverage`, when asked. Null where the file
	// has nothing to count.
	coverage?: ReturnType<typeof uncountedCoverage>
	// The imported files whose errors stopped this entry. Only a fold sets it. See
	// `foldFollowOnErrors`.
	brokenBy?: Array<string>
}

// The tests of an entry, and everything that the answer was read from.
export type TestListing = {
	// Only the Modules that have tests, in the order a bundle registers them.
	modules: Array<ListedModule>
	// The text of each file, by path.
	texts: Map<string, string>
	// What each written path of an import led to. A link can lead elsewhere later.
	links: Map<string, string>
}

type ProgressReporter = (stage: StageName) => void

// The Descriptor beside a bundle: `app.js` gets `app.descriptor.json`.
// `@essence-lang/client` spells the same rule, and a test holds the two together.
export function descriptorFileName(outputFileName: string): string {
	let extension = path.extname(outputFileName)

	return `${outputFileName.slice(
		0,
		outputFileName.length - extension.length,
	)}.descriptor.json`
}

// The gzipped size a build report prints. A mutant is never reported, so it
// is not compressed.
function gzipBytesOf(
	request: CompileRequest,
	contents: Uint8Array,
): number | null {
	return request.mutation === undefined ? gzipSync(contents).byteLength : null
}

// Writes the Descriptor beside the bundle, on the cached path as well as the
// emitting one. It is indented, since people read it too.
async function writeDescriptor(
	request: CompileRequest,
	front: Front,
): Promise<void> {
	// A standard library source exports nothing, so it has no Surface.
	if (
		request.embed !== true ||
		request.outputFileName === null ||
		front.surface === null
	) {
		return
	}

	// The cached path runs this too, and `embed/describe` loads neither the
	// emitter nor esbuild.
	let { describeCapabilities, describeModule } =
		await import("@essence-lang/compiler/embed/describe")
	let { writeFile } = await import("node:fs/promises")
	let described = describeModule(front.surface, front.entryPath)
	// `loadPrebuilt` builds a host's capabilities against these.
	let defines = definedCapabilityNames(front.capabilities)
	let own = front.capabilities.filter((name) => !defines.includes(name))
	let descriptor = {
		...described,
		...(own.length === 0
			? {}
			: {
					capabilities: describeCapabilities(own, {
						entryPath: front.entryPath,
					}),
				}),
		...(defines.length === 0 ? {} : { defines }),
	}

	await writeFile(
		descriptorFileName(request.outputFileName),
		`${JSON.stringify(descriptor, null, "\t")}\n`,
		"utf8",
	)
}

// The runtime bridge an embedded bundle exports, with the Dictionary and Future
// parts its Descriptor needs. `@essence-lang/client` asks the same questions,
// so both tools build one bundle per graph. A standard library source gets the
// plain bridge.
async function runtimeBridgeFor(
	front: Front,
): Promise<(sources: ModuleSources) => ModuleSources> {
	let { withRuntimeBridge } =
		await import("@essence-lang/compiler/embed/bridge")

	if (front.surface === null) {
		return (sources) => withRuntimeBridge(sources)
	}

	let {
		carriesDictionary,
		carriesFuture,
		describeCapabilities,
		describeModule,
		describeTypes,
	} = await import("@essence-lang/compiler/embed/describe")
	// Described once for both questions. A capability's Type crosses the
	// boundary too, so its Future door is asked of it.
	let context = { entryPath: front.entryPath }
	let described = describeModule(front.surface, front.entryPath)
	let declared = [
		...describeTypes(front.surface, front.entryPath),
		...Object.entries(
			describeCapabilities(front.capabilities, context),
		).map(([name, of]) => ({ name, of })),
	]
	let dictionary = carriesDictionary(described, declared)
	let future = carriesFuture(described, declared)
	let host = front.capabilities.length > 0

	return (sources) => withRuntimeBridge(sources, { dictionary, future, host })
}

// A cached bundle as the outputs the emitting compile writes. The map is
// `<output>.map`, as the Bundler names it and the bundle's last line says.
function bundleOutputs(
	outputFileName: string,
	cached: CachedBundle,
): Array<BundleOutput> {
	let outputs = [{ path: outputFileName, contents: cached.contents }]

	if (cached.map !== null) {
		outputs.push({ path: `${outputFileName}.map`, contents: cached.map })
	}

	return outputs
}

export function ownDiagnostics(
	outcome: Pick<CompileOutcome, "modules" | "diagnostics">,
): Array<common.Diagnostic> {
	return outcome.diagnostics.slice(
		outcome.modules.reduce(
			(total, module) => total + module.diagnostics.length,
			0,
		),
	)
}

// Reports each file of a batch under exactly one outcome: its own if it is an
// entry, else the first that reached it. Only Diagnostics move, since
// `esc watch` reads each outcome's whole Module list.
export function attributeDiagnostics(
	outcomes: Array<CompileOutcome>,
): Array<CompileOutcome> {
	if (outcomes.length < 2) {
		return outcomes
	}

	let owners = new Map<string, CompileOutcome>()

	for (let outcome of outcomes) {
		// The entry Module is the last one. Taking it from the graph compares
		// spellings the graph produced, not the caller's.
		let entry = outcome.modules.at(-1)

		if (entry !== undefined && !owners.has(entry.fileName)) {
			owners.set(entry.fileName, outcome)
		}
	}

	for (let outcome of outcomes) {
		for (let module of outcome.modules) {
			if (!owners.has(module.fileName)) {
				owners.set(module.fileName, outcome)
			}
		}
	}

	return outcomes.map((outcome) => {
		let own = ownDiagnostics(outcome)
		let modules = outcome.modules.map((module) =>
			owners.get(module.fileName) === outcome
				? module
				: { ...module, diagnostics: [] },
		)

		return {
			...outcome,
			modules,
			diagnostics: [
				...modules.flatMap((module) => module.diagnostics),
				...own,
			],
		}
	})
}

function isFollowOn({ code }: common.Diagnostic): boolean {
	return code === "dependency-has-errors"
}

// Takes out the errors that only say an import did not compile, and names the
// broken files in `brokenBy` instead. They stay where no file with an error of
// its own is found, so a failure never loses its reason.
export function foldFollowOnErrors<
	Outcome extends Pick<CompileOutcome, "modules" | "diagnostics">,
>(outcomes: Array<Outcome>): Array<Outcome & { brokenBy?: Array<string> }> {
	// Looked for in every outcome, since `attributeDiagnostics` may have left a
	// shared file's errors under another entry.
	let broken = new Set(
		outcomes
			.flatMap((outcome) => outcome.modules)
			.filter((module) =>
				containsErrors(
					module.diagnostics.filter(
						(diagnostic) => !isFollowOn(diagnostic),
					),
				),
			)
			.map((module) => module.fileName),
	)

	return outcomes.map((outcome) => {
		let reached = outcome.modules.filter((module) =>
			broken.has(module.fileName),
		)

		if (reached.length === 0) {
			return outcome
		}

		let keep = (diagnostics: Array<common.Diagnostic>) =>
			diagnostics.filter((diagnostic) => !isFollowOn(diagnostic))
		let entry = outcome.modules.at(-1)

		return {
			...outcome,
			modules: outcome.modules.map((module) => ({
				...module,
				diagnostics: keep(module.diagnostics),
			})),
			diagnostics: keep(outcome.diagnostics),
			brokenBy: reached
				.filter((module) => module !== entry)
				.map((module) => module.fileName),
		}
	})
}

class Timeline {
	// The stage that threw, or null for a throw between two stages.
	failed: StageName | null = null
	private timings: Array<StageTiming> = []
	private report: ProgressReporter | undefined

	constructor(report?: ProgressReporter) {
		this.report = report
	}

	async run<T>(stage: StageName, work: () => T | Promise<T>): Promise<T> {
		this.report?.(stage)

		let started = performance.now()

		try {
			return await work()
		} catch (error) {
			this.failed = stage

			throw error
		} finally {
			this.timings.push({
				name: stage,
				duration: performance.now() - started,
			})
		}
	}

	get entries(): Array<StageTiming> {
		return this.timings
	}
}

// What stopped a compile that threw. A refusal of the machine, such as a full disk,
// is the reader's to mend, and everything else is a Compiler bug.
export function thrownDiagnostic(
	error: unknown,
	stage: StageName | null,
): common.Diagnostic {
	let failure = systemFailureOf(error)

	return failure === null
		? { ...internalError(error), ...(stage === null ? {} : { stage }) }
		: {
				...placelessDiagnostic(
					"error",
					failure.message,
					"file-system-error",
				),
				helps: [failure.help],
			}
}

// Says which stage threw on each `internal-error` of a Module. The Enricher's are
// in `enriched`, and the Validator reports the others.
export function withStages(
	diagnostics: Array<common.Diagnostic>,
	enriched: ReadonlyArray<common.Diagnostic>,
): Array<common.Diagnostic> {
	return diagnostics.map((diagnostic) =>
		diagnostic.stack === undefined
			? diagnostic
			: {
					...diagnostic,
					stage: (enriched.includes(diagnostic)
						? "enrich"
						: "validate") satisfies StageName,
				},
	)
}

// What the front of the pipeline produced. `programs` has one typed Program per
// Module, in Module order, and is null exactly when nothing may be emitted.
type Front = {
	entryPath: string
	sourceText: string
	modules: Array<CompiledModule>
	programs: Array<common.typed.Program> | null
	// The entry's exports. Null for a standard library source and for a compile
	// that stopped before linking.
	surface: ExportSurface | null
	// The capabilities the graph's Modules name in `from host { … }`, sorted.
	capabilities: Array<string>
	diagnostics: Array<common.Diagnostic>
	failedStage: StageName | null
}

function unreadableFront(
	request: CompileRequest,
	entryPath: string,
	error: unknown,
): Front {
	return {
		entryPath,
		sourceText: "",
		modules: [],
		programs: null,
		surface: null,
		capabilities: [],
		diagnostics: [readError(error, request.inputFileName)],
		failedStage: "read",
	}
}

// Reads, parses, links and validates the entry's graph through the Session, so
// a batch loads each file once. Every stage runs whatever the one before found,
// so one run reports every kind of error.
async function linkGraph(
	request: CompileRequest,
	timeline: Timeline,
	session: CompileSession,
): Promise<Front> {
	let read = await timeline.run("read", () =>
		session.read(request.inputFileName),
	)

	if ("error" in read) {
		return unreadableFront(request, read.filePath, read.error)
	}

	// Timed on its own. The Session holds the parsed Modules for linking, and
	// the linked Modules carry the parse Diagnostics.
	await timeline.run("parse", () => session.modules(request.inputFileName))

	let linked = await timeline.run("enrich", () =>
		session.linked(request.inputFileName),
	)
	let analyses = await timeline.run("validate", () =>
		analyseLinkedModules(linked),
	)
	let missing = runsOnStandardHost(request)
		? missingCapabilities(
				linked.map((module) => module.module),
				"standard",
			)
		: new Map<string, Array<common.Diagnostic>>()

	let modules = linked.map<CompiledModule>((module) => ({
		fileName: module.module.filePath,
		sourceText: module.module.sourceText,
		...(module.module.javascript === undefined ||
		module.module.javascript.size === 0
			? {}
			: { javascript: module.module.javascript }),
		diagnostics: underPolicy(
			[
				...withStages(
					analyses?.get(module.module.filePath) ?? [
						...module.diagnostics,
					],
					module.diagnostics,
				),
				...(missing.get(module.module.filePath) ?? []),
			],
			request.diagnosticPolicy ?? defaultPolicy,
		),
	}))

	return {
		entryPath: read.filePath,
		sourceText: read.sourceText,
		modules:
			request.previewFixes === true
				? await withPreviews(modules, linked)
				: modules,
		programs: linked.map((module) => module.program),
		// Found by path rather than by position, so a Descriptor can never
		// describe a dependency.
		surface:
			linked.find((module) => module.module.filePath === read.filePath)
				?.surface ?? null,
		capabilities: capabilityNeeds(linked.map((module) => module.module)),
		diagnostics: [],
		failedStage: null,
	}
}

// The Modules with the previews of their Helps. The Quick Fixes are loaded only
// once there is a Diagnostic to fix, so a clean compile does not pay for them.
async function withPreviews(
	modules: Array<CompiledModule>,
	linked: Array<LinkedModule>,
): Promise<Array<CompiledModule>> {
	if (
		modules.every((module) =>
			module.diagnostics.every(({ helps }) => helps.length === 0),
		)
	) {
		return modules
	}

	let { helpPreviews } =
		await import("@essence-lang/language-server/codeActions/previews")

	return modules.map((module, index) => {
		if (module.diagnostics.length === 0) {
			return module
		}

		let { module: parsed, program, imported } = linked[index]!
		let analysis = {
			program: parsed.program,
			enrichedProgram: program,
			imported,
		}

		// A throw in a Quick Fix costs the previews, never the reports.
		try {
			return {
				...module,
				previews: helpPreviews(
					module.sourceText,
					analysis,
					module.diagnostics,
				),
			}
		} catch {
			return module
		}
	})
}

// A plain bundle runs on the standard host, which no capability a Module
// defines reaches. A test hands each one in with `with`, and an embedded
// bundle's host hands them in. A compile that emits nothing runs on no host.
function runsOnStandardHost(request: CompileRequest): boolean {
	return (
		request.embed !== true &&
		request.tests !== true &&
		(request.outputFileName !== null || request.holdIn !== undefined)
	)
}

// A standard library source is not a Module: it is one shared declaration
// space whose names are already builtins. `enrichDocument` compiles it alone,
// as the Editor does.
async function enrichDeclarations(
	request: CompileRequest,
	timeline: Timeline,
	session: CompileSession,
): Promise<Front> {
	let read = await timeline.run("read", () =>
		session.read(request.inputFileName),
	)

	if ("error" in read) {
		return unreadableFront(request, read.filePath, read.error)
	}

	let parsed = await timeline.run("parse", () =>
		parseDocument(read.sourceText, request.inputFileName),
	)
	let enriched = await timeline.run("enrich", () =>
		enrichDocument(parsed.program, request.inputFileName, {
			...modeOf(request),
			source: read.sourceText,
		}),
	)
	// Every stage runs here too, as in `linkGraph`.
	let analysed = await timeline.run("validate", () =>
		analyseEnriched(parsed.program, parsed.diagnostics, enriched),
	)

	return {
		entryPath: read.filePath,
		sourceText: read.sourceText,
		modules: [
			{
				fileName: read.filePath,
				sourceText: read.sourceText,
				diagnostics: underPolicy(
					withStages(analysed.diagnostics, enriched.diagnostics),
					request.diagnosticPolicy ?? defaultPolicy,
				),
			},
		],
		programs: [analysed.program],
		surface: null,
		capabilities: [],
		diagnostics: [],
		failedStage: null,
	}
}

async function listingOf(
	{ entryPath, modules, programs }: Front,
	session: CompileSession,
): Promise<TestListing> {
	let { listTests } = await import("@essence-lang/compiler/testing/manifest")
	let texts = new Map(
		modules.map(({ fileName, sourceText }) => [fileName, sourceText]),
	)
	let links = new Map<string, string>()

	// A standard library source is no Module, and imports nothing from a path.
	for (let module of isStdlibDocument(entryPath)
		? []
		: session.modules(entryPath)) {
		let pathTo = (specifier: string): string =>
			path.resolve(path.dirname(module.filePath), specifier)

		for (let [specifier, filePath] of module.resolutions) {
			// A library import is no path, and changes only with the toolchain.
			if (specifier.startsWith(".")) {
				links.set(pathTo(specifier), filePath)
			}
		}

		for (let [filePath, text] of module.javascript ?? []) {
			texts.set(filePath, text)
		}

		for (let { source } of module.program.imports?.javascript ?? []) {
			let written = pathTo(source.path)

			links.set(written, canonicalPath(written))
		}
	}

	return {
		modules: (programs ?? [])
			.map(listTests)
			.filter(({ tests }) => tests.length > 0),
		texts,
		links,
	}
}

// The entry's own table. A file it imports is counted as an entry of its own.
async function coverageOfEntry(
	{ entryPath, modules, programs }: Front,
	session: CompileSession,
): Promise<ReturnType<typeof uncountedCoverage>> {
	let index = modules.findIndex(({ fileName }) => fileName === entryPath)
	let program = programs?.[index]

	if (program === undefined) {
		return null
	}

	let { uncountedCoverage } =
		await import("@essence-lang/compiler/testing/instrumentCoverage")

	return uncountedCoverage(
		session.simplify(program, { source: modules[index]!.sourceText }),
	)
}

export async function compileFile(
	request: CompileRequest,
	report?: ProgressReporter,
	session: CompileSession = createCompileSession(
		[request.inputFileName],
		request,
	),
): Promise<CompileOutcome> {
	let started = performance.now()
	let timeline = new Timeline(report)
	let modules: Array<CompiledModule> = []
	let own: Array<common.Diagnostic> = []
	let sourceText = ""

	let outcome = (
		ok: boolean,
		failedStage: StageName | null,
		extras: Partial<CompileOutcome>,
	): CompileOutcome => ({
		inputFileName: request.inputFileName,
		outputFileName: request.outputFileName,
		ok,
		sourceText,
		modules,
		diagnostics: [
			...modules.flatMap((module) => module.diagnostics),
			...own,
		],
		timings: timeline.entries,
		duration: performance.now() - started,
		bytes: null,
		gzipBytes: null,
		failedStage,
		cached: false,
		...extras,
	})
	let succeeded = (extras: Partial<CompileOutcome> = {}): CompileOutcome =>
		outcome(true, null, extras)
	// `failedStage` is null where no stage failed but the compile still did,
	// such as an error Diagnostic or a throw.
	let failed = (
		failedStage: StageName | null,
		extras: Partial<CompileOutcome> = {},
	): CompileOutcome => outcome(false, failedStage, extras)
	let held = async (
		fileName: string,
		contents: Uint8Array,
	): Promise<string | null> =>
		request.holdIn === undefined
			? null
			: await holdBundle(request.holdIn, fileName, contents)

	try {
		let front = await (isStdlibDocument(request.inputFileName)
			? enrichDeclarations(request, timeline, session)
			: linkGraph(request, timeline, session))

		modules = front.modules
		own.push(...front.diagnostics)
		sourceText = front.sourceText

		if (front.failedStage !== null || front.programs === null) {
			return failed(front.failedStage)
		}

		let programs = front.programs

		// Every stage that reports on the source has run, and any error stops
		// the emitter. `failedStage` stays null because no stage refused.
		if (containsErrors(modules.flatMap((module) => module.diagnostics))) {
			return failed(null)
		}

		if (request.listsTests === true) {
			return succeeded({ listing: await listingOf(front, session) })
		}

		if (request.countsCoverage === true) {
			return succeeded({
				coverage: await timeline.run("simplify", () =>
					coverageOfEntry(front, session),
				),
			})
		}

		// `check` stops here: the rest only produces a file.
		if (request.outputFileName === null && request.holdIn === undefined) {
			return succeeded()
		}

		// The key is taken from the linked graph before emitting, and a mutated
		// compile has no store. See "The bundle cache" in DEVELOPMENT.md.
		let store =
			request.mutation === undefined ? bundleCacheDirectory() : null
		// Hashing the graph is skipped where no name is needed.
		let key =
			store === null && request.outputFileName !== null
				? ""
				: bundleKey(
						request,
						front.entryPath,
						new Map(
							modules.map((module) => [module.fileName, module]),
						),
					)
		// Only a linked map is a second file.
		let hasMapFile =
			request.sourcemap &&
			request.sourcemapMode !== "inline" &&
			request.outputFileName !== null
		// An enumerating compile writes the store but never reads it: the sites
		// are collected while simplifying, which a hit skips.
		let cached =
			store === null || request.enumerateMutations === true
				? null
				: await readBundle(store, key, hasMapFile)

		if (cached !== null) {
			let target = request.outputFileName

			if (target !== null) {
				await timeline.run("write", async () => {
					let { writeOutputs } =
						await import("@essence-lang/compiler/bundler")

					await writeOutputs(bundleOutputs(target, cached))
					await writeDescriptor(request, front)
				})
			}

			return succeeded({
				outputFileName: target ?? cached.path,
				heldFileName: await held(cached.path, cached.contents),
				bytes: cached.contents.byteLength,
				gzipBytes: gzipBytesOf(request, cached.contents),
				sizeChange: await recordOutputSize(
					request,
					cached.contents.byteLength,
				),
				cached: true,
			})
		}

		// The Compiler's `emitBundle` owns the stages past validation. `esc`
		// adds the Session's caches and the timings.
		let { emitBundle } = await import("@essence-lang/compiler/embed")
		// Loaded only for a mutation run.
		let mutating =
			request.mutation !== undefined ||
			request.enumerateMutations === true
		let mutation = mutating
			? await import("@essence-lang/compiler/mutation")
			: null
		let embedding =
			request.embed === true ? await runtimeBridgeFor(front) : undefined
		// `run` without `--out` emits under the scratch name, but a clean emit is
		// spawned from the cache entry it becomes.
		let emitFileName = request.outputFileName ?? scratchBundlePath(key)
		// Each typed Program's file, which the emitter does not carry.
		let names = new Map(
			programs.map((program, index) => [
				program,
				modules[index]!.fileName,
			]),
		)
		let mutations: Array<MutationSite> = []
		// Mutations are enumerated and applied after simplifying and before
		// optimising, so a site is where the author wrote it. `applyMutation`
		// returns a fresh Program, so the Session keeps the unmutated one.
		let simplify: NonNullable<
			Parameters<typeof emitBundle>[1]
		>["simplify"] = (program, options) => {
			let simplified = session.simplify(program, options)

			if (mutation === null) {
				return simplified
			}

			let fileName = names.get(program) ?? null

			if (request.enumerateMutations === true) {
				mutations.push(
					...mutation.enumerateMutations(simplified, fileName),
				)
			}

			return request.mutation !== undefined &&
				fileName === request.mutation.module
				? mutation.applyMutation(simplified, request.mutation.site)
				: simplified
		}
		let bundled = await emitBundle(
			{
				modules: programs.map((program, index) => ({
					filePath: modules[index]!.fileName,
					program,
					sourceText: modules[index]!.sourceText,
				})),
				entryPath: front.entryPath,
				sourceFileName: request.inputFileName,
				outputFileName: emitFileName,
				minify: request.minify,
				sourcemap: request.sourcemap,
				// A bundle with no name of its own carries its map inline.
				sourcemapMode:
					request.outputFileName === null
						? "inline"
						: request.sourcemapMode,
				mapsLibrary: request.mapsLibrary,
				debuggable: request.debuggable,
				optimisation: request.optimisation ?? defaultOptimiserOptions,
				emit: request.emit,
				// The runtime's Type key and value constructors, which a host needs
				// to build values. See `withRuntimeBridge`.
				transformSources: embedding,
			},
			{
				simplify,
				optimise: session.optimise,
				stage: (name, work) => timeline.run(name, work),
			},
		)

		own.push(...bundled.diagnostics)

		if (containsErrors(bundled.diagnostics)) {
			return failed("bundle")
		}

		let emitted: Bundle = {
			contents:
				bundled.outputs.find((output) => !output.path.endsWith(".map"))
					?.contents ?? new Uint8Array(),
			map:
				bundled.outputs.find((output) => output.path.endsWith(".map"))
					?.contents ?? null,
		}

		let outputFileName = await timeline.run("write", async () => {
			if (request.outputFileName !== null) {
				let { writeOutputs } =
					await import("@essence-lang/compiler/bundler")

				await writeOutputs(bundled.outputs)
				await writeDescriptor(request, front)
			}

			// Kept only when the emit reported nothing, since a hit would skip
			// the stages that report.
			if (store !== null && bundled.diagnostics.length === 0) {
				try {
					let file = await writeBundle(store, key, emitted)

					return request.outputFileName ?? file
				} catch (error) {
					// An output of its own is in place by now, and a cache that can not
					// be written only costs the next build.
					if (request.outputFileName !== null) {
						return request.outputFileName
					}

					throw error
				}
			}

			return request.outputFileName === null
				? await writeScratchBundle(key, emitted)
				: request.outputFileName
		})

		return succeeded({
			outputFileName,
			heldFileName: await held(outputFileName, emitted.contents),
			bytes: emitted.contents.byteLength,
			gzipBytes: gzipBytesOf(request, emitted.contents),
			sizeChange: await recordOutputSize(
				request,
				emitted.contents.byteLength,
			),
			...(request.enumerateMutations === true ? { mutations } : {}),
		})
	} catch (error) {
		// As a Diagnostic, a throw lets a batch go on.
		let thrown = thrownDiagnostic(error, timeline.failed)

		own.push(thrown)

		return failed(thrown.stack === undefined ? timeline.failed : null)
	}
}
