import type { common } from "@essence-lang/interfaces"

import { stdlibMemberKey, stdlibMemberKeys } from "./names"

// The prelude the rewriter is handed: the standard library members with
// Essence bodies, simplified and optimised as the Program was. `stdlib/prelude.ts`
// builds it. This file answers which half of a Namespace a member belongs to.
// See "The standard library prelude" in DEVELOPMENT.md.

// A Namespace with at least one bodied member. A wholly native Namespace
// never appears here.
export type PreludeNamespace = {
	name: string
	node: common.typedSimple.NamespaceDefinitionStatementNode
	// Set for a Protocol's provided Methods. It picks the const name through
	// `protocolMemberIdentifier`, and is a flag because a Protocol and a
	// Namespace may share a name.
	protocol?: true
	// The Protocol identity an Invocation's `providedBy` names.
	identity?: string
	// The library source that declares it, which a map of the library names.
	filePath?: string
}

export type PreludeFreeFunction = {
	name: string
	node: common.typedSimple.FunctionStatementNode
	filePath?: string
}

export type Prelude = {
	namespaces: Array<PreludeNamespace>
	// The bodied free Functions. The Rewriter emits only those a Program
	// reaches.
	freeFunctions: Array<PreludeFreeFunction>
	// The native free Functions, which the Rewriter reads off the runtime
	// `functions` module. A free Function is bodied unless this set names it.
	nativeFreeFunctions: ReadonlySet<string>
}

// The prefix on its own, so the Rewriter can check that every name wearing
// it in a finished tree has a const.
export const ESSENCE_METHOD_PREFIX = "$es_"

// The const name of a bodied standard library member. No user identifier
// contains `_`, so none can collide. See "Const names" in DEVELOPMENT.md.
export function essenceMethodIdentifier(
	namespaceName: string,
	memberName: string,
): string {
	return `${ESSENCE_METHOD_PREFIX}${namespaceName}_${memberName}`
}

// The const name of a Protocol's provided Method. The double `_` keeps it
// apart from a Namespace member of the same name. See "Const names" in
// DEVELOPMENT.md.
export function protocolMemberIdentifier(
	protocolName: string,
	memberName: string,
): string {
	return `${ESSENCE_METHOD_PREFIX}${protocolName}__${memberName}`
}

// The `(Namespace, member)` pairs of one prelude, by what each is. Both
// halves of a lookup arrive overload-mangled. See "Which member is which" in
// DEVELOPMENT.md.
type PreludeMembers = {
	methods: ReadonlySet<string>
	// The native members that declare a default. Only a call that leaves an
	// Argument out goes through the shim.
	shims: ReadonlySet<string>
	// The shims whose default is a Record, which the shim's `prologue` merges
	// into a written Argument. Every call goes through such a shim.
	mergingShims: ReadonlySet<string>
	// The static Properties given a value. They are asked apart from Methods
	// because a Property's const is ordered by what it reads.
	properties: ReadonlySet<string>
}

let membersByPrelude = new WeakMap<Prelude, PreludeMembers>()

function membersOf(prelude: Prelude): PreludeMembers {
	let members = membersByPrelude.get(prelude)

	if (members === undefined) {
		members = collectMembers(prelude.namespaces)
		membersByPrelude.set(prelude, members)
	}

	return members
}

function collectMembers(namespaces: Array<PreludeNamespace>): PreludeMembers {
	// A provided Method is reached through `providedBy`, never by a Namespace
	// lookup.
	let declared = namespaces.filter((namespace) => namespace.protocol !== true)

	return {
		methods: stdlibMemberKeys(declared, (namespace) =>
			Object.keys(namespace.node.methods),
		),
		shims: stdlibMemberKeys(namespaces, (namespace) =>
			namespace.node.nativeShims.map((shim) => shim.memberName),
		),
		mergingShims: stdlibMemberKeys(namespaces, (namespace) =>
			namespace.node.nativeShims
				.filter((shim) => shim.prologue.length > 0)
				.map((shim) => shim.memberName),
		),
		properties: stdlibMemberKeys(namespaces, (namespace) =>
			Object.keys(namespace.node.properties),
		),
	}
}

function memberIdentifier(
	members: ReadonlySet<string>,
	namespaceName: string,
	memberName: string,
): string | null {
	return members.has(stdlibMemberKey(namespaceName, memberName))
		? essenceMethodIdentifier(namespaceName, memberName)
		: null
}

export function essenceMethodName(
	prelude: Prelude,
	namespaceName: string,
	memberName: string,
): string | null {
	return memberIdentifier(
		membersOf(prelude).methods,
		namespaceName,
		memberName,
	)
}

export function nativeShimName(
	prelude: Prelude,
	namespaceName: string,
	memberName: string,
): string | null {
	return memberIdentifier(membersOf(prelude).shims, namespaceName, memberName)
}

export function mergingNativeShimName(
	prelude: Prelude,
	namespaceName: string,
	memberName: string,
): string | null {
	return memberIdentifier(
		membersOf(prelude).mergingShims,
		namespaceName,
		memberName,
	)
}

export function essencePropertyName(
	prelude: Prelude,
	namespaceName: string,
	memberName: string,
): string | null {
	return memberIdentifier(
		membersOf(prelude).properties,
		namespaceName,
		memberName,
	)
}
