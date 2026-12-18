import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { unappliedIdentity } from "../helpers/appliedProtocols"
import { composedParts } from "../helpers/composedIdentity"
import {
	choiceCarried,
	describeType,
	displayProtocolName,
	namespaceHead,
	namespaceWhere,
	specifierTo,
} from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { flattenUnionMembers, genericNamesMentioned } from "../types/walks"
import { refusedBound, resolveWrittenBounds } from "./bounds"
import { libraryNames } from "./builtins"
import { type Enrichment } from "./enrichment"
import { resolveClauseProtocol } from "./protocolArguments"
import { declaredChoiceGenerics, describeProtocol } from "./resolvers"
import { inLibraryLoad, modulePathOf } from "./scope"

// Where a Type belongs, which decides who may declare its conformances. A
// `modulePath` of null is a Module that forwards the name from another.
// See "The orphan rule" in packages/compiler/src/modules/DEVELOPMENT.md.
type TypeHome =
	| { kind: "here" }
	| { kind: "module"; modulePath: string | null }
	| { kind: "library" }
	| { kind: "nowhere" }

const here: TypeHome = { kind: "here" }
const library: TypeHome = { kind: "library" }
const nowhere: TypeHome = { kind: "nowhere" }
// A named Type no name here binds was declared in some other Module.
const elsewhere: TypeHome = { kind: "module", modulePath: null }

// Refuses each `is` clause whose Protocol this Module does not declare, on a
// Namespace whose target belongs to another Module or to none. The standard
// library is the Prelude, so its own load is exempt.
export function reportOrphanConformances(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	enrichment: Enrichment,
): void {
	if (namespaceType.targetType === null) {
		return
	}

	for (let clause of node.conformsTo) {
		let protocol = resolveClauseProtocol(node, clause, enrichment)
		let orphan =
			protocol === null
				? undefined
				: orphanedProtocol(node, protocol, enrichment)

		if (protocol !== null && orphan !== undefined) {
			reportOrphan(
				clause,
				node,
				namespaceType.targetType,
				orphan.home,
				{ foreign: orphan.foreign, written: protocol.identity },
				enrichment,
			)
		}
	}
}

// The Protocol a clause naming `protocol` conforms the target to that neither
// this Module nor the target's declares, with the target's home. Such a clause
// grants nothing, so no use meets a second conformance.
export function orphanedProtocol(
	node: parser.NamespaceDefinitionStatementNode,
	protocol: common.ProtocolType,
	enrichment: Enrichment,
): { foreign: string; home: Exclude<TypeHome, { kind: "here" }> } | undefined {
	let { scope } = enrichment

	if (node.targetType === null || isLibrarySource(scope)) {
		return undefined
	}

	let home = writtenTargetHome(node, enrichment)
	// Conforming to a Protocol conforms to each it extends, so each answers.
	let foreign = [protocol.identity, ...(protocol.conformsTo ?? [])].find(
		(identity) => !protocolDeclaredHere(identity, scope),
	)

	return home === null || home.kind === "here" || foreign === undefined
		? undefined
		: { foreign, home }
}

// How the target is written: one of the Namespace's Type Parameters, a shape
// written in place, or a name.
type TargetForm = "parameter" | "shape" | "name"

// `foreign` is the Protocol neither Module declares: the one the clause
// names, or one that Protocol extends.
function reportOrphan(
	clause: parser.ConformanceClauseNode,
	node: parser.NamespaceDefinitionStatementNode,
	target: common.Type,
	home: Exclude<TypeHome, { kind: "here" }>,
	protocols: { foreign: string; written: string },
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let targetNode = node.targetType!
	let form = targetForm(node, targetNode)
	let shown = describeType(target)
	let protocolIdentity = protocols.foreign
	let protocol = describeProtocol(protocolIdentity, scope)
	let written = describeProtocol(protocols.written, scope)
	let remedy = {
		parameter: ["Make the Namespace's target a Type this Module declares."],
		shape: [aliasHelp(target)],
		name: [
			`Wrap ${shown} in a Record or Choice of this Module, or drop 'is ${written}' and keep its Methods as plain Methods.`,
		],
		// An alias of a Union with a foreign member is no more this Module's.
	}[form === "shape" && target.kind === "Union" ? "name" : form]
	// No Module of the reader's may declare it, so only the remedy is a Help.
	let library =
		home.kind !== "module" && protocolModulePath(protocolIdentity) === null

	enrichment.diagnostics.reportError(
		"A conformance may only be declared beside its Type or its Protocol",
		clause.position,
		{
			code: "orphan-conformance",
			labels: [
				primary(
					clause.position,
					`neither ${shown} nor '${protocol}' is declared in this Module`,
				),
				secondary(
					targetNode.position,
					form === "parameter"
						? "a Type Parameter stands for every Type"
						: homeLabel(home, shown, scope),
				),
			],
			notes: [
				...(protocols.written === protocols.foreign
					? []
					: [
							`'${written}' extends '${protocol}', so a conformance to it is one to '${protocol}' as well.`,
						]),
				"A conformance travels with its Type to every Module that uses it, so a Type has at most one for each Protocol.",
				...(library ? [libraryOnlyNote(home, target, protocol)] : []),
			],
			helps: library
				? remedy
				: [
						homesHelp(
							home,
							shown,
							protocolIdentity,
							protocol,
							scope,
						),
						...remedy.map(
							(help) =>
								`Or ${help[0].toLowerCase()}${help.slice(1)}`,
						),
					],
		},
	)
}

// Why only the standard library may declare a conformance to one of its own
// Protocols. A Union is this Module's only where each member is.
function libraryOnlyNote(
	home: TypeHome,
	type: common.Type,
	protocol: string,
): string {
	let shown = describeType(type)
	let only = `Only the standard library may make ${shown} conform to '${protocol}'`

	if (home.kind === "library") {
		return `${only}, since it declares both.`
	}

	return type.kind === "Union"
		? `${only}, since it declares the Protocol and ${shown} holds a member this Module does not declare.`
		: `${only}, since it declares the Protocol and no Module declares ${shown}.`
}

function targetForm(
	node: parser.NamespaceDefinitionStatementNode,
	written: parser.TypeDeclarationNode,
): TargetForm {
	let head =
		written.nodeType === "GenericTypeDeclaration"
			? written.baseType
			: written

	// A box belongs to its Protocol's Module, as a named Type does to its own,
	// so an alias of one is no more this Module's.
	if (head.nodeType === "ExistentialTypeDeclaration") {
		return "name"
	}

	if (head.nodeType !== "IdentifierTypeDeclaration") {
		return "shape"
	}

	let name = head.type.content

	return node.generics.some((generic) => generic.name.content === name)
		? "parameter"
		: "name"
}

function homeLabel(
	home: Exclude<TypeHome, { kind: "here" }>,
	shown: string,
	scope: enricher.Scope,
): string {
	switch (home.kind) {
		case "module":
			return home.modulePath === null
				? `${declaredName(shown)} is declared in another Module`
				: `${declaredName(shown)} is declared in ${moduleSpecifier(home.modulePath, scope)}`
		case "library":
			return `${declaredName(shown)} is declared in the standard library`
		case "nowhere":
			return `${shown} belongs to no single Module`
	}
}

// Names the two Modules that may declare the conformance: the Type's and the
// Protocol's. A Type that belongs to no Module, or to the standard library,
// leaves only the Protocol's, which the caller makes sure is a reader's.
function homesHelp(
	home: Exclude<TypeHome, { kind: "here" }>,
	shown: string,
	protocolIdentity: string,
	protocol: string,
	scope: enricher.Scope,
): string {
	let protocolPath = protocolModulePath(protocolIdentity)
	let protocolHome =
		protocolPath === null
			? `the standard library, which declares '${protocol}'`
			: `${moduleSpecifier(protocolPath, scope)}, which declares '${protocol}'`

	switch (home.kind) {
		case "module":
			return home.modulePath === null
				? `Declare it in the Module that declares ${declaredName(shown)}, or in ${protocolHome}.`
				: `Declare it in ${moduleSpecifier(home.modulePath, scope)}, which declares ${declaredName(shown)}, or in ${protocolHome}.`
		case "library":
		case "nowhere":
			return `Declare it in ${protocolHome}.`
	}
}

// What to say of a missing conformance this Module may not declare, since
// neither the Type nor the Protocol is its own. The Namespace is spelled as
// the Module it belongs in declares the Types and the Protocols.
export function conformanceElsewhere(
	culprit: common.Type,
	protocolIdentity: string,
	printsNames: boolean,
	scope: enricher.Scope,
): { notes: Array<string>; helps: Array<string> } | null {
	let home = typeHome(culprit, scope)

	if (home.kind === "here" || protocolDeclaredHere(protocolIdentity, scope)) {
		return null
	}

	let where = namespaceWhere(culprit, (choice) =>
		declaredChoiceGenerics(choice, scope),
	)
	let shown = describeType(culprit)
	let protocol = describeProtocol(protocolIdentity, scope)
	let protocolPath = protocolModulePath(protocolIdentity)
	let alias = home.kind === "nowhere" ? aliasNaming(culprit, scope) : null

	// A Type Alias here names the shape already, so the alias may conform.
	if (alias !== null) {
		return {
			notes: [],
			helps: [
				`Declare a Namespace 'for ${alias} is ${displayProtocolName(protocolIdentity)}${where}'.`,
			],
		}
	}

	let declaration = `${namespaceHead(culprit)} is ${displayProtocolName(protocolIdentity)}${where}`
	let aside = printsNames
		? " Its body may be empty, since a Choice whose Cases carry no payload prints as their names."
		: ""
	let declare = (place: string) =>
		`Declare a Namespace '${declaration}' in ${place}.${aside}`

	if (home.kind === "module") {
		return {
			notes: [],
			helps: [
				declare(
					home.modulePath === null
						? `the Module that declares ${declaredName(shown)}`
						: `${moduleSpecifier(home.modulePath, scope)}, which declares ${declaredName(shown)}`,
				),
			],
		}
	}

	// Only a shape or a Function Type is this Module's under an alias of it.
	let fallback =
		home.kind === "nowhere" &&
		(culprit.kind === "Record" || culprit.kind === "Function")
			? aliasHelp(culprit)
			: `Wrap ${shown} in a Record or Choice of this Module, and make that conform.`

	return protocolPath === null
		? {
				notes: [libraryOnlyNote(home, culprit, protocol)],
				helps: [fallback],
			}
		: {
				notes: [],
				helps: [
					declare(
						`${moduleSpecifier(protocolPath, scope)}, which declares '${protocol}'`,
					),
					`Or ${fallback[0].toLowerCase()}${fallback.slice(1)}`,
				],
			}
}

// Asks for an alias of this Module for a shape or a Function Type, which may
// then conform. It declares the Type Parameters the Type mentions.
function aliasHelp(type: common.Type): string {
	let parameters = [...genericNamesMentioned(type)]
	let generics = parameters.length === 0 ? "" : `<${parameters.join(", ")}>`

	return `Write 'type …${generics} = ${describeType(type)}' in this Module, and make the alias conform.`
}

// The name of a Type Alias this Program declares for a Function Type or a
// Record shape, or null. A Type Alias leaves no trace on the Types it names.
function aliasNaming(
	culprit: common.Type,
	scope: enricher.Scope,
): string | null {
	if (culprit.kind !== "Function" && culprit.kind !== "Record") {
		return null
	}

	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		for (let [name, type] of Object.entries(current.types)) {
			if (
				type.kind === culprit.kind &&
				matchesType(type, culprit) &&
				matchesType(culprit, type) &&
				homeOfName(name, scope, new Set())?.kind === "here"
			) {
				return name
			}
		}
	}

	return null
}

// Where a Namespace's written target belongs, or null where the target did
// not resolve. A Type Parameter stands for every Type, so it belongs nowhere.
function writtenTargetHome(
	node: parser.NamespaceDefinitionStatementNode,
	enrichment: Enrichment,
): TypeHome | null {
	let parameters = new Set(
		node.generics.map((generic) => generic.name.content),
	)

	return node.targetType === null
		? null
		: writtenHome(node.targetType, parameters, enrichment)
}

function writtenHome(
	written: parser.TypeDeclarationNode,
	parameters: ReadonlySet<string>,
	enrichment: Enrichment,
): TypeHome | null {
	let { scope } = enrichment

	let head =
		written.nodeType === "GenericTypeDeclaration"
			? written.baseType
			: written

	switch (head.nodeType) {
		case "IdentifierTypeDeclaration":
			return parameters.has(head.type.content)
				? nowhere
				: homeOfName(head.type.content, scope, new Set())
		case "UnionTypeDeclaration":
			return unionHome(
				head.types.map((member) =>
					writtenHome(member, parameters, enrichment),
				),
			)
		case "ExistentialTypeDeclaration": {
			let constraint = resolveWrittenBounds(
				head.protocols,
				enrichment,
				"silent",
			)

			return constraint === null || constraint === refusedBound
				? null
				: boxHome(constraint, scope)
		}
		default:
			return nowhere
	}
}

// A box belongs where its Protocol is declared, so `for any Shape` is the
// Module of `Shape`. A box of Protocols from several Modules belongs to none.
function boxHome(constraint: string, scope: enricher.Scope): TypeHome {
	let homes = (composedParts(constraint) ?? [constraint]).map(
		(part): TypeHome => {
			let identity = unappliedIdentity(part)
			let modulePath = protocolModulePath(identity)

			return protocolDeclaredHere(identity, scope)
				? here
				: modulePath === null
					? library
					: { kind: "module", modulePath }
		},
	)
	let first = homes[0]!
	let same = (home: TypeHome): boolean =>
		home.kind === first.kind &&
		(home.kind !== "module" ||
			(first.kind === "module" && home.modulePath === first.modulePath))

	return homes.every(same) ? first : nowhere
}

// Where a resolved Type belongs, as a Help about a missing conformance asks.
function typeHome(type: common.Type, scope: enricher.Scope): TypeHome {
	return resolvedHome(type, scope, new Set()) ?? nowhere
}

// A Union belongs here where every member does. One that mixes Modules
// belongs to none of them.
function unionHome(members: Array<TypeHome | null>): TypeHome | null {
	if (members.some((member) => member === null)) {
		return null
	}

	return members.every((member) => member?.kind === "here") ? here : nowhere
}

// Where the Type a name binds belongs. An import names its Module, a builtin
// the standard library. One this Program declares belongs here, unless it only
// renames a Type from elsewhere, as `type Count = Integer` does.
function homeOfName(
	name: string,
	scope: enricher.Scope,
	seen: Set<string>,
): TypeHome | null {
	if (seen.has(name)) {
		return here
	}

	seen.add(name)

	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (!Object.hasOwn(current.types, name)) {
			continue
		}

		let type = current.types[name]

		if (type.kind === "Error" || type.kind === "Unknown") {
			return null
		}

		// A body's own declaration.
		if (current.programTop !== true) {
			return here
		}

		let imported = current.importedFrom?.get(name)
		let identity = choiceCarried(type)

		if (identity !== null) {
			return choiceHome(identity, scope)
		}

		if (imported !== undefined) {
			return {
				kind: "module",
				modulePath: imported.forwarded ? null : imported.modulePath,
			}
		}

		return libraryNames().types[name] === type
			? library
			: declaredHome(name, type, scope, seen)
	}

	return null
}

// A top-level Type Alias's home, read off what it resolved to.
function declaredHome(
	name: string,
	type: common.Type,
	scope: enricher.Scope,
	seen: Set<string>,
): TypeHome | null {
	if (type.kind === "GenericAlias") {
		let body = type.aliasedType

		if (body.kind === "Function") {
			return here
		}

		return (body.kind === "Record" || body.kind === "Union") &&
			body.name === undefined &&
			body.alias === undefined
			? shapeHome(body, scope, seen)
			: resolvedHome(body, scope, seen)
	}

	if (
		(type.kind === "Record" || type.kind === "Union") &&
		(type.alias?.name ?? type.name) === name
	) {
		return shapeHome(type, scope, seen)
	}

	// A Function Type carries no name, so an alias of one is taken to write it.
	if (
		(type.kind === "Refinement" && type.name === name) ||
		type.kind === "Function"
	) {
		return here
	}

	return resolvedHome(type, scope, seen)
}

// A Record or Union written in this Program's own alias. A shape written in
// the alias is this Module's, and a named member of a Union is looked up.
function shapeHome(
	type: common.RecordType | common.UnionType,
	scope: enricher.Scope,
	seen: Set<string>,
): TypeHome | null {
	return type.kind === "Record"
		? here
		: unionHome(
				type.types.map((member) =>
					(member.kind === "Record" || member.kind === "Union") &&
					member.name === undefined &&
					member.alias === undefined
						? shapeHome(member, scope, seen)
						: resolvedHome(member, scope, seen),
				),
			)
}

function resolvedHome(
	type: common.Type,
	scope: enricher.Scope,
	seen: Set<string>,
): TypeHome | null {
	let identity = choiceCarried(type)

	if (identity !== null) {
		return choiceHome(identity, scope)
	}

	switch (type.kind) {
		case "Error":
		case "Unknown":
			return null
		case "Record":
		case "Union": {
			let name = type.alias?.name ?? type.name

			if (name !== undefined) {
				return homeOfName(name, scope, seen) ?? elsewhere
			}

			return type.kind === "Record"
				? nowhere
				: unionHome(
						flattenUnionMembers(type).map((member) =>
							resolvedHome(member, scope, seen),
						),
					)
		}
		case "Refinement":
			return homeOfName(type.name, scope, seen) ?? elsewhere
		case "GenericAlias":
			return homeOfName(type.name, scope, seen) ?? elsewhere
		case "Existential":
			return boxHome(type.constraint, scope)
		case "GenericUse":
		case "Function":
		case "Namespace":
			return nowhere
		default:
			return library
	}
}

// A Choice's identity carries its Module. A bare identity is the standard
// library's, or one a Program that is no Module declares.
function choiceHome(identity: string, scope: enricher.Scope): TypeHome {
	let modulePath = modulePathOf(scope)
	let hash = identity.lastIndexOf("#")

	if (hash === -1) {
		let builtin = libraryNames().types[identity]

		return modulePath === null &&
			(builtin === undefined || choiceCarried(builtin) !== identity)
			? here
			: library
	}

	let declaring = identity.slice(0, hash)

	return declaring === modulePath
		? here
		: { kind: "module", modulePath: declaring }
}

// Whether this Program declares the Protocol. A bare identity is the standard
// library's, or one a Program that is no Module declares.
function protocolDeclaredHere(
	identity: string,
	scope: enricher.Scope,
): boolean {
	let modulePath = modulePathOf(scope)

	if (modulePath !== null) {
		return identity.startsWith(`${modulePath}#`)
	}

	// Every bare identity is the library's own in the library's load.
	if (inLibraryLoad(scope)) {
		return true
	}

	return (
		libraryNames().protocols[displayProtocolName(identity)]?.identity !==
		identity
	)
}

// The Module a Protocol's identity names, or null for the standard library's.
function protocolModulePath(identity: string): string | null {
	let hash = identity.lastIndexOf("#")

	return hash === -1 ? null : identity.slice(0, hash)
}

function moduleSpecifier(modulePath: string, scope: enricher.Scope): string {
	let importer = modulePathOf(scope)

	return importer === null ? modulePath : specifierTo(importer, modulePath)
}

// The name a Module declares a Type under, without the Type Arguments an
// application of it writes.
function declaredName(shown: string): string {
	return shown.split("<")[0]!
}

// Whether the Scope is a standard library source's. The library's own load
// sets no `preludeNames`, since it is the Prelude. A source compiled on its
// own is marked.
function isLibrarySource(scope: enricher.Scope): boolean {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.libraryDocument === true) {
			return true
		}

		if (current.preludeNames !== undefined) {
			return false
		}
	}

	return true
}
