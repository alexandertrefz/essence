import { builtinProtocols } from "@essence-lang/compiler/enricher/builtins"
import {
	forEachParserChild,
	type ParserNode,
} from "@essence-lang/compiler/visitor"
import type { common, parser } from "@essence-lang/interfaces"

import { libraryFiles } from "./library"
import { contains, sameStart } from "./positions"
import {
	buildRenameIndex,
	occurrenceAt,
	protocolIdentityKey,
	type RenameIndex,
} from "./rename"
import type { Workspace, WorkspaceDefinition } from "./workspace"

// Which Namespaces conform to a Protocol and which Protocols extend it, over the
// workspace and the standard library. See "Conformances" in DEVELOPMENT.md.

type ConformerNode =
	| parser.ProtocolDeclarationStatementNode
	| parser.NamespaceDefinitionStatementNode

// A Protocol or a Namespace, where it is declared.
export type Conformer<Node extends ConformerNode = ConformerNode> = {
	node: Node
	file: ConformanceFile
}

type Protocol = Conformer<parser.ProtocolDeclarationStatementNode>
type Namespace = Conformer<parser.NamespaceDefinitionStatementNode>

type ConformanceFile = {
	filePath: string
	program: parser.Program
	isLibrary: boolean
	protocols: Array<Protocol>
	namespaces: Array<Namespace>
	// Built where the file declares a Protocol a clause in it may name.
	index: RenameIndex | null
}

// Every file a request reads, the library's behind the workspace's.
export type Conformances = {
	files: Map<string, ConformanceFile>
	workspace: Workspace
}

// What a place names: a Protocol, or one member of it.
type ProtocolPlace = { protocol: Protocol; member: string | null }

// The file asked from is read as the request parsed it, where it is open. It may
// stand outside the workspace folders, or be a library source with edits.
export function conformancesAround(
	workspace: Workspace,
	origin: { filePath: string; program: parser.Program | null },
): Conformances {
	let files = new Map<string, ConformanceFile>()
	let library = libraryFiles()
	let libraryPaths = new Set(library.map(({ filePath }) => filePath))
	let add = (filePath: string, program: parser.Program | null) => {
		if (program !== null) {
			files.set(
				filePath,
				conformanceFile(filePath, program, libraryPaths.has(filePath)),
			)
		}
	}

	for (let filePath of new Set([
		...workspace.knownFiles(),
		...workspace.componentOf(origin.filePath),
	])) {
		add(filePath, workspace.programOf(filePath))
	}

	for (let { filePath, program } of library) {
		add(filePath, program)
	}

	add(origin.filePath, origin.program)

	return { files, workspace }
}

// Where the Protocol under the cursor is fulfilled: the Namespaces that conform
// to it, or the members that answer the one the cursor is on.
export function findImplementations(
	conformances: Conformances,
	filePath: string,
	cursor: common.Cursor,
): Array<WorkspaceDefinition> {
	let place = protocolPlaceAt(conformances, filePath, cursor)

	if (place === null) {
		return []
	}

	let { protocol, member } = place
	let extending = extendersOf(conformances, protocol)
	let conformers = [...conformances.files.values()].flatMap((file) =>
		file.namespaces.filter((namespace) =>
			directProtocols(conformances, namespace).some((each) =>
				extending.has(each),
			),
		),
	)

	if (member === null) {
		return conformers.map(definitionOf)
	}

	// The body a Protocol provides answers for every conformer that writes none.
	return [
		...[...extending].flatMap(({ node, file }) =>
			providedNames(node, member).map(({ position }) => ({
				filePath: file.filePath,
				position,
			})),
		),
		...conformers.flatMap(({ node, file }) => {
			let name =
				memberOf(node.methods, member)?.name ??
				node.associatedTypes.find(({ name }) => name.content === member)
					?.name

			return name === undefined
				? []
				: [{ filePath: file.filePath, position: name.position }]
		}),
	]
}

// The Protocol or the Namespace under the cursor, where a Type Hierarchy starts.
export function findHierarchyRoot(
	conformances: Conformances,
	filePath: string,
	cursor: common.Cursor,
): Conformer | null {
	let place = protocolPlaceAt(conformances, filePath, cursor)

	if (place !== null) {
		return place.member === null ? place.protocol : null
	}

	return namespaceUnder(conformances, filePath, cursor)
}

// The Protocol or the Namespace whose name is declared at this place, which is
// how a Type Hierarchy names one it showed.
export function conformerAt(
	{ files }: Conformances,
	filePath: string,
	cursor: common.Cursor,
): Conformer | null {
	let file = files.get(filePath)

	return (
		[...(file?.protocols ?? []), ...(file?.namespaces ?? [])].find(
			({ node }) => contains(node.name.position, cursor),
		) ?? null
	)
}

// What the `is` list of a declaration names, each once.
export function findSupertypes(
	conformances: Conformances,
	conformer: Conformer,
): Array<Conformer> {
	return [...new Set(directProtocols(conformances, conformer))]
}

// What names this Protocol in its `is` list: the Protocols that extend it, then
// the Namespaces that conform to it. Nothing names a Namespace there.
export function findSubtypes(
	conformances: Conformances,
	conformer: Conformer,
): Array<Conformer> {
	let files = [...conformances.files.values()]

	return [
		...files.flatMap((file) => file.protocols),
		...files.flatMap((file) => file.namespaces),
	].filter((candidate) =>
		directProtocols(conformances, candidate).some(
			(protocol) => protocol === conformer,
		),
	)
}

function definitionOf({ node, file }: Conformer): WorkspaceDefinition {
	return { filePath: file.filePath, position: node.name.position }
}

// The Protocols a declaration's `is` list names.
function directProtocols(
	conformances: Conformances,
	{ node, file }: Conformer,
): Array<Protocol> {
	return node.conformsTo.flatMap(({ protocol }) => {
		let found = protocolNamed(conformances, file, protocol)

		return found === null ? [] : [found]
	})
}

// The Protocol and every one that extends it, however far. A Namespace that
// conforms to one of them conforms to it.
function extendersOf(
	conformances: Conformances,
	protocol: Protocol,
): Set<Protocol> {
	let all = [...conformances.files.values()].flatMap((file) => file.protocols)
	let found = new Set([protocol])

	for (let each of found) {
		for (let candidate of all) {
			if (directProtocols(conformances, candidate).includes(each)) {
				found.add(candidate)
			}
		}
	}

	return found
}

/***********************/
/* What a place names  */
/***********************/

function protocolPlaceAt(
	conformances: Conformances,
	filePath: string,
	cursor: common.Cursor,
): ProtocolPlace | null {
	let { workspace } = conformances
	let file = conformances.files.get(filePath)

	if (file === undefined) {
		return null
	}

	let declared = memberPlaceAt(file, cursor)

	if (declared !== null) {
		return declared
	}

	// A call on a bounded value leads to the member it is bound to.
	let symbol = file.isLibrary ? null : workspace.symbolAt(filePath, cursor)

	if (symbol?.filePath != null && symbol.definition !== null) {
		let declaring = conformances.files.get(symbol.filePath)
		let { definition } = symbol
		let place =
			declaring === undefined
				? null
				: (memberPlaceAt(declaring, definition.start) ??
					protocolPlace(protocolAt(declaring, definition)))

		if (place !== null) {
			return place
		}
	}

	// The library's members have no symbol, and the index names their Protocol.
	let external = workspace
		.indexOf(filePath)
		?.externalMembers.find(
			(reference) =>
				reference.protocol === true &&
				contains(reference.position, cursor),
		)

	if (external !== undefined) {
		return placeInLibrary(
			conformances,
			protocolIdentityKey(external.namespaceName),
			external.memberName,
		)
	}

	let index = workspace.indexOf(filePath)?.index ?? indexOf(file)
	let occurrence = occurrenceAt(index, cursor)

	return occurrence === null
		? null
		: protocolPlace(
				protocolNamed(conformances, file, {
					content: occurrence.name,
					position: occurrence.position,
				}),
			)
}

// A Type and the Namespace of its name are one export. So a name that leads to
// the Type means the Namespace beside it as well.
function namespaceUnder(
	conformances: Conformances,
	filePath: string,
	cursor: common.Cursor,
): Namespace | null {
	let { files, workspace } = conformances
	let file = files.get(filePath)

	if (file === undefined) {
		return null
	}

	let written = conformerAt(conformances, filePath, cursor)

	if (written?.node.nodeType === "NamespaceDefinitionStatement") {
		return written as Namespace
	}

	let named = (declaring: ConformanceFile | undefined, name: string) =>
		declaring?.namespaces.find(({ node }) => node.name.content === name) ??
		null
	let symbol = file.isLibrary ? null : workspace.symbolAt(filePath, cursor)

	if (
		symbol?.filePath != null &&
		(symbol.kind === "type" || symbol.kind === "namespace")
	) {
		return named(files.get(symbol.filePath), symbol.name)
	}

	let index = workspace.indexOf(filePath)?.index ?? indexOf(file)
	let occurrence = occurrenceAt(index, cursor)

	if (
		occurrence === null ||
		!["type", "namespace", "import"].includes(occurrence.declaration.kind)
	) {
		return null
	}

	// A builtin or an import of the library, under the name it has there.
	let entry = file.program.imports?.entries.find(
		({ name, alias }) => (alias ?? name).content === occurrence.name,
	)
	let name = entry?.name.content ?? occurrence.name

	for (let library of files.values()) {
		let found = library.isLibrary ? named(library, name) : null

		if (found !== null) {
			return found
		}
	}

	return null
}

function protocolPlace(protocol: Protocol | null): ProtocolPlace | null {
	return protocol === null ? null : { protocol, member: null }
}

// The member whose name is declared here in a Protocol's body.
function memberPlaceAt(
	file: ConformanceFile,
	cursor: common.Cursor,
): ProtocolPlace | null {
	for (let protocol of file.protocols) {
		let { methods, associatedTypes } = protocol.node
		let member = [...Object.values(methods), ...associatedTypes].find(
			({ name }) => contains(name.position, cursor),
		)

		if (member !== undefined) {
			return { protocol, member: member.name.content }
		}
	}

	return null
}

// A member of a library Protocol, or of one it extends. A call is bound to the
// Protocol its bound names, which may only inherit the member.
function placeInLibrary(
	conformances: Conformances,
	name: string,
	member: string,
): ProtocolPlace | null {
	let pending = [libraryProtocol(conformances, name)]

	for (let protocol of pending) {
		if (protocol === null) {
			continue
		}

		if (memberOf(protocol.node.methods, member) !== undefined) {
			return { protocol, member }
		}

		pending.push(...directProtocols(conformances, protocol))
	}

	return null
}

// The Protocol a name written in this file means: one the file declares, one it
// imports under that name, or a builtin.
function protocolNamed(
	conformances: Conformances,
	file: ConformanceFile,
	{ content, position }: Pick<parser.IdentifierNode, "content" | "position">,
): Protocol | null {
	if (file.protocols.some(({ node }) => node.name.content === content)) {
		let definition = occurrenceAt(indexOf(file), position.start)
			?.declaration.definition

		// A Protocol in another body does not shadow the name here.
		if (definition != null) {
			return protocolAt(file, definition)
		}
	}

	if (file.isLibrary) {
		return libraryProtocol(conformances, content)
	}

	let entry = file.program.imports?.entries.find(
		({ name, alias }) => (alias ?? name).content === content,
	)

	if (entry === undefined) {
		return Object.hasOwn(builtinProtocols(), content)
			? libraryProtocol(conformances, content)
			: null
	}

	let { workspace } = conformances
	let dependency = workspace
		.dependenciesOf(file.filePath)
		.get(entry.source.path)

	if (dependency === undefined) {
		return libraryProtocol(conformances, entry.name.content)
	}

	let exported = workspace
		.exportsOf(dependency)
		.find(({ name }) => name === entry.name.content)
	let declaring =
		exported === undefined
			? undefined
			: conformances.files.get(exported.declaredIn)

	return exported === undefined || declaring === undefined
		? null
		: protocolAt(declaring, exported.position)
}

// No two library files declare a Protocol of one name.
function libraryProtocol(
	{ files }: Conformances,
	name: string,
): Protocol | null {
	for (let file of files.values()) {
		let found = file.isLibrary
			? file.protocols.find(({ node }) => node.name.content === name)
			: undefined

		if (found !== undefined) {
			return found
		}
	}

	return null
}

function protocolAt(
	file: ConformanceFile,
	position: common.Position,
): Protocol | null {
	return (
		file.protocols.find(({ node }) =>
			sameStart(node.name.position, position),
		) ?? null
	)
}

/*************/
/* The files */
/*************/

// Names and bodies are all that is read here, so nothing is enriched.
function indexOf(file: ConformanceFile): RenameIndex {
	file.index ??= buildRenameIndex(file.program)

	return file.index
}

const readFiles = new WeakMap<parser.Program, ConformanceFile>()

function conformanceFile(
	filePath: string,
	program: parser.Program,
	isLibrary: boolean,
): ConformanceFile {
	let known = readFiles.get(program)

	if (known !== undefined) {
		return known
	}

	let file: ConformanceFile = {
		filePath,
		program,
		isLibrary,
		protocols: [],
		namespaces: [],
		index: null,
	}
	let visit = (node: ParserNode) => {
		if (node.nodeType === "ProtocolDeclarationStatement") {
			file.protocols.push({ node, file })
		} else if (node.nodeType === "NamespaceDefinitionStatement") {
			file.namespaces.push({ node, file })
		}

		forEachParserChild(node, visit)
	}

	visit(program)
	readFiles.set(program, file)

	return file
}

// `Object.hasOwn`, so `toString` is not read off the prototype.
function memberOf<Member>(
	members: Record<string, Member>,
	name: string,
): Member | undefined {
	return Object.hasOwn(members, name) ? members[name] : undefined
}

// The name of the member where the Protocol writes a body for it.
function providedNames(
	{ methods }: parser.ProtocolDeclarationStatementNode,
	name: string,
): Array<parser.IdentifierNode> {
	let member = memberOf(methods, name)

	if (member === undefined) {
		return []
	}

	let signatures =
		"signatures" in member ? member.signatures : [member.signature]

	return signatures.some(({ body }) => body !== null) ? [member.name] : []
}
