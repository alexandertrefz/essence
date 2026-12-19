// One rewriting's state: what is being emitted, and the modes a stretch of
// the walk hands down. See "One rewriting's state" in DEVELOPMENT.md.
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import type { PooledConstant } from "./constantPool"
import {
	BUNDLE_TARGET,
	type EmitTarget,
	moduleSpelling,
	spelledFrom,
} from "./emitTarget"
import { compilerOwnedNames } from "./names"
import type { Prelude } from "./prelude"
import type { ProvidedMemberIdentifiers } from "./providedMethods"

// What is being emitted: the graph's Module spellings, their target, the
// provided Members and the prelude. Empty and `bundle` outside an emission.
export type Emission = {
	spellings: ReadonlyMap<string, string>
	target: EmitTarget
	providedMembers: ProvidedMemberIdentifiers
	prelude: Prelude
	// Whether the prelude is mapped to the library's sources, which only a
	// debugger asks for. See "Source maps" in DEVELOPMENT.md.
	mapsLibrary?: boolean
}
// What the rewriting of a node knows of where it stands, and where it records
// what it used. A stretch of the walk that changes a mode hands down a copy;
// what a body records goes on an object it shares. See "One rewriting's
// state" in DEVELOPMENT.md.
export type Rewriting = {
	emission: Emission
	// The canonical path of the Module being emitted, which a node's `loc`
	// names. Null for code the compiler writes of its own accord, which is
	// left unmapped.
	sourcePath: string | null
	// The compiler-owned names a user Namespace took, one set per emitted
	// block, innermost last. See "Shadowed Namespaces" in DEVELOPMENT.md.
	namespaceScopes: ReadonlyArray<Set<string>>
	// The completing body that lexically encloses the code, whose `$ctx` is in
	// scope, marked once the code uses it. Null outside one.
	completing: { contextTaken: boolean } | null
	// The constant pool of the module being emitted, or null while pooling is
	// off. See "The constant pool" in DEVELOPMENT.md.
	pool: Map<string, PooledConstant> | null
}
// A rewriting of one emission, outside any Module's pass.
export function rewritingFor(emission: Emission): Rewriting {
	return {
		emission,
		sourcePath: null,
		namespaceScopes: [new Set()],
		completing: null,
		pool: new Map(),
	}
}
// The rewriting of a piece outside any emission, against an empty prelude,
// as specs rewrite one.
export function standaloneRewriting(): Rewriting {
	return rewritingFor({
		spellings: new Map(),
		target: BUNDLE_TARGET,
		providedMembers: new Map(),
		prelude: {
			namespaces: [],
			freeFunctions: [],
			nativeFreeFunctions: new Set(),
		},
	})
}
// For code the compiler writes of its own accord, which maps to no source.
export function unmapped(rewriting: Rewriting): Rewriting {
	return { ...rewriting, sourcePath: null }
}
// An Essence Position counts columns from 1, estree from 0. Undefined for a
// node with no Position or outside a Module's pass, which leaves it unmapped.
export function locOf(
	position: common.Position | undefined,
	rewriting: Rewriting,
): estree.SourceLocation | undefined {
	if (position === undefined || rewriting.sourcePath === null) {
		return undefined
	}

	return {
		source: rewriting.sourcePath,
		start: {
			line: position.start.line,
			column: position.start.column - 1,
		},
		end: {
			line: position.end.line,
			column: position.end.column - 1,
		},
	}
}
// One nominal identity as the emitted Modules spell it, with the declaring
// Module's path replaced by its spelling. See "Case tags and identities" in
// DEVELOPMENT.md.
export function renderIdentity(text: string, rewriting: Rewriting): string {
	for (let [modulePath, spelling] of rewriting.emission.spellings) {
		if (text.startsWith(`${modulePath}#`)) {
			return `${spelling}${text.slice(modulePath.length)}`
		}
	}

	return text
}
// `renderIdentity` for a caller with one identity and no graph, such as a
// host building a Case value. See "Case tags and identities" in
// DEVELOPMENT.md.
export function emittedIdentity(
	entryPath: string,
	identity: string,
	target: EmitTarget = BUNDLE_TARGET,
): string {
	let separator = identity.lastIndexOf("#")
	let modulePath = identity.slice(0, separator)

	if (separator === -1 || !path.isAbsolute(modulePath)) {
		return identity
	}

	return `${moduleSpelling(
		spelledFrom(entryPath, target),
		modulePath,
	)}${identity.slice(separator)}`
}

// Emits a block, in which a user Namespace may take a compiler-owned name.
export function withNamespaceScope<Value>(
	rewriteScope: (rewriting: Rewriting) => Value,
	rewriting: Rewriting,
): Value {
	return rewriteScope({
		...rewriting,
		namespaceScopes: [...rewriting.namespaceScopes, new Set()],
	})
}
// A pooled value is declared at module scope, where no user Namespace has
// taken a name yet.
export function atModuleScope(rewriting: Rewriting): Rewriting {
	return { ...rewriting, namespaceScopes: [new Set()] }
}
export function declareUserNamespace(
	namespaceName: string,
	rewriting: Rewriting,
): void {
	if (compilerOwnedNames.has(namespaceName)) {
		rewriting.namespaceScopes.at(-1)!.add(namespaceName)
	}
}
export function isShadowingUserNamespace(
	namespaceName: string,
	rewriting: Rewriting,
): boolean {
	return rewriting.namespaceScopes.some((scope) => scope.has(namespaceName))
}
