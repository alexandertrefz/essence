import * as path from "node:path"

import { isStdlibDocument } from "@essence-lang/compiler/documents"
import type { common, parser } from "@essence-lang/interfaces"
import {
	type CancellationToken,
	DocumentHighlightKind,
	type DocumentSymbol,
	ErrorCodes,
	type Location,
	type CallHierarchyItem as LspCallHierarchyItem,
	type WorkspaceSymbol as LspWorkspaceSymbol,
	ResponseError,
	SymbolKind,
	type TextEdit,
	type TypeHierarchyItem,
} from "vscode-languageserver/node"

import { filePathOfUri, uriOf } from "../analyse"
import {
	type CallFiles,
	type CallHierarchyItem,
	type CallHierarchyItemKind,
	findIncomingCalls,
	findOutgoingCalls,
	prepareCallHierarchy,
	singleDocument,
} from "../callHierarchy"
import {
	type Conformances,
	conformancesAround,
	type Conformer,
	conformerAt,
	findHierarchyRoot,
	findImplementations,
	findSubtypes,
	findSupertypes,
} from "../conformances"
import { toCursor, toLspRange } from "../conversion"
import { findDocumentLinks } from "../documentLinks"
import {
	type DocumentSymbolEntry,
	findDocumentSymbols,
} from "../documentSymbols"
import { findHover } from "../hover"
import { samePosition } from "../positions"
import {
	findDefinitions,
	isValidBindingLabelName,
	isValidIdentifierName,
	isValidLabelName,
	renameEdits,
} from "../rename"
import { type Server } from "../server"
import { findTypeDefinitions } from "../typeDefinitions"
import {
	type Workspace,
	type WorkspaceDefinition,
	type WorkspaceOccurrence,
	type WorkspaceSymbolEntry,
	callFilesOf,
	dispatchedDefinitionsAt,
} from "../workspace"

// Requests that find where a name is declared, used or described.

export function servePrepareRename(server: Server): void {
	let {
		connection,
		workspace,
		isCurrent,
		abandoned,
		renameableOccurrenceAt,
		renameAnchorAt,
	} = server

	connection.onPrepareRename(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let anchor = renameAnchorAt(params.textDocument.uri, params.position)
		let occurrence =
			anchor === null
				? renameableOccurrenceAt(
						params.textDocument.uri,
						params.position,
					)
				: null

		if (anchor === null && occurrence === null) {
			return null
		}

		let folders = workspace.folders()

		// Refused rather than half-applied: uses of a declaration outside every
		// folder are not indexed. That covers a conformer's Method whose
		// requirement is declared outside, and the standard library.
		if (
			anchor !== null &&
			(anchor.symbol.answersBuiltin === true ||
				(folders.length > 0 &&
					[anchor.symbol.filePath, ...anchor.symbol.declaredIn].some(
						(filePath) =>
							filePath !== null &&
							!workspace.isInWorkspace(filePath),
					)))
		) {
			return new ResponseError(
				ErrorCodes.InvalidRequest,
				`'${anchor.symbol.name}' is declared outside this workspace, so its other uses can not be found.`,
			)
		}

		return anchor === null
			? {
					range: toLspRange(occurrence!.position),
					placeholder: occurrence!.name,
				}
			: {
					range: toLspRange(anchor.position),
					placeholder: anchor.symbol.name,
				}
	})
}

export function serveRename(server: Server): void {
	let {
		connection,
		isCurrent,
		abandoned,
		renameableOccurrenceAt,
		renameAnchorAt,
	} = server

	connection.onRenameRequest(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let anchor = renameAnchorAt(params.textDocument.uri, params.position)
		let occurrence =
			anchor === null
				? renameableOccurrenceAt(
						params.textDocument.uri,
						params.position,
					)
				: null

		if (anchor === null && occurrence === null) {
			return null
		}

		// A label may be a Keyword such as `with`. A Parameter whose name is its
		// label must be valid as both: `compute(start 1)` parses as a `start` of
		// `1`.
		let symbol = anchor?.symbol ?? occurrence!.declaration
		let kind = symbol.kind
		let isValidNewName =
			kind === "label"
				? isValidLabelName
				: symbol.labelled === true
					? isValidBindingLabelName
					: isValidIdentifierName

		if (!isValidNewName(params.newName)) {
			return new ResponseError(
				ErrorCodes.InvalidParams,
				`'${params.newName}' is not a valid Identifier.`,
			)
		}

		let occurrences: Array<WorkspaceOccurrence> =
			anchor?.symbol.occurrences ??
			occurrence!.declaration.occurrences.map((site) => ({
				filePath: filePathOfUri(params.textDocument.uri),
				position: site.position,
				edits: site.edits,
				access: "read" as const,
			}))
		let changes: Record<string, Array<TextEdit>> = {}

		for (let entry of occurrences) {
			// The request's own URI wins for its document, so the edit lands on
			// the buffer rather than on a second spelling of the path.
			let uri =
				entry.filePath === filePathOfUri(params.textDocument.uri)
					? params.textDocument.uri
					: uriOf(entry.filePath)
			let edits = changes[uri]

			if (edits === undefined) {
				edits = []
				changes[uri] = edits
			}

			// `renameEdits` spells out the other half of a `{ width }` shorthand,
			// whose one Identifier names both a member and a local.
			edits.push(
				...renameEdits(
					{ position: entry.position, edits: entry.edits ?? null },
					params.newName,
				).map((edit) => ({
					range: toLspRange(edit.position),
					newText: edit.newText,
				})),
			)
		}

		return { changes }
	})
}

export function serveWorkspaceSymbols(server: Server): void {
	let { connection, workspace } = server

	connection.onWorkspaceSymbol((params) =>
		workspace.symbols(params.query).map(toLspWorkspaceSymbol),
	)
}

export function serveDefinition(server: Server): void {
	let { connection, workspace, parseAndEnrich, isCurrent, abandoned } = server

	connection.onDefinition(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		return definitionLocationsAt(
			workspace,
			params.textDocument.uri,
			toCursor(params.position),
			() => parseAndEnrich(params.textDocument.uri),
		)
	})
}

// The Type is the one Hover shows for the place.
export function serveTypeDefinition(server: Server): void {
	let { connection, workspace, isCurrent, abandoned } = server

	connection.onTypeDefinition(async (params, token) => {
		let { uri } = params.textDocument

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let found = hoverAt(server, uri, toCursor(params.position), token)

		return found?.hover?.type == null
			? null
			: toLocations(
					findTypeDefinitions(
						found.hover.type,
						{
							filePath: filePathOfUri(uri),
							program: found.program,
						},
						workspace,
					),
					uri,
				)
	})
}

// Where the Protocol under the cursor, or its member, is fulfilled.
export function serveImplementation(server: Server): void {
	let { connection, workspace, parsedOf, isCurrent, abandoned } = server

	connection.onImplementation(async (params, token) => {
		let { uri } = params.textDocument

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let filePath = filePathOfUri(uri)
		let program = parsedOf(uri)

		return program === null
			? null
			: toLocations(
					findImplementations(
						conformancesAround(workspace, { filePath, program }),
						filePath,
						toCursor(params.position),
					),
					uri,
				)
	})
}

export function serveHover(server: Server): void {
	let { connection, isCurrent, abandoned } = server

	connection.onHover(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let hover =
			hoverAt(
				server,
				params.textDocument.uri,
				toCursor(params.position),
				token,
			)?.hover ?? null

		if (hover === null) {
			return null
		}

		// A code fence, so the Editor highlights the signature. The
		// Documentation after the rule is Markdown as written.
		let signature = `\`\`\`essence\n${hover.content}\n\`\`\``

		return {
			range: toLspRange(hover.position),
			contents: {
				kind: "markdown" as const,
				value:
					hover.documentation === null
						? signature
						: `${signature}\n\n---\n\n${hover.documentation}`,
			},
		}
	})
}

// What stands at a place, and the parse it was read from. Null where nothing is
// typed.
function hoverAt(
	{ parseAndEnrich, sourceDocument }: Server,
	uri: string,
	cursor: common.Cursor,
	cancellation: CancellationToken,
) {
	let parsed = parseAndEnrich(uri, { annotations: true, cancellation })

	return parsed?.enrichedProgram == null
		? null
		: {
				program: parsed.program,
				hover: findHover(parsed.enrichedProgram, cursor, {
					parserProgram: parsed.program,
					annotations: parsed.annotations,
					text: sourceDocument(uri)?.getText() ?? null,
					imported: parsed.module?.imported.protocols,
				}),
			}
}

// Across every file, since an imported name is one symbol.
export function serveReferences(server: Server): void {
	let { connection, isCurrent, abandoned, occurrenceAt, workspaceSymbolAt } =
		server

	connection.onReferences(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let symbol = workspaceSymbolAt(params.textDocument.uri, params.position)

		if (symbol === null) {
			let occurrence = occurrenceAt(
				params.textDocument.uri,
				params.position,
			)

			if (occurrence === null) {
				return null
			}

			let definition = occurrence.declaration.definition

			return occurrence.declaration.occurrences
				.filter(
					(site) =>
						params.context.includeDeclaration ||
						definition === null ||
						!samePosition(site.position, definition),
				)
				.map((site) => ({
					uri: params.textDocument.uri,
					range: toLspRange(site.position),
				}))
		}

		let definition = symbol.definition

		return symbol.occurrences
			.filter(
				(entry) =>
					params.context.includeDeclaration ||
					definition === null ||
					entry.filePath !== symbol.filePath ||
					!samePosition(entry.position, definition),
			)
			.map((entry) => ({
				uri: uriOf(entry.filePath),
				range: toLspRange(entry.position),
			}))
	})
}

// Restricted to this file, since it fires on every cursor move. A name in
// the body still lights up the import entry that brought it in.
export function serveDocumentHighlights(server: Server): void {
	let { connection, isCurrent, abandoned, occurrencesAt, workspaceSymbolAt } =
		server

	connection.onDocumentHighlight(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let symbol = workspaceSymbolAt(
			params.textDocument.uri,
			params.position,
			{ localOnly: true },
		)

		// A builtin has no workspace symbol, but highlighting it is harmless.
		// `findOccurrences` keeps each site's access.
		if (symbol === null) {
			let occurrences = occurrencesAt(
				params.textDocument.uri,
				params.position,
			)

			if (occurrences.length === 0) {
				return null
			}

			return occurrences.map((entry) => ({
				range: toLspRange(entry.position),
				kind:
					entry.access === "write"
						? DocumentHighlightKind.Write
						: DocumentHighlightKind.Read,
			}))
		}

		let filePath = filePathOfUri(params.textDocument.uri)
		let occurrences = symbol.occurrences.filter(
			(entry) => entry.filePath === filePath,
		)

		if (occurrences.length === 0) {
			return null
		}

		return occurrences.map((entry) => ({
			range: toLspRange(entry.position),
			kind:
				entry.access === "write"
					? DocumentHighlightKind.Write
					: DocumentHighlightKind.Read,
		}))
	})
}

export function serveCallHierarchy(server: Server): void {
	let { connection, isCurrent, abandoned } = server

	connection.languages.callHierarchy.onPrepare(async (params, token) => {
		let { uri } = params.textDocument

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let files = callFilesAt(server, uri, token)
		let item =
			files === null
				? null
				: prepareCallHierarchy(
						files,
						filePathOfUri(uri),
						toCursor(params.position),
					)

		return item === null ? null : [toLspCallHierarchyItem(item, uri)]
	})

	// An Item's Declaration is resolved again from its uri and selectionRange.
	// Nothing is kept between the prepare and the expansion.
	connection.languages.callHierarchy.onIncomingCalls(
		async ({ item: { uri, selectionRange } }, token) => {
			if (!(await isCurrent(uri, token))) {
				return abandoned(token)
			}

			let files = callFilesAt(server, uri, token)

			return files === null
				? null
				: findIncomingCalls(
						files,
						filePathOfUri(uri),
						toCursor(selectionRange.start),
					).map((entry) => ({
						from: toLspCallHierarchyItem(entry.item, uri),
						fromRanges: entry.ranges.map(toLspRange),
					}))
		},
	)

	connection.languages.callHierarchy.onOutgoingCalls(
		async ({ item: { uri, selectionRange } }, token) => {
			if (!(await isCurrent(uri, token))) {
				return abandoned(token)
			}

			let files = callFilesAt(server, uri, token)

			return files === null
				? null
				: findOutgoingCalls(
						files,
						filePathOfUri(uri),
						toCursor(selectionRange.start),
					).map((entry) => ({
						to: toLspCallHierarchyItem(entry.item, uri),
						fromRanges: entry.ranges.map(toLspRange),
					}))
		},
	)
}

// The Workspace's files around a document, which need not be open: an Item may
// stand in any of them. A document the Workspace does not hold stands alone.
function callFilesAt(
	{ workspace, parseAndEnrich }: Server,
	uri: string,
	cancellation: CancellationToken,
): CallFiles | null {
	let filePath = filePathOfUri(uri)

	if (workspace.programOf(filePath) !== null) {
		return callFilesOf(workspace, filePath)
	}

	let parsed = parseAndEnrich(uri, { cancellation })

	return parsed === null
		? null
		: singleDocument(filePath, parsed.program, parsed.enrichedProgram)
}

export function serveTypeHierarchy(server: Server): void {
	let { connection, workspace, parsedOf, isCurrent, abandoned } = server
	let conformancesOf = (uri: string) =>
		conformancesAround(workspace, {
			filePath: filePathOfUri(uri),
			program: parsedOf(uri),
		})

	connection.languages.typeHierarchy.onPrepare(async (params, token) => {
		let { uri } = params.textDocument

		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let root = findHierarchyRoot(
			conformancesOf(uri),
			filePathOfUri(uri),
			toCursor(params.position),
		)

		return root === null ? null : [toLspTypeHierarchyItem(root, uri)]
	})

	// As for a Call Hierarchy, an Item is found again by its place.
	let expand = async (
		{ uri, selectionRange }: TypeHierarchyItem,
		token: CancellationToken,
		find: (
			conformances: Conformances,
			conformer: Conformer,
		) => Array<Conformer>,
	) => {
		if (!(await isCurrent(uri, token))) {
			return abandoned(token)
		}

		let conformances = conformancesOf(uri)
		let conformer = conformerAt(
			conformances,
			filePathOfUri(uri),
			toCursor(selectionRange.start),
		)

		return conformer === null
			? null
			: find(conformances, conformer).map((each) =>
					toLspTypeHierarchyItem(each, uri),
				)
	}

	connection.languages.typeHierarchy.onSupertypes(({ item }, token) =>
		expand(item, token, findSupertypes),
	)
	connection.languages.typeHierarchy.onSubtypes(({ item }, token) =>
		expand(item, token, findSubtypes),
	)
}

// The file stands beside the name, since a name alone does not say which
// Module's it is.
function toLspTypeHierarchyItem(
	{ node, file }: Conformer,
	uri: string,
): TypeHierarchyItem {
	return {
		name: node.name.content,
		kind:
			node.nodeType === "ProtocolDeclarationStatement"
				? symbolKinds.protocol
				: symbolKinds.namespace,
		detail: path.basename(file.filePath),
		uri: file.filePath === filePathOfUri(uri) ? uri : uriOf(file.filePath),
		range: toLspRange(node.position),
		selectionRange: toLspRange(node.name.position),
	}
}

// Entries carry their Types where enrichment succeeded. Built off the
// Parser AST, the outline survives a Program that does not type check.
export function serveDocumentSymbols(server: Server): void {
	let { connection, parseAndEnrich, isCurrent, abandoned } = server

	connection.onDocumentSymbol(async (params, token) => {
		if (!(await isCurrent(params.textDocument.uri, token))) {
			return abandoned(token)
		}

		let parsed = parseAndEnrich(params.textDocument.uri, {
			cancellation: token,
		})

		if (parsed === null) {
			return null
		}

		return findDocumentSymbols(
			parsed.program,
			parsed.enrichedProgram,
			parsed.module?.imported.protocols,
		).map(toLspDocumentSymbol)
	})
}

// Where Go to Definition leads: one Location, or several where a dispatched
// call reaches a Method in each branch. The workspace answers before the local
// index, which stops at an import entry where the reader means the
// declaration in the Module writing it.
function definitionLocationsAt(
	workspace: Workspace,
	uri: string,
	cursor: common.Cursor,
	parsed: () => {
		program: parser.Program
		enrichedProgram: common.typed.Program | null
	} | null,
): Location | Array<Location> | null {
	let filePath = filePathOfUri(uri)
	let definitions = dispatchedDefinitionsAt(workspace, filePath, cursor)

	if (definitions === null && !isStdlibDocument(filePath)) {
		let symbol = workspace.symbolAt(filePath, cursor)

		if (symbol?.filePath != null && symbol.definition !== null) {
			definitions = [
				{ filePath: symbol.filePath, position: symbol.definition },
			]
		}
	}

	if (definitions === null) {
		let local = parsed()

		definitions =
			local === null
				? []
				: findDefinitions(
						local.program,
						cursor,
						local.enrichedProgram,
					).map((position) => ({ filePath, position }))
	}

	return toLocations(definitions, uri)
}

// One Location, or several where there are more. The request's own document
// keeps the URI it came in under.
function toLocations(
	definitions: Array<WorkspaceDefinition>,
	uri: string,
): Location | Array<Location> | null {
	let filePath = filePathOfUri(uri)
	let locations = definitions.map((definition) => ({
		uri:
			definition.filePath === filePath ? uri : uriOf(definition.filePath),
		range: toLspRange(definition.position),
	}))

	return locations.length > 1 ? locations : (locations[0] ?? null)
}

export function serveDocumentLinks(server: Server): void {
	let { connection, sourceDocument, parsedOf } = server

	connection.onDocumentLinks((params) => {
		let { uri } = params.textDocument
		let document = sourceDocument(uri)
		let program = parsedOf(uri)

		if (document === undefined || program === null) {
			return null
		}

		return findDocumentLinks(
			program,
			document.getText(),
			filePathOfUri(uri),
		).map((link) => ({
			range: toLspRange(link.position),
			target: link.target,
		}))
	})
}

// The outline's kinds, so the outline and the symbol search agree.
function toLspWorkspaceSymbol(entry: WorkspaceSymbolEntry): LspWorkspaceSymbol {
	return {
		name: entry.name,
		kind: symbolKinds[entry.kind],
		containerName: entry.container ?? undefined,
		location: {
			uri: uriOf(entry.filePath),
			range: toLspRange(entry.selectionRange),
		},
	}
}

const symbolKinds: Record<DocumentSymbolEntry["kind"], SymbolKind> = {
	constant: SymbolKind.Constant,
	variable: SymbolKind.Variable,
	function: SymbolKind.Function,
	namespace: SymbolKind.Namespace,
	protocol: SymbolKind.Interface,
	typeAlias: SymbolKind.Interface,
	choice: SymbolKind.Enum,
	case: SymbolKind.EnumMember,
	member: SymbolKind.Field,
	method: SymbolKind.Method,
	staticMethod: SymbolKind.Method,
	property: SymbolKind.Property,
	export: SymbolKind.Key,
	test: SymbolKind.Event,
	suite: SymbolKind.Module,
}

function toLspDocumentSymbol(entry: DocumentSymbolEntry): DocumentSymbol {
	return {
		name: entry.name,
		kind: symbolKinds[entry.kind],
		detail: entry.detail ?? undefined,
		range: toLspRange(entry.range),
		selectionRange: toLspRange(entry.selectionRange),
		children: entry.children.map(toLspDocumentSymbol),
	}
}

const callHierarchyKinds: Record<CallHierarchyItemKind, SymbolKind> = {
	function: SymbolKind.Function,
	method: SymbolKind.Method,
	staticMethod: SymbolKind.Method,
	property: SymbolKind.Property,
	implementation: SymbolKind.Module,
}

// `uri` is the document the request came in under, which keeps its URI. A
// file's top level is named for the file, since every file has one.
function toLspCallHierarchyItem(
	item: CallHierarchyItem,
	uri: string,
): LspCallHierarchyItem {
	return {
		name: item.name,
		kind: callHierarchyKinds[item.kind],
		detail:
			item.kind === "implementation"
				? path.basename(item.filePath)
				: (item.container ?? undefined),
		uri: item.filePath === filePathOfUri(uri) ? uri : uriOf(item.filePath),
		range: toLspRange(item.range),
		selectionRange: toLspRange(item.selectionRange),
	}
}
