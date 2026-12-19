// Which prelude consts an emitted module needs, and the order they are
// declared in. See "Prelude reachability" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { unappliedIdentity } from "../helpers/appliedProtocols"
import { forEachSimpleChild, type SimpleNode } from "../visitor/typedSimple"
import { walkEstree } from "./estreeWalk"
import { stdlibMemberKey, stdlibMemberKeys } from "./names"
import {
	ESSENCE_METHOD_PREFIX,
	essenceMethodIdentifier,
	type PreludeFreeFunction,
	type PreludeNamespace,
} from "./prelude"
import {
	protocolEntryIdentity,
	providedMemberIdentifiers,
	type ProvidedMemberIdentifiers,
} from "./providedMethods"
import {
	dictionaryMergeName,
	dictionarySetName,
	isDictionaryUpdate,
	rewriteEssenceMember,
	rewriteEssenceProperty,
	rewriteFunctionStatement,
	rewriteNativeShim,
} from "./rewrite"
import type { Rewriting } from "./rewriting"

// The `$es_` consts a body names, which reachability follows, and the subset
// it needs as soon as it runs. See "Prelude emission order" in DEVELOPMENT.md.
export type EssenceMemberReferences = {
	references: Set<string>
	evaluatedReferences: Set<string>
}

// One member the emitted Program needs, with the kind that picks its band.
// The kind can not be read off the declaration.
export type EssenceMember = {
	kind: "function" | "value"
	declaration: estree.VariableDeclaration | estree.FunctionDeclaration
} & EssenceMemberReferences

// The bands of `essenceMemberBands` as one list, for the tests.
export function orderEssenceMembers(
	members: Map<string, EssenceMember>,
): Array<estree.VariableDeclaration | estree.FunctionDeclaration> {
	let bands = essenceMemberBands(members)

	return [...bands.functions, ...bands.values]
}

// The reached members in emission order: Function-valued members in
// discovery order, then static Properties ordered by what they read. Returned
// apart, since the pool stands between them. See "Prelude emission order" in
// DEVELOPMENT.md.
export function essenceMemberBands(members: Map<string, EssenceMember>): {
	functions: Array<estree.VariableDeclaration | estree.FunctionDeclaration>
	values: Array<estree.VariableDeclaration | estree.FunctionDeclaration>
} {
	let functions: Array<
		estree.VariableDeclaration | estree.FunctionDeclaration
	> = []
	let ordered: Array<
		estree.VariableDeclaration | estree.FunctionDeclaration
	> = []
	let values = new Map(
		[...members].filter(([, member]) => member.kind === "value"),
	)

	for (let member of members.values()) {
		if (member.kind === "function") {
			functions.push(member.declaration)
		}
	}

	// The Properties a Function reads once called, each with the chain of
	// Functions leading to it. Breadth first, so an error names the shortest
	// chain.
	let readsThroughFunctions = new Map<string, Map<string, Array<string>>>()

	let readsThrough = (functionName: string): Map<string, Array<string>> => {
		let known = readsThroughFunctions.get(functionName)

		if (known !== undefined) {
			return known
		}

		let reads = new Map<string, Array<string>>()
		let routes = new Map<string, Array<string>>([
			[functionName, [functionName]],
		])
		let pending: Array<string> = [functionName]

		while (pending.length > 0) {
			let current = pending.shift()!
			let route = routes.get(current)!

			for (let target of members.get(current)?.evaluatedReferences ??
				[]) {
				if (values.has(target)) {
					if (!reads.has(target)) {
						reads.set(target, route)
					}
				} else if (
					members.get(target)?.kind === "function" &&
					!routes.has(target)
				) {
					routes.set(target, [...route, target])
					pending.push(target)
				}
			}
		}

		readsThroughFunctions.set(functionName, reads)

		return reads
	}

	// The Properties a Property's value reads before its const is bound, each
	// with the Functions it was reached through. A reference only handed on is
	// not a read.
	let readsOf = (
		member: EssenceMember,
	): Array<{ target: string; through: Array<string> }> => {
		let reads: Array<{ target: string; through: Array<string> }> = []

		for (let reference of member.evaluatedReferences) {
			if (values.has(reference)) {
				reads.push({ target: reference, through: [] })
			} else if (members.get(reference)?.kind === "function") {
				for (let [target, through] of readsThrough(reference)) {
					reads.push({ target, through })
				}
			}
		}

		return reads
	}

	let finished = new Set<string>()
	let path: Array<string> = []
	let onPath = new Set<string>()

	let walk = (name: string, through: Array<string>): void => {
		let member = values.get(name)!
		let depth = path.length

		path.push(...through, name)
		onPath.add(name)

		for (let read of readsOf(member)) {
			if (onPath.has(read.target)) {
				let cycle = [
					...path.slice(path.indexOf(read.target)),
					...read.through,
					read.target,
				]

				throw new Error(
					`The standard library's static Properties read each other in a cycle, so no order of their consts can initialise them all — one of them is read before it exists:\n\n  ${cycle.join(
						" -> ",
					)}`,
				)
			}

			if (!finished.has(read.target)) {
				walk(read.target, read.through)
			}
		}

		path.length = depth
		onPath.delete(name)
		finished.add(name)
		ordered.push(member.declaration)
	}

	for (let name of values.keys()) {
		if (!finished.has(name)) {
			walk(name, [])
		}
	}

	return { functions, values: ordered }
}

export type PreludeReach = "reached" | "whole"

// One prelude member before it is reached: its edges, and how to emit it.
// Only a reached member is rewritten.
type Candidate = {
	kind: EssenceMember["kind"]
	declare: () => EssenceMember["declaration"]
} & EssenceMemberReferences

// What the prelude holds, as the tables `essenceMethodReferences` answers an
// edge from.
export function preludeTablesOf(
	prelude: Array<PreludeNamespace>,
	freeFunctions: Array<PreludeFreeFunction> = [],
): PreludeTables {
	// Protocols and Namespaces are separate tables, so a Protocol spelled
	// like a Namespace can not draw the other's edge.
	let namespaces = prelude.filter((entry) => entry.protocol !== true)
	let provided = providedMemberIdentifiers(
		prelude.filter((entry) => entry.protocol === true),
	)

	// The bodied Methods, the only Methods an edge can reach.
	let implemented = stdlibMemberKeys(namespaces, (namespace) =>
		Object.keys(namespace.node.methods),
	)

	// The bodied free Functions, by the mangled name a call site resolves to.
	let implementedFreeFunctions = new Set(
		freeFunctions.map((freeFunction) => freeFunction.name),
	)

	// The natives with a shim, reached by a call that leaves an Argument out.
	let shimmed = stdlibMemberKeys(namespaces, (namespace) =>
		namespace.node.nativeShims.map((shim) => shim.memberName),
	)

	// The shims that merge a Record default, which every call reaches.
	let mergingShimmed = stdlibMemberKeys(namespaces, (namespace) =>
		namespace.node.nativeShims
			.filter((shim) => shim.prologue.length > 0)
			.map((shim) => shim.memberName),
	)

	// The static Properties with a value. A Property read looks like a static
	// Method reference, so which table answers tells them apart.
	let implementedProperties = stdlibMemberKeys(namespaces, (namespace) =>
		Object.keys(namespace.node.properties),
	)

	return {
		implemented,
		implementedFreeFunctions,
		implementedProperties,
		shimmed,
		provided,
		mergingShims: mergingShimmed,
	}
}

// The prelude consts the Programs' emitted sections name, from which
// reachability starts. They are read off the typed Programs, as each
// candidate's edges are, so one walk describes every edge. See "Prelude
// reachability" in DEVELOPMENT.md.
export function preludeRoots(
	prelude: Array<PreludeNamespace>,
	freeFunctions: Array<PreludeFreeFunction>,
	programs: ReadonlyArray<common.typedSimple.Program>,
): Set<string> {
	if (prelude.length === 0 && freeFunctions.length === 0) {
		return new Set()
	}

	return essenceMethodReferences(
		programs.flatMap(
			(program): Array<SimpleNode> =>
				program.tests === null
					? [program.implementation]
					: [program.implementation, program.tests],
		),
		preludeTablesOf(prelude, freeFunctions),
	).references
}

// The prelude consts the emitted code needs, found by a fixed point over the
// candidates' own references from `roots`. Only the reached candidates are
// rewritten. See "Prelude reachability" in DEVELOPMENT.md.
export function reachableEssenceMethods(
	prelude: Array<PreludeNamespace>,
	roots: ReadonlySet<string>,
	rewriting: Rewriting,
	freeFunctions: Array<PreludeFreeFunction> = [],
	// `whole` keeps every candidate, for a host's build. See "Emit targets"
	// in DEVELOPMENT.md.
	reach: PreludeReach = "reached",
): Map<string, EssenceMember> {
	if (prelude.length === 0 && freeFunctions.length === 0) {
		return new Map()
	}

	// Protocols and Namespaces are separate tables, so a Protocol spelled
	// like a Namespace can not draw the other's edge.
	let protocols = prelude.filter((entry) => entry.protocol === true)
	let namespaces = prelude.filter((entry) => entry.protocol !== true)
	let tables = preludeTablesOf(prelude, freeFunctions)
	let provided = tables.provided!
	// A body of the library is mapped to the file that declares it, if at all.
	let within = (filePath: string | undefined): Rewriting =>
		rewriting.emission.mapsLibrary === true && filePath !== undefined
			? { ...rewriting, sourcePath: filePath }
			: rewriting

	// Each candidate's edges come from its typed body, not its emitted const.
	// See "Prelude reachability" in DEVELOPMENT.md.
	let methodCandidates: Array<[string, Candidate]> = namespaces.flatMap(
		(namespace) =>
			Object.entries(namespace.node.methods).map(
				([memberName, method]): [string, Candidate] => [
					essenceMethodIdentifier(namespace.name, memberName),
					{
						kind: "function",
						declare: () =>
							rewriteEssenceMember(
								essenceMethodIdentifier(
									namespace.name,
									memberName,
								),
								method,
								within(namespace.filePath),
							),
						...essenceMethodReferences(method.method.value, tables),
					},
				],
			),
	)

	// A static Property with a value belongs in the value band.
	let propertyCandidates: Array<[string, Candidate]> = namespaces.flatMap(
		(namespace) =>
			Object.entries(namespace.node.properties).map(
				([memberName, value]): [string, Candidate] => [
					essenceMethodIdentifier(namespace.name, memberName),
					{
						kind: "value",
						declare: () =>
							rewriteEssenceProperty(
								namespace.name,
								memberName,
								value,
								within(namespace.filePath),
							),
						...essenceMethodReferences(value, tables),
					},
				],
			),
	)

	// A bodied free Function shares the fixed point, since edges cross
	// between kinds.
	let freeFunctionCandidates: Array<[string, Candidate]> = freeFunctions.map(
		(freeFunction): [string, Candidate] => [
			freeFunction.name,
			{
				kind: "function",
				declare: () =>
					rewriteFunctionStatement(
						freeFunction.node,
						within(freeFunction.filePath),
					),
				...essenceMethodReferences(freeFunction.node.value, tables),
			},
		],
	)

	// A native shim, whose edges are whatever its defaults reach.
	let shimCandidates: Array<[string, Candidate]> = namespaces.flatMap(
		(namespace) =>
			namespace.node.nativeShims.map((shim): [string, Candidate] => [
				essenceMethodIdentifier(namespace.name, shim.memberName),
				{
					kind: "function",
					declare: () =>
						rewriteNativeShim(
							namespace.name,
							shim,
							within(namespace.filePath),
						),
					...essenceMethodReferences(
						// A Record default stands in the prologue instead.
						[...shim.parameters, ...shim.prologue],
						tables,
					),
				},
			]),
	)

	// A Protocol's provided Methods, under their names from `provided`.
	let protocolCandidates: Array<[string, Candidate]> = protocols.flatMap(
		(protocol) =>
			Object.entries(protocol.node.methods).map(
				([memberName, method]): [string, Candidate] => [
					provided
						.get(protocolEntryIdentity(protocol))!
						.get(memberName)!,
					{
						kind: "function",
						declare: () =>
							rewriteEssenceMember(
								provided
									.get(protocolEntryIdentity(protocol))!
									.get(memberName)!,
								method,
								within(protocol.filePath),
							),
						...essenceMethodReferences(method.method.value, tables),
					},
				],
			),
	)

	let candidates = new Map<string, Candidate>([
		...methodCandidates,
		...protocolCandidates,
		...propertyCandidates,
		...freeFunctionCandidates,
		...shimCandidates,
	])

	let reached = new Map<string, Candidate>()
	let pending: Array<string> = []

	let include = (names: ReadonlySet<string>): void => {
		for (let name of names) {
			let candidate = candidates.get(name)

			if (candidate === undefined || reached.has(name)) {
				continue
			}

			reached.set(name, candidate)
			pending.push(name)
		}
	}

	// Seeded from the roots, or under `whole` with every candidate, in
	// candidate order.
	include(reach === "whole" ? new Set(candidates.keys()) : roots)

	while (pending.length > 0) {
		include(candidates.get(pending.pop()!)!.references)
	}

	// Rewritten in discovery order, so the pool records in that order too.
	let reachable = new Map<string, EssenceMember>()

	for (let [
		name,
		{ kind, declare, references, evaluatedReferences },
	] of reached) {
		reachable.set(name, {
			kind,
			declaration: declare(),
			references,
			evaluatedReferences,
		})
	}

	return reachable
}

// What the prelude holds, keyed by `stdlibMemberKey` except where a table says
// otherwise. Each table answers one kind of edge.
export type PreludeTables = {
	// The bodied Methods.
	implemented: Set<string>
	// The bodied free Functions, by the mangled name a call resolves to.
	implementedFreeFunctions?: Set<string>
	// The static Properties with a value.
	implementedProperties?: Set<string>
	// The natives with a shim, asked only where a call left an Argument out.
	shimmed?: Set<string>
	// The consts of Protocols' provided Methods, asked only where
	// `providedBy` says a Protocol answered.
	provided?: ProvidedMemberIdentifiers
	// The natives whose shim merges a Record default, asked where a call
	// left nothing out.
	mergingShims?: Set<string>
}

// The prelude consts a typed body names, and which of them it evaluates.
// INVARIANT: it recognises every shape `namespaceMember` emits as a `$es_`
// Identifier. See "Prelude reachability" in DEVELOPMENT.md.
export function essenceMethodReferences(
	root: SimpleNode | ReadonlyArray<SimpleNode>,
	{
		implemented,
		implementedFreeFunctions = new Set(),
		implementedProperties = new Set(),
		shimmed = new Set(),
		provided = new Map(),
		mergingShims = new Set(),
	}: PreludeTables,
): EssenceMemberReferences {
	let references = new Set<string>()
	let evaluatedReferences = new Set<string>()

	// A name only reaches its const when it is evaluated: called, or read as a
	// Property's value. A Function handed on is an edge that has not run yet.
	let reach = (name: string, evaluated: "evaluated" | "named"): void => {
		references.add(name)

		if (evaluated === "evaluated") {
			evaluatedReferences.add(name)
		}
	}

	let considerProvided = (protocolName: string, memberName: string): void => {
		let name = provided
			.get(unappliedIdentity(protocolName))
			?.get(memberName)

		if (name !== undefined) {
			reach(name, "evaluated")
		}
	}

	let consider = (
		namespaceName: string,
		memberName: string,
		members: Set<string>,
		evaluated: "evaluated" | "named",
	): void => {
		if (members.has(stdlibMemberKey(namespaceName, memberName))) {
			reach(essenceMethodIdentifier(namespaceName, memberName), evaluated)
		}
	}

	// One branch of a Union dispatch, as `UnionMethodInvocation` and the
	// optimiser's `dispatch-chain` both hold them.
	let considerDispatch = (dispatch: {
		namespaceName: string
		methodName: string
		omittedParameterIndices: Array<number>
		providedBy?: string
	}): void => {
		if (dispatch.providedBy !== undefined) {
			considerProvided(dispatch.providedBy, dispatch.methodName)
		} else {
			consider(
				dispatch.namespaceName,
				dispatch.methodName,
				implemented,
				"evaluated",
			)
		}

		consider(
			dispatch.namespaceName,
			dispatch.methodName,
			dispatch.omittedParameterIndices.length > 0
				? shimmed
				: mergingShims,
			"evaluated",
		)
	}

	// `stored` is "stored" where a Function reference is only handed on, and
	// "called" under any call, which may run it at once. See "Prelude
	// reachability" in DEVELOPMENT.md.
	let visit = (node: SimpleNode, stored: "stored" | "called"): void => {
		let isUpdatingDictionary =
			node.nodeType === "Combination" && isDictionaryUpdate(node.lhs.type)

		if (
			node.nodeType === "MethodInvocation" ||
			node.nodeType === "UnionMethodInvocation" ||
			node.nodeType === "FunctionInvocation" ||
			isUpdatingDictionary ||
			(node.nodeType === "Intrinsic" && node.kind === "dispatch-chain") ||
			// An inlined loop runs its bodies, as the call it replaced did.
			(node.nodeType === "Intrinsic" && node.kind === "inline-loop")
		) {
			stored = "called"
		}

		// A Function only named where it is stored is not evaluated there.
		let read: "evaluated" | "named" =
			stored === "stored" ? "named" : "evaluated"

		if (node.nodeType === "MethodInvocation") {
			let namespaceName = node.base.name
			let memberName = node.member.name

			// The node, not the name, picks the table, as in `namespaceMember`.
			if (node.providedBy !== undefined) {
				considerProvided(node.providedBy, memberName)
			} else {
				consider(namespaceName, memberName, implemented, "evaluated")
			}

			consider(
				namespaceName,
				memberName,
				node.omitsArguments === true ? shimmed : mergingShims,
				"evaluated",
			)
		} else if (node.nodeType === "UnionMethodInvocation") {
			for (let dispatch of node.cases) {
				considerDispatch(dispatch)
			}
		} else if (node.nodeType === "Intrinsic") {
			// The optimiser's intrinsics draw the edges of the nodes they
			// replaced: `dispatch-chain` a Union dispatch's cases, `direct-method`
			// a devirtualised witness's Method, which its site calls.
			if (node.kind === "dispatch-chain") {
				for (let dispatch of node.cases) {
					considerDispatch(dispatch)
				}
			} else if (node.kind === "direct-method") {
				consider(
					node.namespaceName,
					node.memberName,
					implemented,
					"evaluated",
				)
				consider(
					node.namespaceName,
					node.memberName,
					mergingShims,
					"evaluated",
				)
			}
		} else if (node.nodeType === "Lookup") {
			// A Namespace member only where the base's Type is a Namespace, or
			// the Lookup names one. A local named like a Namespace is a Record.
			let namespaceName =
				node.namespaceName ??
				(node.base.nodeType === "Identifier" &&
				node.base.type?.kind === "Namespace"
					? node.base.name
					: undefined)
			let memberName = node.member.name

			if (namespaceName !== undefined) {
				// A provided member is the Protocol's const.
				if (node.providedBy !== undefined) {
					considerProvided(node.providedBy, memberName)
				} else {
					// A static Method is evaluated where called; a Property
					// wherever it is named.
					consider(namespaceName, memberName, implemented, read)
					consider(
						namespaceName,
						memberName,
						implementedProperties,
						"evaluated",
					)
					// A bare reference to a merging native is its shim too.
					consider(namespaceName, memberName, mergingShims, read)
				}
			}
		} else if (node.nodeType === "Combination" && isUpdatingDictionary) {
			let memberName =
				node.rhs.nodeType === "DictionaryValue"
					? dictionarySetName
					: dictionaryMergeName

			consider("Dictionary", memberName, implemented, "evaluated")
			consider("Dictionary", memberName, mergingShims, "evaluated")
		} else if (node.nodeType === "ConformanceValue") {
			// A witness is called at full arity, so a merging shim counts.
			for (let namespaceMethodName of Object.values(node.methodMap)) {
				consider(
					node.namespaceName,
					namespaceMethodName,
					implemented,
					read,
				)
				consider(
					node.namespaceName,
					namespaceMethodName,
					mergingShims,
					read,
				)
			}

			// A provided Method is the shared const of the Protocol that wrote
			// it.
			for (let [memberName, protocolName] of Object.entries(
				node.providedMethods ?? {},
			)) {
				considerProvided(protocolName, memberName)
			}
		} else if (node.nodeType === "FunctionInvocation") {
			// A bare free-Function call, already mangled, names its const by
			// that name when the Function is bodied.
			let callee = node.name

			if (
				callee.nodeType === "Identifier" &&
				implementedFreeFunctions.has(callee.name)
			) {
				reach(callee.name, "evaluated")
			}

			// Only the call knows whether it left an Argument out, which sends
			// it to the shim.
			if (
				node.omitsArguments === true &&
				callee.nodeType === "Lookup" &&
				callee.base.nodeType === "Identifier"
			) {
				consider(
					callee.base.name,
					callee.member.name,
					shimmed,
					"evaluated",
				)
			}
		}

		forEachSimpleChild(node, (child) => visit(child, stored))
	}

	for (let node of Array.isArray(root) ? root : [root]) {
		visit(node as SimpleNode, "stored")
	}

	return { references, evaluatedReferences }
}

// Every Identifier in the tree, bindings included, but no non-computed member
// or key: `{ isNot: Boolean.isNot }` names only `Boolean`. Over-collecting is
// the safe direction.
export function referencedNames(root: unknown): Set<string> {
	let names = new Set<string>()

	walkEstree(root, (node, container, key) => {
		if (
			container !== null &&
			!Array.isArray(container) &&
			container["computed"] === false &&
			(key === "property" || key === "key")
		) {
			return "skip"
		}

		if (node["type"] === "Identifier" && typeof node["name"] === "string") {
			names.add(node["name"])

			return "skip"
		}

		return undefined
	})

	return names
}

// Throws when the finished tree names a `$es_` const that was not emitted.
// It reads the emitted JavaScript, while reachability reads typed bodies, so a
// shape `essenceMethodReferences` misses fails the compile instead of the run.
// It answers only for `$es_` names. A bodied free Function's const carries its
// bare name, which a user's Function may share, so a missed free-Function
// edge is not caught here.
export function checkEssenceMethodsAreDeclared(
	program: estree.Program,
	declared: ReadonlySet<string>,
): void {
	for (let name of referencedNames(program.body)) {
		if (name.startsWith(ESSENCE_METHOD_PREFIX) && !declared.has(name)) {
			throw new Error(
				`The emitted Program names '${name}', but no const was emitted for it. This is a bug in the Compiler.`,
			)
		}
	}
}
