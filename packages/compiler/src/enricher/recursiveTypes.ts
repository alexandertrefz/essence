import type { common, enricher, parser } from "@essence-lang/interfaces"

import { collectDiagnostics, primary, reportError } from "../diagnostics/index"
import { choiceIdentity, describeType } from "../helpers/describe"
import { typeWalkFinds } from "../types/walks"
import type { HoistableTypeNode, HoistDiagnosticSink } from "./enrich"
import { bindType, childScope, modulePathOf } from "./scope"

// A cycle of Type declarations resolves as one group. Each member resolves in
// a Scope where every name of the cycle is a back edge. That is a `Recursive`
// Type, which refers to the member's definition. See "Recursive declarations"
// in DEVELOPMENT.md.

export type RecursiveGroup = {
	members: Array<HoistableTypeNode>
	definitions: Map<string, common.RecursiveDefinition>
	// The Scope the members are declared in.
	scope: enricher.Scope
	// Each settled member's Type, bound only once the group is checked.
	held: Map<string, common.Type>
	// Set once the held members are bound, checked or not.
	bound: boolean
	checked: boolean
}

// Every group of one hoist, and the group each member belongs to.
export type RecursiveGroups = {
	all: Array<RecursiveGroup>
	of: Map<parser.ImplementationNode, RecursiveGroup>
}

export function recursiveGroups(): RecursiveGroups {
	return { all: [], of: new Map() }
}

export function addGroups(
	groups: RecursiveGroups,
	found: Array<RecursiveGroup>,
): void {
	for (let group of found) {
		groups.all.push(group)

		for (let node of group.members) {
			groups.of.set(node, group)
		}
	}
}

// The Scope a declaration resolves in: its own, or one with the back edges of
// its group.
export function resolvingScope(
	groups: RecursiveGroups,
	node: parser.ImplementationNode,
	scope: enricher.Scope,
): enricher.Scope {
	let group = groups.of.get(node)

	return group === undefined ? scope : backEdgeScope(scope, group)
}

// Binds a hoisted Type in its declaration's Scope, or settles it into its
// group, which binds it once the group is checked.
export function bindHoistedType(
	groups: RecursiveGroups,
	node: HoistableTypeNode,
	scope: enricher.Scope,
	type: common.Type,
	sink: HoistDiagnosticSink,
): void {
	let group = groups.of.get(node)

	if (group === undefined) {
		bindType(scope, node.name.content, type)
	} else {
		settleMember(group, node, type, sink)
	}
}

// At a stall, every group still holding members releases them. Answers
// whether any did, so the rounds go on.
export function releaseStalledGroups(groups: RecursiveGroups): boolean {
	let released = false

	for (let group of groups.all) {
		released = releaseHeldMembers(group) || released
	}

	return released
}

export function finishGroups(
	groups: RecursiveGroups,
	sink: HoistDiagnosticSink,
): void {
	for (let group of groups.all) {
		finishGroup(group, sink)
	}
}

export function recursiveGroup(
	members: Array<HoistableTypeNode>,
	scope: enricher.Scope,
): RecursiveGroup {
	let definitions = new Map<string, common.RecursiveDefinition>()

	for (let node of members) {
		definitions.set(node.name.content, {
			name: node.name.content,
			identity: choiceIdentity(modulePathOf(scope), node.name.content),
			generics: node.generics.map((generic) => ({
				name: generic.name.content,
				infer: generic.inferred,
				defaultType: null,
			})),
			// Written once the member resolves, by `settleMember`.
			body: { kind: "Unknown" },
		})
	}

	return {
		members,
		definitions,
		scope,
		held: new Map(),
		bound: false,
		checked: false,
	}
}

// The Scope a member of the group resolves in. Each name of the cycle names a
// back edge there, or a Generic Alias over one for a generic declaration.
function backEdgeScope(
	scope: enricher.Scope,
	group: RecursiveGroup,
): enricher.Scope {
	let backEdges = childScope(scope)

	for (let definition of group.definitions.values()) {
		bindType(backEdges, definition.name, backEdgeOf(definition))
	}

	return backEdges
}

function backEdgeOf(definition: common.RecursiveDefinition): common.Type {
	let reference: common.RecursiveType = {
		kind: "Recursive",
		name: definition.name,
		typeArguments: definition.generics.map((generic) => ({
			kind: "GenericUse",
			name: generic.name,
		})),
		definition,
	}

	return definition.generics.length === 0
		? reference
		: {
				kind: "GenericAlias",
				name: definition.name,
				generics: definition.generics,
				aliasedType: reference,
			}
}

// Writes a resolved member into its definition, so each back edge to it
// unfolds to what it declares. The member binds once the whole group has
// settled and is checked. So no declaration outside the group reads a member
// that a refusal is about to poison.
function settleMember(
	group: RecursiveGroup,
	node: HoistableTypeNode,
	resolved: common.Type,
	sink: HoistDiagnosticSink,
): void {
	let name = node.name.content
	let definition = group.definitions.get(name)

	if (definition === undefined) {
		return
	}

	if (resolved.kind === "GenericAlias") {
		definition.generics = resolved.generics
		definition.body = resolved.aliasedType
	} else {
		definition.body = resolved
	}

	group.held.set(name, resolved)

	if (group.bound) {
		bindType(group.scope, name, resolved)
	} else if (group.held.size === group.members.length) {
		bindGroup(group, sink)
	}
}

function bindGroup(group: RecursiveGroup, sink: HoistDiagnosticSink): void {
	let refused = refuseIllFormedRecursion(group, sink)

	group.bound = true
	group.checked = true

	for (let [name, type] of group.held) {
		bindType(
			group.scope,
			name,
			refused.has(name) ? { kind: "Error" } : type,
		)
	}
}

// Where the rounds stall on a member that never settles, the others bind as
// they are, so what names them can hoist. Answers whether any bound.
function releaseHeldMembers(group: RecursiveGroup): boolean {
	if (group.bound || group.held.size === 0) {
		return false
	}

	group.bound = true

	for (let [name, type] of group.held) {
		bindType(group.scope, name, type)
	}

	return true
}

// After the rounds, a member that never resolved leaves its back edges as
// Errors, and a group released unchecked is checked now.
function finishGroup(group: RecursiveGroup, sink: HoistDiagnosticSink): void {
	for (let definition of group.definitions.values()) {
		if (definition.body.kind === "Unknown") {
			definition.body = { kind: "Error" }
		}
	}

	if (group.checked) {
		return
	}

	group.checked = true

	for (let name of refuseIllFormedRecursion(group, sink)) {
		bindType(group.scope, name, { kind: "Error" })
	}
}

// Refuses each member whose recursion has no finite reading, and answers
// their names, for the caller to bind as Errors so no use reports again. See
// "Recursive declarations" in DEVELOPMENT.md.
function refuseIllFormedRecursion(
	group: RecursiveGroup,
	sink: HoistDiagnosticSink,
): Set<string> {
	let inhabited = inhabitedDefinitions(group)
	let refused: Array<{
		node: HoistableTypeNode
		definition: common.RecursiveDefinition
		refusal: Refusal
	}> = []

	// Every refusal is decided before any member is poisoned, which would
	// hide the cycle from the members decided after it.
	for (let node of group.members) {
		let definition = group.definitions.get(node.name.content)

		if (definition === undefined || definition.body.kind === "Error") {
			continue
		}

		let kind: DeclarationKind =
			node.nodeType === "ChoiceDeclarationStatement" ? "Choice" : "Type"
		let refusal =
			unguardedRefusal(definition, group) ??
			nonuniformRefusal(definition, kind, group) ??
			(inhabited.has(definition)
				? null
				: uninhabitedRefusal(definition, kind))

		if (refusal !== null) {
			refused.push({ node, definition, refusal })
		}
	}

	for (let { node, definition, refusal } of refused) {
		let { diagnostics } = collectDiagnostics((): void => {
			reportError(refusal.message, node.name.position, {
				code: refusal.code,
				labels: [primary(node.name.position, refusal.label)],
				notes: refusal.notes,
				helps: [refusal.help],
			})
		})

		sink(node, diagnostics)
		definition.body = { kind: "Error" }
	}

	return new Set(refused.map(({ node }) => node.name.content))
}

type DeclarationKind = "Choice" | "Type"

type Refusal = {
	code: common.DiagnosticCode
	message: string
	label: string
	notes: Array<string>
	help: string
}

// A back edge reached through `|` alone, on a cycle of such edges. The
// declaration is then one of its own members, and says nothing about a value.
// An Alias of another member, as in `type Expr = Term`, is no cycle. Only an
// Alias can be unguarded, so the message names a Type.
function unguardedRefusal(
	definition: common.RecursiveDefinition,
	group: RecursiveGroup,
): Refusal | null {
	// Each member reached, and the one it was reached from.
	let reachedFrom = new Map<
		common.RecursiveDefinition,
		common.RecursiveDefinition
	>()
	let pending = [definition]

	while (pending.length > 0) {
		let from = pending.pop()!

		for (let target of unguardedTargets(from, group)) {
			if (target === definition) {
				return unguardedCycle(definition, from, reachedFrom)
			}

			if (!reachedFrom.has(target)) {
				reachedFrom.set(target, from)
				pending.push(target)
			}
		}
	}

	return null
}

function unguardedCycle(
	definition: common.RecursiveDefinition,
	last: common.RecursiveDefinition,
	reachedFrom: Map<common.RecursiveDefinition, common.RecursiveDefinition>,
): Refusal {
	let path = [definition.name]

	for (
		let step: common.RecursiveDefinition | undefined = last;
		step !== undefined && step !== definition;
		step = reachedFrom.get(step)
	) {
		path.splice(1, 0, step.name)
	}

	path.push(definition.name)

	let sentence = path
		.slice(1)
		.map((name, index) =>
			index === 0
				? `'${path[0]}' names '${name}'`
				: `which names '${name}'`,
		)
		.join(", ")

	return {
		code: "unguarded-recursive-type",
		message: `Type '${definition.name}' stands for itself`,
		label: "this declaration is one of its own members",
		notes: [
			path.length === 2
				? `'${definition.name}' names itself through '|' alone.`
				: `${sentence} again, through '|' alone.`,
			`Only a member, an item or a payload can hold a value of the Type it is declared in, so '${definition.name}' never says what a value is.`,
		],
		help: `Put the recursive use inside a Record member, a List or a Case payload, such as 'List<${definition.name}>'.`,
	}
}

// The members of the group a definition's body reaches through `|` alone.
function unguardedTargets(
	definition: common.RecursiveDefinition,
	group: RecursiveGroup,
): Array<common.RecursiveDefinition> {
	let targets: Array<common.RecursiveDefinition> = []

	let collect = (type: common.Type): void => {
		if (type.kind === "Union") {
			type.types.forEach(collect)
		} else if (type.kind === "Refinement") {
			collect(type.base)
		} else if (
			type.kind === "Recursive" &&
			group.definitions.get(type.name) === type.definition
		) {
			targets.push(type.definition)
		}
	}

	collect(definition.body)

	return targets
}

// A back edge whose Type Arguments build on the declaration's own. Every level
// of the Type is then a new instantiation, and the Type never closes. Each
// Argument is passed on as a Type Parameter, or mentions none.
function nonuniformRefusal(
	definition: common.RecursiveDefinition,
	kind: DeclarationKind,
	group: RecursiveGroup,
): Refusal | null {
	let own = new Set(definition.generics.map((generic) => generic.name))
	let growing: common.RecursiveType | null = null

	typeWalkFinds(definition.body, (record) => {
		if (record.kind !== "Recursive") {
			return false
		}

		let edge = record as unknown as common.RecursiveType

		if (group.definitions.get(edge.name) !== edge.definition) {
			return false
		}

		let grows = edge.typeArguments.some(
			(typeArgument) =>
				!(
					typeArgument.kind === "GenericUse" &&
					own.has(typeArgument.name)
				) &&
				typeWalkFinds(
					typeArgument as common.Type,
					(inner) => inner.kind === "GenericUse",
				),
		)

		if (grows) {
			growing = edge
		}

		return grows
	})

	if (growing === null) {
		return null
	}

	let written = describeType(growing)

	return {
		code: "nonuniform-recursive-type",
		message: `${kind} '${definition.name}' names itself with growing Type Arguments`,
		label: `this declaration names itself as '${written}'`,
		notes: [
			`Each level of '${written}' builds on the Type Arguments of the level that holds it, so every level is a new Type and the declaration never closes.`,
		],
		help: `Pass the Type Parameters on as they are, as in '${definition.name}<${definition.generics.map((generic) => generic.name).join(", ")}>'.`,
	}
}

function uninhabitedRefusal(
	definition: common.RecursiveDefinition,
	kind: DeclarationKind,
): Refusal {
	return {
		code: "uninhabited-recursive-type",
		message: `${kind} '${definition.name}' has no values`,
		label: "no value of this declaration can be built",
		notes: [
			`Every value of '${definition.name}' would hold another one, and no Case or member ends the chain, so building one never finishes.`,
		],
		help: "Give the recursion an end: a Case without it, an Optional member, or a List of the Type.",
	}
}

// The definitions some finite value fits, as a least fixed point. The set
// starts empty, and a definition joins once its body builds from those in it.
function inhabitedDefinitions(
	group: RecursiveGroup,
): Set<common.RecursiveDefinition> {
	let inhabited = new Set<common.RecursiveDefinition>()
	let definitions = [...group.definitions.values()]

	let builds = (type: common.Type): boolean => {
		switch (type.kind) {
			case "Record":
			case "Case":
				return Object.values(type.members).every(builds)
			case "Union":
				return type.types.some(builds)
			case "Refinement":
				return builds(type.base)
			case "Recursive":
				return (
					group.definitions.get(type.name) !== type.definition ||
					inhabited.has(type.definition)
				)
			default:
				return true
		}
	}

	let grew = true

	while (grew) {
		grew = false

		for (let definition of definitions) {
			if (!inhabited.has(definition) && builds(definition.body)) {
				inhabited.add(definition)
				grew = true
			}
		}
	}

	return inhabited
}
