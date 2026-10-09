import * as path from "node:path"

import {
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
} from "@essence-lang/compiler/helpers"
import {
	findParserChild,
	type ParserNode,
} from "@essence-lang/compiler/visitor"
import type { common, parser } from "@essence-lang/interfaces"

import {
	type ImportEdit,
	type ImportEntry,
	importBlock,
	insertExportEdit,
	insertImportEdit,
	insertImportsEdits,
	relativeSpecifier,
	spellName,
} from "../autoImport"
import { isSamePosition } from "../positions"
import {
	type Declaration,
	type DeclarationKind,
	type ProgramIndex,
	type RenameIndex,
	topLevelNames,
} from "../rename"
import type { ImportContext } from "./fixes"
import {
	closesItsLine,
	containsRange,
	insertBeforeClosingBrace,
	lineAt,
	opensItsLine,
	overlaps,
	removeLinesEdit,
	removeMemberEdit,
	sliceOf,
} from "./geometry"
import type { CodeActionEdit, CodeActionEntry } from "./index"
import { walk } from "./lookups"

// Moves a top-level Declaration, as written, to another Module, and fixes
// every entry that named it. See "Moving a Declaration" in DEVELOPMENT.md.

// A top-level Declaration of one name. A `variable` cannot be exported, and a
// Pattern declares several names, so neither is movable.
type Declared = {
	name: parser.IdentifierNode
	documentation: common.Documentation | null
}

// A Module the Declaration could move to, and what it holds.
type Target = {
	filePath: string
	// Null for a Module this action would create.
	sourceText: string | null
	program: parser.Program | null
}

// One entry of another Module that named the Declaration, with its group.
type NamedEntry =
	| {
			section: "imports"
			group: parser.ImportGroupNode
			entry: parser.ImportNode
	  }
	| {
			section: "exports"
			group: parser.ExportGroupNode
			entry: parser.ExportNode
	  }

type Naming = {
	filePath: string
	sourceText: string
	program: parser.Program
	entries: Array<NamedEntry>
}

// An import entry of this Module the Statement reads, and the file it names.
type ReadImport = {
	entry: parser.ImportNode
	filePath: string
	// Whether the Statement writes the entry's local name, rather than only
	// dispatching through what it binds.
	named: boolean
	// Whether it binds a Namespace, a Protocol or a Choice, which a second
	// entry under another name would make ambiguous.
	implicit: boolean
	// Whether this Module may still use it once the Statement is gone.
	keptHere: boolean
}

// A use the typed tree records without a written name. A Namespace a call
// dispatches through is named by the name it is reachable under. A Protocol or
// a Choice that answers a provided Method or a bare Case is named by identity.
type ImplicitUse = { position: common.Position } & RecordedUse

type RecordedUse = {
	local: string | null
	identity: string | null
	// Set where derived printing answers the call, which also needs the
	// Namespace that states the Choice `is Printable`.
	conformers?: true
}

// Everything about the move that does not depend on its destination.
type Move = {
	context: ImportContext
	lines: Array<string>
	name: string
	statement: parser.ImplementationNode
	// This Module's typed Program, before the move.
	typed: common.typed.Program
	// The Statement with its `§§` block.
	span: common.Position
	text: string
	// The names of this Module the Statement reads, which the destination
	// imports by the name this Module publishes each under.
	needed: Array<{ name: string; local: string }>
	// The destination imports these from the Modules they name.
	imports: Array<ReadImport>
	removal: CodeActionEdit
	// The edit that stops this Module publishing it, or null where it never
	// did.
	unpublish: CodeActionEdit | null
	// The `as` this Module publishes it under, which the destination keeps.
	alias: string | null
	usedHere: boolean
	namings: Array<Naming>
	// The Namespaces the move brings into the destination, and the calls the
	// Statement makes through a Namespace no entry brings, such as a builtin
	// one.
	brings: Array<NamespaceShape>
	unbroughtCalls: Array<{ member: string; receiver: Receiver }>
}

// What a Namespace answers for: its Methods, and the receivers it is written
// for. See `Receiver`.
type NamespaceShape = {
	identity: string
	methods: Set<string>
	receiver: Receiver
}

// What a Namespace answers for, as far as two can be told apart. That is a
// builtin Type such as `builtin:Integer`, a Choice by identity, or any Record,
// since Records are structural. `unknown` may be anything.
type Receiver = string

const implementationKeyword = "implementation"

export function moveActions(
	context: ImportContext | null,
	enrichedProgram: common.typed.Program | null,
	lines: Array<string>,
	range: common.Position,
	indexed: () => ProgramIndex,
): Array<CodeActionEntry> {
	// Without the typed tree, what a call dispatches through is unknown.
	if (context === null || enrichedProgram === null) {
		return []
	}

	let move = movableAt(context, enrichedProgram, lines, range, indexed)

	if (move === null) {
		return []
	}

	return targetsFor(move).flatMap((target) => {
		let entry = moveEntry(move, target)

		return entry === null ? [] : [entry]
	})
}

// The Declaration whose name the range touches, so a cursor in a body does
// not offer it.
function movableAt(
	context: ImportContext,
	enrichedProgram: common.typed.Program,
	lines: Array<string>,
	range: common.Position,
	indexed: () => ProgramIndex,
): Move | null {
	let program = context.program
	let block = program.implementation.position

	// Only an ordinary Module. A `declarations { … }` Program is the standard
	// library's shared space, and a tests-only file's implementation section
	// spans its tests.
	if (program.kind !== "implementation") {
		return null
	}

	for (let statement of program.implementation.nodes) {
		let declared = declarationOf(statement)

		if (declared === null || !overlaps(declared.name.position, range)) {
			continue
		}

		// A Type and its Namespace share one name and one export entry, so the
		// half left behind would be lost to every importer.
		if (
			program.implementation.nodes.some(
				(other) =>
					other !== statement &&
					declarationOf(other)?.name.content ===
						declared.name.content,
			)
		) {
			return null
		}

		let span = {
			start: (declared.documentation?.position ?? statement.position)
				.start,
			end: statement.position.end,
		}

		// Whole lines move, so the Statement must not share a line with the
		// block's braces.
		if (
			span.start.line <= block.start.line ||
			span.end.line >= block.end.line
		) {
			return null
		}

		// The Workspace's cached index, since indexing costs what a Rename
		// does.
		let { index } = indexed()
		let uses = implicitUses(enrichedProgram)
		let reads = readsMovableNames(context, index, uses, span)

		if (reads === null) {
			return null
		}

		let imports = importsRead(context, index, uses, span, reads.imports)

		if (imports === null) {
			return null
		}

		let name = declared.name.content
		let exports = program.exports
		let exportEntries = (exports?.entries ?? []).filter(
			(entry) => entry.source === null && entry.name.content === name,
		)

		// The destination publishes it under one name, which every entry
		// naming it is pointed at.
		if (exportEntries.length > 1) {
			return null
		}

		let exportEntry = exportEntries[0] ?? null
		let alias = exportEntry?.alias?.content ?? null

		return {
			context,
			lines,
			name,
			statement,
			typed: enrichedProgram,
			needed: reads.needed,
			imports,
			span,
			text: sliceOf(lines, {
				start: { line: span.start.line, column: 1 },
				end: span.end,
			}),
			removal: {
				range: removalRange(lines, span, block),
				newText: "",
			},
			unpublish:
				exports === null || exportEntry === null
					? null
					: unpublishEdit(lines, exports, exportEntry),
			alias,
			usedHere: usedOutside(index, declared.name.position, {
				span,
				exportEntry,
			}),
			// Another Module names it by the name this one publishes it under.
			namings: namingsOf(context, alias ?? name),
			...namespacesBrought(
				context,
				statement,
				enrichedProgram,
				span,
				reads.needed,
				imports,
			),
		}
	}

	return null
}

function declarationOf(node: parser.ImplementationNode): Declared | null {
	switch (node.nodeType) {
		case "FunctionStatement":
			// The Parser puts a Function Statement's `§§` block on its
			// literal.
			return {
				name: node.name,
				documentation: node.value.documentation,
			}
		case "ConstantDeclarationStatement":
			return node.name.nodeType === "Pattern"
				? null
				: { name: node.name, documentation: node.documentation }
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
		case "ProtocolDeclarationStatement":
		case "NamespaceDefinitionStatement":
			return { name: node.name, documentation: node.documentation }
		default:
			return null
	}
}

// Whether every name the Statement reads means the same in its destination.
// Null refuses the move; otherwise the published names and the imports it
// reads, which the destination imports. See "Moving a Declaration" in
// DEVELOPMENT.md.
function readsMovableNames(
	context: ImportContext,
	index: RenameIndex,
	uses: Array<ImplicitUse>,
	span: common.Position,
): {
	needed: Array<{ name: string; local: string }>
	imports: Array<Declaration>
} | null {
	let program = context.program
	// By local name, the name each is published under. An entry publishing it
	// under its own name wins.
	let published = new Map<string, string>()

	for (let entry of program.exports?.entries ?? []) {
		if (entry.source === null && entry.alias === null) {
			published.set(entry.name.content, entry.name.content)
		} else if (
			entry.source === null &&
			!published.has(entry.name.content)
		) {
			published.set(
				entry.name.content,
				(entry.alias ?? entry.name).content,
			)
		}
	}

	let needed = new Set<string>()
	let imports = new Set<Declaration>()

	for (let occurrence of index) {
		let declaration = occurrence.declaration

		if (!containsRange(span, occurrence.position)) {
			continue
		}

		// A Method is reached through a Type, but its Namespace must still be
		// in reach, or `n::doubled()` becomes `unknown-method` elsewhere.
		if (
			declaration.kind === "method" ||
			declaration.kind === "staticMethod"
		) {
			let reached = namespaceReach(program, published, span, declaration)

			if (reached === null) {
				return null
			}

			if (reached.imported !== null) {
				needed.add(reached.imported)
			}

			continue
		}

		if (!isLexical(declaration.kind)) {
			continue
		}

		if (declaration.builtin) {
			continue
		}

		if (declaration.kind === "import") {
			imports.add(declaration)

			continue
		}

		if (declaration.definition === null) {
			return null
		}

		if (containsRange(span, declaration.definition)) {
			continue
		}

		if (!published.has(occurrence.name)) {
			return null
		}

		needed.add(occurrence.name)
	}

	// A provided Method or a bare Case reaches a Protocol or a Choice of this
	// file without naming it.
	for (let use of uses) {
		let owner = use.identity === null ? null : ownerOf(use.identity)

		if (
			owner === null ||
			owner.filePath !== context.filePath ||
			!containsRange(span, use.position)
		) {
			continue
		}

		let declared = program.implementation.nodes.find(
			(node) =>
				(node.nodeType === "ProtocolDeclarationStatement" ||
					node.nodeType === "ChoiceDeclarationStatement") &&
				node.name.content === owner.name,
		)

		if (declared !== undefined && containsRange(span, declared.position)) {
			continue
		}

		if (!published.has(owner.name)) {
			return null
		}

		needed.add(owner.name)
	}

	return {
		needed: [...needed].map((local) => ({
			name: published.get(local) ?? local,
			local,
		})),
		imports: [...imports],
	}
}

// See `Move.brings`. A Namespace this file declares travels as an import of
// it, or as the Statement itself.
function namespacesBrought(
	context: ImportContext,
	statement: parser.ImplementationNode,
	enrichedProgram: common.typed.Program,
	span: common.Position,
	needed: Array<{ name: string; local: string }>,
	imports: Array<ReadImport>,
): Pick<Move, "brings" | "unbroughtCalls"> {
	let workspace = context.workspace
	let brings = [
		...needed.flatMap(({ name }) =>
			namespacesBehind(workspace, context.filePath, name),
		),
		...imports.flatMap(({ entry, filePath }) =>
			namespacesBehind(workspace, filePath, entry.name.content),
		),
	]

	if (statement.nodeType === "NamespaceDefinitionStatement") {
		brings.push(
			namespaceShape(
				workspace,
				context.filePath,
				context.program,
				statement,
			),
		)
	}

	let bound = new Set([
		...(context.program.imports?.entries ?? []).map(
			(entry) => (entry.alias ?? entry.name).content,
		),
		...context.program.implementation.nodes.flatMap((node) =>
			node.nodeType === "NamespaceDefinitionStatement"
				? [node.name.content]
				: [],
		),
		...derivedNamespaces,
	])

	return {
		brings,
		unbroughtCalls: callsIn(enrichedProgram, span).filter(
			(call) => !bound.has(call.namespace),
		),
	}
}

// The Methods a Namespace declares for its values, rather than as statics.
function instanceMethods(
	node: parser.NamespaceDefinitionStatementNode,
): Array<string> {
	return Object.entries(node.methods).flatMap(([name, method]) =>
		method.nodeType.includes("Static") ? [] : [name],
	)
}

// The Namespaces a Module publishes under a name, wherever each is declared.
function namespacesBehind(
	workspace: ImportContext["workspace"],
	filePath: string,
	name: string,
): Array<NamespaceShape> {
	return workspace.exportsOf(filePath).flatMap((exported) => {
		let text = workspace.sourceOf(exported.declaredIn)
		let program = workspace.programOf(exported.declaredIn)

		if (exported.name !== name || text === null || program === null) {
			return []
		}

		let declared = sliceOf(text.split("\n"), exported.position)

		return program.implementation.nodes.flatMap((node) =>
			node.nodeType === "NamespaceDefinitionStatement" &&
			node.name.content === declared
				? [
						namespaceShape(
							workspace,
							exported.declaredIn,
							program,
							node,
						),
					]
				: [],
		)
	})
}

function namespaceShape(
	workspace: ImportContext["workspace"],
	filePath: string,
	program: parser.Program,
	node: parser.NamespaceDefinitionStatementNode,
): NamespaceShape {
	let generics = new Set(node.generics.map((generic) => generic.name.content))

	return {
		identity: `${filePath}#${node.name.content}`,
		methods: new Set(instanceMethods(node)),
		receiver:
			node.targetType === null
				? "unknown"
				: writtenReceiver(
						workspace,
						filePath,
						program,
						node.targetType,
						generics,
						0,
					),
	}
}

const builtinReceivers = new Set([
	"Algebraic",
	"Boolean",
	"Dictionary",
	"Integer",
	"List",
	"Rational",
	"String",
	"Transcendental",
])

// The receiver a written Type names, followed through Aliases and imports. A
// refinement answers for its base's receiver. See `Receiver`.
function writtenReceiver(
	workspace: ImportContext["workspace"],
	filePath: string,
	program: parser.Program,
	type: parser.TypeDeclarationNode,
	generics: Set<string>,
	depth: number,
): Receiver {
	if (type.nodeType === "GenericTypeDeclaration") {
		return writtenReceiver(
			workspace,
			filePath,
			program,
			type.baseType,
			generics,
			depth,
		)
	}

	if (type.nodeType === "RecordTypeDeclaration") {
		return "record"
	}

	if (type.nodeType !== "IdentifierTypeDeclaration" || depth > 4) {
		return "unknown"
	}

	let name = type.type.content

	if (generics.has(name)) {
		return "unknown"
	}

	for (let node of program.implementation.nodes) {
		if (
			node.nodeType === "ChoiceDeclarationStatement" &&
			node.name.content === name
		) {
			return `choice:${filePath}#${name}`
		}

		if (
			node.nodeType === "TypeAliasStatement" &&
			node.name.content === name
		) {
			return writtenReceiver(
				workspace,
				filePath,
				program,
				node.type,
				new Set(node.generics.map((generic) => generic.name.content)),
				depth + 1,
			)
		}
	}

	let entry = program.imports?.entries.find(
		(candidate) => (candidate.alias ?? candidate.name).content === name,
	)

	if (entry === undefined) {
		return builtinReceivers.has(name) ? `builtin:${name}` : "unknown"
	}

	let dependency = workspace.dependenciesOf(filePath).get(entry.source.path)
	let exported = workspace
		.exportsOf(dependency ?? "")
		.find((candidate) => candidate.name === entry.name.content)
	let text =
		exported === undefined ? null : workspace.sourceOf(exported.declaredIn)
	let declaring =
		exported === undefined ? null : workspace.programOf(exported.declaredIn)

	if (exported === undefined || text === null || declaring === null) {
		return "unknown"
	}

	return writtenReceiver(
		workspace,
		exported.declaredIn,
		declaring,
		{
			nodeType: "IdentifierTypeDeclaration",
			type: {
				nodeType: "Identifier",
				content: sliceOf(text.split("\n"), exported.position),
				position: exported.position,
			},
			position: exported.position,
		},
		new Set(),
		depth + 1,
	)
}

// The receiver a typed receiver's Type is. See `Receiver`.
function typedReceiver(type: common.Type | undefined): Receiver {
	if (type === undefined) {
		return "unknown"
	}

	if (builtinReceivers.has(type.type)) {
		return `builtin:${type.type}`
	}

	switch (type.type) {
		case "Refinement":
			return typedReceiver(type.base)
		case "Case":
			return `choice:${type.choice}`
		case "Record":
			return "record"
		case "UnionType": {
			let members = new Set(
				type.types.map((member) =>
					"type" in member ? typedReceiver(member) : "unknown",
				),
			)

			return members.size === 1 ? [...members][0]! : "unknown"
		}
		default:
			return "unknown"
	}
}

// Whether one value could reach both receivers.
function receiversMeet(left: Receiver, right: Receiver): boolean {
	return left === "unknown" || right === "unknown" || left === right
}

// The Method calls the typed tree records inside the span, each with the
// Namespace that answers it and its receiver.
function callsIn(
	program: common.typed.Program,
	span: common.Position,
): Array<{ member: string; namespace: string; receiver: Receiver }> {
	let calls: Array<{
		member: string
		namespace: string
		receiver: Receiver
	}> = []

	let visit = (node: unknown): void => {
		if (Array.isArray(node)) {
			node.forEach(visit)

			return
		}

		if (node === null || typeof node !== "object") {
			return
		}

		let record = node as Record<string, unknown>

		if (typeof record["type"] === "string" && !("nodeType" in record)) {
			return
		}

		if (
			record["nodeType"] === "MethodInvocation" &&
			isPosition(record["position"]) &&
			containsRange(span, record["position"])
		) {
			let invocation =
				record as unknown as common.typed.MethodInvocationNode
			let member = invocation.member.name

			calls.push({
				member,
				namespace: invocation.namespace.name,
				receiver: typedReceiver(invocation.base.type),
			})

			// A branch for a split Argument alone takes the receiver whole.
			for (let branch of invocation.dispatch ?? []) {
				calls.push({
					member,
					namespace: branch.namespaceName,
					receiver: typedReceiver(
						branch.memberType ?? invocation.base.type,
					),
				})
			}
		}

		for (let value of Object.values(record)) {
			visit(value)
		}
	}

	visit(program)

	return calls
}

// Whether a Namespace the move brings and one the destination reaches answer
// a Method of one name for one receiver. A call the Statement makes through a
// builtin Namespace counts too. Such a call would answer differently or become
// ambiguous. See "Moving a Declaration" in DEVELOPMENT.md.
function namespacesCollide(
	move: Move,
	target: Target,
	landingNamings: Array<Naming>,
): boolean {
	let workspace = move.context.workspace
	let program = target.program

	if (program === null) {
		return false
	}

	let unbound = new Set<unknown>(
		landingNamings.flatMap((naming) =>
			naming.entries.map((named) => named.entry),
		),
	)
	let resolutions = workspace.dependenciesOf(target.filePath)
	let present = [
		...program.implementation.nodes.flatMap((node) =>
			node.nodeType === "NamespaceDefinitionStatement"
				? [namespaceShape(workspace, target.filePath, program, node)]
				: [],
		),
		...(program.imports?.entries ?? []).flatMap((entry) => {
			let filePath = resolutions.get(entry.source.path)

			return unbound.has(entry) || filePath === undefined
				? []
				: namespacesBehind(workspace, filePath, entry.name.content)
		}),
	]

	// A Namespace the destination already reaches brings nothing new.
	let brought = move.brings.filter(
		(shape) => !present.some((there) => there.identity === shape.identity),
	)

	return present.some(
		(there) =>
			move.unbroughtCalls.some(
				(call) =>
					there.methods.has(call.member) &&
					receiversMeet(call.receiver, there.receiver),
			) ||
			brought.some(
				(shape) =>
					receiversMeet(shape.receiver, there.receiver) &&
					[...shape.methods].some((method) =>
						there.methods.has(method),
					),
			),
	)
}

// The file and name an identity is made of, or null for one the standard
// library or a nested Protocol holds, which no entry names.
function ownerOf(identity: string): { filePath: string; name: string } | null {
	let at = identity.lastIndexOf("#")
	let name = identity.slice(at + 1)

	if (at === -1 || name.includes("@")) {
		return null
	}

	return { filePath: identity.slice(0, at), name }
}

// See `ImplicitUse`. A Type is not entered: a Namespace's Type lists every
// Method, and the Protocols those provide are no use of anything.
function implicitUses(program: common.typed.Program): Array<ImplicitUse> {
	let uses: Array<ImplicitUse> = []

	let visit = (node: unknown, position: common.Position | null): void => {
		if (Array.isArray(node)) {
			for (let item of node) {
				visit(item, position)
			}

			return
		}

		if (node === null || typeof node !== "object") {
			return
		}

		let record = node as Record<string, unknown>

		if (typeof record["type"] === "string" && !("nodeType" in record)) {
			return
		}

		let here = isPosition(record["position"])
			? record["position"]
			: position

		if (here !== null) {
			for (let use of usesRecordedOn(record)) {
				uses.push({ position: here, ...use })
			}
		}

		for (let value of Object.values(record)) {
			visit(value, here)
		}
	}

	visit(program, null)

	return uses
}

// The fields the linker counts as uses of an import. See "Unused imports" in
// packages/compiler/src/modules/DEVELOPMENT.md.
function usesRecordedOn(record: Record<string, unknown>): Array<RecordedUse> {
	let uses: Array<RecordedUse> = []
	let namespace = record["namespace"] as { name?: unknown } | undefined
	let type = record["type"] as
		| { type?: unknown; choice?: unknown }
		| undefined

	if (
		record["nodeType"] === "MethodInvocation" &&
		typeof namespace?.name === "string"
	) {
		uses.push({ local: namespace.name, identity: null })

		let member = (record["member"] as { name: string }).name

		// A Protocol's body answers the call through the receiver's own
		// witness, which the call passes as `Self`.
		for (let conformance of record[
			"conformances"
		] as Array<common.Conformance>) {
			let provider =
				conformance.genericName === "Self" &&
				conformance.source.kind === "namespace"
					? conformance.source.providedMethods?.[member]
					: undefined

			if (provider !== undefined) {
				uses.push({ local: null, identity: provider })
			}
		}

		uses.push(...derivedUses(namespace.name, record["base"]))

		// A branch for a split Argument alone takes the receiver whole, which
		// its own record does not hold.
		let dispatch = record["dispatch"] as Array<common.DispatchCase> | null

		for (let branch of dispatch ?? []) {
			if (branch.memberType === null) {
				uses.push(...derivedUses(branch.namespaceName, record["base"]))
			}
		}
	}

	if (typeof record["namespaceName"] === "string") {
		uses.push({ local: record["namespaceName"], identity: null })
		uses.push(
			...derivedUses(record["namespaceName"], {
				type: record["memberType"] ?? undefined,
			}),
		)
	}

	if (record["kind"] === "namespace" && typeof record["name"] === "string") {
		uses.push({ local: record["name"], identity: null })
	}

	if (typeof record["providedBy"] === "string") {
		uses.push({ local: null, identity: record["providedBy"] })
	}

	if (
		record["nodeType"] === "CaseValue" &&
		record["choice"] === null &&
		type?.type === "Case" &&
		typeof type.choice === "string"
	) {
		uses.push({ local: null, identity: type.choice })
	}

	// A Match Handler, whose Case Matcher narrows `@` to the declared Choice
	// where that Choice is in scope.
	let matcher = record["matcher"] as
		| { type?: unknown; choice?: unknown }
		| undefined

	if (matcher?.type === "Case" && typeof matcher.choice === "string") {
		uses.push({ local: null, identity: matcher.choice })
	}

	return uses
}

// A Choice's derived Methods answer through a Namespace no source names, and
// need the Choice in scope. The receiver's Type says which Choice it is.
const derivedNamespaces = new Set([
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
])

function derivedUses(
	namespaceName: string,
	receiver: unknown,
): Array<RecordedUse> {
	if (!derivedNamespaces.has(namespaceName)) {
		return []
	}

	let type = (receiver as { type?: common.Type } | undefined)?.type
	let members = type?.type === "UnionType" ? type.types : [type]
	let choices = new Set(
		members.map((member) =>
			member !== undefined && "type" in member && member.type === "Case"
				? member.choice
				: null,
		),
	)

	let conformers =
		namespaceName === derivedPrintableNamespaceName
			? { conformers: true as const }
			: {}

	return [...choices].flatMap((choice) =>
		choice === null
			? []
			: [{ local: null, identity: choice, ...conformers }],
	)
}

function isPosition(value: unknown): value is common.Position {
	return (
		typeof value === "object" &&
		value !== null &&
		"start" in value &&
		"end" in value
	)
}

// The import entries the Statement reads, by name or by an implicit use, each
// with the file it names. Null refuses the move, where an entry names no file.
function importsRead(
	context: ImportContext,
	index: RenameIndex,
	uses: Array<ImplicitUse>,
	span: common.Position,
	declarations: Array<Declaration>,
): Array<ReadImport> | null {
	let workspace = context.workspace
	let resolutions = workspace.dependenciesOf(context.filePath)
	let read: Array<ReadImport> = []

	for (let entry of context.program.imports?.entries ?? []) {
		let local = entry.alias ?? entry.name
		let filePath = resolutions.get(entry.source.path) ?? null
		let binding =
			filePath === null
				? null
				: bindingOf(workspace, filePath, entry.name.content)
		let usesEntry = (use: ImplicitUse): boolean =>
			use.local === local.content ||
			(use.identity !== null &&
				binding !== null &&
				(binding.identities.has(use.identity) ||
					(use.conformers === true &&
						binding.targets.has(use.identity))))
		let named = declarations.some(
			(candidate) =>
				candidate.definition !== null &&
				isSamePosition(candidate.definition, local.position),
		)

		if (
			!named &&
			!uses.some(
				(use) => usesEntry(use) && containsRange(span, use.position),
			)
		) {
			continue
		}

		if (filePath === null || binding === null) {
			return null
		}

		read.push({
			entry,
			filePath,
			named,
			implicit: binding.implicit,
			keptHere:
				binding.reachedUnseen ||
				readOutside(index, local.position, span) ||
				uses.some(
					(use) =>
						usesEntry(use) && !containsRange(span, use.position),
				),
		})
	}

	return read
}

// What an entry binds, as the identities of the declarations behind its name,
// and of the Choices a Namespace it binds is written for. A Choice's derived
// Methods need the Choice in scope where the typed tree records no use of it,
// so `reachedUnseen` keeps its entry. So does an entry whose declaration is not
// found.
function bindingOf(
	workspace: ImportContext["workspace"],
	filePath: string,
	name: string,
): {
	identities: Set<string>
	targets: Set<string>
	implicit: boolean
	reachedUnseen: boolean
} {
	let identities = new Set<string>()
	let targets = new Set<string>()
	let implicit = false
	let reachedUnseen = false

	for (let exported of workspace.exportsOf(filePath)) {
		let text = workspace.sourceOf(exported.declaredIn)
		let program = workspace.programOf(exported.declaredIn)

		if (exported.name !== name || text === null || program === null) {
			continue
		}

		let declared = sliceOf(text.split("\n"), exported.position)

		identities.add(`${exported.declaredIn}#${declared}`)

		for (let node of program.implementation.nodes) {
			if (
				node.nodeType === "ChoiceDeclarationStatement" &&
				node.name.content === declared
			) {
				reachedUnseen = true
			}

			if (
				(node.nodeType === "ChoiceDeclarationStatement" ||
					node.nodeType === "ProtocolDeclarationStatement" ||
					node.nodeType === "NamespaceDefinitionStatement") &&
				node.name.content === declared
			) {
				implicit = true
			}

			if (
				node.nodeType === "NamespaceDefinitionStatement" &&
				node.name.content === declared &&
				node.targetType?.nodeType === "IdentifierTypeDeclaration"
			) {
				let target = choiceNamed(
					workspace,
					exported.declaredIn,
					program,
					node.targetType.type.content,
				)

				if (target !== null) {
					targets.add(target)
				}
			}
		}
	}

	return {
		identities,
		targets,
		implicit: implicit || identities.size === 0,
		reachedUnseen: reachedUnseen || identities.size === 0,
	}
}

// The identity of the Choice a name means in a Module, declared there or
// imported straight from its declaring Module.
function choiceNamed(
	workspace: ImportContext["workspace"],
	filePath: string,
	program: parser.Program,
	name: string,
): string | null {
	if (
		program.implementation.nodes.some(
			(node) =>
				node.nodeType === "ChoiceDeclarationStatement" &&
				node.name.content === name,
		)
	) {
		return `${filePath}#${name}`
	}

	let entry = program.imports?.entries.find(
		(candidate) => (candidate.alias ?? candidate.name).content === name,
	)
	let dependency =
		entry === undefined
			? undefined
			: workspace.dependenciesOf(filePath).get(entry.source.path)
	let declaring =
		dependency === undefined ? null : workspace.programOf(dependency)

	if (entry === undefined || dependency === undefined || declaring === null) {
		return null
	}

	return choiceNamed(workspace, dependency, declaring, entry.name.content)
}

// Whether anything outside the Statement reads the entry's local name.
function readOutside(
	index: RenameIndex,
	local: common.Position,
	span: common.Position,
): boolean {
	return index.some(
		(occurrence) =>
			occurrence.declaration.kind === "import" &&
			occurrence.declaration.definition !== null &&
			isSamePosition(occurrence.declaration.definition, local) &&
			!isSamePosition(occurrence.position, local) &&
			!containsRange(span, occurrence.position),
	)
}

// Whether the destination can see the Namespace a dispatch resolved to. Null
// refuses; otherwise the name to import, or null for a builtin Namespace, one
// the Statement carries, or one this file imports.
function namespaceReach(
	program: parser.Program,
	published: Map<string, string>,
	span: common.Position,
	declaration: Declaration,
): { imported: string | null } | null {
	if (declaration.builtin || declaration.definition === null) {
		return { imported: null }
	}

	let namespace = namespaceHolding(program, declaration.definition)

	if (namespace === null) {
		return { imported: null }
	}

	if (containsRange(span, namespace.position)) {
		return { imported: null }
	}

	return published.has(namespace.name.content)
		? { imported: namespace.name.content }
		: null
}

// The innermost Namespace around a Position, or null, as for an imported
// Method.
function namespaceHolding(
	program: parser.Program,
	position: common.Position,
): parser.NamespaceDefinitionStatementNode | null {
	let found: parser.NamespaceDefinitionStatementNode | null = null

	walk(program, (node) => {
		if (
			node.nodeType === "NamespaceDefinitionStatement" &&
			containsRange(node.position, position)
		) {
			found = node
		}
	})

	return found
}

// The kinds a Module binds by name. Members, properties, Methods and labels
// are reached through a Type instead.
function isLexical(kind: DeclarationKind): boolean {
	switch (kind) {
		case "member":
		case "property":
		case "method":
		case "staticMethod":
		case "label":
			return false
		default:
			return true
	}
}

// Whether anything outside the Statement, tests included, still reads the
// name, so this Module must import it back. Its export entry does not count.
function usedOutside(
	index: RenameIndex,
	definition: common.Position,
	moved: { span: common.Position; exportEntry: parser.ExportNode | null },
): boolean {
	let declaration = index.find((occurrence) =>
		isSamePosition(occurrence.position, definition),
	)?.declaration

	if (declaration === undefined) {
		return false
	}

	return index.some(
		(occurrence) =>
			occurrence.declaration === declaration &&
			!containsRange(moved.span, occurrence.position) &&
			(moved.exportEntry === null ||
				!isSamePosition(
					occurrence.position,
					moved.exportEntry.name.position,
				)),
	)
}

// The Statement's lines and the one blank line that would stop separating
// anything: a second in a row, or one against a brace.
function removalRange(
	lines: Array<string>,
	span: common.Position,
	block: common.Position,
): common.Position {
	let first = span.start.line
	let last = span.end.line
	let above = isBlank(lines, first - 1)

	if (above && (isBlank(lines, last + 1) || last + 1 >= block.end.line)) {
		first -= 1
	} else if (isBlank(lines, last + 1) && first - 1 <= block.start.line) {
		last += 1
	}

	return lineRange(lines, first, last)
}

// The name taken out of the export block, or the whole block, with its
// separating blank line, where it was the only name.
function unpublishEdit(
	lines: Array<string>,
	section: parser.ExportSectionNode,
	entry: parser.ExportNode,
): CodeActionEdit {
	if (section.entries.length > 1) {
		return removeMemberEdit(lines, entry.position)
	}

	return removeSectionEdit(lines, section.position)
}

// A whole Module block with the blank line separating it from the
// implementation.
function removeSectionEdit(
	lines: Array<string>,
	position: common.Position,
): CodeActionEdit {
	let first = position.start.line
	let last = position.end.line

	if (first > 1 && isBlank(lines, first - 1)) {
		first -= 1
	} else if (isBlank(lines, last + 1)) {
		last += 1
	}

	return { range: lineRange(lines, first, last), newText: "" }
}

// Takes entries out of a Module's import block and writes others into it, as
// edits that never overlap. See "Moving a Declaration" in DEVELOPMENT.md.
function rewriteImports(
	sourceText: string,
	program: parser.Program,
	removed: Array<parser.ImportNode>,
	added: Array<ImportEntry>,
): Array<ImportEdit> {
	let lines = sourceText.split("\n")
	let section = program.imports

	if (section === null || removed.length === 0) {
		return insertImportsEdits(sourceText, program, added)
	}

	if (
		added.length === 0 &&
		section.entries.every((entry) => removed.includes(entry))
	) {
		return [removeSectionEdit(lines, section.position)]
	}

	let edits: Array<ImportEdit> = []
	let left = added

	for (let group of section.groups) {
		let gone = group.entries.filter((entry) => removed.includes(entry))

		if (gone.length === 0) {
			continue
		}

		// `insertImportsEdits` writes into the first group of a Module.
		let receives =
			section.groups.find(
				(candidate) => candidate.source.path === group.source.path,
			) === group
		let incoming = receives
			? left.filter((entry) => entry.specifier === group.source.path)
			: []

		if (incoming.length > 0) {
			left = left.filter((entry) => !incoming.includes(entry))
			edits.push({
				range: (gone[0] as parser.ImportNode).position,
				newText: incoming.map(spellName).join(" "),
			})
			gone = gone.slice(1)
		} else if (gone.length === group.entries.length) {
			// A group sharing its line loses its span alone. A new group
			// written beside it then meets the deletion rather than landing
			// inside it.
			edits.push(
				opensItsLine(lines, group.position.start) &&
					closesItsLine(lines, group.position.end)
					? removeLinesEdit(lines, group.position)
					: { range: group.position, newText: "" },
			)

			continue
		}

		for (let entry of gone) {
			edits.push(removeLinesEdit(lines, entry.position))
		}
	}

	return [...edits, ...insertImportsEdits(sourceText, program, left)]
}

// Whole lines with the last one's line break, or, at the end of the file, the
// break before the first.
function lineRange(
	lines: Array<string>,
	first: number,
	last: number,
): common.Position {
	if (last >= lines.length) {
		let end = { line: last, column: lineAt(lines, last).length + 1 }

		// A deletion may not end past the document's end. Without a line
		// before, only the lines go.
		return first > 1
			? {
					start: {
						line: first - 1,
						column: lineAt(lines, first - 1).length + 1,
					},
					end,
				}
			: { start: { line: first, column: 1 }, end }
	}

	return {
		start: { line: first, column: 1 },
		end: { line: last + 1, column: 1 },
	}
}

function isBlank(lines: Array<string>, line: number): boolean {
	return (
		line >= 1 && line <= lines.length && lineAt(lines, line).trim() === ""
	)
}

// The other Modules in the document's directory, and a new one beside it.
function targetsFor(move: Move): Array<Target> {
	let workspace = move.context.workspace
	let directory = path.dirname(move.context.filePath)
	let targets: Array<Target> = []

	for (let candidate of [...workspace.knownFiles()].sort()) {
		if (
			candidate === move.context.filePath ||
			path.dirname(candidate) !== directory ||
			forwards(move, candidate)
		) {
			continue
		}

		let sourceText = workspace.sourceOf(candidate)
		let program = workspace.programOf(candidate)

		if (sourceText === null || program === null) {
			continue
		}

		targets.push({ filePath: candidate, sourceText, program })
	}

	// Named after the Declaration, and not offered where that file exists.
	let written = path.join(directory, `${move.name}.es`)

	if (workspace.sourceOf(written) === null) {
		targets.push({ filePath: written, sourceText: null, program: null })
	}

	return targets
}

// Whether a candidate forwards the name, which rules it out as a destination.
function forwards(move: Move, candidate: string): boolean {
	return move.namings.some(
		(naming) =>
			naming.filePath === candidate &&
			naming.entries.some((named) => named.section === "exports"),
	)
}

function moveEntry(move: Move, target: Target): CodeActionEntry | null {
	let specifier = relativeSpecifier(move.context.filePath, target.filePath)
	// The destination may already import the name, as when a helper moves
	// into its one reader; that import is dropped.
	let landingNamings = move.namings.filter(
		(naming) => naming.filePath === target.filePath,
	)
	let otherNamings = move.namings.filter(
		(naming) => naming.filePath !== target.filePath,
	)

	if (bindsPublishedName(move, target, landingNamings)) {
		return null
	}

	// The destination publishes it while anything still names it: another
	// Module, this file's body, or this file's export block.
	let publish =
		move.unpublish !== null || otherNamings.length > 0 || move.usedHere
	let imports = landingImports(move, target)

	if (
		imports === null ||
		readsUnderAnotherName(move, landingNamings) ||
		cycleMayFail(move, target, imports, landingNamings) ||
		namespacesCollide(move, target, landingNamings)
	) {
		return null
	}

	let landing = landingEdits(move, target, publish, imports, landingNamings)

	if (landing === null) {
		return null
	}

	let edits = [move.removal, ...landing]

	if (move.unpublish !== null) {
		edits.push(move.unpublish)
	}

	// This Module drops the imports only the Statement read, and imports the
	// Declaration back where it still reads it.
	edits.push(
		...rewriteImports(
			move.context.documentText,
			move.context.program,
			move.imports
				.filter((read) => !read.keptHere)
				.map((read) => read.entry),
			move.usedHere
				? [
						{
							name: move.alias ?? move.name,
							alias: move.alias === null ? null : move.name,
							specifier,
						},
					]
				: [],
		),
	)

	for (let naming of otherNamings) {
		edits.push(...retargetEdits(naming, target.filePath))
	}

	return {
		title: `Move '${move.name}' to ${
			target.sourceText === null ? "a new Module" : specifier
		}`,
		kind: "refactor.move",
		diagnosticCode: null,
		diagnosticPosition: null,
		// Where a Declaration belongs is the author's choice.
		isPreferred: false,
		edits,
	}
}

// Whether the destination already binds or publishes the name the Declaration
// is published under. Its importers would then read the destination's own.
function bindsPublishedName(
	move: Move,
	target: Target,
	landingNamings: Array<Naming>,
): boolean {
	let program = target.program
	let published = move.alias ?? move.name

	if (program === null || published === move.name) {
		return false
	}

	let dropped = new Set<unknown>(
		landingNamings.flatMap((naming) =>
			naming.entries.map((named) => named.entry),
		),
	)

	return (
		topLevelNames(program).has(published) ||
		(program.imports?.entries ?? []).some(
			(entry) =>
				!dropped.has(entry) &&
				(entry.alias ?? entry.name).content === published,
		) ||
		(program.exports?.entries ?? []).some(
			(entry) => (entry.alias ?? entry.name).content === published,
		)
	)
}

// Whether the destination imports it under a name other than its own. That
// entry goes, and the reads of the local name would name nothing.
function readsUnderAnotherName(
	move: Move,
	landingNamings: Array<Naming>,
): boolean {
	return landingNamings.some((naming) =>
		naming.entries.some(
			(named) =>
				named.section === "imports" &&
				(named.entry.alias ?? named.entry.name).content !== move.name,
		),
	)
}

// What a Module of the cycle imports from the other, by the name the other
// publishes and the name it reads.
type Crossing = Array<{ name: string; local: string }>

// Whether the move leaves this Module and the destination importing each
// other in a way that can fail. See "Moving a Declaration" in DEVELOPMENT.md.
function cycleMayFail(
	move: Move,
	target: Target,
	imports: Array<ImportEntry>,
	landingNamings: Array<Naming>,
): boolean {
	let workspace = move.context.workspace
	let source = move.context.filePath
	let unbound = new Set<unknown>(
		landingNamings.flatMap((naming) =>
			naming.entries.map((named) => named.entry),
		),
	)
	let dropped = new Set(
		move.imports.filter((read) => !read.keptHere).map((read) => read.entry),
	)
	let backToSource = relativeSpecifier(target.filePath, source)
	let towardsSource: Crossing = [
		...imports
			.filter((entry) => entry.specifier === backToSource)
			.map((entry) => ({
				name: entry.name,
				local: entry.alias ?? entry.name,
			})),
		...(target.program?.imports?.entries ?? [])
			.filter(
				(entry) =>
					!unbound.has(entry) &&
					workspace
						.dependenciesOf(target.filePath)
						.get(entry.source.path) === source,
			)
			.map(crossingOf),
	]
	let towardsTarget: Crossing = [
		...(move.usedHere
			? [{ name: move.alias ?? move.name, local: move.name }]
			: []),
		...(move.context.program.imports?.entries ?? [])
			.filter(
				(entry) =>
					!dropped.has(entry) &&
					workspace.dependenciesOf(source).get(entry.source.path) ===
						target.filePath,
			)
			.map(crossingOf),
	]

	if (towardsSource.length === 0 || towardsTarget.length === 0) {
		return false
	}

	let moved = move.typed.implementation.nodes.find((node) =>
		isSamePosition(node.position, move.statement.position),
	)
	let targetTyped =
		target.program === null ? null : workspace.enrichedOf(target.filePath)

	let statements = [
		...move.context.program.implementation.nodes.filter(
			(node) => node !== move.statement,
		),
		...(target.program?.implementation.nodes ?? []),
		move.statement,
	]

	// The Compiler refuses a Constant read across a cycle. A body may run
	// another Module's code only once that Module's body has run, and a cycle
	// does not say which body runs first.
	return (
		moved === undefined ||
		(target.program !== null && targetTyped === null) ||
		statements.some(
			(node) =>
				!isDeclaration(node) ||
				waitsForConstant(node, [move.context.program, target.program]),
		) ||
		towardsSource.some(({ name }) => !hoists(move.context.program, name)) ||
		towardsTarget.some(({ name }) =>
			name === (move.alias ?? move.name)
				? !isHoisted(move.statement)
				: !hoists(target.program, name),
		) ||
		runsOtherModule(
			bodyTimeRoots(
				move.typed.implementation.nodes.filter(
					(node) => node !== moved,
				),
			),
			towardsTarget,
			move,
			target,
		) ||
		runsOtherModule(
			bodyTimeRoots([
				...(targetTyped?.implementation.nodes ?? []),
				moved,
			]),
			towardsSource,
			move,
			target,
		)
	)
}

// Whether a Statement only declares. Any other top-level Statement of a cycle
// is the Warning `cyclic-side-effects`.
function isDeclaration(node: parser.ImplementationNode): boolean {
	switch (node.nodeType) {
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
		case "FunctionStatement":
		case "OverloadedFunctionStatement":
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
		case "ProtocolDeclarationStatement":
		case "NamespaceDefinitionStatement":
			return true
		default:
			return false
	}
}

// Whether a Namespace can not hoist, which leaves the other Module of a cycle
// unable to bind it. An unannotated static Property whose value names a
// Constant or a Variable of either Module waits for the Statement declaring
// it.
function waitsForConstant(
	node: parser.ImplementationNode,
	programs: Array<parser.Program | null>,
): boolean {
	if (node.nodeType !== "NamespaceDefinitionStatement") {
		return false
	}

	let constants = new Set(
		programs.flatMap((program) =>
			(program?.implementation.nodes ?? []).flatMap((statement) =>
				(statement.nodeType === "ConstantDeclarationStatement" ||
					statement.nodeType === "VariableDeclarationStatement") &&
				statement.name.nodeType === "Identifier"
					? [statement.name.content]
					: [],
			),
		),
	)
	let names = (child: ParserNode): true | undefined =>
		(child.nodeType === "Identifier" && constants.has(child.content)) ||
		findParserChild(child, names)
			? true
			: undefined

	return Object.values(node.properties).some(
		(property) =>
			property.type === null &&
			property.value !== null &&
			names(property.value) === true,
	)
}

function crossingOf(entry: parser.ImportNode): Crossing[number] {
	return {
		name: entry.name.content,
		local: (entry.alias ?? entry.name).content,
	}
}

// Whether the Module publishes the name as a Declaration of its own that
// hoists, which is anything but a Constant or a Variable.
function hoists(
	program: parser.Program | null,
	publishedName: string,
): boolean {
	let entry = program?.exports?.entries.find(
		(candidate) =>
			candidate.source === null &&
			(candidate.alias ?? candidate.name).content === publishedName,
	)
	let statement =
		entry === undefined
			? undefined
			: program?.implementation.nodes.find(
					(node) =>
						declarationOf(node)?.name.content ===
						entry.name.content,
				)

	return statement !== undefined && isHoisted(statement)
}

function isHoisted(node: parser.ImplementationNode): boolean {
	return (
		node.nodeType !== "ConstantDeclarationStatement" &&
		node.nodeType !== "VariableDeclarationStatement"
	)
}

// What runs while a Module body runs: every top-level Statement but a
// Declaration that hoists, and a Namespace's static Properties.
function bodyTimeRoots(
	nodes: Array<common.typed.ImplementationNode>,
): Array<common.typed.ExpressionNode | common.typed.ImplementationNode> {
	return nodes.flatMap((node) => {
		switch (node.nodeType) {
			case "FunctionStatement":
			case "TypeAliasStatement":
			case "ChoiceDeclarationStatement":
			case "ProtocolDeclarationStatement":
				return []
			case "NamespaceDefinitionStatement":
				return Object.values(node.properties).map(
					(property) => property.value,
				)
			default:
				return [node]
		}
	})
}

// Whether code run by a Module body reads a name from the other Module. A call
// into code either Module declares counts, since that code may read one.
function runsOtherModule(
	roots: Array<unknown>,
	crossing: Crossing,
	move: Move,
	target: Target,
): boolean {
	let other = new Set(crossing.map(({ local }) => local))
	let declared = new Set([
		move.name,
		...topLevelNames(move.context.program),
		...(target.program === null ? [] : topLevelNames(target.program)),
		...[move.context.program, target.program].flatMap((program) =>
			(program?.imports?.entries ?? []).map(
				(entry) => crossingOf(entry).local,
			),
		),
		...move.needed.map(({ local }) => local),
	])

	let runs = (node: unknown): boolean => {
		if (Array.isArray(node)) {
			return node.some(runs)
		}

		if (node === null || typeof node !== "object") {
			return false
		}

		let record = node as Record<string, unknown>

		if (typeof record["type"] === "string" && !("nodeType" in record)) {
			return false
		}

		let named =
			record["nodeType"] === "Identifier" &&
			typeof record["content"] === "string"
				? record["content"]
				: null
		let called =
			record["nodeType"] === "Lookup"
				? lookedUpNamespace(record)
				: isCallable(record["type"])
					? named
					: null

		return (
			(named !== null && other.has(named)) ||
			(called !== null && declared.has(called)) ||
			usesRecordedOn(record).some(
				({ local }) => local !== null && declared.has(local),
			) ||
			Object.values(record).some(runs)
		)
	}

	return roots.some(runs)
}

// The Namespace a Lookup reads a Method or a Function Property off, or null
// for any other Lookup.
function lookedUpNamespace(record: Record<string, unknown>): string | null {
	let base = record["base"] as common.typed.ExpressionNode

	return isCallable(record["type"]) &&
		base.nodeType === "Identifier" &&
		base.type.type === "Namespace"
		? base.content
		: null
}

function isCallable(type: unknown): boolean {
	let tag = (type as { type?: unknown } | undefined)?.type

	return (
		tag === "Function" ||
		tag === "StaticMethod" ||
		tag === "OverloadedStaticMethod"
	)
}

// What lands in the destination: the Statement, its export entry where
// needed, and the imports it reads through. The destination's own imports of
// the name go, since it now declares it.
function landingEdits(
	move: Move,
	target: Target,
	publish: boolean,
	imports: Array<ImportEntry>,
	landingNamings: Array<Naming>,
): Array<CodeActionEdit> | null {
	let sourceText = target.sourceText
	let program = target.program

	// A new or blank file gets a whole Program.
	if (sourceText === null || program === null || sourceText.trim() === "") {
		let start = { line: 1, column: 1 }
		let lines = (sourceText ?? "").split("\n")

		return [
			{
				range: {
					start,
					end:
						sourceText === null
							? start
							: {
									line: lines.length,
									column: (lines.at(-1) ?? "").length + 1,
								},
				},
				newText: moduleText(move, publish, imports),
				filePath: target.filePath,
				...(sourceText === null ? { createFile: true } : {}),
			},
		]
	}

	let section = program.implementation
	let lines = sourceText.split("\n")

	// The text must open with `implementation`, since every Program carries
	// an implementation section, written or not.
	if (
		sliceOf(lines, {
			start: section.position.start,
			end: {
				line: section.position.start.line,
				column:
					section.position.start.column +
					implementationKeyword.length,
			},
		}) !== implementationKeyword
	) {
		return null
	}

	// A blank line before it, unless the block is empty.
	let separator = section.nodes.length === 0 ? "" : "\n"
	let edits: Array<CodeActionEdit> = [
		{
			...insertBeforeClosingBrace(
				section.position.end,
				lines,
				`${separator}${move.text}\n`,
				"",
			),
			filePath: target.filePath,
		},
	]

	if (publish) {
		let edit = insertExportEdit(sourceText, program, {
			name: move.name,
			alias: move.alias,
			specifier: null,
		})

		if (edit !== null) {
			edits.push({ ...edit, filePath: target.filePath })
		}
	}

	let unbound = landingNamings.flatMap((naming) =>
		naming.entries.flatMap((named) =>
			named.section === "imports" ? [named.entry] : [],
		),
	)

	for (let edit of rewriteImports(sourceText, program, unbound, imports)) {
		edits.push({ ...edit, filePath: target.filePath })
	}

	return edits
}

// What the destination imports for the Statement: the names it reads that
// this Module publishes, and the entries it reads this Module's imports
// through. Null refuses the destination, where it binds one of those names to
// something else.
function landingImports(move: Move, target: Target): Array<ImportEntry> | null {
	let workspace = move.context.workspace
	let reads = [
		...move.needed.map(({ name, local }) => ({
			name,
			alias: local === name ? null : local,
			filePath: move.context.filePath,
			named: true,
			implicit: bindingOf(workspace, move.context.filePath, name)
				.implicit,
		})),
		...move.imports.map(({ entry, filePath, named, implicit }) => ({
			name: entry.name.content,
			alias: entry.alias?.content ?? null,
			filePath,
			named,
			implicit,
		})),
	]
	let program = target.program
	let declared = program === null ? new Set<string>() : topLevelNames(program)
	let resolutions = workspace.dependenciesOf(target.filePath)
	let imports: Array<ImportEntry> = []

	for (let read of reads) {
		let local = read.alias ?? read.name

		// The name comes from the destination itself, which needs no import
		// where it declares the name under the one the Statement writes.
		if (read.filePath === target.filePath) {
			if (
				(read.alias === null || !read.named) &&
				publishesOwn(program, read.name)
			) {
				continue
			}

			return null
		}

		// A use that writes no name is served under any name. A second entry
		// would make a Namespace's calls ambiguous, so only a name with no
		// implicit use gets one. An entry through a Module that forwards the
		// declaration binds it too.
		let identities = bindingOf(
			workspace,
			read.filePath,
			read.name,
		).identities
		let same = program?.imports?.entries.find((entry) => {
			let filePath = resolutions.get(entry.source.path)

			return (
				filePath !== undefined &&
				[
					...bindingOf(workspace, filePath, entry.name.content)
						.identities,
				].some((identity) => identities.has(identity))
			)
		})

		if (same !== undefined) {
			if (!read.named || (same.alias ?? same.name).content === local) {
				continue
			}

			if (read.implicit) {
				return null
			}
		}

		if (
			declared.has(local) ||
			program?.imports?.entries.some(
				(entry) => (entry.alias ?? entry.name).content === local,
			) === true
		) {
			return null
		}

		imports.push({
			name: read.name,
			alias: read.alias,
			specifier: relativeSpecifier(target.filePath, read.filePath),
		})
	}

	return imports
}

// Whether a Module declares the name and publishes it as itself.
function publishesOwn(program: parser.Program | null, name: string): boolean {
	return (
		program !== null &&
		topLevelNames(program).has(name) &&
		(program.exports?.entries ?? []).some(
			(entry) =>
				entry.source === null &&
				entry.alias === null &&
				entry.name.content === name,
		)
	)
}

function moduleText(
	move: Move,
	publish: boolean,
	imports: Array<ImportEntry>,
): string {
	let published = spellName({
		name: move.name,
		alias: move.alias,
		specifier: "",
	})
	let exported = publish ? `\nexport {\n\t${published}\n}\n` : ""
	let imported = imports.length === 0 ? "" : `${importBlock(imports, "")}\n`

	return `${imported}implementation {\n${move.text}\n}\n${exported}`
}

// Points another Module's entries at the destination. A group of only this
// name gets a new specifier, unless its block has a group for the destination
// already. Otherwise the entry moves to the destination's group.
function retargetEdits(
	naming: Naming,
	targetPath: string,
): Array<CodeActionEdit> {
	let specifier = relativeSpecifier(naming.filePath, targetPath)
	let lines = naming.sourceText.split("\n")
	let edits: Array<CodeActionEdit> = []

	for (let named of naming.entries) {
		let block =
			named.section === "imports"
				? naming.program.imports
				: naming.program.exports
		let whole = named.group.entries.length === 1

		if (
			whole &&
			!(block?.groups ?? []).some(
				(group) => group.source.path === specifier,
			)
		) {
			edits.push({
				range: named.group.source.position,
				newText: `"${specifier}"`,
				filePath: naming.filePath,
			})

			continue
		}

		// The entry names the Declaration by the name it is published under. A
		// group that goes takes its Comments along, and leaves one after it.
		let name = named.entry.name.content
		let alias = named.entry.alias?.content ?? null
		let comments = whole ? commentsInside(lines, named.group) : []
		let insertion =
			named.section === "imports"
				? insertImportEdit(
						naming.sourceText,
						naming.program,
						{ name, alias, specifier },
						comments,
					)
				: insertExportEdit(
						naming.sourceText,
						naming.program,
						{ name, alias, specifier },
						named.entry,
						comments,
					)

		if (insertion === null) {
			continue
		}

		edits.push({
			...(whole
				? removeLinesEdit(lines, named.group.position)
				: removeMemberEdit(lines, named.entry.position)),
			filePath: naming.filePath,
		})
		edits.push({ ...insertion, filePath: naming.filePath })
	}

	return edits
}

// The Comments written between a group's braces, each to the end of its line.
// None can stand on the line of its `}`, which it would hide.
function commentsInside(
	lines: Array<string>,
	group: parser.ImportGroupNode | parser.ExportGroupNode,
): Array<string> {
	let opening = group.source.position.end
	let comments: Array<string> = []

	for (let line = opening.line; line < group.position.end.line; line++) {
		let text = lineAt(lines, line)
		let at = text.indexOf(
			"§",
			line === opening.line ? opening.column - 1 : 0,
		)

		if (at !== -1) {
			comments.push(text.slice(at).trimEnd())
		}
	}

	return comments
}

// Every other Module that named it in an entry, re-exports included, found
// through this file's dependents.
function namingsOf(context: ImportContext, name: string): Array<Naming> {
	let workspace = context.workspace
	let found: Array<Naming> = []

	for (let dependentPath of workspace.dependentsOf(context.filePath).sort()) {
		if (dependentPath === context.filePath) {
			continue
		}

		let sourceText = workspace.sourceOf(dependentPath)
		let program = workspace.programOf(dependentPath)

		if (sourceText === null || program === null) {
			continue
		}

		let resolutions = workspace.dependenciesOf(dependentPath)
		let entries: Array<NamedEntry> = []

		for (let group of program.imports?.groups ?? []) {
			if (resolutions.get(group.source.path) !== context.filePath) {
				continue
			}

			for (let entry of group.entries) {
				if (entry.name.content === name) {
					entries.push({ section: "imports", group, entry })
				}
			}
		}

		for (let group of program.exports?.groups ?? []) {
			if (resolutions.get(group.source.path) !== context.filePath) {
				continue
			}

			for (let entry of group.entries) {
				if (entry.name.content === name) {
					entries.push({ section: "exports", group, entry })
				}
			}
		}

		if (entries.length > 0) {
			found.push({
				filePath: dependentPath,
				sourceText,
				program,
				entries,
			})
		}
	}

	return found
}
