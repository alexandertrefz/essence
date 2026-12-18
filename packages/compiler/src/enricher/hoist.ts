import type { common, enricher, parser } from "@essence-lang/interfaces"

import { Diagnostics, primary } from "../diagnostics/index"
import { NotHoistedYet, takePendingCopies } from "../types/pendingRefinements"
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

	for (let index = pending.length - 1; index >= 0; index--) {
		let entry = pending[index]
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
							// Rebuilt per attempt, so a Namespace hoisted since is
							// in Scope.
							trial.within(refinementPredicateScope(node, trial)),
						)
		} catch (error) {
			if (!(error instanceof NotHoistedYet)) {
				throw error
			}

			waiting.set(entry, error.refinement)

			continue
		}

		if (
			pass === "round" &&
			(trial.diagnostics.containsErrors() || result === null)
		) {
			continue
		}

		// Conjuncts are written once, so a leaf naming an unread alias
		// waits for a later round.
		if (
			pass === "round" &&
			result !== null &&
			result.some(unread ?? (() => false))
		) {
			continue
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

			// A written receiver skips a pending Alias, so the answers worked
			// out before this fill are dropped.
			countTypeDeclaration()
		}

		pending.splice(index, 1)
	}

	return waiting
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

// Each round hoists what it can resolve, until every declaration is hoisted or
// a round makes no progress.
function hoistInRounds(
	units: Array<HoistUnit>,
	sink: HoistDiagnosticSink,
	seedRound: ((pass: HoistPass) => boolean) | undefined,
): HoistedTypes {
	let hoistedTypes: HoistedTypes = new Map()
	let pendingPredicates: Array<PendingPredicate> = []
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

	// The Namespaces and Protocols whose Methods could not all be read as
	// predicate aliases yet, because a body named something still to come.
	// Each is read again once `hoistGeneration` moves, and before the final
	// fill.
	let hoistGeneration = 0
	let unreadAliases: Array<{
		blocks: (conjunct: common.PredicateConjunct) => boolean
		reread: () => boolean
		attemptedAt: number
	}> = []
	// The final pass reads every entry again, even one tried this generation.
	let rereadAliases = (pass: HoistPass): void => {
		unreadAliases = unreadAliases.filter((entry) => {
			if (pass === "round" && entry.attemptedAt === hoistGeneration) {
				return true
			}

			entry.attemptedAt = hoistGeneration

			return !entry.reread()
		})
	}
	// Whether a leaf could still be read further. An unread Namespace blocks
	// the leaves naming it. An unread Protocol blocks those naming one of its
	// Methods, since a conformer's leaf names its own Namespace.
	let unreadLeaf = (conjunct: common.PredicateConjunct): boolean =>
		unreadAliases.some((entry) => entry.blocks(conjunct))
	// Set for the round after one that made no progress, which settles. See
	// "Static Properties while hoisting" in DEVELOPMENT.md.
	let settling: ReadonlySet<string | null> | null = null
	let unsettled = new Set<common.NamespaceType>()

	while (pendingNodes.length > 0) {
		// Seeded first, so an import the previous round made bindable is in
		// Scope while this round resolves.
		let seeded = seedRound?.("round") ?? false

		if (seeded) {
			hoistGeneration++
		}

		// Filled before the declarations, so whatever reads conjuncts in
		// this round finds them written in.
		rereadAliases("round")

		let unfilled = pendingPredicates.length

		fillPendingPredicates(
			pendingPredicates,
			sink,
			hoistedTypes,
			"round",
			unreadLeaf,
		)

		// A filled predicate counts as progress even if nothing hoists.
		let filled = pendingPredicates.length < unfilled

		if (filled) {
			hoistGeneration++
		}

		let remainingNodes: Array<PendingDeclaration> = []
		// The Protocols still pending, per Scope. A Namespace conforming to
		// one throws `NotHoistedYet`, since it must reach Scope with its bounds.
		let pendingProtocols = pendingProtocolNames(pendingNodes)

		for (let pending of pendingNodes) {
			let { node, enrichment } = pending
			let { scope } = enrichment
			// Only the resolution reads the back edges. The result binds in
			// the declaration's own Scope.
			let resolving = resolvingScope(groups, node, scope)
			// Read in a collector of its own, since an Error keeps the
			// declaration back for a later round.
			let trial = enrichment.trial()
			let result: common.Type | common.ProtocolType

			try {
				result = hoistedTypeOf(
					node,
					trial,
					resolving,
					{
						pendingProtocols:
							pendingProtocols.get(scope) ?? new Set(),
						settling,
						unsettled,
					},
					cyclicProtocols,
				)
			} catch (error) {
				// Only `NotHoistedYet` is retried. Any other throw is a
				// compiler bug, reported against the declaration.
				if (error instanceof NotHoistedYet) {
					remainingNodes.push(pending)
				} else {
					let refusal = new Diagnostics()

					refusal.reportInternalError(error, node.position)
					sink(node, refusal)
				}

				continue
			}

			let name = node.name.content
			let kind = bindingKind(node)
			let taken = isTaken(scope, kind, name)

			// Only an Error keeps a declaration back. A kept resolution's
			// Warnings go to the sink now, since a hoisted Type is not resolved
			// again.
			if (!trial.diagnostics.containsErrors() && !taken) {
				sink(node, trial.diagnostics)

				if (kind === "protocol") {
					let protocol = result as common.ProtocolType

					bindProtocol(scope, name, protocol)
					registerProtocol(scope, protocol)
				} else if (kind === "type") {
					bindHoistedType(
						groups,
						node as HoistableTypeNode,
						scope,
						result as common.Type,
						sink,
					)
				} else {
					// A bodied static Property is enriched during the rounds,
					// so a hoisted value is counted as a Type is.
					bindDeclaredValue(scope, node.name, result as common.Type)
					countTypeDeclaration()
				}

				if (
					node.nodeType === "FunctionStatement" ||
					node.nodeType === "OverloadedFunctionStatement" ||
					node.nodeType === "NamespaceDefinitionStatement"
				) {
					scope.constants.add(node.name.content)
				}

				// The predicate aliases are read once the Namespace is in
				// Scope, since a body's calls on `@` may land on it. See
				// "Predicate aliases" in DEVELOPMENT.md.
				if (node.nodeType === "NamespaceDefinitionStatement") {
					let namespaceType = result as common.NamespaceType
					let reread = (): boolean =>
						sunk(node, enrichment, sink, (again) =>
							derivePredicateAliases(node, namespaceType, again),
						)

					hoistGeneration++

					if (!reread()) {
						unreadAliases.push({
							blocks: (conjunct) =>
								conjunct.namespaceName === node.name.content,
							reread,
							attemptedAt: hoistGeneration,
						})
					}
				} else if (node.nodeType === "ProtocolDeclarationStatement") {
					// The same for a Protocol's provided Methods.
					let protocolType = result as common.ProtocolType
					let reread = (): boolean =>
						sunk(node, enrichment, sink, (again) =>
							deriveProvidedPredicateAliases(
								node,
								protocolType,
								again,
							),
						)

					if (!reread()) {
						let names = new Set(Object.keys(protocolType.methods))

						unreadAliases.push({
							blocks: (conjunct) =>
								names.has(conjunct.methodName),
							reread,
							attemptedAt: hoistGeneration,
						})
					}
				}

				// A refined Alias joins the fill list with the object the fill
				// writes into, inside the wrapper for a generic Alias.
				if (node.nodeType === "TypeAliasStatement") {
					let refinement = pendingRefinementIn(result as common.Type)

					if (refinement !== null) {
						pendingPredicates.push({
							node,
							enrichment,
							refinement,
						})
					}
				}

				hoistedTypes.set(node, result)
			} else {
				remainingNodes.push(pending)
			}
		}

		// A stall may only wait on a group that a member never settles.
		let stuck =
			remainingNodes.length === pendingNodes.length &&
			!seeded &&
			!filled &&
			!releaseStalledGroups(groups)

		// The first round that makes no progress is followed by one that
		// settles, and a second ends the hoist.
		if (stuck && settling !== null) {
			break
		}

		settling = stuck
			? new Set(units.map((unit) => modulePathOf(unit.enrichment.scope)))
			: null

		pendingNodes = remainingNodes
	}

	// The last declarations to hoist were never offered to the seeding, and
	// an import naming one still has to bind before the bodies.
	seedRound?.("final")
	hoistRefusedDeclarations(pendingNodes, sink, hoistedTypes)

	// The final reading, after the seeding, since an answering Namespace may
	// arrive through an import. Nothing past hoisting meets `conjuncts: null`.
	rereadAliases("final")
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
					settleConformanceClauses(type, node, trial, unsettled),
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

// The table of a Scope a hoisted declaration binds its name in.
function bindingKind(
	node: HoistableStatementNode,
): "type" | "protocol" | "value" {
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
	kind: "type" | "protocol" | "value",
	name: string,
): boolean {
	let table =
		kind === "type"
			? scope.types
			: kind === "protocol"
				? scope.protocols
				: scope.members

	return table[name] != null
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
