import { readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import {
	type ConfigurationCache,
	createConfigurationCache,
	isExcludedPath,
	type ProjectConfiguration,
	type ProjectProblems,
	skippedDirectories,
} from "@essence-lang/compiler/configuration"
import {
	canonicalPath,
	isStdlibDocument,
} from "@essence-lang/compiler/documents"
import { destructuringBindings } from "@essence-lang/compiler/helpers"
import {
	type LinkedGraph,
	type ModuleHost,
	resolveSpecifier,
} from "@essence-lang/compiler/modules"
import type { common, parser } from "@essence-lang/interfaces"

import {
	type Analysis,
	analyseEnrichedDocument,
	analyseLinkedGraph,
	type Cancellation,
	type DocumentAnalysis,
	internalError,
	isCancelled,
	isModule,
} from "./analyse"
import { relativeSpecifier } from "./autoImport"
import type { CallFiles } from "./callHierarchy"
import { linkModuleGraph, loadModuleGraph, parseDocument } from "./compilation"
import {
	type DocumentSymbolEntry,
	findDocumentSymbols,
} from "./documentSymbols"
import { type ModuleView, moduleViewsOf } from "./moduleLink"
import { contains, samePosition } from "./positions"
import { relatedMembers, type ShapeGroup } from "./recordShapes"
import {
	type Declaration,
	type DeclarationKind,
	indexProgram,
	isBuiltinProtocolMember,
	occurrenceAt,
	type OccurrenceAccess,
	type ProgramIndex,
	protocolIdentityKey,
	type RenameEdit,
} from "./rename"

// The Workspace: every file of the workspace folders, keyed by canonical path,
// and what the Server derives from each. See "The Workspace" in DEVELOPMENT.md.

export type OpenDocument = {
	text: string
	version: number
}

type WorkspaceOptions = {
	// The Editor's buffers, which win over disk. The version tells a cached
	// parse from a stale one.
	openDocument?: (filePath: string) => OpenDocument | undefined
	// Whether the `tests` section is typed. Set per Workspace, since one cache
	// entry holds one enriched Program.
	tests?: boolean
}

export type WorkspaceOccurrence = {
	filePath: string
	position: common.Position
	access: OccurrenceAccess
	// See `RenameSite.edits`. An import or export entry never has any.
	edits?: Array<RenameEdit> | null
}

// One symbol across the workspace: its declaration and every occurrence in
// every file that reaches it, import and export entries included.
export type WorkspaceSymbol = {
	name: string
	kind: DeclarationKind
	// See `Declaration.labelled`.
	labelled?: boolean
	// Null when nothing in the workspace declares it. An entry naming what no
	// reachable Module exports still joins its own occurrences.
	filePath: string | null
	definition: common.Position | null
	// Every file a declaration of the symbol is written in: one, unless
	// it renames with others, as a requirement does with its conformers' Methods.
	declaredIn: Array<string>
	// Set where a Method of the group answers a member of a standard
	// library Protocol, which is declared outside every workspace. So is one a
	// dispatched call reaches beside a standard library Method.
	answersBuiltin?: boolean
	occurrences: Array<WorkspaceOccurrence>
}

// Where a declaration is written, in which file.
export type WorkspaceDefinition = {
	filePath: string
	position: common.Position
}

type WorkspaceExport = {
	// The name the Module publishes, which an importer writes.
	name: string
	kind: DeclarationKind
	// The Module that publishes the name, which an entry names even when it
	// forwards another Module's declaration.
	filePath: string
	// Where the declaration is written; for a re-export, further along the
	// chain.
	declaredIn: string
	position: common.Position
}

// An export of another Module this file does not import yet, offered by
// Completion with the specifier written from the asking file.
export type WorkspaceOffer = {
	name: string
	kind: DeclarationKind
	specifier: string
	filePath: string
	declaredIn: string
	position: common.Position
}

export type WorkspaceSymbolEntry = {
	name: string
	kind: DocumentSymbolEntry["kind"]
	// What the symbol is written inside, such as a Method's Namespace. Null at
	// the top level.
	container: string | null
	filePath: string
	range: common.Position
	selectionRange: common.Position
	exported: boolean
}

export type Workspace = ReturnType<typeof createWorkspace>

// Everything the Server derives from one file at one version. See "The cache
// entry" in DEVELOPMENT.md.
type FileEntry = {
	filePath: string
	sourceText: string
	// An open document's version, or `diskVersion` for a file read off disk.
	// An Editor may reuse a version on re-opening, so the text is compared too.
	version: number
	program: parser.Program
	// Kept for the analysis, so a file with a syntax error never reports clean.
	parseDiagnostics: Array<common.Diagnostic>
	index: ProgramIndex | null
	enriched: common.typed.Program | null
	// Enrichment may answer with nothing when the Compiler throws.
	enrichmentAttempted: boolean
	// This file's written annotations. The collector opens for one Module of a
	// graph at a time, so a graph's analysis fills this for one file only.
	annotations: Array<common.TypeAnnotation> | null
	// This file's complete Diagnostics, filled by any analysis of a graph
	// holding it.
	diagnostics: Array<common.Diagnostic> | null
	// The Diagnostics of every other Module this file reaches.
	dependencyDiagnostics: Map<string, Array<common.Diagnostic>> | null
	// What each specifier of either Module section resolves to, memoised
	// since each costs a `realpath`.
	dependencies: Map<string, string> | null
	// What a Module was linked against: its imports and the graph's surfaces,
	// which let a probe resolve imported names. Null for a file that is no Module.
	module: ModuleView | null
}

const diskVersion = -1

// What one workspace knows between calls, which its functions read and
// move. The `Workspace` the Server holds is the doors onto it.
type WorkspaceState = {
	folders: Array<string>
	files: Map<string, FileEntry>
	// The files found on disk under the folders, or null until asked.
	discovered: Set<string> | null
	// The project file governing each directory. A workspace may hold several
	// projects, one per `essence.json`.
	configurations: ConfigurationCache
	openDocument: (filePath: string) => OpenDocument | undefined
	// The dependency edges both ways, kept across edits. See "Dependency edges"
	// in DEVELOPMENT.md.
	outEdges: Map<string, Set<string>>
	inEdges: Map<string, Set<string>>
	// Files whose recorded edges may not match their text.
	staleEdges: Set<string>
	host: ModuleHost
	// Whether the `tests` section is typed. See `WorkspaceOptions`.
	tests: boolean | undefined
}

type AnalysisOptions = {
	annotations?: boolean
	// The file whose annotations the graph collects, when that is not the
	// analysed one. The Server passes the file being typed in.
	annotationsFor?: string
	cancellation?: Cancellation
}

export function createWorkspace(options: WorkspaceOptions = {}) {
	let openDocument = options.openDocument ?? (() => undefined)
	let state: WorkspaceState = {
		folders: [],
		files: new Map(),
		discovered: null,
		configurations: createConfigurationCache(),
		openDocument,
		outEdges: new Map(),
		inEdges: new Map(),
		staleEdges: new Set(),
		tests: options.tests,
		// The host the Module graph reads through too, so both see the Editor's
		// buffer.
		host: {
			readFile(filePath) {
				let open = openDocument(filePath)

				if (open !== undefined) {
					return open.text
				}

				try {
					return readFileSync(filePath, "utf-8")
				} catch {
					return undefined
				}
			},
		},
	}

	return {
		setFolders: (nextFolders: Array<string>) =>
			setFolders(nextFolders, state),
		folders: () => state.folders,
		isInWorkspace: (filePath: string) => isInWorkspace(filePath, state),
		isExcluded: (filePath: string) => isExcluded(filePath, state),
		configurationFor: (filePath: string) =>
			configurationFor(filePath, state),
		configurationProblems: () => configurationProblems(state),
		forgetConfiguration: () => forgetConfiguration(state),
		changed: (filePath: string) => changed(filePath, state),
		removed: (filePath: string) => removed(filePath, state),
		knownFiles: () => knownFiles(state),
		programOf: (filePath: string) => programOf(filePath, state),
		sourceOf: (filePath: string) => sourceOf(filePath, state),
		indexOf: (filePath: string) => indexOf(filePath, state),
		analysisOf: (filePath: string, options?: AnalysisOptions) =>
			analysisOf(filePath, state, options),
		isAnalysed: (filePath: string) => isAnalysed(filePath, state),
		isModuleFile: (filePath: string) => isModuleFile(filePath, state),
		documentOf: (
			filePath: string,
			options?: { cancellation?: Cancellation },
		) => documentOf(filePath, state, options),
		enrichedOf: (filePath: string) => enrichedOf(filePath, state),
		annotationsOf: (
			filePath: string,
			options?: { cancellation?: Cancellation },
		) => annotationsOf(filePath, state, options),
		dependenciesOf: (filePath: string) => dependenciesOf(filePath, state),
		componentOf: (filePath: string) => componentOf(filePath, state),
		dependentsOf: (filePath: string) => dependentsOf(filePath, state),
		roots: () => roots(state),
		rootsReaching: (filePaths: Iterable<string>) =>
			rootsReaching(filePaths, state),
		exportsOf: (filePath: string) => exportsOf(filePath, state),
		exportersOf: (name: string) => exportersOf(name, state),
		offersFor: (filePath: string) => offersFor(filePath, state),
		namespaceOffersFor: (filePath: string) =>
			namespaceOffersFor(filePath, state),
		specifiersFor: (filePath: string) => specifiersFor(filePath, state),
		symbols: (query: string) => symbols(query, state),
		symbolAt: (
			filePath: string,
			cursor: common.Cursor,
			options?: { localOnly?: boolean },
		) => symbolAt(filePath, cursor, state, options),
		host: state.host,
	}
}

function invalidate(filePath: string, state: WorkspaceState): void {
	state.files.delete(filePath)
}

// Drops what was derived from the enrichment of every file connected to
// this one, keeping the parses. See "Dependency edges" in DEVELOPMENT.md.
function invalidateEnrichment(filePath: string, state: WorkspaceState): void {
	for (let affected of connectedComponent(filePath, false, state)) {
		let entry = state.files.get(affected)

		if (entry === undefined) {
			continue
		}

		// A file writing neither Module section was enriched from its own
		// text alone, so an edit elsewhere cannot have moved it.
		if (!isModule(entry.program, affected)) {
			continue
		}

		entry.index = null
		entry.enriched = null
		entry.enrichmentAttempted = false
		entry.annotations = null
		entry.diagnostics = null
		entry.dependencyDiagnostics = null
	}
}

function setFolders(nextFolders: Array<string>, state: WorkspaceState): void {
	state.folders = nextFolders.map((folder) => canonicalPath(folder))
	state.discovered = null
	state.configurations.clear()
	state.files.clear()
	state.outEdges.clear()
	state.inEdges.clear()
	state.staleEdges.clear()
}

function changed(filePath: string, state: WorkspaceState): void {
	invalidate(filePath, state)
	invalidateEnrichment(filePath, state)
	state.staleEdges.add(filePath)

	if (
		isInWorkspace(filePath, state) &&
		!isExcluded(filePath, state) &&
		state.discovered?.has(filePath) === false
	) {
		state.discovered.add(filePath)
		// A new file may be what another file's unresolved specifier names,
		// so every edge is suspect. Only the watcher reaches this.
		markEdgesStale(state)
	}
}

function removed(filePath: string, state: WorkspaceState): void {
	invalidateEnrichment(filePath, state)
	invalidate(filePath, state)
	state.discovered?.delete(filePath)
	forgetEdges(filePath, state)
	// Every specifier that resolved to this file resolves to nothing now.
	markEdgesStale(state)
}

function isInWorkspace(filePath: string, state: WorkspaceState): boolean {
	return state.folders.some(
		(folder) =>
			filePath === folder || filePath.startsWith(`${folder}${path.sep}`),
	)
}

// The settings of the nearest `essence.json` at or above the file, held
// per directory until `setFolders` or `forgetConfiguration`.
function configurationFor(
	filePath: string,
	state: WorkspaceState,
): ProjectConfiguration {
	return state.configurations.forFile(filePath)
}

// The problems of every project file the walk met, including an `essence`
// key in a `package.json`, one entry per file. Each folder's root is read
// first, so a manifest beside no `.es` file is still reported.
function configurationProblems(state: WorkspaceState): Array<ProjectProblems> {
	for (let folder of state.folders) {
		state.configurations.forDirectory(folder)
	}

	let byFile = new Map<string, ProjectProblems>()

	for (let configuration of state.configurations.known()) {
		for (let problem of configuration.problems) {
			if (!byFile.has(problem.filePath)) {
				byFile.set(problem.filePath, problem)
			}
		}
	}

	return [...byFile.values()]
}

// Forgets the settings alone, for a changed `package.json`, which moves no
// boundary.
function forgetConfiguration(state: WorkspaceState): void {
	state.configurations.clear()
}

// Whether the nearest `essence.json` excludes the file from discovery. An
// excluded file is still linked when imported, and analysed when opened.
function isExcluded(filePath: string, state: WorkspaceState): boolean {
	return isExcludedPath(filePath, configurationFor(filePath, state).exclude)
}

function knownFiles(state: WorkspaceState): Set<string> {
	if (state.discovered === null) {
		state.discovered = new Set()

		for (let folder of state.folders) {
			collectEssenceFiles(folder, state.discovered, state.configurations)
		}

		for (let filePath of state.discovered) {
			state.staleEdges.add(filePath)
		}
	}

	return state.discovered
}

/*************************/
/* The dependency edges  */
/*************************/

// The out-edges of one file, and the in-edges that go with them.
function recordEdges(
	filePath: string,
	targets: Iterable<string>,
	state: WorkspaceState,
): void {
	let next = new Set(targets)
	let previous = state.outEdges.get(filePath)

	for (let target of previous ?? []) {
		if (!next.has(target)) {
			dropInEdge(target, filePath, state)
		}
	}

	for (let target of next) {
		let back = state.inEdges.get(target)

		if (back === undefined) {
			back = new Set()
			state.inEdges.set(target, back)
		}

		back.add(filePath)
	}

	state.outEdges.set(filePath, next)
	state.staleEdges.delete(filePath)
}

// The key goes with its last edge, so no empty Set outlives a rewritten
// specifier.
function dropInEdge(
	target: string,
	dependent: string,
	state: WorkspaceState,
): void {
	let back = state.inEdges.get(target)

	if (back === undefined) {
		return
	}

	back.delete(dependent)

	if (back.size === 0) {
		state.inEdges.delete(target)
	}
}

// The in-edges stay: a deleted file may come back, and its importers are
// what its return invalidates.
function forgetEdges(filePath: string, state: WorkspaceState): void {
	for (let target of state.outEdges.get(filePath) ?? []) {
		dropInEdge(target, filePath, state)
	}

	state.outEdges.delete(filePath)
	state.staleEdges.delete(filePath)
}

function refreshEdges(filePath: string, state: WorkspaceState): void {
	recordEdges(filePath, dependenciesOf(filePath, state).values(), state)
}

// Marks every known file without running discovery, whose walk marks what
// it finds itself (`knownFiles`).
function markEdgesStale(state: WorkspaceState): void {
	for (let filePath of state.discovered ?? []) {
		state.staleEdges.add(filePath)
	}

	for (let filePath of state.outEdges.keys()) {
		state.staleEdges.add(filePath)
	}
}

// Brings every stale edge up to the current text, for walks that must be
// exact. Drained, deleting before each refresh, so the loop ends.
function refreshAllEdges(state: WorkspaceState): void {
	knownFiles(state)

	while (state.staleEdges.size > 0) {
		let [stale] = state.staleEdges

		state.staleEdges.delete(stale!)
		refreshEdges(stale!, state)
	}
}

// Every file that could hold an occurrence of a symbol written in this one,
// walking edges both ways. Only `exact` refreshes stale edges first.
function connectedComponent(
	filePath: string,
	exact: boolean,
	state: WorkspaceState,
): Array<string> {
	if (exact) {
		refreshAllEdges(state)

		if (!state.outEdges.has(filePath)) {
			refreshEdges(filePath, state)
		}
	}

	let component = new Set<string>([filePath])
	let pending = [filePath]

	while (pending.length > 0) {
		let current = pending.shift()!

		for (let neighbour of [
			...(state.outEdges.get(current) ?? []),
			...(state.inEdges.get(current) ?? []),
		]) {
			if (
				component.has(neighbour) ||
				(exact && fileOf(neighbour, state) === null)
			) {
				continue
			}

			component.add(neighbour)
			pending.push(neighbour)
		}
	}

	return [...component]
}

function componentOf(filePath: string, state: WorkspaceState): Array<string> {
	return connectedComponent(filePath, true, state)
}

// This file and every file reaching it, the set an edit to it can change
// the meaning of. Directed: a file sharing a dependency is unaffected.
function dependentsOf(filePath: string, state: WorkspaceState): Array<string> {
	refreshAllEdges(state)

	if (!state.outEdges.has(filePath)) {
		refreshEdges(filePath, state)
	}

	let found = new Set<string>([filePath])
	let pending = [filePath]

	while (pending.length > 0) {
		let current = pending.shift()!

		for (let dependent of state.inEdges.get(current) ?? []) {
			if (found.has(dependent) || fileOf(dependent, state) === null) {
				continue
			}

			found.add(dependent)
			pending.push(dependent)
		}
	}

	return [...found]
}

// These files and the live files they reach. An edge to a missing file
// covers nothing.
function reachFrom(
	entryPaths: Iterable<string>,
	live: Set<string>,
	state: WorkspaceState,
): Set<string> {
	let reached = new Set<string>()
	let pending: Array<string> = []

	for (let entryPath of entryPaths) {
		if (live.has(entryPath) && !reached.has(entryPath)) {
			reached.add(entryPath)
			pending.push(entryPath)
		}
	}

	while (pending.length > 0) {
		let current = pending.shift()!

		for (let dependency of state.outEdges.get(current) ?? []) {
			if (reached.has(dependency) || !live.has(dependency)) {
				continue
			}

			reached.add(dependency)
			pending.push(dependency)
		}
	}

	return reached
}

// The files whose graphs between them cover the workspace. See "Roots" in
// DEVELOPMENT.md.
function roots(state: WorkspaceState): Array<string> {
	refreshAllEdges(state)

	let known = [...knownFiles(state)].filter(
		(filePath) => fileOf(filePath, state) !== null,
	)

	known.sort()

	let live = new Set(known)
	// An unreadable importer does not count, or what it names would be
	// covered by nobody.
	let chosen = known.filter((filePath) =>
		[...(state.inEdges.get(filePath) ?? [])].every(
			(importer) => !live.has(importer),
		),
	)
	let reaches = new Map<string, Set<string>>()
	let reachOf = (filePath: string): Set<string> => {
		let reached = reaches.get(filePath)

		if (reached === undefined) {
			reached = reachFrom([filePath], live, state)
			reaches.set(filePath, reached)
		}

		return reached
	}
	let covered = reachFrom(chosen, live, state)

	while (covered.size < known.length) {
		let uncovered = known.filter((filePath) => !covered.has(filePath))
		let closest = uncovered[0]!

		for (let candidate of uncovered) {
			if (reachOf(candidate).size > reachOf(closest).size) {
				closest = candidate
			}
		}

		chosen.push(closest)

		for (let reached of reachOf(closest)) {
			covered.add(reached)
		}
	}

	return chosen.sort()
}

// The roots reaching these files. A root that only shares a dependency with
// them was judged against text that did not move.
function rootsReaching(
	filePaths: Iterable<string>,
	state: WorkspaceState,
): Array<string> {
	let chosen = new Set(roots(state))
	let reaching = new Set<string>()

	for (let filePath of filePaths) {
		for (let dependent of dependentsOf(filePath, state)) {
			if (chosen.has(dependent)) {
				reaching.add(dependent)
			}
		}
	}

	return [...reaching].sort()
}

function fileOf(filePath: string, state: WorkspaceState): FileEntry | null {
	let open = state.openDocument(filePath)
	let version = open?.version ?? diskVersion
	let cached = state.files.get(filePath)

	if (
		cached !== undefined &&
		cached.version === version &&
		(open === undefined || cached.sourceText === open.text)
	) {
		return cached
	}

	let sourceText = open?.text ?? state.host.readFile(filePath)

	if (sourceText === undefined || isStdlibDocument(filePath)) {
		state.files.delete(filePath)

		return null
	}

	let parsed = parseSafely(sourceText, filePath)
	let entry: FileEntry = {
		filePath,
		sourceText,
		version,
		program: parsed.program,
		parseDiagnostics: parsed.diagnostics,
		index: null,
		enriched: null,
		enrichmentAttempted: false,
		annotations: null,
		diagnostics: null,
		dependencyDiagnostics: null,
		dependencies: null,
		module: null,
	}

	state.files.set(filePath, entry)

	return entry
}

/*****************/
/* The analysis  */
/*****************/

// Every parse goes through here. `fileOf` runs in timer callbacks outside
// any `try`, where a Compiler throw would end the process. Reachable: a deep
// enough interpolated String overflows the Lexer's stack before the Parser's
// depth guard refuses it.
function parseSafely(
	sourceText: string,
	filePath: string,
): { program: parser.Program; diagnostics: Array<common.Diagnostic> } {
	try {
		return parseDocument(sourceText, filePath)
	} catch (error) {
		return {
			program: unreadableProgram(sourceText),
			diagnostics: [internalError(error)],
		}
	}
}

// The one producer of typed Programs, indexes, annotations and Diagnostics;
// every reader reads what it cached. See "Analysing a graph" in
// DEVELOPMENT.md.
function analysisOf(
	filePath: string,
	state: WorkspaceState,
	options: AnalysisOptions = {},
): Analysis | null {
	let entry = fileOf(filePath, state)

	if (entry === null) {
		return null
	}

	if (
		entry.diagnostics !== null &&
		!(options.annotations === true && entry.annotations === null)
	) {
		return cachedAnalysis(entry)
	}

	if (isCancelled(options.cancellation)) {
		return null
	}

	try {
		if (isModule(entry.program, filePath)) {
			if (
				!analyseGraphFrom(
					entry,
					options.cancellation,
					state,
					options.annotationsFor,
				)
			) {
				return null
			}
		} else {
			analyseAloneFrom(entry, state)
		}
	} catch (error) {
		// A Compiler throw becomes one cached Diagnostic, so later requests
		// do not throw again. The annotations are cached empty for the same
		// reason, since a Hover asks for them.
		entry.diagnostics ??= [internalError(error)]
		entry.dependencyDiagnostics ??= new Map()
		entry.annotations ??= []
		entry.enrichmentAttempted = true
	}

	return cachedAnalysis(entry)
}

// Whether this file's Diagnostics are cached for its current text, without
// reading or parsing it. The Server's coverage check asks this.
function isAnalysed(filePath: string, state: WorkspaceState): boolean {
	let open = state.openDocument(filePath)
	let cached = state.files.get(filePath)

	return (
		cached !== undefined &&
		cached.diagnostics !== null &&
		cached.version === (open?.version ?? diskVersion) &&
		(open === undefined || cached.sourceText === open.text)
	)
}

// Whether a graph reaching this file judges it. A file writing neither
// Module section is analysed alone, whatever graph reaches it.
function isModuleFile(filePath: string, state: WorkspaceState): boolean {
	let entry = fileOf(filePath, state)

	return entry !== null && isModule(entry.program, filePath)
}

function cachedAnalysis(entry: FileEntry): Analysis {
	return {
		program: entry.program,
		enrichedProgram: entry.enriched,
		diagnostics: entry.diagnostics ?? [],
		dependencies: entry.dependencyDiagnostics ?? new Map(),
		imported: entry.module?.imported ?? null,
	}
}

// The graph reads the entry's own text, so both parses see the same bytes.
// False when cancelled, and then nothing was written.
function analyseGraphFrom(
	entry: FileEntry,
	cancellation: Cancellation | undefined,
	state: WorkspaceState,
	annotationsFor?: string,
): boolean {
	let entryPath = entry.filePath
	let graph = loadModuleGraph(entryPath, {
		readFile: (filePath) =>
			filePath === entryPath
				? entry.sourceText
				: state.host.readFile(filePath),
	})
	// Asking for a file the graph does not hold would collect nobody's.
	let annotated =
		annotationsFor !== undefined && graph.modules.has(annotationsFor)
			? annotationsFor
			: entryPath
	let linked = linkModuleGraph(graph, {
		annotationsFor: annotated,
		tests: state.tests,
	})
	let analyses = analyseLinkedGraph(linked, { cancellation })

	if (analyses === null) {
		return false
	}

	// One view per Module, so a probe needs no graph of its own.
	let views = moduleViewsOf(linked)

	// The graph's edges, plus the lexical resolutions, which also name
	// files that do not exist yet and must invalidate their importers.
	for (let [modulePath, module] of linked.modules) {
		recordEdges(
			modulePath,
			[
				...module.module.dependencies,
				...dependenciesOf(modulePath, state).values(),
			],
			state,
		)
	}

	for (let [modulePath, module] of linked.modules) {
		let moduleEntry = fileOf(modulePath, state)

		// The text moved since the graph read it.
		if (
			moduleEntry === null ||
			moduleEntry.sourceText !== module.module.sourceText
		) {
			continue
		}

		// A file writing neither Module section keeps its own analysis.
		if (!isModule(moduleEntry.program, modulePath)) {
			continue
		}

		// The first graph to reach a Module keeps its typed Program, so its
		// identity stays stable. See "Analysing a graph" in DEVELOPMENT.md.
		if (!moduleEntry.enrichmentAttempted) {
			moduleEntry.enriched = module.program
			moduleEntry.enrichmentAttempted = true
			moduleEntry.module = views.get(modulePath) ?? null
		}

		if (modulePath === annotated && moduleEntry.annotations === null) {
			moduleEntry.annotations = module.annotations
		}

		if (moduleEntry.diagnostics === null) {
			moduleEntry.diagnostics =
				modulePath === entryPath
					? [
							...linked.diagnostics,
							...(analyses.get(modulePath) ?? []),
						]
					: (analyses.get(modulePath) ?? [])
			moduleEntry.dependencyDiagnostics = reachedDiagnostics(
				modulePath,
				linked,
				analyses,
			)
		}
	}

	// The graph could not read the entry as a Module; its Diagnostics say so.
	if (entry.diagnostics === null) {
		entry.diagnostics = [...linked.diagnostics]
		entry.dependencyDiagnostics = new Map()
		entry.enrichmentAttempted = true
	}

	return true
}

function analyseAloneFrom(entry: FileEntry, state: WorkspaceState): void {
	let analysed = analyseEnrichedDocument(
		entry.program,
		entry.parseDiagnostics,
		entry.filePath,
		{
			annotations: true,
			tests: state.tests,
			source: entry.sourceText,
		},
	)

	recordEdges(entry.filePath, [], state)

	if (!entry.enrichmentAttempted) {
		entry.enriched = analysed.enrichedProgram
		entry.enrichmentAttempted = true
	}

	entry.annotations ??= analysed.annotations
	entry.diagnostics ??= analysed.diagnostics
	entry.dependencyDiagnostics ??= new Map()
}

// The Diagnostics of what this Module reaches, not of the whole graph. The
// Server publishes and owns these, so no unreached file may be among them.
function reachedDiagnostics(
	modulePath: string,
	linked: LinkedGraph,
	analyses: Map<string, Array<common.Diagnostic>>,
): Map<string, Array<common.Diagnostic>> {
	let reached = new Map<string, Array<common.Diagnostic>>()
	let pending = [
		...(linked.modules.get(modulePath)?.module.dependencies ?? []),
	]

	while (pending.length > 0) {
		let current = pending.shift()!

		if (current === modulePath || reached.has(current)) {
			continue
		}

		reached.set(current, analyses.get(current) ?? [])
		pending.push(
			...(linked.modules.get(current)?.module.dependencies ?? []),
		)
	}

	return reached
}

function enrichedOf(
	filePath: string,
	state: WorkspaceState,
): common.typed.Program | null {
	return analysisOf(filePath, state)?.enrichedProgram ?? null
}

// This file's annotations, resolved against its graph so imported names do
// not read as `Error`.
function annotationsOf(
	filePath: string,
	state: WorkspaceState,
	options: { cancellation?: Cancellation } = {},
): Array<common.TypeAnnotation> {
	analysisOf(filePath, state, { ...options, annotations: true })

	return fileOf(filePath, state)?.annotations ?? []
}

function indexOf(filePath: string, state: WorkspaceState): ProgramIndex | null {
	let entry = fileOf(filePath, state)

	if (entry === null) {
		return null
	}

	if (entry.index === null) {
		entry.index = indexProgram(entry.program, enrichedOf(filePath, state))
	}

	return entry.index
}

// What a request about a document needs: the parse, the typed Program, the
// rename index and the Module view. The index is cached, since building one
// rebuilds the builtin top level Scope.
function documentOf(
	filePath: string,
	state: WorkspaceState,
	options: { cancellation?: Cancellation } = {},
): DocumentAnalysis | null {
	let analysis = analysisOf(filePath, state, options)
	let entry = state.files.get(filePath)

	// Null when there is nothing here or the work was cancelled. Half an
	// analysis would call good names `Error`.
	if (analysis === null || analysis.program === null) {
		return null
	}

	return {
		program: analysis.program,
		enrichedProgram: analysis.enrichedProgram,
		index: indexOf(filePath, state),
		module: entry?.module ?? null,
	}
}

function programOf(
	filePath: string,
	state: WorkspaceState,
): parser.Program | null {
	return fileOf(filePath, state)?.program ?? null
}

function sourceOf(filePath: string, state: WorkspaceState): string | null {
	return fileOf(filePath, state)?.sourceText ?? null
}

// The files both Module sections name, since a re-export is a dependency
// too, keyed by the specifier as written.
function dependenciesOf(
	filePath: string,
	state: WorkspaceState,
): Map<string, string> {
	let file = fileOf(filePath, state)
	let resolutions = new Map<string, string>()

	if (file === null) {
		return resolutions
	}

	if (file.dependencies !== null) {
		return file.dependencies
	}

	let sources = [
		...(file.program.imports?.entries ?? []).map((entry) => entry.source),
		...(file.program.exports?.entries ?? []).flatMap((entry) =>
			entry.source === null ? [] : [entry.source],
		),
	]

	for (let source of sources) {
		if (resolutions.has(source.path)) {
			continue
		}

		let resolution = resolveSpecifier(source.path, filePath)

		if (resolution.kind === "module") {
			resolutions.set(source.path, resolution.filePath)
		}
	}

	file.dependencies = resolutions

	return resolutions
}

// What a Module publishes, read off the parses. A re-export's kind comes
// from the end of its chain, which stops at a Module already seen.
function exportsOf(
	filePath: string,
	state: WorkspaceState,
): Array<WorkspaceExport> {
	let program = programOf(filePath, state)

	if (program === null || program.exports === null) {
		return []
	}

	return program.exports.entries.flatMap((entry) => {
		let published = entry.alias ?? entry.name
		let declaration = declarationBehind(
			filePath,
			entry,
			new Set<string>(),
			state,
		)

		if (declaration === null) {
			return []
		}

		return [
			{
				name: published.content,
				kind: declaration.kind,
				filePath,
				declaredIn: declaration.filePath,
				position: declaration.position,
			},
		]
	})
}

function declarationBehind(
	filePath: string,
	entry: parser.ExportNode,
	visited: Set<string>,
	state: WorkspaceState,
): {
	kind: DeclarationKind
	filePath: string
	position: common.Position
} | null {
	if (visited.has(filePath)) {
		return null
	}

	visited.add(filePath)

	if (entry.source === null) {
		let program = programOf(filePath, state)
		let declaration =
			program === null
				? undefined
				: topLevelDeclarations(program).get(entry.name.content)

		return declaration === undefined ? null : { ...declaration, filePath }
	}

	let dependencyPath = dependenciesOf(filePath, state).get(entry.source.path)
	let dependency =
		dependencyPath === undefined ? null : programOf(dependencyPath, state)

	if (dependencyPath === undefined || dependency === null) {
		return null
	}

	for (let forwarded of dependency.exports?.entries ?? []) {
		if (
			(forwarded.alias ?? forwarded.name).content !== entry.name.content
		) {
			continue
		}

		return declarationBehind(dependencyPath, forwarded, visited, state)
	}

	return null
}

// Every Module publishing this name, each offered as an import of an
// unknown name.
function exportersOf(
	name: string,
	state: WorkspaceState,
): Array<WorkspaceExport> {
	return [...knownFiles(state)].flatMap((candidate) =>
		exportsOf(candidate, state).filter(
			(exported) => exported.name === name,
		),
	)
}

// Every name this file could import and has not, read off the parses. A
// name it already binds is never offered: the Compiler refuses the collision.
function offersFor(
	filePath: string,
	state: WorkspaceState,
): Array<WorkspaceOffer> {
	let program = programOf(filePath, state)

	if (program === null) {
		return []
	}

	let taken = namesBoundBy(program)

	return [...knownFiles(state)].flatMap((candidate) => {
		if (candidate === filePath) {
			return []
		}

		let specifier = relativeSpecifier(filePath, candidate)

		return exportsOf(candidate, state).flatMap((exported) =>
			taken.has(exported.name)
				? []
				: [
						{
							name: exported.name,
							kind: exported.kind,
							specifier,
							filePath: candidate,
							declaredIn: exported.declaredIn,
							position: exported.position,
						},
					],
		)
	})
}

// Every other Module as this file would write its specifier, sorted.
function specifiersFor(filePath: string, state: WorkspaceState): Array<string> {
	return [...knownFiles(state)]
		.filter((candidate) => candidate !== filePath)
		.map((candidate) => relativeSpecifier(filePath, candidate))
		.sort()
}

// The Namespace Types behind the offers, so a Method Completion can offer
// to import its Namespace. Only Modules exporting a Namespace are enriched.
function namespaceOffersFor(
	filePath: string,
	state: WorkspaceState,
): Array<{ offer: WorkspaceOffer; namespace: common.NamespaceType }> {
	let found: Array<{
		offer: WorkspaceOffer
		namespace: common.NamespaceType
	}> = []

	for (let offer of offersFor(filePath, state)) {
		// The declaring Module is enriched, since a facade has no Namespace
		// of its own.
		let program =
			offer.kind === "namespace"
				? enrichedOf(offer.declaredIn, state)
				: null

		if (program === null) {
			continue
		}

		// The implementation alone: an export can only name what it
		// declares, never a Namespace of the `tests` section.
		for (let node of program.implementation.nodes) {
			if (
				node.nodeType === "NamespaceDefinitionStatement" &&
				samePosition(node.name.position, offer.position)
			) {
				found.push({
					offer,
					// Under its published name, which the import would bind.
					namespace: { ...node.type, name: offer.name },
				})
			}
		}
	}

	return found
}

// The document symbols of every file, open or not, read off the parses
// with the outline's own walk.
function symbols(
	query: string,
	state: WorkspaceState,
): Array<WorkspaceSymbolEntry> {
	let entries: Array<WorkspaceSymbolEntry> = []
	let lowercased = query.toLowerCase()

	for (let filePath of knownFiles(state)) {
		let program = programOf(filePath, state)

		if (program === null) {
			continue
		}

		let published = new Set(
			(program.exports?.entries ?? []).map((entry) => entry.name.content),
		)

		let collect = (
			symbol: DocumentSymbolEntry,
			container: string | null,
		) => {
			if (matchesQuery(symbol.name, lowercased)) {
				entries.push({
					name: symbol.name,
					kind: symbol.kind,
					container,
					filePath,
					range: symbol.range,
					selectionRange: symbol.selectionRange,
					exported: container === null && published.has(symbol.name),
				})
			}

			for (let child of symbol.children) {
				collect(child, symbol.name)
			}
		}

		for (let symbol of findDocumentSymbols(program)) {
			// The export entries would repeat the declarations' names.
			if (symbol.kind === "export") {
				continue
			}

			collect(symbol, null)
		}
	}

	return entries
}

/*******************/
/* The symbol join */
/*******************/

// `localOnly` joins this file alone, for Document Highlight. See "The
// symbol join" in DEVELOPMENT.md.
function symbolAt(
	filePath: string,
	cursor: common.Cursor,
	state: WorkspaceState,
	options: { localOnly?: boolean } = {},
): WorkspaceSymbol | null {
	let index = indexOf(filePath, state)

	if (index === null) {
		return null
	}

	let occurrence = occurrenceAt(index.index, cursor)

	if (occurrence !== null && occurrence.declaration.builtin) {
		return null
	}

	let joined = joinComponent(
		options.localOnly === true ? [filePath] : componentOf(filePath, state),
		{
			indexOf: (filePath) => indexOf(filePath, state),
			programOf: (filePath) => programOf(filePath, state),
			dependenciesOf: (filePath) => dependenciesOf(filePath, state),
		},
	)
	// Asked by Position too: in `PI as Pi` and `squared as square`, one
	// side is in no Scope and still renameable.
	let symbol =
		(occurrence === null
			? null
			: joined.symbolFor(filePath, occurrence.declaration)) ??
		joined.symbolAtPosition(filePath, cursor)

	if (symbol !== null) {
		return symbol
	}

	if (occurrence === null) {
		return null
	}

	// Nothing crossed a Module boundary, so the file's answer stands.
	return {
		name: occurrence.name,
		kind: occurrence.declaration.kind,
		labelled: occurrence.declaration.labelled,
		filePath,
		definition: occurrence.declaration.definition,
		declaredIn: [filePath],
		answersBuiltin: occurrence.declaration.answersBuiltin,
		occurrences: occurrence.declaration.occurrences.map((site) => ({
			filePath,
			position: site.position,
			edits: site.edits,
			access: "read" as const,
		})),
	}
}

// Every branch's Method where the cursor is on a dispatched call, wherever
// each is declared. Null on any other name, which `symbolAt` answers.
export function dispatchedDefinitionsAt(
	workspace: Workspace,
	filePath: string,
	cursor: common.Cursor,
): Array<WorkspaceDefinition> | null {
	let call = workspace
		.indexOf(filePath)
		?.dispatchedCalls.find((each) => contains(each.position, cursor))

	if (call === undefined) {
		return null
	}

	return joinComponent(
		workspace.componentOf(filePath),
		workspace,
	).definitionsAtPosition(filePath, call.position)
}

// What a Call Hierarchy reads of the component of one file, joined once.
export function callFilesOf(workspace: Workspace, filePath: string): CallFiles {
	let component = workspace.componentOf(filePath)
	let joined = joinComponent(component, workspace)

	return {
		documentOf(asked) {
			let program = workspace.programOf(asked)
			let index = workspace.indexOf(asked)

			return program === null || index === null
				? null
				: {
						program,
						enrichedProgram: workspace.enrichedOf(asked),
						index: index.index,
					}
		},
		callersOf: () => component,
		definitionsAt: joined.declarationsBehind,
	}
}

/*******************/
/* The symbol join */
/*******************/

// One end of a tie between files: a `decl:` or an `export:` site. See "The
// symbol join" in DEVELOPMENT.md.
type SiteData = {
	name: string
	kind: DeclarationKind | null
	labelled?: boolean
	filePath: string | null
	definition: common.Position | null
	answersBuiltin?: boolean
	// As on a `Declaration`.
	inNamedType?: true
	occurrences: Array<WorkspaceOccurrence>
}

// What `protocolMemberKey` answers for a standard library Protocol's
// member. That member has no site to join, so a Method answering it is marked
// instead.
const builtinMember = Symbol("builtinMember")

type JoinedWorkspace = {
	symbolFor(
		filePath: string,
		declaration: Declaration,
	): WorkspaceSymbol | null
	symbolAtPosition(
		filePath: string,
		cursor: common.Cursor,
	): WorkspaceSymbol | null
	// The declaration of each symbol with an occurrence at exactly this
	// Position.
	definitionsAtPosition(
		filePath: string,
		position: common.Position,
	): Array<WorkspaceDefinition>
	// The same, where an imported name leads to the Module that declares it.
	declarationsBehind(
		filePath: string,
		position: common.Position,
	): Array<WorkspaceDefinition>
}

// What the join reads of each file in a component.
type ComponentFiles = Pick<
	Workspace,
	"indexOf" | "programOf" | "dependenciesOf"
>

// One join's sites and the union-find over them. See "The symbol join" in
// DEVELOPMENT.md.
type SymbolJoin = {
	sites: Map<string, SiteData>
	// Each site's parent in the union-find. A root is its own parent.
	parents: Map<string, string>
	declarationKeys: Map<string, Map<Declaration, string>>
	indices: Map<string, ProgramIndex>
	// An aliased entry's site to the site it stands for. The two rename apart,
	// so only this map follows one to the other.
	aliases: Map<string, string>
	// The same, by the group each alias stands in. See `groupAliases`.
	aliasOfGroup: Map<string, string>
	places: Places
}

function joinComponent(
	component: Array<string>,
	files: ComponentFiles,
): JoinedWorkspace {
	let join: SymbolJoin = {
		sites: new Map(),
		parents: new Map(),
		declarationKeys: new Map(),
		indices: new Map(),
		aliases: new Map(),
		aliasOfGroup: new Map(),
		places: new Map(),
	}

	// Every Declaration first, so each entry finds both of its ends.
	for (let filePath of component) {
		let index = files.indexOf(filePath)

		if (index !== null) {
			joinDeclarations(filePath, index, join)
		}
	}

	// A Record member joins the members of related shapes in every Module,
	// as it does within one.
	for (let [first, ...others] of relatedMemberKeys(component, join)) {
		for (let key of others) {
			union(first, key, join)
		}
	}

	for (let filePath of component) {
		let program = files.programOf(filePath)
		let index = join.indices.get(filePath)

		if (program === null || index === undefined) {
			continue
		}

		let dependencies = files.dependenciesOf(filePath)

		joinImports(filePath, program, index, dependencies, join)
		joinExports(filePath, program, index, dependencies, join)
	}

	groupAliases(join)

	// Last, since an imported member is found through its joined entry.
	for (let filePath of component) {
		let index = join.indices.get(filePath)

		if (index !== undefined) {
			joinExternalMembers(filePath, index, join)
			joinConformances(filePath, index, join)
		}
	}

	linkDispatchedCalls(component, join)

	return {
		symbolFor(filePath, declaration) {
			let key = join.declarationKeys.get(filePath)?.get(declaration)

			return key === undefined ? null : symbolOf(key, join)
		},

		definitionsAtPosition(filePath, position) {
			return keysAtPlace(join.places, filePath, position).flatMap(
				(key) => {
					let site = join.sites.get(key)!

					return isDeclaration(site)
						? [
								{
									filePath: site.filePath!,
									position: site.definition!,
								},
							]
						: []
				},
			)
		},

		declarationsBehind(filePath, position) {
			let found = new Map<string, WorkspaceDefinition>()

			for (let key of keysAtPlace(join.places, filePath, position)) {
				let own = join.sites.get(key)!
				let site = isDeclaration(own)
					? own
					: declaringSite(followAliases(key, join), join)

				if (site !== null && isDeclaration(site)) {
					found.set(
						`${site.filePath}:${positionKey(site.definition!)}`,
						{
							filePath: site.filePath!,
							position: site.definition!,
						},
					)
				}
			}

			return [...found.values()]
		},

		// Hit-tested as `occurrenceAt` does.
		symbolAtPosition(filePath, cursor) {
			for (let [key, site] of join.sites) {
				for (let occurrence of site.occurrences) {
					if (
						occurrence.filePath === filePath &&
						occurrence.position.start.line === cursor.line &&
						occurrence.position.start.column <= cursor.column &&
						cursor.column <= occurrence.position.end.column
					) {
						return symbolOf(key, join)
					}
				}
			}

			return null
		},
	}
}

// The root of a site's group, shortening the path on the way.
function rootOf(key: string, join: SymbolJoin): string {
	let parent = join.parents.get(key)

	if (parent === undefined || parent === key) {
		return key
	}

	let root = rootOf(parent, join)

	join.parents.set(key, root)

	return root
}

function union(left: string, right: string, join: SymbolJoin): void {
	let leftRoot = rootOf(left, join)
	let rightRoot = rootOf(right, join)

	if (leftRoot === rightRoot) {
		return
	}

	join.parents.set(rightRoot, leftRoot)
}

// The site under a key, made from `data` the first time it is asked for.
function siteOf(key: string, data: () => SiteData, join: SymbolJoin): SiteData {
	let site = join.sites.get(key)

	if (site === undefined) {
		site = data()
		join.sites.set(key, site)
		join.parents.set(key, key)
	}

	return site
}

// The site of a name a Module publishes, before anything names its declaration.
function exportSiteOf(
	filePath: string,
	name: string,
	join: SymbolJoin,
): string {
	let key = `export:${filePath}:${name}`

	siteOf(
		key,
		() => ({
			name,
			kind: null,
			filePath: null,
			definition: null,
			occurrences: [],
		}),
		join,
	)

	return key
}

function addOccurrence(
	key: string,
	occurrence: WorkspaceOccurrence,
	join: SymbolJoin,
): void {
	let site = join.sites.get(key)

	if (site !== undefined) {
		site.occurrences.push(occurrence)
		notePlace(join.places, key, occurrence)
	}
}

// A file's Declarations become sites, each holding its occurrences.
function joinDeclarations(
	filePath: string,
	index: ProgramIndex,
	join: SymbolJoin,
): void {
	join.indices.set(filePath, index)

	let keys = new Map<Declaration, string>()

	join.declarationKeys.set(filePath, keys)

	for (let occurrence of index.index) {
		let { declaration } = occurrence
		let key = keys.get(declaration)

		if (key === undefined) {
			key =
				declaration.definition === null
					? `local:${filePath}:${keys.size}`
					: `decl:${filePath}:${positionKey(declaration.definition)}`
			keys.set(declaration, key)

			siteOf(
				key,
				() => ({
					name: occurrence.name,
					kind: declaration.kind,
					labelled: declaration.labelled,
					filePath,
					definition: declaration.definition,
					inNamedType: declaration.inNamedType,
					occurrences: [],
				}),
				join,
			)
		}

		addOccurrence(
			key,
			{
				filePath,
				position: occurrence.position,
				edits: occurrence.edits,
				access: occurrence.access,
			},
			join,
		)
	}
}

// Each import entry ties its local binding to the dependency's export site.
function joinImports(
	filePath: string,
	program: parser.Program,
	index: ProgramIndex,
	dependencies: Map<string, string>,
	join: SymbolJoin,
): void {
	let keys = join.declarationKeys.get(filePath)!

	for (let entry of program.imports?.entries ?? []) {
		let dependencyPath = dependencies.get(entry.source.path)

		if (dependencyPath === undefined) {
			continue
		}

		let remote = exportSiteOf(dependencyPath, entry.name.content, join)
		let local = occurrenceAt(
			index.index,
			cursorOf(entry.alias ?? entry.name),
		)
		let localKey = local === null ? undefined : keys.get(local.declaration)

		if (entry.alias === null) {
			// One Identifier in both roles, merged so a rename writes it once.
			if (localKey !== undefined) {
				union(remote, localKey, join)
			}
		} else {
			addOccurrence(
				remote,
				{ filePath, position: entry.name.position, access: "read" },
				join,
			)

			if (localKey !== undefined) {
				join.aliases.set(localKey, remote)
			}
		}
	}
}

// Each export entry ties its export site to what it names.
function joinExports(
	filePath: string,
	program: parser.Program,
	index: ProgramIndex,
	dependencies: Map<string, string>,
	join: SymbolJoin,
): void {
	for (let entry of program.exports?.entries ?? []) {
		let published = entry.alias ?? entry.name
		let publicKey = exportSiteOf(filePath, published.content, join)
		let target = exportTarget(filePath, entry, index, dependencies, join)

		if (target === undefined) {
			addOccurrence(
				publicKey,
				{ filePath, position: published.position, access: "read" },
				join,
			)

			continue
		}

		if (entry.alias === null) {
			union(target, publicKey, join)
		} else {
			addOccurrence(
				publicKey,
				{ filePath, position: entry.alias.position, access: "read" },
				join,
			)
			join.aliases.set(publicKey, target)
		}
	}
}

// The site an export entry names: this file's Declaration, or the export site
// of the Module it forwards from.
function exportTarget(
	filePath: string,
	entry: parser.ExportNode,
	index: ProgramIndex,
	dependencies: Map<string, string>,
	join: SymbolJoin,
): string | undefined {
	if (entry.source !== null) {
		let dependencyPath = dependencies.get(entry.source.path)

		if (dependencyPath === undefined) {
			return undefined
		}

		let target = exportSiteOf(dependencyPath, entry.name.content, join)

		addOccurrence(
			target,
			{ filePath, position: entry.name.position, access: "read" },
			join,
		)

		return target
	}

	let keys = join.declarationKeys.get(filePath)!
	let target: string | undefined

	// A Type and a Namespace of one name are one exported symbol.
	for (let declaration of exportedDeclarations(index, entry.name)) {
		let key = keys.get(declaration)

		if (key === undefined) {
			continue
		}

		if (target === undefined) {
			target = key
		} else {
			union(target, key, join)
		}
	}

	return target
}

// Each alias by the group it stands in. No later union reaches one of
// these groups, since those merge Method Declarations alone.
function groupAliases(join: SymbolJoin): void {
	for (let [from, to] of join.aliases) {
		let group = rootOf(from, join)

		if (!join.aliasOfGroup.has(group)) {
			join.aliasOfGroup.set(group, to)
		}
	}
}

// Follows every alias, of imports and forwarding exports alike, to the
// Module that declares the symbol.
function followAliases(key: string, join: SymbolJoin): string {
	let current = key
	let seen = new Set<string>()

	while (!seen.has(rootOf(current, join))) {
		seen.add(rootOf(current, join))

		let next = join.aliasOfGroup.get(rootOf(current, join))

		if (next === undefined) {
			break
		}

		current = next
	}

	return current
}

function topLevelBinding(
	filePath: string,
	name: string,
	space: "values" | "types",
	join: SymbolJoin,
): Declaration | undefined {
	return join.indices
		.get(filePath)
		?.scopes.find((entry) => entry.range === null)
		?.scope[space].get(name)
}

// The Declaration a name written in this file resolves to, wherever
// that is declared, and under the name it is declared with there. A Protocol
// is not a value, so its name binds among the Types.
function declaringSiteOf(
	filePath: string,
	name: string,
	space: "values" | "types",
	join: SymbolJoin,
): { filePath: string; name: string } | null {
	let binding = topLevelBinding(filePath, name, space, join)
	let localKey =
		binding === undefined || binding.builtin
			? undefined
			: join.declarationKeys.get(filePath)?.get(binding)

	if (localKey === undefined) {
		return null
	}

	let declaring = declaringSite(followAliases(localKey, join), join)

	return declaring === null || declaring.filePath === null
		? null
		: { filePath: declaring.filePath, name: declaring.name }
}

// A Protocol's member, looked for through the Protocols it extends,
// each resolved from the file whose `is` list names it.
function protocolMemberKey(
	filePath: string,
	protocolName: string,
	memberName: string,
	join: SymbolJoin,
	visited: Set<string> = new Set(),
): string | typeof builtinMember | undefined {
	if (
		topLevelBinding(filePath, protocolName, "types", join)?.builtin === true
	) {
		return isBuiltinProtocolMember(protocolName, memberName)
			? builtinMember
			: undefined
	}

	// A Protocol the file declares in a body is keyed by its
	// Position as well as its name, and no top level name binds it.
	let declaring =
		declaringSiteOf(filePath, protocolName, "types", join) ??
		(join.indices.get(filePath)?.protocolMembers.has(protocolName) === true
			? { filePath, name: protocolName }
			: null)

	if (declaring === null) {
		return undefined
	}

	let seen = `${declaring.filePath}:${declaring.name}`

	if (visited.has(seen)) {
		return undefined
	}

	visited.add(seen)

	let declaringIndex = join.indices.get(declaring.filePath)
	let member = declaringIndex?.protocolMembers
		.get(declaring.name)
		?.get(memberName)

	if (member !== undefined) {
		return join.declarationKeys.get(declaring.filePath)?.get(member)
	}

	for (let extended of declaringIndex?.protocolExtensions.get(
		declaring.name,
	) ?? []) {
		let key = protocolMemberKey(
			declaring.filePath,
			extended,
			memberName,
			join,
			visited,
		)

		if (key !== undefined) {
			return key
		}
	}

	return undefined
}

// The same for a Protocol the typed tree names by identity, which
// names the Module that declares it. A bare identity is a standard library
// Protocol's, and no rename reaches its members.
function identityMemberKey(
	identity: string,
	memberName: string,
	join: SymbolJoin,
): string | typeof builtinMember | undefined {
	let separator = identity.lastIndexOf("#")

	if (separator === -1) {
		return undefined
	}

	let modulePath = identity.slice(0, separator)
	let name = protocolIdentityKey(identity)
	let declaringIndex = join.indices.get(modulePath)
	let member = declaringIndex?.protocolMembers.get(name)?.get(memberName)

	if (member !== undefined) {
		return join.declarationKeys.get(modulePath)?.get(member)
	}

	for (let extended of declaringIndex?.protocolExtensions.get(name) ?? []) {
		let key = protocolMemberKey(modulePath, extended, memberName, join)

		if (key !== undefined) {
			return key
		}
	}

	return undefined
}

// The members a file reaches through another Module's Namespace or Protocol,
// which its own index could not bind.
function joinExternalMembers(
	filePath: string,
	index: ProgramIndex,
	join: SymbolJoin,
): void {
	for (let reference of index.externalMembers) {
		let memberKey: string | undefined

		if (reference.protocol === true) {
			let key = identityMemberKey(
				reference.namespaceName,
				reference.memberName,
				join,
			)

			memberKey = key === builtinMember ? undefined : key
		} else {
			let declaring = declaringSiteOf(
				filePath,
				reference.namespaceName,
				"values",
				join,
			)
			let member =
				declaring === null
					? undefined
					: join.indices
							.get(declaring.filePath)
							?.namespaceMembers.get(declaring.name)
							?.get(reference.memberName)

			memberKey =
				declaring === null || member === undefined
					? undefined
					: join.declarationKeys.get(declaring.filePath)?.get(member)
		}

		if (memberKey === undefined) {
			continue
		}

		addOccurrence(
			memberKey,
			{ filePath, position: reference.position, access: "read" },
			join,
		)
	}
}

// A conformer's Method and the member it answers are one rename,
// whichever Modules the Namespace, the Protocol and its extensions are
// written in.
function joinConformances(
	filePath: string,
	index: ProgramIndex,
	join: SymbolJoin,
): void {
	for (let link of index.conformances) {
		let ownKey = join.declarationKeys.get(filePath)?.get(link.declaration)
		let memberKey = protocolMemberKey(
			filePath,
			link.protocolName,
			link.memberName,
			join,
		)

		if (ownKey === undefined || memberKey === undefined) {
			continue
		}

		if (memberKey === builtinMember) {
			join.sites.get(ownKey)!.answersBuiltin = true
		} else {
			union(memberKey, ownKey, join)
		}
	}
}

function symbolOf(key: string, join: SymbolJoin): WorkspaceSymbol | null {
	let root = rootOf(key, join)
	let members = [...join.sites].filter(
		([siteKey]) => rootOf(siteKey, join) === root,
	)
	let own = join.sites.get(key)
	// A declaration answers for itself even where it renames with
	// others: a conformer's Method is still where a call bound to it leads.
	// A Record member leads to a named Type declaring it, from any file.
	let anchor =
		(own?.inNamedType === true ? own : null) ??
		members.find(([, site]) => site.inNamedType === true)?.[1] ??
		(own !== undefined && isDeclaration(own) ? own : null) ??
		declaringSite(key, join) ??
		own ??
		null

	if (anchor === null) {
		return null
	}

	return {
		name: anchor.name,
		kind: anchor.kind ?? "constant",
		labelled: anchor.labelled,
		filePath: anchor.filePath,
		definition: anchor.definition,
		declaredIn: [
			...new Set(
				members.flatMap(([, site]) =>
					site.filePath !== null && isDeclaration(site)
						? [site.filePath]
						: [],
				),
			),
		],
		answersBuiltin: members.some(
			([, site]) => site.answersBuiltin === true,
		),
		// A dispatched call is an occurrence of each Method it reaches,
		// and is written once.
		occurrences: uniqueOccurrences(
			members.flatMap(([, site]) => site.occurrences),
		),
	}
}

// The sites with an occurrence at each Position of each file, by a key of the
// file and the Position.
type Places = Map<string, Set<string>>

function notePlace(
	places: Places,
	key: string,
	occurrence: WorkspaceOccurrence,
): void {
	let place = `${occurrence.filePath}:${positionKey(occurrence.position)}`
	let keys = places.get(place) ?? new Set()

	keys.add(key)
	places.set(place, keys)
}

function keysAtPlace(
	places: Places,
	filePath: string,
	position: common.Position,
): Array<string> {
	return [...(places.get(`${filePath}:${positionKey(position)}`) ?? [])]
}

// A dispatched call names each branch's Method by one name, wherever each is
// declared, so they rename together. One beside a Method no index binds, a
// standard library one, can not be renamed without breaking the call.
function linkDispatchedCalls(component: Array<string>, join: SymbolJoin): void {
	for (let filePath of component) {
		for (let call of join.indices.get(filePath)?.dispatchedCalls ?? []) {
			let [first, ...others] = keysAtPlace(
				join.places,
				filePath,
				call.position,
			)

			if (first === undefined) {
				continue
			}

			for (let other of others) {
				union(first, other, join)
			}

			if (others.length + 1 < call.targets) {
				join.sites.get(first)!.answersBuiltin = true
			}
		}
	}
}

// The join keys of the Record member Declarations one rename reaches across
// the component's files.
function relatedMemberKeys(
	component: Array<string>,
	join: SymbolJoin,
): Array<Array<string>> {
	let groups: Array<ShapeGroup<string>> = []

	for (let filePath of component) {
		let keys = join.declarationKeys.get(filePath)

		for (let group of join.indices.get(filePath)?.recordMembers ?? []) {
			let members = new Map<string, string>()

			for (let [name, declaration] of group.members) {
				let key = keys?.get(declaration)

				if (key !== undefined) {
					members.set(name, key)
				}
			}

			groups.push({ shapes: group.shapes, members })
		}
	}

	return relatedMembers(groups)
}

// Every Declaration an export entry without `from` names, in both symbol
// spaces of the top level Scope.
function exportedDeclarations(
	index: ProgramIndex,
	name: parser.IdentifierNode,
): Array<Declaration> {
	let found: Array<Declaration> = []
	let remember = (declaration: Declaration | undefined): void => {
		if (declaration !== undefined && !found.includes(declaration)) {
			found.push(declaration)
		}
	}

	let topLevel = index.scopes.find((entry) => entry.range === null)?.scope

	remember(occurrenceAt(index.index, cursorOf(name))?.declaration)
	remember(topLevel?.values.get(name.content))
	remember(topLevel?.types.get(name.content))

	return found
}

// Written in a file, as opposed to a name an entry carries or publishes.
function isDeclaration(site: SiteData): boolean {
	return (
		site.definition !== null &&
		site.filePath !== null &&
		site.kind !== null &&
		site.kind !== "import"
	)
}

// The site of a joined symbol where it is written, preferred over an import
// binding.
function declaringSite(key: string, join: SymbolJoin): SiteData | null {
	let root = rootOf(key, join)
	let fallback: SiteData | null = null

	for (let [siteKey, site] of join.sites) {
		if (rootOf(siteKey, join) !== root || site.definition === null) {
			continue
		}

		if (site.kind !== "import") {
			return site
		}

		fallback ??= site
	}

	return fallback
}

/*************/
/* Utilities */
/*************/

// An empty Program for a file the Parser threw on, with neither Module
// section.
function unreadableProgram(sourceText: string): parser.Program {
	let lines = sourceText.split("\n")
	let position: common.Position = {
		start: { line: 1, column: 1 },
		end: { line: lines.length, column: lines.at(-1)!.length + 1 },
	}

	return {
		nodeType: "Program",
		kind: "implementation",
		imports: null,
		implementation: {
			nodeType: "ImplementationSection",
			nodes: [],
			position,
		},
		tests: null,
		exports: null,
		position,
	}
}

function positionKey(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

// The first occurrence at each Position of each file.
function uniqueOccurrences(
	occurrences: Array<WorkspaceOccurrence>,
): Array<WorkspaceOccurrence> {
	let seen = new Set<string>()

	return occurrences.filter((occurrence) => {
		let key = `${occurrence.filePath}:${positionKey(occurrence.position)}`

		if (seen.has(key)) {
			return false
		}

		seen.add(key)

		return true
	})
}

function cursorOf(identifier: parser.IdentifierNode): common.Cursor {
	return {
		line: identifier.position.start.line,
		column: identifier.position.start.column,
	}
}

// A subsequence match, case-insensitive. The client filters and ranks the
// list itself.
function matchesQuery(name: string, query: string): boolean {
	if (query.length === 0) {
		return true
	}

	let lowercased = name.toLowerCase()
	let index = 0

	for (let character of query) {
		index = lowercased.indexOf(character, index)

		if (index === -1) {
			return false
		}

		index += 1
	}

	return true
}

// The kind of each top level declaration, off the Parser AST, for the export
// surface. The tests section is private to its block, so it is left out.
function topLevelDeclarations(
	program: parser.Program,
): Map<string, { kind: DeclarationKind; position: common.Position }> {
	let declarations = new Map<
		string,
		{ kind: DeclarationKind; position: common.Position }
	>()
	// The first declaration of a name wins; the Enricher rejects a second.
	let remember = (
		name: parser.IdentifierNode,
		kind: DeclarationKind,
	): void => {
		if (!declarations.has(name.content)) {
			declarations.set(name.content, { kind, position: name.position })
		}
	}

	for (let node of program.implementation.nodes) {
		switch (node.nodeType) {
			case "ConstantDeclarationStatement":
			case "VariableDeclarationStatement": {
				let kind =
					node.nodeType === "ConstantDeclarationStatement"
						? ("constant" as const)
						: ("variable" as const)

				if (node.name.nodeType !== "Identifier") {
					for (let binding of destructuringBindings(node.name)) {
						remember(binding.name, kind)
					}
				} else {
					remember(node.name, kind)
				}

				break
			}
			case "FunctionStatement":
			case "OverloadedFunctionStatement":
				remember(node.name, "function")
				break
			case "NamespaceDefinitionStatement":
				remember(node.name, "namespace")
				break
			case "TypeAliasStatement":
			case "ChoiceDeclarationStatement":
				remember(node.name, "type")
				break
			case "ProtocolDeclarationStatement":
				remember(node.name, "protocol")
				break
		}
	}

	return declarations
}

// The names a file's top level binds by declaration or import. The Compiler
// refuses an import entry of one of them.
export function namesBoundBy(program: parser.Program): Set<string> {
	return new Set<string>([
		...topLevelDeclarations(program).keys(),
		...(program.imports?.entries ?? []).map(
			(entry) => (entry.alias ?? entry.name).content,
		),
	])
}

// The discovery walk. A symlinked directory is not descended into, so a link
// up the tree cannot loop. The exclusions are read per directory, so a nested
// `essence.json` governs its own subtree.
function collectEssenceFiles(
	directory: string,
	found: Set<string>,
	configurations: ConfigurationCache,
): void {
	let exclude = configurations.forDirectory(directory).exclude
	let entries: Array<{ name: string; isDirectory: boolean }> = []

	try {
		entries = readdirSync(directory, { withFileTypes: true }).map(
			(entry) => ({
				name: entry.name,
				isDirectory: entry.isDirectory(),
			}),
		)
	} catch {
		return
	}

	for (let entry of entries) {
		let entryPath = path.join(directory, entry.name)

		if (entry.isDirectory) {
			if (
				!skippedDirectories.has(entry.name) &&
				!isExcludedPath(entryPath, exclude)
			) {
				collectEssenceFiles(entryPath, found, configurations)
			}

			continue
		}

		if (!entry.name.endsWith(".es") || isExcludedPath(entryPath, exclude)) {
			continue
		}

		let filePath = canonicalPath(entryPath)

		// A standard library source declares the builtins and is no Module, so
		// it belongs to no workspace.
		if (!isStdlibDocument(filePath)) {
			found.add(filePath)
		}
	}
}
