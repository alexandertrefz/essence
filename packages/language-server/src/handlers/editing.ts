import type { common } from "@essence-lang/interfaces"
import type { TestEvent } from "@essence-lang/runtime/Testing"
import { TextDocument } from "vscode-languageserver-textdocument"
import {
	type CancellationToken,
	type InlayHint,
	type SelectionRange,
	type TextEdit,
} from "vscode-languageserver/node"

import { filePathOfUri, isCancelled } from "../analyse"
import { type ImportEdit } from "../autoImport"
import { findCodeActions } from "../codeActions"
import { projectFileActions } from "../codeActions/projectFile"
import {
	COMPILED_STAGE_REQUEST,
	type CompiledStage,
	type CompiledStageParams,
} from "../compiledStageProtocol"
import { type WorkspaceCompletions, findCompletions } from "../completion"
import { toCursor, toLspRange, toRange } from "../conversion"
import { findFoldingRanges } from "../foldingRanges"
import { findFormattingEdits, findRangeFormattingEdits } from "../formatting"
import {
	copiedImports,
	droppedFileEdits,
	pastedImportEdits,
} from "../importTransfer"
import {
	COPIED_IMPORTS_REQUEST,
	type CopiedImport,
	type CopiedImportsParams,
	DROPPED_FILES_REQUEST,
	type DroppedFilesParams,
	type ImportEdits,
	PASTED_IMPORTS_REQUEST,
	type PastedImportsParams,
} from "../importTransferProtocol"
import { findInlayHints } from "../inlayHints"
import { findInlineValues } from "../inlineValues"
import { javascriptFilesOf } from "../javascriptFiles"
import { findMeaningHints, type MeaningHintKind } from "../meaningHints"
import { identifierPattern, indexProgram } from "../rename"
import { findSelectionRanges } from "../selectionRanges"
import { encodeSemanticTokens, findSemanticTokens } from "../semanticTokens"
import {
	InlayHintData,
	type Server,
	resolveInlayHint,
	toLspCompletionItem,
	toLspInlayHint,
	toMarkdown,
} from "../server"
import { findSignatureHelp } from "../signatureHelp"
import { findValueHints } from "../testHints"
import { type Workspace } from "../workspace"

// Requests that read a document to change or decorate it.

// Not debounced: it reads the analysis cache. An Editor asks on every
// keystroke and cancels what it overtook, which `isCurrent` honours.
export function serveSemanticTokens(server: Server): void {
	let { connection, parseAndEnrich, isCurrent, abandoned } = server

	connection.languages.semanticTokens.on(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let parsed = parseAndEnrich(params.textDocument.uri, {
			cancellation: token,
		})

		if (parsed === null) {
			return { data: [] }
		}

		return {
			data: encodeSemanticTokens(
				findSemanticTokens(
					parsed.program,
					parsed.enrichedProgram,
					parsed.index,
				),
			),
		}
	})
}

export function serveLinkedEditingRanges(server: Server): void {
	let { connection, isCurrent, abandoned, renameableOccurrenceAt } = server

	connection.languages.onLinkedEditingRange(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		// Restricted to what renaming accepts, so typing over `Terminal` does
		// not look like renaming a builtin.
		let occurrence = renameableOccurrenceAt(
			params.textDocument.uri,
			params.position,
		)

		if (occurrence === null) {
			return null
		}

		// Linked editing writes the same text to every range, so a site that
		// needs other text, such as the shorthand `{ width }`, rules it out.
		if (
			occurrence.declaration.occurrences.some(
				(site) => site.edits !== null,
			)
		) {
			return null
		}

		return {
			ranges: occurrence.declaration.occurrences.map((site) =>
				toLspRange(site.position),
			),
			// Typing a character an Identifier cannot contain ends the
			// linked edit instead of propagating something unparseable.
			wordPattern: identifierPattern,
		}
	})
}

export function serveFormatting(server: Server): void {
	let { connection, sourceDocument } = server

	// An `unsafe` refusal is a formatter bug, so the reader is told. The
	// warning names the formatter, not an executable.
	let answer = ({
		edits,
		warning,
	}: ReturnType<typeof findFormattingEdits>) => {
		if (warning !== null) {
			connection.window.showWarningMessage(
				`${warning} The file was left unchanged; this is a bug in the Essence formatter.`,
			)
		}

		return edits
	}

	connection.onDocumentFormatting((params) => {
		let { uri } = params.textDocument
		let document = sourceDocument(uri)

		return document === undefined
			? null
			: answer(
					findFormattingEdits(document.getText(), filePathOfUri(uri)),
				)
	})

	connection.onDocumentRangeFormatting((params) => {
		let { uri } = params.textDocument
		let document = sourceDocument(uri)
		let { start, end } = params.range

		// A selection that ends where a line starts holds nothing of that line.
		let to =
			end.character === 0 && end.line > start.line
				? end.line - 1
				: end.line

		return document === undefined
			? null
			: answer(
					findRangeFormattingEdits(
						document.getText(),
						{ from: start.line, to },
						filePathOfUri(uri),
					),
				)
	})
}

export function serveCodeActions(server: Server): void {
	let {
		connection,
		documents,
		workspace,
		tagDiagnosticsFor,
		isProjectDocument,
		sourceDocument,
		isCurrent,
		abandoned,
		offered,
	} = server

	connection.onCodeAction(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let filePath = filePathOfUri(params.textDocument.uri)

		// The one request a project file answers, ahead of `sourceDocument`,
		// which refuses it.
		if (isProjectDocument(filePath)) {
			let buffer = documents.get(params.textDocument.uri)

			return buffer === undefined
				? null
				: offered(
						projectFileActions(
							buffer.getText(),
							filePath,
							toRange(params.range),
						),
						params,
					)
		}

		let document = sourceDocument(params.textDocument.uri)

		if (document === undefined) {
			return null
		}

		// The analysis the Diagnostics were published from, so the lightbulb
		// agrees with the squiggle it is offered on.
		let analysis = workspace.analysisOf(filePath, { cancellation: token })

		// Checked, not inferred from a null: `findCodeActions` handed nothing
		// runs the pipeline itself, which a cancelled request must not do.
		if (isCancelled(token)) {
			return abandoned(token)
		}

		return offered(
			findCodeActions(document.getText(), toRange(params.range), {
				documentUri: params.textDocument.uri,
				workspace,
				cached: analysis,
				extra: tagDiagnosticsFor(filePath),
				only: params.context.only,
			}),
			params,
		)
	})
}

export function serveFoldingRanges(server: Server): void {
	let { connection, parsedOf } = server

	connection.onFoldingRanges((params) => {
		let program = parsedOf(params.textDocument.uri)

		if (program === null) {
			return null
		}

		return findFoldingRanges(program).map((range) => ({
			startLine: range.startLine - 1,
			endLine: range.endLine - 1,
		}))
	})
}

export function serveSelectionRanges(server: Server): void {
	let { connection, parsedOf } = server

	connection.onSelectionRanges((params) => {
		let program = parsedOf(params.textDocument.uri)

		if (program === null) {
			return null
		}

		return params.positions.map((position) => {
			let chain = findSelectionRanges(program, toCursor(position))

			// The protocol nests the chain outwards through `parent`.
			let range: SelectionRange | undefined

			for (let selection of chain) {
				range = { range: toLspRange(selection), parent: range }
			}

			return range ?? { range: { start: position, end: position } }
		})
	})
}

// Not debounced: it reads the analysis cache.
export function serveInlayHints(server: Server): void {
	let {
		connection,
		state,
		session,
		sourceDocument,
		parseAndEnrich,
		isCurrent,
		abandoned,
	} = server

	connection.languages.inlayHint.on(async (params, token) => {
		let uri = params.textDocument.uri

		if (!state.inlayHints.enabled) {
			return null
		}

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		return inlayHintsOf(toRange(params.range), sourceDocument(uri), {
			events: session.eventsFor(filePathOfUri(uri)),
			parsed: parseAndEnrich(uri, { cancellation: token }),
			spelled: !state.client.resolvesHintEdits,
			meanings: state.inlayHints.meanings,
		})
	})

	// Against the buffer the Hint was made from. A Hint without `data` has
	// nothing to spell, and one whose buffer moved keeps what it was sent.
	connection.languages.inlayHint.resolve(async (hint, token) => {
		let data = inlayHintDataOf(hint)

		if (
			data === null ||
			sourceDocument(data.uri)?.version !== data.version ||
			!(await isCurrent(data.uri, token))
		) {
			return hint
		}

		return resolveInlayHint(
			hint,
			parseAndEnrich(data.uri, { cancellation: token })?.enrichedProgram,
		)
	})
}

// Asked by an Editor while its debugger is paused in the document. It evaluates
// the names itself.
export function serveInlineValues(server: Server): void {
	let { connection, workspace, parsedOf, isCurrent, abandoned } = server

	connection.languages.inlineValue.on(async (params, token) => {
		let { uri } = params.textDocument

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let program = parsedOf(uri)

		if (program === null) {
			return null
		}

		return findInlineValues(
			workspace.indexOf(filePathOfUri(uri)) ?? indexProgram(program),
			toRange(params.range),
			toCursor(params.context.stoppedLocation.start),
		).map(({ position, name }) => ({
			range: toLspRange(position),
			expression: name,
		}))
	})
}

export function serveCompletion(server: Server): void {
	let {
		connection,
		workspace,
		sourceDocument,
		logInternalError,
		isCurrent,
		abandoned,
	} = server

	connection.onCompletion(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let document = sourceDocument(params.textDocument.uri)

		if (document === undefined) {
			return null
		}

		let filePath = filePathOfUri(params.textDocument.uri)

		let entries = findCompletions(
			document.getText(),
			toCursor(params.position),
			{
				filePath,
				workspace: workspaceCompletionsFor(workspace, filePath),
				// `findCompletions` derives an analysis itself only where this is null.
				analysis: workspace.documentOf(filePath),
				onInternalError: (error) => logInternalError(filePath, error),
			},
		)

		return entries.map(toLspCompletionItem)
	})

	// Every entry is complete, computed against the buffer the request saw. A
	// second pass over a buffer that has moved on could only be wrong.
	connection.onCompletionResolve((item) => item)
}

export function serveSignatureHelp(server: Server): void {
	let {
		connection,
		workspace,
		sourceDocument,
		logInternalError,
		isCurrent,
		abandoned,
	} = server

	connection.onSignatureHelp(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let document = sourceDocument(params.textDocument.uri)

		if (document === undefined) {
			return null
		}

		let filePath = filePathOfUri(params.textDocument.uri)
		let help = findSignatureHelp(
			document.getText(),
			toCursor(params.position),
			{
				filePath,
				analysis: workspace.documentOf(filePath),
				onInternalError: (error) => logInternalError(filePath, error),
			},
		)

		if (help === null) {
			return null
		}

		// Parameters are offset ranges into the label. A text label is found by
		// searching, which picks the first of two identically printed Parameters.
		return {
			signatures: help.signatures.map((signature) => ({
				label: signature.label,
				documentation: toMarkdown(signature.documentation),
				parameters: signature.parameters.map((parameter) => ({
					label: parameter.range,
					documentation: toMarkdown(parameter.documentation),
				})),
			})),
			activeSignature: help.activeSignature,
			activeParameter: help.activeParameter,
		}
	})
}

// A client hands `data` back as it pleases, so its shape is checked.
function inlayHintDataOf(hint: InlayHint): InlayHintData | null {
	let data: unknown = hint.data

	if (data == null || typeof data !== "object") {
		return null
	}

	let { uri, version } = data as Partial<InlayHintData>

	return typeof uri === "string" && typeof version === "number"
		? { uri, version }
		: null
}

// The Type Hints of a range and the values the last test run recorded there.
// An unspelled request leaves each Type Hint's edit to `resolveInlayHint`.
function inlayHintsOf(
	range: common.Position,
	document: TextDocument | undefined,
	sources: {
		events: Array<TestEvent>
		parsed: { enrichedProgram: common.typed.Program | null } | null
		spelled: boolean
		meanings: ReadonlySet<MeaningHintKind>
	},
): Array<InlayHint> {
	if (document === undefined) {
		return []
	}

	let data: InlayHintData = { uri: document.uri, version: document.version }
	let program = sources.parsed?.enrichedProgram

	return [
		...(program == null
			? []
			: [
					...findInlayHints(program, range, sources.spelled),
					...findMeaningHints(program, range, sources.meanings),
				]),
		...findValueHints(sources.events, document.getText(), range),
	].map((hint) => toLspInlayHint(hint, data))
}

// The kinds that are invoked. An entry whose signature resolved carries its
// call as a snippet; for one that did not, bare parentheses are inserted.
// Offers from other Modules are read off parses; the Namespace offers enrich
// the Modules that export one. A document outside every folder gets none.
function workspaceCompletionsFor(
	workspace: Workspace,
	filePath: string,
): WorkspaceCompletions {
	if (!workspace.isInWorkspace(filePath)) {
		return { offers: [], namespaces: [] }
	}

	return {
		offers: workspace.offersFor(filePath),
		namespaces: workspace.namespaceOffersFor(filePath),
		specifiers: workspace.specifiersFor(filePath),
		javascript: javascriptFilesOf(workspace, filePath),
	}
}

// What one Compiler stage makes of the buffer, for a document beside it. The
// emitter is loaded at the first request, so no other one waits for it. That
// comes before the check, so nothing suspends between the check and the read.
export function serveCompiledStages(server: Server): void {
	let { connection, workspace, sourceDocument, isCurrent, abandoned } = server

	connection.onRequest<CompiledStage | null, void>(
		COMPILED_STAGE_REQUEST,
		async (
			{ uri, stage }: CompiledStageParams,
			token: CancellationToken,
		) => {
			let { compiledStageOf } = await import("../compiledStage")

			if (!(await isCurrent(uri, token))) {
				return abandoned(token)
			}

			return sourceDocument(uri) === undefined
				? null
				: compiledStageOf(filePathOfUri(uri), stage, workspace.host)
		},
	)
}

// The imports that travel with copied text and dropped files. A copy names
// what its text reads, and a paste hands that back for the file it lands in.
export function serveImportTransfers(server: Server): void {
	let { connection, workspace, isCurrent, abandoned } = server

	connection.onRequest<Array<CopiedImport>, void>(
		COPIED_IMPORTS_REQUEST,
		async (
			{ uri, ranges }: CopiedImportsParams,
			token: CancellationToken,
		) =>
			(await isCurrent(uri, token))
				? copiedImports(
						filePathOfUri(uri),
						ranges.map(toRange),
						workspace,
					)
				: abandoned(token),
	)

	connection.onRequest<ImportEdits, void>(
		PASTED_IMPORTS_REQUEST,
		async (
			{ uri, imports }: PastedImportsParams,
			token: CancellationToken,
		) =>
			(await isCurrent(uri, token))
				? pastedImportEdits(filePathOfUri(uri), imports, workspace).map(
						toLspImportEdit,
					)
				: abandoned(token),
	)

	connection.onRequest<ImportEdits, void>(
		DROPPED_FILES_REQUEST,
		async ({ uri, files }: DroppedFilesParams, token: CancellationToken) =>
			(await isCurrent(uri, token))
				? droppedFileEdits(
						filePathOfUri(uri),
						files.map(filePathOfUri),
						workspace,
					).map(toLspImportEdit)
				: abandoned(token),
	)
}

function toLspImportEdit({ range, newText }: ImportEdit): TextEdit {
	return { range: toLspRange(range), newText }
}
