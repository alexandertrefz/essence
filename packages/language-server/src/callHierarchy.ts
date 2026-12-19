import {
	forEachParserChild,
	forEachTypedChild,
	type ParserNode,
	type TypedNode,
} from "@essence-lang/compiler/visitor"
import type { common, parser } from "@essence-lang/interfaces"

import { isAtOrBefore } from "./positions"
import {
	buildRenameIndex,
	declarationsAt,
	occurrenceAt,
	type RenameIndex,
} from "./rename"
import { programBodies, typedProgramSections } from "./sections"
import type { WorkspaceDefinition } from "./workspace"

// The Call Hierarchy, stateless: an Item round-trips its file and its
// `selectionRange`, and each request resolves it again. See "Call Hierarchy"
// in DEVELOPMENT.md.

export type CallHierarchyItemKind =
	| "function"
	| "method"
	| "staticMethod"
	| "property"
	| "implementation"

export type CallHierarchyItem = {
	name: string
	kind: CallHierarchyItemKind
	// The Namespace a Method or Property belongs to; null for a free Function and
	// the implementation block.
	container: string | null
	filePath: string
	// `range` spans the whole construct, `selectionRange` the name. The Item is
	// resolved again from `selectionRange`, so it must be the definition.
	range: common.Position
	selectionRange: common.Position
}

type CallSite = {
	caller: CallHierarchyItem
	callee: CallHierarchyItem
	// Where the callee's name is written at the call site.
	range: common.Position
}

export type CallHierarchyCalls = {
	item: CallHierarchyItem
	ranges: Array<common.Position>
}

// What a request reads of the files a call may cross.
export type CallFiles = {
	documentOf(filePath: string): CallDocument | null
	// Every file a caller of something in this one may stand in, itself among
	// them.
	callersOf(filePath: string): Array<string>
	// Every declaration the name at exactly this Position leads to, through any
	// import. A dispatched call leads to each branch's Method.
	definitionsAt(
		filePath: string,
		position: common.Position,
	): Array<WorkspaceDefinition>
}

export type CallDocument = {
	program: parser.Program
	enrichedProgram: common.typed.Program | null
	index: RenameIndex
}

// One document on its own, such as a standard library source, which the
// Workspace does not hold.
export function singleDocument(
	filePath: string,
	program: parser.Program,
	enrichedProgram: common.typed.Program | null = null,
): CallFiles {
	let index = buildRenameIndex(program, enrichedProgram)

	return {
		documentOf: (asked) =>
			asked === filePath ? { program, enrichedProgram, index } : null,
		callersOf: () => [filePath],
		definitionsAt: (_, position) =>
			declarationsAt(index, position).flatMap(({ definition }) =>
				definition === null ? [] : [{ filePath, position: definition }],
			),
	}
}

type Context = {
	files: CallFiles
	// Each file read so far, or null for one with nothing to read.
	read: Map<string, FileItems | null>
}

type FileItems = {
	filePath: string
	document: CallDocument
	// Definition Position to Item, built from the Parser AST so every Item exists
	// even when enrichment failed.
	items: Map<string, CallHierarchyItem>
	topLevel: CallHierarchyItem
	// The one caller for everything in the `tests` block, or null without one.
	// Tests cannot be called, so the section stands as a single caller.
	testsLevel: CallHierarchyItem | null
}

export function prepareCallHierarchy(
	files: CallFiles,
	filePath: string,
	cursor: common.Cursor,
): CallHierarchyItem | null {
	return itemAt({ files, read: new Map() }, filePath, cursor)
}

export function findIncomingCalls(
	files: CallFiles,
	filePath: string,
	cursor: common.Cursor,
): Array<CallHierarchyCalls> {
	let context: Context = { files, read: new Map() }
	let item = itemAt(context, filePath, cursor)

	if (item === null) {
		return []
	}

	let key = itemKey(item)

	return group(
		files
			.callersOf(item.filePath)
			.flatMap((caller) => collectSites(context, caller))
			.filter((site) => itemKey(site.callee) === key),
		(site) => site.caller,
	)
}

export function findOutgoingCalls(
	files: CallFiles,
	filePath: string,
	cursor: common.Cursor,
): Array<CallHierarchyCalls> {
	let context: Context = { files, read: new Map() }
	let item = itemAt(context, filePath, cursor)

	if (item === null) {
		return []
	}

	let key = itemKey(item)

	return group(
		collectSites(context, item.filePath).filter(
			(site) => itemKey(site.caller) === key,
		),
		(site) => site.callee,
	)
}

export function collectCallSites(
	files: CallFiles,
	filePath: string,
): Array<CallSite> {
	return collectSites({ files, read: new Map() }, filePath)
}

function itemsOf(context: Context, filePath: string): FileItems | null {
	let known = context.read.get(filePath)

	if (known !== undefined) {
		return known
	}

	let document = context.files.documentOf(filePath)
	let found: FileItems | null = null

	if (document !== null) {
		let { program } = document
		let items = new Map<string, CallHierarchyItem>()

		for (let body of programBodies(program)) {
			for (let node of body) {
				collectItems(node, { filePath, items })
			}
		}

		found = {
			filePath,
			document,
			items,
			topLevel: topLevelItem(program, filePath),
			testsLevel: testsItem(program, filePath),
		}
	}

	context.read.set(filePath, found)

	return found
}

// The Items a name leads to. A Constant holding a Function is none: which
// Function it holds is a data-flow question an index cannot answer. Nor is a
// property, or a builtin, which has no definition.
function calleesAt(
	context: Context,
	filePath: string,
	position: common.Position,
): Array<CallHierarchyItem> {
	return context.files
		.definitionsAt(filePath, position)
		.flatMap((definition) => {
			let item = itemsOf(context, definition.filePath)?.items.get(
				positionKey(definition.position),
			)

			return item === undefined || item.kind === "property" ? [] : [item]
		})
}

function itemAt(
	context: Context,
	filePath: string,
	cursor: common.Cursor,
): CallHierarchyItem | null {
	let file = itemsOf(context, filePath)
	let occurrence =
		file === null ? null : occurrenceAt(file.document.index, cursor)

	return occurrence === null
		? null
		: (calleesAt(context, filePath, occurrence.position)[0] ?? null)
}

// The made-up caller of every top level Statement. Nothing calls it, so its
// own callers are an empty list.
function topLevelItem(
	program: parser.Program,
	filePath: string,
): CallHierarchyItem {
	let position = program.implementation.position

	return {
		name: program.kind,
		kind: "implementation",
		container: null,
		filePath,
		range: position,
		selectionRange: {
			start: position.start,
			end: {
				line: position.start.line,
				column: position.start.column + program.kind.length,
			},
		},
	}
}

// The same for the `tests` block and every test and suite in it.
function testsItem(
	program: parser.Program,
	filePath: string,
): CallHierarchyItem | null {
	if (program.tests === null) {
		return null
	}

	let position = program.tests.position

	return {
		name: "tests",
		kind: "implementation",
		container: null,
		filePath,
		range: position,
		selectionRange: {
			start: position.start,
			end: {
				line: position.start.line,
				column: position.start.column + "tests".length,
			},
		},
	}
}

function itemKey(item: CallHierarchyItem): string {
	return `${item.filePath}:${positionKey(item.selectionRange)}`
}

function positionKey(position: common.Position): string {
	return `${position.start.line}:${position.start.column}-${position.end.line}:${position.end.column}`
}

function group(
	sites: Array<CallSite>,
	pick: (site: CallSite) => CallHierarchyItem,
): Array<CallHierarchyCalls> {
	let groups = new Map<string, CallHierarchyCalls>()

	for (let site of sites) {
		let item = pick(site)
		let key = itemKey(item)
		let entry = groups.get(key)

		if (entry === undefined) {
			entry = { item, ranges: [] }
			groups.set(key, entry)
		}

		entry.ranges.push(site.range)
	}

	return [...groups.values()]
}

/*********/
/* Items */
/*********/

// Item geometry comes off the Parser AST, which survives Type errors, so an
// Item is the same for a prepare and an expansion. A Function declared in a
// body is a free Function, so only a member has a container.
type ItemWalk = Pick<FileItems, "filePath" | "items">

function collectItems(node: ParserNode, walk: ItemWalk) {
	switch (node.nodeType) {
		case "FunctionStatement":
		case "OverloadedFunctionStatement":
			addItem(
				{
					name: node.name.content,
					kind: "function",
					container: null,
					range: node.position,
					selectionRange: node.name.position,
				},
				walk,
			)
			break
		case "NamespaceDefinitionStatement":
			addNamespaceItems(node, walk)
			break
		case "ProtocolDeclarationStatement":
			addProtocolItems(node, walk)
			break
	}

	forEachParserChild(node, collectItems, walk)
}

function addItem(item: Omit<CallHierarchyItem, "filePath">, walk: ItemWalk) {
	let key = positionKey(item.selectionRange)

	// A re-declaration shares the first Declaration, so the first Item at a
	// Position is the one call sites resolve to.
	if (!walk.items.has(key)) {
		walk.items.set(key, { ...item, filePath: walk.filePath })
	}
}

function addNamespaceItems(
	node: parser.NamespaceDefinitionStatementNode,
	walk: ItemWalk,
) {
	let container = node.name.content

	for (let property of Object.values(node.properties)) {
		addItem(
			{
				name: property.name.content,
				kind: "property",
				container,
				// A native static Property has no value, so its range is its name.
				range: spanning(
					property.name.position,
					property.value?.position ?? property.name.position,
				),
				selectionRange: property.name.position,
			},
			walk,
		)
	}

	for (let member of Object.values(node.methods)) {
		let methods =
			member.nodeType === "OverloadedMethod" ||
			member.nodeType === "OverloadedStaticMethod" ||
			member.nodeType === "OverloadedMethodSignatures" ||
			member.nodeType === "OverloadedStaticMethodSignatures"
				? member.methods
				: member.nodeType === "SimpleMethodSignature" ||
					  member.nodeType === "StaticMethodSignature"
					? [member.signature]
					: [member.method]

		let isStatic =
			member.nodeType === "StaticMethod" ||
			member.nodeType === "OverloadedStaticMethod" ||
			member.nodeType === "StaticMethodSignature" ||
			member.nodeType === "OverloadedStaticMethodSignatures"

		// The range runs from the name to the end of the last Overload. One Item
		// covers the set, which the rename index gives one Declaration.
		let range = member.name.position

		for (let method of methods) {
			range = spanning(range, method.position)
		}

		addItem(
			{
				name: member.name.content,
				kind: isStatic ? "staticMethod" : "method",
				container,
				range,
				selectionRange: member.name.position,
			},
			walk,
		)
	}
}

// Only a provided Method is an Item: no call binds to a requirement.
function addProtocolItems(
	node: parser.ProtocolDeclarationStatementNode,
	walk: ItemWalk,
) {
	let container = node.name.content

	for (let member of Object.values(node.methods)) {
		let signatures =
			member.nodeType === "OverloadedProtocolMethod" ||
			member.nodeType === "OverloadedStaticProtocolMethod"
				? member.signatures
				: [member.signature]

		if (signatures.every((signature) => signature.body === null)) {
			continue
		}

		let isStatic =
			member.nodeType === "StaticProtocolMethod" ||
			member.nodeType === "OverloadedStaticProtocolMethod"

		let range = member.name.position

		for (let signature of signatures) {
			range = spanning(
				range,
				signature.body?.position ?? signature.position,
			)
		}

		addItem(
			{
				name: member.name.content,
				kind: isStatic ? "staticMethod" : "method",
				container,
				range,
				selectionRange: member.name.position,
			},
			walk,
		)
	}
}

function spanning(a: common.Position, b: common.Position): common.Position {
	return {
		start: isAtOrBefore(a.start, b.start) ? a.start : b.start,
		end: isAtOrBefore(a.end, b.end) ? b.end : a.end,
	}
}

/**************/
/* Call sites */
/**************/

// The walk of the typed AST, with the named caller a call is credited to.
type SiteWalk = {
	caller: CallHierarchyItem
	context: Context
	file: FileItems
	sites: Array<CallSite>
}

// A Function value names no caller, so its calls go to the nearest named one;
// top level Statements go to the implementation caller.
function collectSites(context: Context, filePath: string): Array<CallSite> {
	let sites: Array<CallSite> = []
	let file = itemsOf(context, filePath)

	if (file === null || file.document.enrichedProgram === null) {
		return sites
	}

	for (let section of typedProgramSections(file.document.enrichedProgram)) {
		let walk: SiteWalk = {
			caller:
				section.kind === "implementation"
					? file.topLevel
					: (file.testsLevel ?? file.topLevel),
			context,
			file,
			sites,
		}

		for (let node of [...section.head, ...section.nodes]) {
			visitSites(node, walk)
		}
	}

	return sites
}

// The walk inside a declaration, crediting its calls to the declaration's
// Item where it has one.
function within(position: common.Position, walk: SiteWalk): SiteWalk {
	return {
		...walk,
		caller: walk.file.items.get(positionKey(position)) ?? walk.caller,
	}
}

function visitSites(node: TypedNode, walk: SiteWalk): void {
	switch (node.nodeType) {
		case "FunctionStatement":
			forEachTypedChild(
				node,
				visitSites,
				within(node.name.position, walk),
			)
			return
		// Every Overload body attributes to the one Item the set shares, as renaming
		// does. `overloadedMethodIndex` would allow splitting them.
		case "SimpleMethod":
		case "StaticMethod":
		case "OverloadedMethod":
		case "OverloadedStaticMethod":
			forEachTypedChild(
				node,
				visitSites,
				within(node.name.position, walk),
			)
			return
		case "NamespaceDefinitionStatement":
			visitNamespaceSites(node, walk)
			return
		case "FunctionInvocation":
			if (node.name.nodeType === "Identifier") {
				recordCall(node.name.position, walk)
			} else if (
				node.name.nodeType === "Lookup" &&
				node.name.base.type.kind === "Namespace"
			) {
				// `Namespace.staticMethod(…)`, a Lookup the rename index binds
				// to the static Method.
				recordCall(node.name.member.position, walk)
			}

			break
		case "MethodInvocation":
			// The receiver first, so a chain reports its calls in written order.
			// A dispatched call, on a Union receiver or with a Union-typed
			// Argument, calls each branch's Method from the one site.
			visitSites(node.base, walk)
			recordCall(node.member.position, walk)

			forEachTypedChild(node, (child) => {
				if (child !== node.base) {
					visitSites(child, walk)
				}
			})

			return
	}

	forEachTypedChild(node, visitSites, walk)
}

// A property's initialiser calls on the property's behalf, so the Namespace
// walks its own members.
function visitNamespaceSites(
	node: common.typed.NamespaceDefinitionStatementNode,
	walk: SiteWalk,
) {
	for (let property of Object.values(node.properties)) {
		visitSites(property.value, within(property.name.position, walk))
	}

	for (let member of Object.values(node.methods)) {
		visitSites(member, walk)
	}

	visitNativeShims(node, walk)
}

// A native Method's calls live in the frame the Compiler synthesizes for its
// defaults: `to end: Integer = @::length()` calls `length`.
function visitNativeShims(
	node: common.typed.NamespaceDefinitionStatementNode,
	walk: SiteWalk,
) {
	for (let shim of node.nativeShims) {
		let caller =
			memberItem(node.name.content, shim.memberName, walk.file) ??
			walk.caller

		visitSites(shim, { ...walk, caller })
	}
}

// A shim keeps no Position, so its native Method's Item is found by name.
function memberItem(
	container: string,
	name: string,
	file: FileItems,
): CallHierarchyItem | null {
	for (let item of file.items.values()) {
		if (item.container === container && item.name === name) {
			return item
		}
	}

	return null
}

// `position` is where the callee's name is written.
function recordCall(position: common.Position, walk: SiteWalk) {
	for (let callee of calleesAt(walk.context, walk.file.filePath, position)) {
		walk.sites.push({ caller: walk.caller, callee, range: position })
	}
}
