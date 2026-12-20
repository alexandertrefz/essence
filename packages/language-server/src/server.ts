import * as path from "node:path"
import { pathToFileURL } from "node:url"

import {
	PROJECT_FILE_NAME,
	skippedDirectories,
} from "@essence-lang/compiler/configuration"
import { isStdlibDocument } from "@essence-lang/compiler/documents"
import type { common, parser } from "@essence-lang/interfaces"
import { stackOf } from "@essence-lang/runtime/errorText"
import { TextDocument } from "vscode-languageserver-textdocument"
import {
	CodeLensRefreshRequest,
	type CancellationToken,
	type CodeAction,
	CodeActionKind,
	type CodeActionParams,
	type CompletionItem,
	CompletionItemKind,
	type Connection,
	type InlayHint,
	InlayHintKind,
	InsertTextFormat,
	LSPErrorCodes,
	type MarkupContent,
	type Position,
	ProposedFeatures,
	type Range,
	ResponseError,
	type ServerCapabilities,
	TextDocumentSyncKind,
	TextDocuments,
	type TextEdit,
	type WorkspaceEdit,
	createConnection,
} from "vscode-languageserver/node"

import { type Cancellation, filePathOfUri, isCancelled, uriOf } from "./analyse"
import { AnalysisLoop } from "./analysisLoop"
import { escapeSnippet } from "./callSnippets"
import { type CodeActionEntry, isRequestedKind } from "./codeActions"
import { enrichDocument, parseDocument } from "./compilation"
import { type CompletionEntry, type CompletionKind } from "./completion"
import { toCursor, toLspRange } from "./conversion"
import {
	serveCompiledStages,
	serveCodeActions,
	serveCompletion,
	serveFoldingRanges,
	serveFormatting,
	serveImportTransfers,
	serveInlayHints,
	serveInlineValues,
	serveLinkedEditingRanges,
	serveSelectionRanges,
	serveSemanticTokens,
	serveSignatureHelp,
} from "./handlers/editing"
import {
	serveDocumentChanges,
	serveDocumentCloses,
	serveFileRenames,
	serveIdleRequests,
	serveInitialize,
	serveInitialized,
	serveShutdown,
	serveWatchedFileChanges,
} from "./handlers/lifecycle"
import {
	serveCallHierarchy,
	serveDefinition,
	serveDocumentHighlights,
	serveDocumentLinks,
	serveDocumentSymbols,
	serveHover,
	serveImplementation,
	servePrepareRename,
	serveReferences,
	serveRename,
	serveTypeDefinition,
	serveTypeHierarchy,
	serveWorkspaceSymbols,
} from "./handlers/navigation"
import {
	serveCodeLenses,
	serveLiveTests,
	serveTestCoverage,
	serveTestRuns,
} from "./handlers/tests"
import {
	type InlayHintEdit,
	type InlayHint as InlayHintEntry,
	findInlayHints,
} from "./inlayHints"
import { LoadingProgress } from "./loadingProgress"
import { type InlayHintSettings, inlayHintSettingsOf } from "./meaningHints"
import { Publisher } from "./publisher"
import {
	findOccurrence,
	findOccurrences,
	findRenameableOccurrence,
} from "./rename"
import { semanticTokenModifiers, semanticTokenTypes } from "./semanticTokens"
import { focusDiagnostics } from "./testFocus"
import { TEST_RUN_NOTIFICATION } from "./testProtocol"
import { createTestSession } from "./testSession"
import { tagDiagnostics } from "./testTags"
import { createWorkspace } from "./workspace"

// Answered once no analysis window or sweep is pending, after every publish on
// the way there. See "Waiting for idle" in DEVELOPMENT.md.
export const IDLE_REQUEST = "essence/idle"

// One macrotask, so a `$/cancelRequest` sent behind the request is read
// first. See "Where the Server suspends" in DEVELOPMENT.md.
export function yieldToConnection(): Promise<void> {
	return new Promise((resolve) => {
		setImmediate(resolve)
	})
}

// Module level so a spec can read what the Server advertises. A capability
// that stops being announced disables its feature while its handler still works.
export const serverCapabilities: ServerCapabilities = {
	textDocumentSync: TextDocumentSyncKind.Incremental,
	renameProvider: {
		prepareProvider: true,
	},
	definitionProvider: true,
	typeDefinitionProvider: true,
	implementationProvider: true,
	hoverProvider: true,
	referencesProvider: true,
	documentHighlightProvider: true,
	documentSymbolProvider: true,
	// No `resolveProvider`: every link carries its target already.
	documentLinkProvider: { resolveProvider: false },
	documentFormattingProvider: true,
	documentRangeFormattingProvider: true,
	// No `resolveProvider`: every action carries its edits already. No
	// `source.fixAll`: removing unused imports is the one fix safe in bulk, and
	// `source.organizeImports` is that fix.
	codeActionProvider: {
		codeActionKinds: [
			CodeActionKind.QuickFix,
			CodeActionKind.RefactorRewrite,
			CodeActionKind.RefactorExtract,
			CodeActionKind.RefactorInline,
			CodeActionKind.RefactorMove,
			CodeActionKind.SourceOrganizeImports,
		],
	},
	completionProvider: {
		triggerCharacters: [".", ":", "<", "#"],
		// Announced although every entry is complete: a client may send back an
		// item it trimmed for the wire, and resolving returns it intact.
		resolveProvider: true,
	},
	workspaceSymbolProvider: true,
	workspace: {
		workspaceFolders: {
			supported: true,
			changeNotifications: true,
		},
		// Asked before a file moves, so the imports naming it change in the
		// same edit. Renaming a folder is one request, hence the folder globs.
		// The client's minimatch `*` and `**` skip dot segments, and
		// `FileOperationPatternOptions` carries only `ignoreCase`. So each glob
		// has a twin for a path with a dot segment.
		fileOperations: {
			willRename: {
				filters: [
					{
						scheme: "file",
						pattern: { glob: "**/*.es", matches: "file" },
					},
					{
						scheme: "file",
						pattern: { glob: "**/.*/**/*.es", matches: "file" },
					},
					{
						scheme: "file",
						pattern: { glob: "**", matches: "folder" },
					},
					{
						scheme: "file",
						pattern: { glob: "**/.*/**", matches: "folder" },
					},
				],
			},
		},
	},
	signatureHelpProvider: {
		triggerCharacters: ["(", ","],
		// Closing a nested call puts the cursor back inside the outer one.
		retriggerCharacters: [")"],
	},
	semanticTokensProvider: {
		legend: {
			tokenTypes: semanticTokenTypes,
			tokenModifiers: semanticTokenModifiers,
		},
		full: true,
	},
	foldingRangeProvider: true,
	selectionRangeProvider: true,
	// Run and Debug above every `test` and `suite`. No resolve: a lens carries
	// its command and the ids of the tests under it.
	codeLensProvider: { resolveProvider: false },
	// A Type Hint's edit is spelled on resolve, for a client that can take it
	// then. See "Inlay Hints" in DEVELOPMENT.md.
	inlayHintProvider: { resolveProvider: true },
	inlineValueProvider: true,
	linkedEditingRangeProvider: true,
	callHierarchyProvider: true,
	typeHierarchyProvider: true,
}

// vscode-languageserver throws when process.argv names no transport, and
// `essence lsp` passes none. `--stdio` is appended only when no transport is
// named.
const transportArguments = ["--node-ipc", "--stdio", "--socket", "--pipe"]

export function ensureTransportArgument() {
	let isTransport = (argument: string) =>
		transportArguments.includes(argument.split("=")[0]!)

	if (!process.argv.slice(2).some(isTransport)) {
		process.argv.push("--stdio")
	}
}

function defaultConnection(): Connection {
	ensureTransportArgument()

	return createConnection(ProposedFeatures.all)
}

// The connection is injectable so a spec can drive the real request loop over
// in-memory pipes. Every other caller gets stdio.
// What the client said it supports. Every client takes `changes`; only one
// that said so takes `documentChanges` and resource operations. A client sent
// a shape it never advertised applies nothing.
export type ClientSupport = {
	// Whether it answers `workspace/configuration`.
	configuration: boolean
	documentChanges: boolean
	createsFiles: boolean
	// Whether it shows progress the Server starts.
	workDoneProgress: boolean
	// Whether it resolves an Inlay Hint's `textEdits` lazily.
	resolvesHintEdits: boolean
	// Whether the client asks for its lenses again when told to.
	refreshesLenses: boolean
}

// What changes while the Server runs. `inlayHints` is the client's
// `essence.inlayHints` section, and `client` is what `onInitialize` learns the
// client supports. `tags` is what the tags of the whole workspace say about
// each other, which no single compile sees, cached until a file changes.
type ServerState = {
	inlayHints: InlayHintSettings
	client: ClientSupport
	tags: Map<string, Array<common.Diagnostic>> | null
	// `essence.tests.enabled`, and the Editor's switch over it, null while the
	// setting decides.
	testsEnabled: boolean
	liveTests: boolean | null
}

// Every handler in the order it is registered.
const handlers: Array<(server: Server) => void> = [
	serveInitialize,
	serveInitialized,
	serveCodeLenses,
	serveTestRuns,
	serveLiveTests,
	serveTestCoverage,
	serveIdleRequests,
	serveShutdown,
	serveWatchedFileChanges,
	serveFileRenames,
	servePrepareRename,
	serveRename,
	serveWorkspaceSymbols,
	serveDefinition,
	serveTypeDefinition,
	serveImplementation,
	serveHover,
	serveReferences,
	serveDocumentHighlights,
	serveSemanticTokens,
	serveLinkedEditingRanges,
	serveCallHierarchy,
	serveTypeHierarchy,
	serveDocumentSymbols,
	serveDocumentLinks,
	serveFormatting,
	serveCodeActions,
	serveFoldingRanges,
	serveSelectionRanges,
	serveInlayHints,
	serveInlineValues,
	serveCompletion,
	serveSignatureHelp,
	serveCompiledStages,
	serveImportTransfers,
	serveDocumentChanges,
	serveDocumentCloses,
]

export function startServer(options: { connection?: Connection } = {}) {
	let server = createServer(options)

	for (let serve of handlers) {
		serve(server)
	}

	server.documents.listen(server.connection)
	server.connection.listen()
}

// The state and the helpers every handler shares, built once per connection.
export type Server = ReturnType<typeof createServer>

function createServer(options: { connection?: Connection }) {
	let core = serverCore(options)

	return { ...core, ...requestHelpers(core) }
}

// The connection, the workspace and its analysis, what changes while the
// Server runs, and the live test session.
function serverCore(options: { connection?: Connection }) {
	let connection = options.connection ?? defaultConnection()

	let documents = new TextDocuments(TextDocument)

	// Open documents by canonical path, the key of the Workspace and the Module
	// graph. An unsaved buffer wins over the file on disk.
	let openPaths = new Map<string, string>()

	// Open `essence.json` buffers, kept apart from `openPaths`, whose every
	// entry is treated as Essence source. See "Project files" in DEVELOPMENT.md.
	let openProjectFiles = new Map<string, string>()

	let workspace = createWorkspace({
		openDocument: (filePath) => {
			let uri = openPaths.get(filePath)
			let document = uri === undefined ? undefined : documents.get(uri)

			return document === undefined
				? undefined
				: { text: document.getText(), version: document.version }
		},
		// A build drops the `tests` section, so only the editor reports its type
		// errors. The test session runs the tests in its Worker.
		tests: true,
	})

	let publisher = new Publisher(
		connection,
		documents,
		workspace,
		openPaths,
		openProjectFiles,
	)

	let progress = new LoadingProgress(
		connection,
		() => state.client.workDoneProgress,
	)

	let loop = new AnalysisLoop(
		publisher,
		documents,
		workspace,
		openPaths,
		testDiagnosticsFor,
		progress,
	)

	// What changes while the Server runs. See `ServerState`.
	let state: ServerState = {
		inlayHints: inlayHintSettingsOf(null),
		client: {
			configuration: false,
			documentChanges: false,
			createsFiles: false,
			workDoneProgress: false,
			resolvesHintEdits: false,
			refreshesLenses: false,
		},
		tags: null,
		testsEnabled: true,
		liveTests: null,
	}

	// The live test session, which compiles and runs in a Worker of its own.
	let session = createTestSession({
		testFiles,
		dependentsOf: (filePath) => workspace.dependentsOf(filePath),
		// Asked per file, since each `essence.json` of the workspace governs its
		// own files' skipped tags and contract tests.
		settingsFor: (filePath) => {
			let { skipTags, contracts } =
				workspace.configurationFor(filePath).test

			return { skipTags, contracts }
		},
		overlays: () => {
			let overlays: Record<string, string> = {}

			for (let [filePath, uri] of openPaths) {
				let document = documents.get(uri)

				if (document !== undefined) {
					overlays[filePath] = document.getText()
				}
			}

			return overlays
		},
		notify: (notification) => {
			// A connection that has gone away throws, and a run may finish
			// after the Editor closed. Swallowing it keeps the shutdown going.
			try {
				void connection
					.sendNotification(TEST_RUN_NOTIFICATION, notification)
					.catch(() => {})
			} catch {}
		},
		// New `test-failed` Diagnostics join the analysis's own list, so the
		// entries owning those files publish again, with the held focus. See
		// "The analysis loop" in DEVELOPMENT.md.
		onResults: (filePaths) => {
			loop.reanalyse([...filePaths])

			connection.languages.inlayHint.refresh().catch(() => {})

			// A run can leave a snapshot to accept or a measurement to show.
			if (state.client.refreshesLenses) {
				connection
					.sendRequest(CodeLensRefreshRequest.type)
					.catch(() => {})
			}
		},
		onProblem: (filePath, problem) => {
			connection.console.log(
				`essence: the test session could not run ${filePath}: ${problem}`,
			)
		},
		// An accepted snapshot is applied as an edit, since writing the file
		// would lose unsaved work in its buffer. The Formatter answers with a
		// whole file, so the whole document is replaced.
		onRewrites: (rewrites) => {
			for (let rewrite of rewrites) {
				let uri =
					openPaths.get(rewrite.module) ??
					pathToFileURL(rewrite.module).href

				connection.workspace
					.applyEdit({
						label: "Accept snapshot",
						edit: {
							changes: {
								[uri]: [
									{
										range: wholeDocument(uri),
										newText: rewrite.text,
									},
								],
							},
						},
					})
					.catch(() => {})
			}
		},
	})

	// A range over the whole document. For one nothing has open it ends on a
	// line past any end, which the protocol says a client clamps.
	function wholeDocument(uri: string): {
		start: { line: number; character: number }
		end: { line: number; character: number }
	} {
		let document = documents.get(uri)

		return {
			start: { line: 0, character: 0 },
			end:
				document === undefined
					? { line: Number.MAX_SAFE_INTEGER, character: 0 }
					: document.positionAt(document.getText().length),
		}
	}

	// Every file that writes a `tests` block, whatever its name. Under a
	// project's `test.contracts`, also every file declaring a Namespace, whose
	// goals the compile turns into a suite (`contractSuite`).
	function testFiles(): Array<string> {
		return [...workspace.knownFiles()].filter((filePath) => {
			let program = workspace.programOf(filePath)

			if (program === null) {
				return false
			}

			if (program.tests != null) {
				return true
			}

			return (
				workspace.configurationFor(filePath).test.contracts &&
				program.implementation.nodes.some(
					(node) => node.nodeType === "NamespaceDefinitionStatement",
				)
			)
		})
	}

	function tagDiagnosticsFor(filePath: string): Array<common.Diagnostic> {
		// Gated on the setting because it walks every parse in the workspace,
		// which a reader who declined the live session declined.
		if (!session.isEnabled()) {
			return []
		}

		if (state.tags === null) {
			state.tags = tagDiagnostics(
				testFiles().flatMap((each) => {
					let program = workspace.programOf(each)

					return program === null ? [] : [{ filePath: each, program }]
				}),
			)
		}

		return state.tags.get(filePath) ?? []
	}

	// What the test session says about a file, joined to the analysis's list.
	// The failures stay when the session is off: switching it off empties it,
	// so what is left came from a run somebody asked for.
	function testDiagnosticsFor(filePath: string): Array<common.Diagnostic> {
		let program = workspace.programOf(filePath)

		return [
			...session.diagnosticsFor(filePath),
			// Ungated: a `focused` test makes a plain command-line run refuse,
			// which the reader wants to know with the session off too.
			...(program === null ? [] : focusDiagnostics(program)),
			...tagDiagnosticsFor(filePath),
		]
	}

	// The tests of this file whose last run left a new or differing snapshot
	// to accept. A file nothing has run offers none.
	function pendingSnapshots(filePath: string): ReadonlySet<string> {
		let pending = new Set<string>()

		for (let record of session.recordsFor(filePath)) {
			// `written` counts as pending, unlike on the command line: a session
			// cycle records nothing. Once accepted, the snapshot matches on the
			// next cycle and the lens goes.
			if (
				record.snapshots.some(
					(snapshot) => snapshot.status !== "matched",
				)
			) {
				pending.add(record.id)
			}
		}

		return pending
	}

	// A file named `essence.json`, wherever it sits. The file watcher asks the
	// narrower `isProjectFile`.
	function isProjectDocument(filePath: string): boolean {
		return path.basename(filePath) === PROJECT_FILE_NAME
	}

	// A file of this name outside `skippedDirectories`. An install rewrites
	// many manifests in `node_modules`, and the settings walk never reads there.
	function isConfigured(filePath: string, name: string): boolean {
		if (path.basename(filePath) !== name) {
			return false
		}

		return !path
			.dirname(filePath)
			.split(path.sep)
			.some((segment) => skippedDirectories.has(segment))
	}

	function isProjectFile(filePath: string): boolean {
		return isConfigured(filePath, PROJECT_FILE_NAME)
	}

	// A `package.json`, read only to report an `essence` key in it.
	function isManifest(filePath: string): boolean {
		return isConfigured(filePath, "package.json")
	}

	return {
		connection,
		documents,
		openPaths,
		openProjectFiles,
		workspace,
		publisher,
		progress,
		loop,
		state,
		session,
		wholeDocument,
		testFiles,
		tagDiagnosticsFor,
		testDiagnosticsFor,
		pendingSnapshots,
		isProjectDocument,
		isConfigured,
		isProjectFile,
		isManifest,
	}
}

// What the requests share: the document a request reads, whether it is still
// worth answering, and the occurrence under its cursor.
function requestHelpers(core: ReturnType<typeof serverCore>) {
	let { connection, documents, workspace, state, isProjectDocument } = core

	// The open document behind a request, if it is Essence source. The
	// extension forwards `essence.json` for its Diagnostics, and no request may
	// parse one as Essence.
	function sourceDocument(uri: string): TextDocument | undefined {
		let document = documents.get(uri)

		if (document === undefined || isProjectDocument(filePathOfUri(uri))) {
			return undefined
		}

		return document
	}

	// The Workspace's cache entry for a document at its current version.
	// Whoever asks first, request or analysis, computes it. A standard library
	// source or an unreadable buffer, which the Workspace holds nothing for, is
	// enriched alone.
	function parseAndEnrich(
		uri: string,
		options: { annotations?: boolean; cancellation?: Cancellation } = {},
	) {
		let document = sourceDocument(uri)

		if (document === undefined) {
			return null
		}

		let filePath = filePathOfUri(uri)

		if (workspace.programOf(filePath) !== null) {
			anchorAtRoot(filePath, options.cancellation)

			let cached = workspace.documentOf(filePath, {
				cancellation: options.cancellation,
			})

			// Cancelled. The Workspace holds this file, so no fallback answers.
			if (cached === null) {
				return null
			}

			return {
				program: cached.program,
				enrichedProgram: cached.enrichedProgram,
				index: cached.index,
				module: cached.module,
				// Only Hover asks for these. Collecting them for a Module whose
				// analysis was anchored elsewhere costs one more link.
				annotations:
					options.annotations === true
						? workspace.annotationsOf(filePath, {
								cancellation: options.cancellation,
							})
						: [],
			}
		}

		let { program } = parseDocument(document.getText(), filePath)
		let enrichedProgram: common.typed.Program | null = null
		let annotations: Array<common.TypeAnnotation> = []

		try {
			let enriched = enrichDocument(program, filePath, {
				annotations: options.annotations,
			})

			enrichedProgram = enriched.program
			annotations = enriched.annotations
		} catch (error) {
			logInternalError(filePath, error)
		}

		return {
			program,
			enrichedProgram,
			annotations,
			index: null,
			module: null,
		}
	}

	// Logs a Compiler throw that a request answers around without the typed
	// Program. A stack's first line carries the message.
	function logInternalError(filePath: string, error: unknown): void {
		connection.console.error(
			`essence: the Compiler threw while enriching ${filePath}: ${
				error instanceof Error ? stackOf(error) : String(error)
			}`,
		)
	}

	// A request that must compile links a root above the file, the graph the
	// next window links anyway, so that window is a cache read. `rootsReaching`
	// is sorted, so the root taken does not depend on request order.
	function anchorAtRoot(filePath: string, cancellation?: Cancellation): void {
		if (workspace.isAnalysed(filePath)) {
			return
		}

		let [root] = workspace.rootsReaching([filePath])

		if (root === undefined || root === filePath) {
			return
		}

		workspace.analysisOf(root, {
			annotationsFor: filePath,
			cancellation,
		})
	}

	// Whether a request is still worth answering after its one suspension: not
	// cancelled, and its document still at the version whose Positions it named.
	async function isCurrent(
		uri: string,
		token: CancellationToken,
	): Promise<boolean> {
		let version = documents.get(uri)?.version

		await yieldToConnection()

		return !isCancelled(token) && documents.get(uri)?.version === version
	}

	// Clients treat the two codes differently. vscode-languageclient returns the
	// default for `ContentModified`. It throws for a `RequestCancelled` whose
	// token was never cancelled, which is the moved-version case.
	function abandoned(token: CancellationToken) {
		return isCancelled(token)
			? new ResponseError(
					LSPErrorCodes.RequestCancelled,
					"This request was cancelled.",
				)
			: new ResponseError(
					LSPErrorCodes.ContentModified,
					"The document moved on before this request was answered.",
				)
	}

	// The Parser AST alone, from the same cache the typed requests read.
	function parsedOf(uri: string): parser.Program | null {
		let document = sourceDocument(uri)

		if (document === undefined) {
			return null
		}

		let filePath = filePathOfUri(uri)

		return (
			workspace.programOf(filePath) ??
			parseDocument(document.getText(), filePath).program
		)
	}

	// The path lets `findRenameableOccurrence` refuse inside a standard
	// library source.
	function renameableOccurrenceAt(uri: string, position: Position) {
		let parsed = parseAndEnrich(uri)

		if (parsed === null) {
			return null
		}

		return findRenameableOccurrence(
			parsed.program,
			toCursor(position),
			parsed.enrichedProgram,
			filePathOfUri(uri),
		)
	}

	function occurrenceAt(uri: string, position: Position) {
		let parsed = parseAndEnrich(uri)

		if (parsed === null) {
			return null
		}

		return findOccurrence(
			parsed.program,
			toCursor(position),
			parsed.enrichedProgram,
		)
	}

	function occurrencesAt(uri: string, position: Position) {
		let parsed = parseAndEnrich(uri)

		if (parsed === null) {
			return []
		}

		return findOccurrences(
			parsed.program,
			toCursor(position),
			parsed.enrichedProgram,
		)
	}

	// A standard library source is refused first, as in `rename.ts`: renaming
	// there would silently break the library.
	function workspaceSymbolAt(
		uri: string,
		position: Position,
		options: { localOnly?: boolean } = {},
	) {
		if (isStdlibDocument(filePathOfUri(uri))) {
			return null
		}

		return workspace.symbolAt(
			filePathOfUri(uri),
			toCursor(position),
			options,
		)
	}

	// The workspace occurrence under the cursor. A Method dispatched through an
	// imported Namespace is in no local Scope, and is still what a rename means.
	function renameAnchorAt(uri: string, position: Position) {
		let symbol = workspaceSymbolAt(uri, position)

		if (symbol === null) {
			return null
		}

		let filePath = filePathOfUri(uri)
		let cursor = toCursor(position)
		let here = symbol.occurrences.find(
			(entry) =>
				entry.filePath === filePath &&
				entry.position.start.line === cursor.line &&
				entry.position.start.column <= cursor.column &&
				cursor.column <= entry.position.end.column,
		)

		return here === undefined ? null : { symbol, position: here.position }
	}

	// The entries of the kinds the request asked for, as CodeActions. A
	// project file's lightbulb obeys the same `only` filter as a source's.
	function offered(
		entries: Array<CodeActionEntry>,
		params: CodeActionParams,
	): Array<CodeAction> {
		return entries
			.filter(
				(entry) =>
					isRequestedKind(entry.kind, params.context.only) &&
					// Withheld from a client that cannot create files: a text
					// edit cannot create the file it edits, so it would do nothing.
					(state.client.createsFiles ||
						!entry.edits.some((edit) => edit.createFile === true)),
			)
			.map((entry) =>
				toLspCodeAction(entry, params, state.client.documentChanges),
			)
	}

	return {
		sourceDocument,
		parseAndEnrich,
		logInternalError,
		anchorAtRoot,
		isCurrent,
		abandoned,
		parsedOf,
		renameableOccurrenceAt,
		occurrenceAt,
		occurrencesAt,
		workspaceSymbolAt,
		renameAnchorAt,
		offered,
	}
}

// Where an unspelled Type Hint was made, which its resolve reads back.
export type InlayHintData = { uri: string; version: number }

// Finds the Hint again on its own line, which spells that line only, and
// takes its edit. A Hint the Program no longer makes keeps none.
export function resolveInlayHint(
	hint: InlayHint,
	program: common.typed.Program | null | undefined,
): InlayHint {
	if (program == null) {
		return hint
	}

	let cursor = toCursor(hint.position)
	let spelled = findInlayHints(program, { start: cursor, end: cursor }).find(
		(entry) =>
			entry.position.line === cursor.line &&
			entry.position.column === cursor.column &&
			entry.label === hint.label,
	)
	let textEdits =
		spelled === undefined ? undefined : toLspInlayHint(spelled).textEdits

	return textEdits === undefined ? hint : { ...hint, textEdits }
}

// A Type Hint carries the edit that writes it, an insertion at an empty
// Range, and before it any label a Function literal's Parameter needs. An
// unspelled one carries `data` instead. A value Hint records one run and has
// nothing to accept, so it is a Parameter Hint, which Editors draw quietly.
export function toLspInlayHint(
	hint: InlayHintEntry,
	data: InlayHintData | null = null,
): InlayHint {
	let position = {
		line: hint.position.line - 1,
		character: hint.position.column - 1,
	}

	if (hint.kind === "value") {
		return {
			position,
			label: hint.label,
			kind: InlayHintKind.Parameter,
			paddingLeft: true,
		}
	}

	// What says more than the source, with nothing to accept either.
	if (hint.kind !== "type") {
		let isBefore = hint.kind === "lazyArguments"

		return {
			position,
			label: hint.label,
			kind: isBefore ? InlayHintKind.Parameter : InlayHintKind.Type,
			tooltip: hint.tooltip,
			...(isBefore ? { paddingRight: true } : {}),
			// A narrowed Type reads as an annotation does, right after the name.
			...(isBefore || hint.kind === "narrowedTypes"
				? {}
				: { paddingLeft: true }),
		}
	}

	return {
		position,
		label: hint.label,
		kind: InlayHintKind.Type,
		...(hint.textEdit === null
			? {}
			: { textEdits: inlayHintEditsOf(hint.textEdit) }),
		...(hint.unspelled === true && data !== null ? { data } : {}),
	}
}

function inlayHintEditsOf(edit: InlayHintEdit): Array<TextEdit> {
	let insertion = {
		line: edit.position.line - 1,
		character: edit.position.column - 1,
	}

	return [
		...(edit.labelEdit === undefined
			? []
			: [
					{
						range: toLspRange(edit.labelEdit.range),
						newText: edit.labelEdit.newText,
					},
				]),
		{ range: { start: insertion, end: insertion }, newText: edit.newText },
	]
}

export function toMarkdown(
	documentation: string | null,
): MarkupContent | undefined {
	if (documentation === null) {
		return undefined
	}

	return { kind: "markdown", value: documentation }
}

// An identity, whose Record Type requires a row for every kind. The list in
// `serverCapabilities` must hold the same kinds, or an Editor never asks.
const codeActionKinds: Record<CodeActionEntry["kind"], CodeActionKind> = {
	quickfix: CodeActionKind.QuickFix,
	"refactor.rewrite": CodeActionKind.RefactorRewrite,
	"refactor.extract": CodeActionKind.RefactorExtract,
	"refactor.inline": CodeActionKind.RefactorInline,
	"refactor.move": CodeActionKind.RefactorMove,
	"source.organizeImports": CodeActionKind.SourceOrganizeImports,
}

// The client's Diagnostics serve only attribution, matched by code and
// overlapping range, so the Editor ties the fix to its squiggle.
export function toLspCodeAction(
	entry: CodeActionEntry,
	params: CodeActionParams,
	// False answers with `changes`, which every client takes. True by default
	// for the specs, which assert on the richer shape.
	documentChanges = true,
): CodeAction {
	let position = entry.diagnosticPosition

	return {
		title: entry.title,
		kind: codeActionKinds[entry.kind],
		isPreferred: entry.isPreferred,
		diagnostics:
			position === null
				? undefined
				: params.context.diagnostics.filter(
						(diagnostic) =>
							diagnostic.code === entry.diagnosticCode &&
							rangesOverlap(
								diagnostic.range,
								toLspRange(position),
							),
					),
		edit: workspaceEditOf(entry, params, documentChanges),
		// Runs in the Editor after the edits land, as when an extraction opens
		// rename on the name it invented.
		command: entry.command,
	}
}

// `changes`, unless the action creates a file: only `documentChanges` carries
// a create operation. Then every edit goes that way, creations first, so a
// file exists before its edits apply.
function workspaceEditOf(
	entry: CodeActionEntry,
	params: CodeActionParams,
	documentChanges: boolean,
): WorkspaceEdit {
	let changes = changesOf(entry, params)
	let created = entry.edits.filter((edit) => edit.createFile === true)

	// `offered` already withheld a file-creating action from a client without
	// `documentChanges`.
	if (created.length === 0 || !documentChanges) {
		return { changes }
	}

	return {
		documentChanges: [
			...created.map((edit) => ({
				kind: "create" as const,
				uri: uriOf(edit.filePath as string),
			})),
			...Object.entries(changes).map(([uri, edits]) => ({
				// Null: a created file has no version, and naming one for the
				// others would refuse the whole edit if any changed meanwhile.
				textDocument: { uri, version: null },
				edits,
			})),
		],
	}
}

// One key per file, since a move edits two Modules. The request's own URI
// wins for its document, as in `onRenameRequest`, so edits land on the buffer.
function changesOf(
	entry: CodeActionEntry,
	params: CodeActionParams,
): Record<string, Array<TextEdit>> {
	let changes: Record<string, Array<TextEdit>> = {}

	for (let edit of entry.edits) {
		let uri =
			edit.filePath === undefined ||
			edit.filePath === filePathOfUri(params.textDocument.uri)
				? params.textDocument.uri
				: uriOf(edit.filePath)
		let edits = changes[uri]

		if (edits === undefined) {
			edits = []
			changes[uri] = edits
		}

		edits.push({ range: toLspRange(edit.range), newText: edit.newText })
	}

	return changes
}

function rangesOverlap(a: Range, b: Range): boolean {
	return (
		!isBeforePosition(a.end, b.start) && !isBeforePosition(b.end, a.start)
	)
}

function isBeforePosition(a: Position, b: Position): boolean {
	return a.line < b.line || (a.line === b.line && a.character < b.character)
}

const completionItemKinds: Record<CompletionKind, CompletionItemKind> = {
	constant: CompletionItemKind.Constant,
	variable: CompletionItemKind.Variable,
	function: CompletionItemKind.Function,
	parameter: CompletionItemKind.Variable,
	namespace: CompletionItemKind.Module,
	protocol: CompletionItemKind.Interface,
	type: CompletionItemKind.Interface,
	generic: CompletionItemKind.TypeParameter,
	method: CompletionItemKind.Method,
	staticMethod: CompletionItemKind.Method,
	property: CompletionItemKind.Property,
	member: CompletionItemKind.Field,
	import: CompletionItemKind.Reference,
	label: CompletionItemKind.Text,
	case: CompletionItemKind.EnumMember,
	keyword: CompletionItemKind.Keyword,
	module: CompletionItemKind.File,
	snippet: CompletionItemKind.Snippet,
}

const callableKinds = new Set<CompletionKind>([
	"function",
	"method",
	"staticMethod",
])

export function toLspCompletionItem(entry: CompletionEntry): CompletionItem {
	let callable = entry.snippet != null
	// An entry that names its own insertion is written as it says, such as a
	// Function's name in an import group.
	let fallback =
		!callable &&
		entry.insertText === undefined &&
		callableKinds.has(entry.kind)
	let insertText = callable
		? entry.snippet
		: fallback
			? `${escapeSnippet(entry.label)}($0)`
			: (entry.insertText ?? null)

	return {
		label: entry.label,
		kind: completionItemKinds[entry.kind],
		detail: entry.detail ?? undefined,
		documentation: toMarkdown(entry.documentation ?? null),
		// Overloads share a label to filter on; `labelDetails` tells them apart.
		labelDetails:
			entry.labelDetail == null
				? undefined
				: { detail: ` ${entry.labelDetail}` },
		filterText: entry.label,
		sortText: `${entry.tier}${entry.label}`,
		preselect: entry.preselect === true ? true : undefined,
		// The fallback's label is escaped too: `$` is an Identifier character,
		// and `we$rd` would read as the snippet variable `$rd`. An entry naming
		// what it replaces becomes a text edit, the one form with a range.
		insertText:
			insertText === null || entry.replaces !== undefined
				? undefined
				: insertText,
		textEdit:
			entry.replaces === undefined
				? undefined
				: {
						range: toLspRange(entry.replaces),
						newText: insertText ?? entry.label,
					},
		insertTextFormat:
			insertText === null ? undefined : InsertTextFormat.Snippet,
		// A snippet's parentheses are never typed, so Signature Help is
		// triggered explicitly.
		command:
			callable || fallback
				? {
						title: "Trigger parameter hints",
						command: "editor.action.triggerParameterHints",
					}
				: undefined,
		// The `import { … }` entry that makes the name resolve, applied in
		// the same undo step as the insertion at the cursor.
		additionalTextEdits: entry.additionalEdits?.map((edit) => ({
			range: toLspRange(edit.range),
			newText: edit.newText,
		})),
	}
}
