import type { common, enricher, parser } from "@essence-lang/interfaces"

import { Diagnostics, primary } from "../diagnostics/index"
import {
	fillWhenRead,
	NotHoistedYet,
	takePendingCopies,
} from "../types/pendingRefinements"
import {
	type DeclarationDemand,
	scopeTable,
	type ScopeTable,
	withDeclarationDemands,
} from "./declarationDemand"
import { type HoistedTypes, typedProvidedReads } from "./enrichers"
import { Enrichment } from "./enrichment"
import { forgetNamespaceTargets } from "./namespacesInScope"
import {
	derivePredicateAliases,
	deriveProvidedPredicateAliases,
} from "./predicateAliases"
import { resolveProtocolDeclarationStatementType } from "./protocolDeclarations"
import {
	addGroups,
	bindHoistedType,
	finishGroups,
	type RecursiveGroup,
	recursiveGroup,
	type RecursiveGroups,
	recursiveGroups,
	releaseStalledGroups,
	resolvingScope,
} from "./recursiveTypes"
import { hoistRefusedDeclarations, typeNamesMentionedBy } from "./refusedHoists"
import {
	referencedTypeNames,
	resolveChoiceDeclarationStatementType,
	resolveFunctionSignatureType,
	resolveOverloadedFunctionStatementType,
} from "./resolvers"
import {
	bindProtocol,
	bindType,
	bindDeclaredValue,
	countTypeDeclaration,
	invalidateScopeMemos,
	modulePathOf,
	registerProtocol,
	unbindType,
} from "./scope"
import {
	type HoistRound,
	pendingRefinementIn,
	refinementPredicateScope,
	resolveNamespaceDefinitionStatementType,
	resolveRefinementConjuncts,
	resolveTypeAliasStatementSkeleton,
	resolveTypeAliasStatementType,
	settleConformanceClauses,
} from "./typeDeclarations"

// A pass of the hoist: one of the rounds, or the final pass after them. The
// final pass reports what is still unbound or unread, since no later one comes.
export type HoistPass = "round" | "final"

// A Program's Nodes and the Enrichment they hoist in. Each Module has its own
// Scope, so a group's Modules see only what they import from each other.
type HoistUnit = {
	nodes: Array<parser.ImplementationNode>
	enrichment: Enrichment
}

type HoistableStatementNode =
	| parser.TypeAliasStatementNode
	| parser.ChoiceDeclarationStatementNode
	| parser.FunctionStatementNode
	| parser.OverloadedFunctionStatementNode
	| parser.NamespaceDefinitionStatementNode
	| parser.ProtocolDeclarationStatementNode

function isHoistable(
	node: parser.ImplementationNode,
): node is HoistableStatementNode {
	return (
		node.nodeType === "TypeAliasStatement" ||
		node.nodeType === "ChoiceDeclarationStatement" ||
		node.nodeType === "FunctionStatement" ||
		node.nodeType === "OverloadedFunctionStatement" ||
		node.nodeType === "NamespaceDefinitionStatement" ||
		node.nodeType === "ProtocolDeclarationStatement"
	)
}

export type HoistableTypeNode =
	| parser.TypeAliasStatementNode
	| parser.ChoiceDeclarationStatementNode

// A refined Alias whose predicate has not been read yet. `refinement` is the
// object registered in Scope, inside the wrapper for a generic Alias, which
// the fill writes into in place.
type PendingPredicate = {
	node: parser.TypeAliasStatementNode
	enrichment: Enrichment
	refinement: common.RefinementType
}

// A reading that checks a value against a refinement still unread waits,
// and is retried once a pass settles something. In the final call the readings
// still waiting wait on each other, and each cycle among them is reported.
function fillPendingPredicates(
	pending: Array<PendingPredicate>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
	pass: HoistPass,
	unread?: (conjunct: common.PredicateConjunct) => boolean,
): void {
	for (;;) {
		let unsettled = pending.length
		let waiting = readPendingPredicates(
			pending,
			sink,
			hoistedTypes,
			pass,
			unread,
		)

		if (waiting.size === 0) {
			return
		}

		if (pending.length === unsettled) {
			if (pass === "round") {
				return
			}

			reportPredicateCycle(pending, waiting, sink, hoistedTypes)
		}
	}
}

// One attempt at reading each pending predicate, dropping each one that
// resolves and writing its conjuncts into the Alias and every pending copy.
// Answers the readings that wait, each with the refinement it waits on. See
// "Pending predicates during the hoist" in DEVELOPMENT.md.
function readPendingPredicates(
	pending: Array<PendingPredicate>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
	pass: HoistPass,
	unread?: (conjunct: common.PredicateConjunct) => boolean,
): Map<PendingPredicate, common.RefinementType | null> {
	let waiting = new Map<PendingPredicate, common.RefinementType | null>()

	// Newest first. A reading may fill another predicate where it reads it,
	// which takes that one off the list.
	for (let entry of [...pending].reverse()) {
		if (!pending.includes(entry)) {
			continue
		}

		let reading = readPredicate(entry, sink, hoistedTypes, pass, unread)

		if (reading === "settled") {
			pending.splice(pending.indexOf(entry), 1)
		} else if (reading !== "kept") {
			waiting.set(entry, reading.waitsOn)
		}
	}

	return waiting
}

// One attempt at reading a pending predicate. It is settled once filled, or
// abandoned in the final pass. A round keeps one with an Error or an unread
// leaf. A reading that throws `NotHoistedYet` waits on the refinement named.
function readPredicate(
	entry: PendingPredicate,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
	pass: HoistPass,
	unread?: (conjunct: common.PredicateConjunct) => boolean,
): "settled" | "kept" | { waitsOn: common.RefinementType | null } {
	let { node, refinement } = entry
	let trial = entry.enrichment.trial()
	let result: Array<common.PredicateConjunct> | null

	try {
		result =
			node.predicate === null
				? null
				: resolveRefinementConjuncts(
						node.predicate,
						refinement.base,
						// Rebuilt per attempt, so a Namespace hoisted since is in
						// Scope.
						trial.within(refinementPredicateScope(node, trial)),
					)
	} catch (error) {
		if (!(error instanceof NotHoistedYet)) {
			throw error
		}

		return { waitsOn: error.refinement }
	}

	if (
		pass === "round" &&
		(trial.diagnostics.containsErrors() || result === null)
	) {
		return "kept"
	}

	// Conjuncts are written once, so a leaf naming an unread alias waits for a
	// later round.
	if (
		pass === "round" &&
		result !== null &&
		result.some(unread ?? (() => false))
	) {
		return "kept"
	}

	if (result === null) {
		// A distinct Type keeps its hoisted Type, so no in-order reading
		// reports the clause. Its reasons are reported here instead.
		if (refinement.distinct !== undefined) {
			sink(node, trial.diagnostics)
		}

		abandonPendingPredicate(entry, hoistedTypes)
	} else {
		sink(node, trial.diagnostics)
		refinement.predicate.conjuncts = result
		takePendingCopies(refinement.predicate)

		// A written receiver skips a pending Alias, so the answers worked out
		// before this fill are dropped.
		countTypeDeclaration()
	}

	return "settled"
}

// Each copy is poisoned to its own instantiated base, so a signature keeps
// what it applied the Alias to. The in-order enrichment reports the Alias.
function abandonPendingPredicate(
	{ node, enrichment, refinement }: PendingPredicate,
	hoistedTypes: HoistedTypes,
): void {
	let { predicate } = refinement
	let copies = takePendingCopies(predicate)

	// A distinct Type is still its own without the clause, so its values are
	// still built only by its constructor.
	if (refinement.distinct !== undefined) {
		// Every copy shares the predicate.
		predicate.conjuncts = []

		return
	}

	poisonRefinementToBase(refinement)

	for (let copy of copies) {
		poisonRefinementToBase(copy)
	}

	hoistedTypes.delete(node)
	unbindType(enrichment.scope, node.name.content)
}

// Every reading still waiting waits on another, so a walk from one comes
// back round. That cycle is reported and abandoned, and what waited on it is
// read in the next pass.
function reportPredicateCycle(
	pending: Array<PendingPredicate>,
	waiting: Map<PendingPredicate, common.RefinementType | null>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
): void {
	let path: Array<PendingPredicate> = []
	let next: PendingPredicate | undefined = pending[pending.length - 1]

	while (next !== undefined && !path.includes(next)) {
		path.push(next)

		// What a reading waits on may be a copy, which shares the Alias'
		// predicate.
		let awaited: common.RefinementPredicate | null =
			waiting.get(next)?.predicate ?? null

		next =
			awaited === null
				? undefined
				: pending.find(
						(entry) => entry.refinement.predicate === awaited,
					)
	}

	// A wait leading off the list is a compiler bug. The entry is abandoned
	// unreported, and the in-order enrichment reports the unread predicate.
	let cycle = next === undefined ? [] : path.slice(path.indexOf(next))

	// Reported in the order the Aliases hoisted in.
	for (let entry of [...cycle].sort(
		(left, right) => pending.indexOf(left) - pending.indexOf(right),
	)) {
		let at = cycle.indexOf(entry)
		let names = [...cycle.slice(at), ...cycle.slice(0, at)].map(
			(member) => member.node.name.content,
		)
		let name = entry.node.name.content
		let awaited = names[1] ?? name
		let position = (entry.node.predicate ?? entry.node).position
		let sentence = `'${name}' depends on '${awaited}'`

		for (let step of [...names.slice(2), name]) {
			sentence += `, which depends on '${step}'`
		}

		let diagnostics = new Diagnostics()

		diagnostics.reportError(
			names.length === 1
				? `The predicate of '${name}' depends on itself`
				: `The predicate of '${name}' depends on itself through '${awaited}'`,
			position,
			{
				code: "recursive-type-declaration",
				labels: [
					primary(
						position,
						`reading this checks a value against '${awaited}'`,
					),
				],
				notes: [
					...(names.length === 1 ? [] : [`${sentence} again.`]),
					"Reading a predicate typechecks it, so one that checks a value against its own refinement, directly or through others, can never be read.",
				],
				helps: [
					"Break the cycle, so that no predicate checks a value against a refinement that depends on it.",
				],
			},
		)

		sink(entry.node, diagnostics)
	}

	for (let entry of next === undefined ? path.slice(-1) : cycle) {
		abandonPendingPredicate(entry, hoistedTypes)
		pending.splice(pending.indexOf(entry), 1)
	}
}

// Turns a Refinement into its base in place, since signatures hold it by
// reference. The base's fields are copied, so a child such as a List's item
// Type stays shared. A generic Alias' wrapper then stands over the plain base.
function poisonRefinementToBase(refinement: common.RefinementType): void {
	let record = refinement as unknown as Record<string, unknown>
	let base = refinement.base as unknown as Record<string, unknown>

	for (let key of Object.keys(record)) {
		delete record[key]
	}

	Object.assign(record, base)

	// Method resolution may have indexed the object as a refinement.
	forgetNamespaceTargets()
}

// A declaration waiting for a round, with the Enrichment it reads in. A round
// spans every unit, so the Enrichment travels with the Node.
export type PendingDeclaration = {
	node: HoistableStatementNode
	enrichment: Enrichment
}

// Where the hoist's own Diagnostics go: the collector a declaration was read
// in, with the Node it belongs to. Each declaration is read in a trial, since a
// round may keep it back. A group hands what it kept to each Program in its
// Nodes' order.
export type HoistDiagnosticSink = (
	node: parser.ImplementationNode,
	diagnostics: Diagnostics,
) => void

// The graph the cycle search runs on: each declared Type name and the names
// it mentions. A name the Scope already holds is no node, and of two
// declarations of one name only the first. Each edge keeps the first
// Identifier that spells it, for the Diagnostic.
function typeDeclarationGraph(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
): {
	declarations: Map<string, HoistableTypeNode>
	edges: Map<string, Map<string, parser.IdentifierNode>>
} {
	let declarations = new Map<string, HoistableTypeNode>()

	for (let node of nodes) {
		if (
			scope.types[node.name.content] == null &&
			!declarations.has(node.name.content)
		) {
			declarations.set(node.name.content, node)
		}
	}

	let edges = new Map<string, Map<string, parser.IdentifierNode>>()

	for (let [name, node] of declarations) {
		let mentioned = new Map<string, parser.IdentifierNode>()

		for (let reference of typeNamesMentionedBy(node)) {
			if (
				declarations.has(reference.content) &&
				!mentioned.has(reference.content)
			) {
				mentioned.set(reference.content, reference)
			}
		}

		edges.set(name, mentioned)
	}

	return { declarations, edges }
}

// The shortest way from `start` back to itself through `members`, as the
// names it passes; empty where `start` names itself. Asked only about a known
// cycle member.
function cyclePathThrough(
	start: string,
	members: Set<string>,
	edges: Map<string, Map<string, parser.IdentifierNode>>,
): Array<string> {
	let previous = new Map<string, string>()
	let queue = [start]

	while (queue.length > 0) {
		let current = queue.shift()!

		for (let target of edges.get(current)?.keys() ?? []) {
			if (!members.has(target)) {
				continue
			}

			if (target === start) {
				let path: Array<string> = []

				for (
					let step = current;
					step !== start;
					step = previous.get(step)!
				) {
					path.unshift(step)
				}

				return path
			}

			if (!previous.has(target)) {
				previous.set(target, current)
				queue.push(target)
			}
		}
	}

	return []
}

// Tarjan's strongly connected components over the declaration graph, linear
// because it runs on every compile. A lone declaration is a cycle only when
// it names itself.
function recursiveTypeDeclarationGroups(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
): Array<{
	members: Array<HoistableTypeNode>
	edges: Map<string, Map<string, parser.IdentifierNode>>
}> {
	let { declarations, edges } = typeDeclarationGraph(nodes, scope)
	let indices = new Map<string, number>()
	let lowLinks = new Map<string, number>()
	let stack: Array<string> = []
	let onStack = new Set<string>()
	let groups: Array<Array<string>> = []
	let nextIndex = 0

	let visit = (name: string): void => {
		indices.set(name, nextIndex)
		lowLinks.set(name, nextIndex)
		nextIndex += 1
		stack.push(name)
		onStack.add(name)

		for (let target of edges.get(name)?.keys() ?? []) {
			if (!indices.has(target)) {
				visit(target)
				lowLinks.set(
					name,
					Math.min(lowLinks.get(name)!, lowLinks.get(target)!),
				)
			} else if (onStack.has(target)) {
				lowLinks.set(
					name,
					Math.min(lowLinks.get(name)!, indices.get(target)!),
				)
			}
		}

		if (lowLinks.get(name) !== indices.get(name)) {
			return
		}

		let group: Array<string> = []

		for (;;) {
			let member = stack.pop()!

			onStack.delete(member)
			group.push(member)

			if (member === name) {
				break
			}
		}

		if (group.length > 1 || edges.get(name)?.has(name) === true) {
			groups.push(group)
		}
	}

	for (let name of declarations.keys()) {
		if (!indices.has(name)) {
			visit(name)
		}
	}

	// Members and groups are put back into declaration order, so the
	// Diagnostics read down the file.
	let order = new Map(nodes.map((node, index) => [node, index]))
	let indexOf = (node: HoistableTypeNode) => order.get(node)!

	return groups
		.map((group) => ({
			members: group
				.map((name) => declarations.get(name)!)
				.sort((left, right) => indexOf(left) - indexOf(right)),
			edges,
		}))
		.sort(
			(left, right) =>
				indexOf(left.members[0]) - indexOf(right.members[0]),
		)
}

// Every cycle of Type declarations. A cycle through a Type Parameter's default
// is reported once per member and handed back for the hoist to seed as an
// Error. Any other cycle is a recursive Type, resolved as a group. See
// "Recursive declarations" in DEVELOPMENT.md.
function reportRecursiveTypeDeclarations(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
	sink: HoistDiagnosticSink,
): { refused: Array<HoistableTypeNode>; groups: Array<RecursiveGroup> } {
	let recursiveNodes: Array<HoistableTypeNode> = []
	let groups: Array<RecursiveGroup> = []

	for (let group of recursiveTypeDeclarationGroups(nodes, scope)) {
		let members = new Set(group.members.map((node) => node.name.content))
		let refusal = cycleRefusal(group.members, members)

		if (refusal === null) {
			groups.push(recursiveGroup(group.members, scope))

			continue
		}

		for (let node of group.members) {
			let name = node.name.content
			// An empty path is a declaration that names itself. Either way the
			// next name is one this declaration mentions, so its edge exists.
			let through = cyclePathThrough(name, members, group.edges)
			let reference = group.edges
				.get(name)!
				.get(through.length === 0 ? name : through[0])!
			let kind =
				node.nodeType === "ChoiceDeclarationStatement"
					? "Choice"
					: "Type"
			let notes = [refusal.note]

			if (through.length > 0) {
				let path = [name, ...through, name]
				let sentence = `'${path[0]}' names '${path[1]}'`

				for (let step = 2; step < path.length; step += 1) {
					sentence += `, which names '${path[step]}'`
				}

				notes.unshift(`${sentence} again.`)
			}

			let diagnostics = new Diagnostics()

			diagnostics.reportError(
				through.length === 0
					? `${kind} '${name}' names itself`
					: `${kind} '${name}' names itself through '${through[0]}'`,
				reference.position,
				{
					code: "recursive-type-declaration",
					labels: [
						primary(
							reference.position,
							through.length === 0
								? "this names the declaration being made"
								: `this names '${through[0]}'`,
						),
					],
					notes,
					helps: [refusal.help],
				},
			)

			sink(node, diagnostics)
			recursiveNodes.push(node)
		}
	}

	return { refused: recursiveNodes, groups }
}

// Why a cycle of declarations can not be a recursive Type, or null where it
// can. A default resolves before its declaration, and a refinement or a
// distinct Type is no member of a recursive Type yet.
function cycleRefusal(
	nodes: Array<HoistableTypeNode>,
	names: Set<string>,
): { note: string; help: string } | null {
	if (nodes.some((node) => defaultNamesAny(node, names))) {
		return {
			note: "A Type Parameter's default is resolved before the declaration it belongs to, so a default that leads back to it would never finish resolving.",
			help: "Break the cycle in the default, where a Type Parameter's default names the declaration.",
		}
	}

	let special = nodes.find(
		(node) =>
			node.nodeType === "TypeAliasStatement" &&
			(node.predicate !== null || node.distinct === true),
	)

	if (special === undefined) {
		return null
	}

	let what =
		special.nodeType === "TypeAliasStatement" && special.predicate !== null
			? "a refinement"
			: "a distinct Type"

	return {
		note: `'${special.name.content}' is ${what}, and ${what} can not be part of a recursive Type yet.`,
		help: `Declare '${special.name.content}' outside the cycle, or break the cycle.`,
	}
}

// Whether a Type Parameter's default of the declaration names one of `names`.
function defaultNamesAny(node: HoistableTypeNode, names: Set<string>): boolean {
	return node.generics.some(
		(generic) =>
			generic.defaultType !== null &&
			referencedTypeNames(generic.defaultType).some((reference) =>
				names.has(reference.content),
			),
	)
}

// A cycle through a Type Parameter's default leaves the rounds, each member
// seeded as an Error, once per Scope. The seed bypasses `declareTypeInScope`,
// which would report a duplicate. Any other cycle joins `groups`, each member
// resolved against back edges.
function findRecursiveDeclarations(
	units: Array<HoistUnit>,
	pendingNodes: Array<PendingDeclaration>,
	groups: RecursiveGroups,
	sink: HoistDiagnosticSink,
): Array<{ node: HoistableTypeNode; enrichment: Enrichment }> {
	let recursiveNodes: Array<{
		node: HoistableTypeNode
		enrichment: Enrichment
	}> = []
	let enrichmentOf = new Map(
		pendingNodes.map((pending) => [pending.node, pending.enrichment]),
	)

	for (let scope of new Set(units.map((unit) => unit.enrichment.scope))) {
		let scopedTypeNodes = pendingNodes
			.filter((pending) => pending.enrichment.scope === scope)
			.map((pending) => pending.node)
			.filter(
				(node): node is HoistableTypeNode =>
					node.nodeType === "TypeAliasStatement" ||
					node.nodeType === "ChoiceDeclarationStatement",
			)

		let found = reportRecursiveTypeDeclarations(
			scopedTypeNodes,
			scope,
			sink,
		)

		for (let node of found.refused) {
			recursiveNodes.push({ node, enrichment: enrichmentOf.get(node)! })
			bindType(scope, node.name.content, { kind: "Error" })
		}

		addGroups(groups, found.groups)
	}

	return recursiveNodes
}

// Every Protocol that extends itself, directly or through others, reported
// before the rounds and handed back so the hoist resolves it to its own
// surface. See "Recursive declarations" in DEVELOPMENT.md.
function reportRecursiveProtocolDeclarations(
	nodes: Array<parser.ProtocolDeclarationStatementNode>,
	scope: enricher.Scope,
	sink: HoistDiagnosticSink,
): Set<parser.ProtocolDeclarationStatementNode> {
	let declarations = new Map<
		string,
		parser.ProtocolDeclarationStatementNode
	>()

	for (let node of nodes) {
		if (
			scope.protocols[node.name.content] == null &&
			!declarations.has(node.name.content)
		) {
			declarations.set(node.name.content, node)
		}
	}

	// The shortest way from a Protocol back to itself, as the names it
	// passes; empty where it extends itself.
	let pathBackTo = (start: string): Array<string> | null => {
		let previous = new Map<string, string>()
		let queue = [start]

		while (queue.length > 0) {
			let current = queue.shift()!

			for (let clause of declarations.get(current)?.conformsTo ?? []) {
				let target = clause.protocol.content

				if (!declarations.has(target)) {
					continue
				}

				if (target === start) {
					let path: Array<string> = []

					for (
						let step = current;
						step !== start;
						step = previous.get(step)!
					) {
						path.unshift(step)
					}

					return path
				}

				if (!previous.has(target)) {
					previous.set(target, current)
					queue.push(target)
				}
			}
		}

		return null
	}

	let recursive = new Set<parser.ProtocolDeclarationStatementNode>()

	for (let [name, node] of declarations) {
		let through = pathBackTo(name)

		if (through === null) {
			continue
		}

		let reference = node.conformsTo.find(
			(clause) =>
				clause.protocol.content ===
				(through.length === 0 ? name : through[0]),
		)!.protocol
		let notes = [
			"A Protocol's surface is its own Methods together with every ancestor's, so one that extends itself would never finish resolving.",
		]

		if (through.length > 0) {
			let path = [name, ...through, name]
			let sentence = `'${path[0]}' extends '${path[1]}'`

			for (let step = 2; step < path.length; step += 1) {
				sentence += `, which extends '${path[step]}'`
			}

			notes.unshift(`${sentence} again.`)
		}

		let diagnostics = new Diagnostics()

		diagnostics.reportError(
			through.length === 0
				? `Protocol '${name}' extends itself`
				: `Protocol '${name}' extends itself through '${through[0]}'`,
			reference.position,
			{
				code: "recursive-protocol",
				labels: [
					primary(
						reference.position,
						through.length === 0
							? "this names the Protocol being declared"
							: `this leads back to '${name}'`,
					),
				],
				notes,
				helps: ["Break the cycle — drop one of the extensions."],
			},
		)

		sink(node, diagnostics)
		recursive.add(node)
	}

	return recursive
}

// The Protocols each Scope still has to hoist. A Namespace conforming to one
// throws `NotHoistedYet`, since it must reach Scope with its bounds.
function pendingProtocolNames(
	pendingNodes: Array<PendingDeclaration>,
): Map<enricher.Scope, Set<string>> {
	let pendingProtocols = new Map<enricher.Scope, Set<string>>()

	for (let { node, enrichment } of pendingNodes) {
		if (node.nodeType !== "ProtocolDeclarationStatement") {
			continue
		}

		let names = pendingProtocols.get(enrichment.scope)

		if (names === undefined) {
			pendingProtocols.set(enrichment.scope, new Set([node.name.content]))
		} else {
			names.add(node.name.content)
		}
	}

	return pendingProtocols
}

// Puts the hoistable declarations' Types into Scope before the in-order
// enrichment, with the registry of pending refinement copies open. See
// "Hoisting" in DEVELOPMENT.md.
export function hoistDeclarations(
	units: Array<HoistUnit>,
	sink: HoistDiagnosticSink,
	seedRound?: (pass: HoistPass) => boolean,
): HoistedTypes {
	return hoistInRounds(
		units.map((unit) => ({
			...unit,
			enrichment: unit.enrichment.whileHoisting(),
		})),
		sink,
		seedRound,
	)
}

// The Namespaces and Protocols whose Methods could not all be read as
// predicate aliases yet, because a body named something still to come. Each
// is read again once the generation moves, and before the final fill.
class UnreadAliases {
	// Moves whenever a Namespace hoists, a predicate fills or an import binds.
	#generation = 0
	#entries: Array<{
		blocks: (conjunct: common.PredicateConjunct) => boolean
		reread: () => boolean
		attemptedAt: number
	}> = []

	advance(): void {
		this.#generation++
	}

	// Reads a declaration's aliases, keeping it for later if any is unread.
	read(
		reread: () => boolean,
		blocks: (conjunct: common.PredicateConjunct) => boolean,
	): void {
		if (!reread()) {
			this.#entries.push({
				blocks,
				reread,
				attemptedAt: this.#generation,
			})
		}
	}

	// A round skips an entry tried in this generation. The final pass reads
	// every entry again.
	rereadAll(pass: HoistPass): void {
		this.#entries = this.#entries.filter((entry) => {
			if (pass === "round" && entry.attemptedAt === this.#generation) {
				return true
			}

			entry.attemptedAt = this.#generation

			return !entry.reread()
		})
	}

	// Whether a leaf could still be read further. An unread Namespace blocks
	// the leaves naming it. An unread Protocol blocks those naming one of its
	// Methods, since a conformer's leaf names its own Namespace.
	readonly blocks = (conjunct: common.PredicateConjunct): boolean =>
		this.#entries.some((entry) => entry.blocks(conjunct))
}

// What the rounds share, and what a declaration hoisted on demand reads.
type Hoist = {
	sink: HoistDiagnosticSink
	seedRound: ((pass: HoistPass) => boolean) | undefined
	groups: RecursiveGroups
	// The Protocols whose extensions form a cycle.
	cyclicProtocols: ReadonlySet<parser.ProtocolDeclarationStatementNode>
	hoistedTypes: HoistedTypes
	pendingPredicates: Array<PendingPredicate>
	// The predicates a reader may fill where it meets them, until the rounds
	// end. A reading inside a fill never fills its own predicate again.
	fillsWhenRead: Array<common.RefinementPredicate>
	filling: Set<PendingPredicate>
	aliases: UnreadAliases
	// Each declaration by its Node, the ones still to hoist, and the
	// Protocols among those per Scope.
	pendingOf: Map<parser.ImplementationNode, PendingDeclaration>
	unhoisted: Set<PendingDeclaration>
	pendingProtocols: Map<enricher.Scope, Set<string>>
	// The declarations being read, which a demand never enters again.
	reading: Set<PendingDeclaration>
	// What this round demanded, so a declaration kept back is not read again
	// before the next round. The same for the names whose imports it seeded.
	demanded: Set<PendingDeclaration>
	seededFor: Set<string>
	// Set for the round after one that made no progress, which settles. See
	// "Static Properties while hoisting" in DEVELOPMENT.md.
	settling: ReadonlySet<string | null> | null
	unsettled: Set<common.NamespaceType>
}

// Each round hoists what it can resolve, until every declaration is hoisted or
// a round makes no progress. A lookup that misses a name hoists its
// declaration on demand. See "Declarations on demand" in DEVELOPMENT.md.
function hoistInRounds(
	units: Array<HoistUnit>,
	sink: HoistDiagnosticSink,
	seedRound: ((pass: HoistPass) => boolean) | undefined,
): HoistedTypes {
	let pendingNodes: Array<PendingDeclaration> = units.flatMap((unit) =>
		unit.nodes
			.filter(isHoistable)
			.map((node) => ({ node, enrichment: unit.enrichment })),
	)

	// A refused cycle leaves the rounds, and any other is resolved against
	// back edges. See `findRecursiveDeclarations`.
	let groups = recursiveGroups()
	let recursiveNodes = findRecursiveDeclarations(
		units,
		pendingNodes,
		groups,
		sink,
	)

	if (recursiveNodes.length > 0) {
		let recursive = new Set<parser.ImplementationNode>(
			recursiveNodes.map((entry) => entry.node),
		)

		pendingNodes = pendingNodes.filter(
			(pending) => !recursive.has(pending.node),
		)
	}

	// Protocol extension cycles, per Scope. They stay in the rounds.
	let cyclicProtocols = new Set<parser.ProtocolDeclarationStatementNode>()

	for (let scope of new Set(units.map((unit) => unit.enrichment.scope))) {
		let scopedProtocolNodes = pendingNodes
			.filter((pending) => pending.enrichment.scope === scope)
			.map((pending) => pending.node)
			.filter(
				(node): node is parser.ProtocolDeclarationStatementNode =>
					node.nodeType === "ProtocolDeclarationStatement",
			)

		for (let node of reportRecursiveProtocolDeclarations(
			scopedProtocolNodes,
			scope,
			sink,
		)) {
			cyclicProtocols.add(node)
		}
	}

	let hoist: Hoist = {
		sink,
		seedRound,
		groups,
		cyclicProtocols,
		hoistedTypes: new Map(),
		pendingPredicates: [],
		fillsWhenRead: [],
		filling: new Set(),
		aliases: new UnreadAliases(),
		pendingOf: new Map(
			pendingNodes.map((pending) => [pending.node, pending]),
		),
		unhoisted: new Set(pendingNodes),
		pendingProtocols: pendingProtocolNames(pendingNodes),
		reading: new Set(),
		demanded: new Set(),
		seededFor: new Set(),
		settling: null,
		unsettled: new Set(),
	}
	let { hoistedTypes, pendingPredicates, aliases } = hoist

	try {
		pendingNodes = withDeclarationDemands(
			declarationDemands(hoist, units, pendingNodes),
			() => hoistRounds(hoist, units, pendingNodes),
		)
	} finally {
		// Past the rounds, a reader meeting an unread predicate is refused.
		for (let predicate of hoist.fillsWhenRead) {
			fillWhenRead(predicate, null)
		}
	}

	// The last declarations to hoist were never offered to the seeding, and
	// an import naming one still has to bind before the bodies.
	seedRound?.("final")
	hoistRefusedDeclarations(pendingNodes, sink, hoistedTypes)

	// The final reading, after the seeding, since an answering Namespace may
	// arrive through an import. Nothing past hoisting meets `conjuncts: null`.
	aliases.rereadAll("final")
	fillPendingPredicates(pendingPredicates, sink, hoistedTypes, "final")

	// After the final seeding, so a clause is dropped only where its Protocol
	// never arrives. The rounds solved against unsettled clauses, so every
	// Scope's memo is dropped.
	let settledAny = false

	for (let unit of units) {
		for (let node of unit.nodes) {
			let type = hoistedTypes.get(node)

			if (
				type?.kind === "Namespace" &&
				node.nodeType === "NamespaceDefinitionStatement" &&
				sunk(node, unit.enrichment, sink, (trial) =>
					settleConformanceClauses(
						type,
						node,
						trial,
						hoist.unsettled,
					),
				)
			) {
				settledAny = true
			}
		}
	}

	if (settledAny) {
		for (let unit of units) {
			invalidateScopeMemos(unit.enrichment.scope)
		}
	}

	// Each recursive declaration is resolved once against the seeded Errors,
	// after the rounds so what else it names has hoisted. Its Diagnostics are
	// reported, so a typo inside a cycle still surfaces.
	finishGroups(groups, sink)

	for (let { node, enrichment } of recursiveNodes) {
		let result = sunk(node, enrichment, sink, (trial): common.Type => {
			// A throw here is a compiler bug, reported as one. The seeded
			// Error stays.
			try {
				return node.nodeType === "TypeAliasStatement"
					? resolveTypeAliasStatementType(node, trial)
					: resolveChoiceDeclarationStatementType(node, trial)
			} catch (error) {
				trial.diagnostics.reportInternalError(error, node.position)

				return { kind: "Error" }
			}
		})

		bindType(enrichment.scope, node.name.content, result)
		hoistedTypes.set(node, result)
	}

	// Where every declaration hoisted, a provided body whose `@` the
	// syntactic reading loses takes its reads from its typing. Each is typed
	// against the others' syntactic reads, which only ask for more.
	if (pendingNodes.length === 0) {
		let narrowed = units.flatMap((unit) =>
			unit.nodes.flatMap((node) => {
				let type = hoistedTypes.get(node)

				return node.nodeType === "ProtocolDeclarationStatement" &&
					type?.kind === "Protocol"
					? [
							{
								type,
								reads: typedProvidedReads(
									node,
									type,
									unit.enrichment,
								),
							},
						]
					: []
			}),
		)

		for (let { type, reads } of narrowed) {
			Object.assign(type.providedReads ?? {}, reads)
		}

		if (narrowed.some(({ reads }) => Object.keys(reads).length > 0)) {
			for (let scope of new Set(
				units.map((unit) => unit.enrichment.scope),
			)) {
				invalidateScopeMemos(scope)
			}
		}
	}

	return hoistedTypes
}

// The rounds, until every declaration hoists or the settling round makes no
// progress either. Answers the declarations that never hoisted.
function hoistRounds(
	hoist: Hoist,
	units: Array<HoistUnit>,
	pendingNodes: Array<PendingDeclaration>,
): Array<PendingDeclaration> {
	let { aliases, pendingPredicates } = hoist

	while (pendingNodes.length > 0) {
		// Seeded first, so an import the previous round made bindable is in
		// Scope while this round resolves.
		let seeded = hoist.seedRound?.("round") ?? false

		if (seeded) {
			aliases.advance()
		}

		// Filled before the declarations, so whatever reads conjuncts in
		// this round finds them written in.
		aliases.rereadAll("round")

		let unfilled = pendingPredicates.length

		fillPendingPredicates(
			pendingPredicates,
			hoist.sink,
			hoist.hoistedTypes,
			"round",
			aliases.blocks,
		)

		// A filled predicate counts as progress even if nothing hoists.
		let filled = pendingPredicates.length < unfilled

		if (filled) {
			aliases.advance()
		}

		hoist.demanded.clear()
		hoist.seededFor.clear()

		for (let pending of pendingNodes) {
			// A declaration may have hoisted on demand already.
			if (hoist.unhoisted.has(pending)) {
				hoistDeclaration(hoist, pending)
			}
		}

		let remainingNodes = pendingNodes.filter((pending) =>
			hoist.unhoisted.has(pending),
		)
		// A stall may only wait on a group that a member never settles.
		let stuck =
			remainingNodes.length === pendingNodes.length &&
			!seeded &&
			!filled &&
			!releaseStalledGroups(hoist.groups)

		// The first round that makes no progress is followed by one that
		// settles, and a second ends the hoist.
		if (stuck && hoist.settling !== null) {
			break
		}

		hoist.settling = stuck
			? new Set(units.map((unit) => modulePathOf(unit.enrichment.scope)))
			: null

		pendingNodes = remainingNodes
	}

	return pendingNodes
}

// Reads one declaration in a trial of its own and binds it, answering whether
// it hoisted. An Error, a taken name or `NotHoistedYet` keeps it back for a
// later round.
function hoistDeclaration(hoist: Hoist, pending: PendingDeclaration): boolean {
	let { node, enrichment } = pending
	let { scope } = enrichment
	let trial = enrichment.trial()
	let result: common.Type | common.ProtocolType

	hoist.reading.add(pending)

	try {
		result = hoistedTypeOf(
			node,
			trial,
			// Only the resolution reads the back edges. The result binds in
			// the declaration's own Scope.
			resolvingScope(hoist.groups, node, scope),
			{
				pendingProtocols:
					hoist.pendingProtocols.get(scope) ?? new Set(),
				settling: hoist.settling,
				unsettled: hoist.unsettled,
			},
			hoist.cyclicProtocols,
		)
	} catch (error) {
		if (error instanceof NotHoistedYet) {
			return false
		}

		// Any other throw is a compiler bug, reported against the
		// declaration, which leaves the rounds.
		let refusal = new Diagnostics()

		refusal.reportInternalError(error, node.position)
		hoist.sink(node, refusal)
		leaveRounds(hoist, pending)

		return false
	} finally {
		hoist.reading.delete(pending)
	}

	// Only an Error keeps a declaration back. A kept resolution's Warnings go
	// to the sink now, since a hoisted Type is not resolved again.
	if (
		trial.diagnostics.containsErrors() ||
		isTaken(scope, bindingKind(node), node.name.content)
	) {
		return false
	}

	hoist.sink(node, trial.diagnostics)
	// Before the binding, whose alias reading may demand names again.
	leaveRounds(hoist, pending)
	bindHoisted(hoist, pending, result)

	return true
}

// A declaration leaves the rounds once it hoists, or once a compiler bug stops
// its reading.
function leaveRounds(hoist: Hoist, pending: PendingDeclaration): void {
	let { node, enrichment } = pending

	hoist.unhoisted.delete(pending)

	if (node.nodeType === "ProtocolDeclarationStatement") {
		hoist.pendingProtocols.get(enrichment.scope)?.delete(node.name.content)
	}
}

// Binds a hoisted declaration's Type in its Scope. Then it reads a Namespace's
// or Protocol's predicate aliases, and puts a refined Alias on the fill list.
function bindHoisted(
	hoist: Hoist,
	{ node, enrichment }: PendingDeclaration,
	result: common.Type | common.ProtocolType,
): void {
	let { scope } = enrichment
	let { aliases, sink } = hoist
	let name = node.name.content
	let kind = bindingKind(node)

	if (kind === "protocol") {
		let protocol = result as common.ProtocolType

		bindProtocol(scope, name, protocol)
		registerProtocol(scope, protocol)
	} else if (kind === "type") {
		bindHoistedType(
			hoist.groups,
			node as HoistableTypeNode,
			scope,
			result as common.Type,
			sink,
		)
	} else {
		// A bodied static Property is enriched during the rounds, so a hoisted
		// value is counted as a Type is.
		bindDeclaredValue(scope, node.name, result as common.Type)
		countTypeDeclaration()
	}

	if (
		node.nodeType === "FunctionStatement" ||
		node.nodeType === "OverloadedFunctionStatement" ||
		node.nodeType === "NamespaceDefinitionStatement"
	) {
		scope.constants.add(name)
	}

	// The predicate aliases are read once the Namespace is in Scope, since a
	// body's calls on `@` may land on it. See "Predicate aliases" in
	// DEVELOPMENT.md.
	if (node.nodeType === "NamespaceDefinitionStatement") {
		let namespaceType = result as common.NamespaceType

		aliases.advance()
		aliases.read(
			() =>
				sunk(node, enrichment, sink, (again) =>
					derivePredicateAliases(node, namespaceType, again),
				),
			(conjunct) => conjunct.namespaceName === name,
		)
	} else if (node.nodeType === "ProtocolDeclarationStatement") {
		// The same for a Protocol's provided Methods.
		let protocolType = result as common.ProtocolType
		let names = new Set(Object.keys(protocolType.methods))

		aliases.read(
			() =>
				sunk(node, enrichment, sink, (again) =>
					deriveProvidedPredicateAliases(node, protocolType, again),
				),
			(conjunct) => names.has(conjunct.methodName),
		)
	}

	// A refined Alias joins the fill list with the object the fill writes
	// into, inside the wrapper for a generic Alias.
	if (node.nodeType === "TypeAliasStatement") {
		let refinement = pendingRefinementIn(result as common.Type)

		if (refinement !== null) {
			let entry = { node, enrichment, refinement }

			hoist.pendingPredicates.push(entry)
			hoist.fillsWhenRead.push(refinement.predicate)
			fillWhenRead(refinement.predicate, () => fillOnRead(hoist, entry))
		}
	}

	hoist.hoistedTypes.set(node, result)
}

// Fills a predicate a reader met unread, if it can be read now. A filled one
// counts as an arrival, as a round's fill does.
function fillOnRead(hoist: Hoist, entry: PendingPredicate): void {
	if (hoist.filling.has(entry)) {
		return
	}

	hoist.filling.add(entry)

	try {
		let reading = readPredicate(
			entry,
			hoist.sink,
			hoist.hoistedTypes,
			"round",
			hoist.aliases.blocks,
		)

		if (reading === "settled") {
			hoist.pendingPredicates.splice(
				hoist.pendingPredicates.indexOf(entry),
				1,
			)
			hoist.aliases.advance()
		}
	} finally {
		hoist.filling.delete(entry)
	}
}

// Each unit Scope's demand. A lookup there that misses a name hoists the
// Scope's own declaration of it. Failing that, it hoists the declarations of
// the name in the group's other Modules, then seeds the imports so one may
// bind here.
function declarationDemands(
	hoist: Hoist,
	units: Array<HoistUnit>,
	pendingNodes: Array<PendingDeclaration>,
): Map<enricher.Scope, DeclarationDemand> {
	let declared = new Map<enricher.Scope, Map<string, PendingDeclaration>>(
		units.map((unit) => [unit.enrichment.scope, new Map()]),
	)
	let anywhere = new Map<string, Array<PendingDeclaration>>()

	for (let pending of pendingNodes) {
		let key = `${bindingKind(pending.node)}:${pending.node.name.content}`
		let own = declared.get(pending.enrichment.scope)!

		// The first declaration of a name is the one that binds it.
		if (!own.has(key)) {
			own.set(key, pending)
		}

		anywhere.set(key, [...(anywhere.get(key) ?? []), pending])
	}

	return new Map(
		[...declared].map(([scope, own]) => [
			scope,
			(table, name) => {
				let key = `${table}:${name}`
				let pending = own.get(key)

				if (pending !== undefined) {
					demandDeclaration(hoist, pending)

					return
				}

				let elsewhere = anywhere.get(key) ?? []

				for (let other of elsewhere) {
					demandDeclaration(hoist, other)
				}

				// Once one has hoisted, an import of the name may bind.
				if (
					!hoist.seededFor.has(key) &&
					elsewhere.some((other) => !hoist.unhoisted.has(other))
				) {
					hoist.seededFor.add(key)

					if (hoist.seedRound?.("round") === true) {
						hoist.aliases.advance()
					}
				}
			},
		]),
	)
}

// Hoists a declaration a lookup asked for, unless it has hoisted, is being
// read, or was asked for in this round already. A member of a recursive group
// binds only once every member has settled, so asking for one asks for all.
function demandDeclaration(hoist: Hoist, pending: PendingDeclaration): void {
	let group = hoist.groups.of.get(pending.node)
	let asked =
		group === undefined
			? [pending]
			: group.members.flatMap(
					(member) => hoist.pendingOf.get(member) ?? [],
				)

	for (let member of asked) {
		if (
			hoist.unhoisted.has(member) &&
			!hoist.reading.has(member) &&
			!hoist.demanded.has(member)
		) {
			hoist.demanded.add(member)
			hoistDeclaration(hoist, member)
		}
	}
}

// The table of a Scope a hoisted declaration binds its name in.
function bindingKind(node: HoistableStatementNode): ScopeTable {
	switch (node.nodeType) {
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
			return "type"
		case "ProtocolDeclarationStatement":
			return "protocol"
		default:
			return "value"
	}
}

// Whether the Scope already binds the name in that table, which the hoist
// never overwrites.
function isTaken(
	scope: enricher.Scope,
	kind: ScopeTable,
	name: string,
): boolean {
	return scopeTable(scope, kind)[name] != null
}

// One round's reading of a declaration. A refined Alias reads only its
// skeleton, since the fill reads the predicate later. See "Reading a refined
// Alias" in DEVELOPMENT.md.
function hoistedTypeOf(
	node: HoistableStatementNode,
	enrichment: Enrichment,
	// Where a Type declaration reads its names: its Scope with the back edges
	// of its recursive group, if any.
	resolving: enricher.Scope,
	round: HoistRound,
	// The Protocols whose extensions form a cycle.
	cyclic: ReadonlySet<parser.ProtocolDeclarationStatementNode>,
): common.Type | common.ProtocolType {
	switch (node.nodeType) {
		case "TypeAliasStatement":
			return resolveTypeAliasStatementSkeleton(
				node,
				enrichment.within(resolving),
			)
		case "ChoiceDeclarationStatement":
			return resolveChoiceDeclarationStatementType(
				node,
				enrichment.within(resolving),
			)
		case "FunctionStatement":
			return resolveFunctionSignatureType(node.value, enrichment)
		case "OverloadedFunctionStatement":
			return resolveOverloadedFunctionStatementType(node, enrichment)
		case "ProtocolDeclarationStatement":
			return resolveProtocolDeclarationStatementType(node, enrichment, {
				deferOnPendingProtocols: round.pendingProtocols,
				ignoreExtensions: cyclic.has(node),
			})
		case "NamespaceDefinitionStatement":
			return resolveNamespaceDefinitionStatementType(
				node,
				enrichment,
				round,
			)
	}
}

// Reads a declaration in a trial, whose collector goes to the sink with the
// declaration.
function sunk<Result>(
	node: parser.ImplementationNode,
	enrichment: Enrichment,
	sink: HoistDiagnosticSink,
	read: (trial: Enrichment) => Result,
): Result {
	let trial = enrichment.trial()
	let result = read(trial)

	sink(node, trial.diagnostics)

	return result
}
