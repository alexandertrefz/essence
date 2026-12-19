import { isDeepStrictEqual } from "node:util"

import { applicationOf, composedParts } from "@essence-lang/compiler/helpers"
import {
	forEachParserChild,
	forEachTypedChild,
	type ParserNode,
	type TypedNode,
} from "@essence-lang/compiler/visitor"
import type { common, parser } from "@essence-lang/interfaces"

import { libraryFiles } from "./library"
import { sameStart } from "./positions"
import type { Workspace, WorkspaceDefinition } from "./workspace"

// Where the Type of a value is declared. See "Go to Type Definition" in
// DEVELOPMENT.md.

// The document a request asks about, which the Workspace does not hold where it
// is a standard library source.
type Origin = { filePath: string; program: parser.Program }

type Search = { origin: Origin; workspace: Workspace }

// A Type by the name it was declared under, and the Module that declares it
// where the Type says.
type NamedType = {
	name: string
	modulePath: string | null
	type: common.Type
	typeArguments: Array<common.Type>
}

export function findTypeDefinitions(
	type: common.Type,
	origin: Origin,
	workspace: Workspace,
): Array<WorkspaceDefinition> {
	let seen = new Set<string>()

	return definitionsOf(type, { origin, workspace }).filter(
		({ filePath, position: { start } }) => {
			let key = `${filePath}:${start.line}:${start.column}`
			let isNew = !seen.has(key)

			seen.add(key)

			return isNew
		},
	)
}

function definitionsOf(
	type: common.Type,
	search: Search,
): Array<WorkspaceDefinition> {
	let all = (types: Array<common.Type>) =>
		types.flatMap((each) => definitionsOf(each, search))

	switch (type.kind) {
		// What a call gives back, as a reader who stands on a name to call means.
		case "Function":
		case "SimpleMethod":
		case "StaticMethod":
			return definitionsOf(type.returnType, search)
		// What its Methods are called on.
		case "Namespace":
			return type.targetType === null
				? []
				: definitionsOf(type.targetType, search)
		case "List":
			return definitionsOf(type.itemType, search)
		case "Dictionary":
			return all([type.keyType, type.valueType])
		case "Future":
		case "Started":
			return definitionsOf(type.valueType, search)
		case "Case":
			return definitionsOfNamed(
				{
					...ofIdentity(type.choice),
					type,
					typeArguments: type.typeArguments ?? [],
				},
				search,
			)
		case "Existential":
			return (
				composedParts(type.constraint) ?? [type.constraint]
			).flatMap((part) =>
				definitionsOfNamed(
					{
						...ofIdentity(applicationOf(part)?.base ?? part),
						type,
						typeArguments: [],
					},
					search,
				),
			)
		case "Recursive":
			return definitionsOfNamed(
				{
					...ofIdentity(type.definition.identity),
					type,
					typeArguments: type.typeArguments,
				},
				search,
			)
		case "Refinement": {
			// Nobody declared the conjunction a written receiver proves.
			let own =
				type.receiverConjunction === true
					? []
					: definitionsOfNamed(
							{
								...(type.distinct === undefined
									? { name: type.name, modulePath: null }
									: ofIdentity(type.distinct.identity)),
								type,
								typeArguments: type.typeArguments ?? [],
							},
							search,
						)

			return own.length > 0 ? own : definitionsOf(type.base, search)
		}
		case "Record": {
			let name = type.name ?? type.alias?.name

			return name === undefined
				? []
				: definitionsOfNamed(
						{
							name,
							modulePath: null,
							type,
							typeArguments: type.alias?.typeArguments ?? [],
						},
						search,
					)
		}
		case "Union": {
			let name = type.name ?? type.alias?.name
			let own =
				name === undefined
					? []
					: definitionsOfNamed(
							{
								name,
								modulePath: choiceModule(type, name),
								type,
								typeArguments: type.alias?.typeArguments ?? [],
							},
							search,
						)

			return own.length > 0 ? own : all(type.types)
		}
		default:
			return []
	}
}

// A library container says less than what it holds: an `Optional<Circle>` leads
// to `Circle`, and an `Optional<Integer>` to `Optional`.
function definitionsOfNamed(
	named: NamedType,
	search: Search,
): Array<WorkspaceDefinition> {
	let written = declarationsInReach(named, search)

	if (written.length > 0) {
		return written
	}

	let held = named.typeArguments.flatMap((argument) =>
		definitionsOf(argument, search),
	)

	return held.length > 0
		? held
		: libraryFiles().flatMap((file) => declarationsIn(file, named.name))
}

// A Record and an alias keep their name and not their Module, so the files this
// one reaches are searched for it.
function declarationsInReach(
	{ name, modulePath, type }: NamedType,
	{ origin, workspace }: Search,
): Array<WorkspaceDefinition> {
	let found = (
		modulePath === null ? reachOf(origin, workspace) : [modulePath]
	).flatMap((filePath) => {
		let program =
			filePath === origin.filePath
				? origin.program
				: workspace.programOf(filePath)

		return program === null
			? []
			: declarationsIn({ filePath, program }, name)
	})

	if (found.length < 2) {
		return found
	}

	// Several of one name are told apart by the Type each declares. A generic
	// one is applied at each use, so it never compares equal.
	let exact = found.filter((definition) =>
		isDeepStrictEqual(
			declaredTypeAt(
				definition,
				workspace.enrichedOf(definition.filePath),
			),
			type,
		),
	)

	return exact.length > 0 ? exact : found
}

// This file, then every file its imports lead to, the nearest first.
function reachOf(origin: Origin, workspace: Workspace): Array<string> {
	let reached = new Set([origin.filePath])

	for (let filePath of reached) {
		for (let dependency of workspace.dependenciesOf(filePath).values()) {
			reached.add(dependency)
		}
	}

	return [...reached]
}

// Every Type this file declares under the name, at any depth.
function declarationsIn(
	{ filePath, program }: Origin,
	name: string,
): Array<WorkspaceDefinition> {
	let found: Array<WorkspaceDefinition> = []
	let visit = (node: ParserNode) => {
		if (
			(node.nodeType === "TypeAliasStatement" ||
				node.nodeType === "ChoiceDeclarationStatement" ||
				node.nodeType === "ProtocolDeclarationStatement") &&
			node.name.content === name
		) {
			found.push({ filePath, position: node.name.position })
		}

		forEachParserChild(node, visit)
	}

	visit(program)

	return found
}

function declaredTypeAt(
	{ position }: WorkspaceDefinition,
	program: common.typed.Program | null,
): common.Type | null {
	let found: common.Type | null = null
	let visit = (node: TypedNode) => {
		if (
			(node.nodeType === "TypeAliasStatement" ||
				node.nodeType === "ChoiceDeclarationStatement") &&
			sameStart(node.name.position, position)
		) {
			found = node.type
		}

		forEachTypedChild(node, visit)
	}

	if (program !== null) {
		visit(program)
	}

	return found
}

// The Module of a Choice's own Union. An alias of some of its Cases has a name
// of its own, which says nothing of where it stands.
function choiceModule(type: common.UnionType, name: string): string | null {
	let [first] = type.types

	if (first?.kind !== "Case") {
		return null
	}

	let choice = ofIdentity(first.choice)

	return choice.name === name ? choice.modulePath : null
}

// The parts of the identity a Choice, a Protocol and a distinct Type carry. A
// Protocol declared in a body adds its Position to its name.
function ofIdentity(identity: string): {
	name: string
	modulePath: string | null
} {
	let separator = identity.lastIndexOf("#")

	return {
		name: identity.slice(separator + 1).split("@")[0]!,
		modulePath: separator === -1 ? null : identity.slice(0, separator),
	}
}
