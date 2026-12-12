// The constant pool: values the `pool-constants` pass marked, built once per
// emitted module and read by name. See "The constant pool" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { walkEstree } from "./estreeWalk"
import { referencedNames } from "./preludeReach"
import {
	atModuleScope,
	rewriteExpression,
	rewriteFunctionExpression,
	unmapped,
} from "./rewrite"

// One constant the emitted module builds once. `marker` is a placeholder
// until `constantPoolBand` names the survivors. See "The constant pool" in
// DEVELOPMENT.md.
export type PooledConstant = { marker: string; value: estree.Expression }

// Module state, because a pooled reference is emitted deep inside expression
// rewriting.
export let pooledConstants = new Map<string, PooledConstant>()

// Unset while a graph's provided Method is emitted, which may run before its
// Module does. See "Provided Methods in a graph" in DEVELOPMENT.md.
let poolingConstants = true

export function withoutConstantPool(
	method: common.typedSimple.Method,
): estree.FunctionExpression {
	let outer = poolingConstants

	poolingConstants = false

	try {
		return rewriteFunctionExpression(method.method.value)
	} finally {
		poolingConstants = outer
	}
}

// One pool per emitted module, since a name declared in one module is not in
// scope in another.
export function collectingConstantPool<Value>(emit: () => Value): {
	value: Value
	pool: Map<string, PooledConstant>
} {
	let previous = pooledConstants

	pooledConstants = new Map()

	try {
		return { value: emit(), pool: pooledConstants }
	} finally {
		pooledConstants = previous
	}
}

// No Essence identifier contains `_`, so neither prefix collides with a
// user's name, and `at` keeps a marker apart from a finished name.
const POOL_MARKER_PREFIX = "$pool_at_"
const POOL_NAME_PREFIX = "$pool_"

export function pooledReference(
	node: common.typedSimple.PooledReferenceNode,
): estree.Expression {
	if (!poolingConstants) {
		return rewriteExpression(node.value)
	}

	let known = pooledConstants.get(node.key)

	if (known === undefined) {
		// Rewritten at module scope, before recording and unmapped. See
		// "The constant pool" in DEVELOPMENT.md.
		let value = unmapped(() =>
			atModuleScope(() => rewriteExpression(node.value)),
		)

		known = {
			marker: `${POOL_MARKER_PREFIX}${pooledConstants.size}`,
			value,
		}

		pooledConstants.set(node.key, known)
	}

	return { type: "Identifier", name: known.marker }
}

// The band, in recording order, of the constants whose markers survive in
// `roots`, and what those read. Renames every marker in place.
export function constantPoolBand(
	pool: Map<string, PooledConstant>,
	roots: unknown,
	// The module's own Statements, into which `deferredPoolPositions`'
	// constants are spliced in place, so `roots` still reaches them. Null for
	// the prelude Module.
	body: Array<estree.ModuleDeclaration | estree.Statement> | null = null,
): Array<estree.VariableDeclaration> {
	if (pool.size === 0) {
		return []
	}

	let constants = [...pool.values()]
	let byMarker = new Map(
		constants.map((constant) => [constant.marker, constant]),
	)
	let used = new Set<string>()
	let pending = [...referencedNames(roots)].filter((name) =>
		byMarker.has(name),
	)

	while (pending.length > 0) {
		let marker = pending.pop()!

		if (used.has(marker)) {
			continue
		}

		used.add(marker)

		for (let name of referencedNames(byMarker.get(marker)!.value)) {
			if (byMarker.has(name)) {
				pending.push(name)
			}
		}
	}

	let names = new Map<string, string>()
	let band: Array<estree.VariableDeclaration> = []
	let deferred = deferredPoolPositions(constants, used, body)
	let deferredBands = new Map<number, Array<estree.VariableDeclaration>>()

	for (let constant of constants) {
		if (!used.has(constant.marker)) {
			continue
		}

		let name = `${POOL_NAME_PREFIX}${names.size}`

		names.set(constant.marker, name)

		let declaration: estree.VariableDeclaration = {
			type: "VariableDeclaration",
			kind: "const",
			declarations: [
				{
					type: "VariableDeclarator",
					id: { type: "Identifier", name },
					init: constant.value,
				},
			],
		}

		let after = deferred.get(constant.marker)

		if (after === undefined) {
			band.push(declaration)

			continue
		}

		let standing = deferredBands.get(after)

		if (standing === undefined) {
			standing = []
			deferredBands.set(after, standing)
		}

		standing.push(declaration)
	}

	// Back to front, so each index still names its Statement when spliced.
	if (body !== null) {
		for (let index of [...deferredBands.keys()].sort((a, b) => b - a)) {
			body.splice(index + 1, 0, ...deferredBands.get(index)!)
		}
	}

	renamePooledReferences(roots, names)
	renamePooledReferences(band, names)

	return band
}

// The constants that read a top-level declaration of the module, each with
// the index of the Statement it must follow. See "The constant pool" in
// DEVELOPMENT.md.
function deferredPoolPositions(
	constants: Array<PooledConstant>,
	used: ReadonlySet<string>,
	body: Array<estree.ModuleDeclaration | estree.Statement> | null,
): Map<string, number> {
	let deferred = new Map<string, number>()

	if (body === null) {
		return deferred
	}

	let declaredAt = topLevelDeclarationIndices(body)

	if (declaredAt.size === 0) {
		return deferred
	}

	for (let constant of constants) {
		if (!used.has(constant.marker)) {
			continue
		}

		let below: number | null = null

		for (let name of referencedNames(constant.value)) {
			let index = declaredAt.get(name) ?? deferred.get(name) ?? null

			if (index !== null && (below === null || index > below)) {
				below = index
			}
		}

		if (below !== null) {
			deferred.set(constant.marker, below)
		}
	}

	return deferred
}

// The names each top-level Statement of the emitted module binds, by index,
// read off the emitted JavaScript.
function topLevelDeclarationIndices(
	body: Array<estree.ModuleDeclaration | estree.Statement>,
): Map<string, number> {
	let declaredAt = new Map<string, number>()

	for (let [index, statement] of body.entries()) {
		if (statement.type === "VariableDeclaration") {
			for (let declarator of statement.declarations) {
				if (declarator.id.type === "Identifier") {
					declaredAt.set(declarator.id.name, index)
				}
			}
		} else if (
			(statement.type === "FunctionDeclaration" ||
				statement.type === "ClassDeclaration") &&
			statement.id !== null
		) {
			declaredAt.set(statement.id.name, index)
		}
	}

	return declaredAt
}

// Replaces the markers with the band's names, in place. Only a pool reference
// can match a marker, so every Identifier is checked.
function renamePooledReferences(
	root: unknown,
	names: ReadonlyMap<string, string>,
): void {
	walkEstree(root, (node) => {
		if (node["type"] !== "Identifier") {
			return
		}

		let name = names.get(node["name"] as string)

		if (name !== undefined) {
			node["name"] = name
		}

		return "skip"
	})
}
