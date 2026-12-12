// The constant pool: values the `pool-constants` pass marked, built once per
// emitted module and read by name. See "The constant pool" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { referencedNames } from "./preludeReach"
import {
	atModuleScope,
	rewriteExpression,
	rewriteFunctionExpression,
	unmapped,
} from "./rewrite"

// One constant the emitted module builds once, under `name`. See "The
// constant pool" in DEVELOPMENT.md.
export type PooledConstant = { name: string; value: estree.Expression }

// Module state, because a pooled reference is emitted deep inside expression
// rewriting.
let pooledConstants = new Map<string, PooledConstant>()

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

// No Essence identifier contains `_`, so the prefix collides with no user's
// name.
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
			name: `${POOL_NAME_PREFIX}${pooledConstants.size}`,
			value,
		}

		pooledConstants.set(node.key, known)
	}

	return { type: "Identifier", name: known.name }
}

// The band of the pool's constants, in recording order. Only reached code is
// rewritten, so every constant recorded is read.
export function constantPoolBand(
	pool: Map<string, PooledConstant>,
	// The module's own Statements, into which `deferredPoolPositions`'
	// constants are spliced in place. Null for the prelude Module.
	body: Array<estree.ModuleDeclaration | estree.Statement> | null = null,
): Array<estree.VariableDeclaration> {
	let constants = [...pool.values()]
	let band: Array<estree.VariableDeclaration> = []
	let deferred = deferredPoolPositions(constants, body)
	let deferredBands = new Map<number, Array<estree.VariableDeclaration>>()

	for (let constant of constants) {
		let declaration: estree.VariableDeclaration = {
			type: "VariableDeclaration",
			kind: "const",
			declarations: [
				{
					type: "VariableDeclarator",
					id: { type: "Identifier", name: constant.name },
					init: constant.value,
				},
			],
		}

		let after = deferred.get(constant.name)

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

	return band
}

// The constants that read a top-level declaration of the module, each with
// the index of the Statement it must follow. See "The constant pool" in
// DEVELOPMENT.md.
function deferredPoolPositions(
	constants: Array<PooledConstant>,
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
		let below: number | null = null

		for (let name of referencedNames(constant.value)) {
			let index = declaredAt.get(name) ?? deferred.get(name) ?? null

			if (index !== null && (below === null || index > below)) {
				below = index
			}
		}

		if (below !== null) {
			deferred.set(constant.name, below)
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
