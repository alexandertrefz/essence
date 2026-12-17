import type { common } from "@essence-lang/interfaces"

// A recursive Type's back edges. A declaration that names itself resolves to
// its body. Each place inside the body that names the declaration again is a
// `Recursive` Type. It refers to the definition, with the Type Arguments of that
// use. See "Recursive Types" in packages/compiler/src/types/DEVELOPMENT.md.

type Substitute = (
	type: common.Type,
	bindings: Map<common.GenericName, common.Type>,
) => common.Type

// Set by `algebra.ts`, which owns substitution and imports this module.
let substitute: Substitute = (type) => type

export function installSubstitution(apply: Substitute): void {
	substitute = apply
}

// A key that tells two Types apart well enough to cache an unfolding or to
// remember an assumed comparison. A Type with no spelling here is keyed by its
// object, which only costs a repeated unfold.
let objectKeys = new WeakMap<object, number>()
let nextObjectKey = 0

export function typeKey(type: common.Type | common.GenericUse): string {
	switch (type.kind) {
		case "Recursive":
			return `${type.definition.identity}<${type.typeArguments.map(typeKey).join(",")}>`
		case "GenericUse":
			return `'${type.name}`
		case "Existential":
			return `any ${type.constraint}`
		case "List":
			return `List<${typeKey(type.itemType)}>`
		case "Dictionary":
			return `Dictionary<${typeKey(type.keyType)},${typeKey(type.valueType)}>`
		case "Boolean":
		case "String":
		case "Integer":
		case "Rational":
		case "Unknown":
		case "Error":
			return type.kind
		default: {
			let key = objectKeys.get(type)

			if (key === undefined) {
				key = nextObjectKey++
				objectKeys.set(type, key)
			}

			return `#${key}`
		}
	}
}

// The body a back edge stands for, its Type Parameters bound to the edge's
// Type Arguments. An unfolding is cached on its definition, so unfolding the
// same use twice answers the same object.
let unfoldings = new WeakMap<
	common.RecursiveDefinition,
	Map<string, common.Type>
>()

export function unfoldRecursive(type: common.RecursiveType): common.Type {
	let { definition } = type

	if (definition.generics.length === 0) {
		return definition.body
	}

	let cached = unfoldings.get(definition)

	if (cached === undefined) {
		cached = new Map()
		unfoldings.set(definition, cached)
	}

	let key = type.typeArguments.map(typeKey).join(",")
	let unfolded = cached.get(key)

	if (unfolded === undefined) {
		unfolded = substitute(
			definition.body,
			new Map(
				definition.generics.map((generic, index) => [
					generic.name,
					(type.typeArguments[index] ?? {
						kind: "Unknown",
					}) as common.Type,
				]),
			),
		)
		cached.set(key, unfolded)
	}

	return unfolded
}

// The Type with its outermost back edges unfolded, which is what a value of
// it holds. A back edge whose declaration is still resolving stays as it is.
// A declaration that is only itself is refused where it is declared, and the
// bound keeps a missed one from hanging.
export function exposed(type: common.Type): common.Type {
	let current = type

	for (let step = 0; current.kind === "Recursive"; step++) {
		if (!isSettled(current.definition)) {
			return current
		}

		if (step === unfoldingBound) {
			return { kind: "Error" }
		}

		current = unfoldRecursive(current)
	}

	return current
}

const unfoldingBound = 64

// A typed node with its back edge exposed. Cast, since a node Type narrower
// than `Type` is never a back edge.
export function exposedNode<Node extends { type: common.Type }>(
	node: Node,
): Node {
	return node.type.kind === "Recursive"
		? ({ ...node, type: exposed(node.type) } as Node)
		: node
}

// A definition's body is `Unknown` until its declaration resolves.
export function isSettled(definition: common.RecursiveDefinition): boolean {
	return definition.body.kind !== "Unknown"
}

// Whether `actual` fits `expected` where either is a back edge. Two edges to
// one definition compare their Type Arguments. Otherwise the edge is unfolded,
// and a comparison already under way is assumed to hold, so two cyclic Types
// compare in finitely many steps. Each relation keeps its own assumptions.
let assumed = new Set<string>()

export function matchRecursive(
	expected: common.Type,
	actual: common.Type,
	match: (expected: common.Type, actual: common.Type) => boolean,
	assumptions: Set<string> = assumed,
): boolean {
	if (
		expected.kind === "Recursive" &&
		actual.kind === "Recursive" &&
		expected.definition === actual.definition
	) {
		return expected.typeArguments.every((typeArgument, index) => {
			let other = actual.typeArguments[index]

			return (
				other !== undefined &&
				match(typeArgument as common.Type, other as common.Type)
			)
		})
	}

	// A declaration still resolving has no body to compare yet.
	if (
		(expected.kind === "Recursive" && !isSettled(expected.definition)) ||
		(actual.kind === "Recursive" && !isSettled(actual.definition))
	) {
		return false
	}

	let key = `${typeKey(expected)}>${typeKey(actual)}`

	if (assumptions.has(key)) {
		return true
	}

	assumptions.add(key)

	try {
		return match(exposed(expected), exposed(actual))
	} finally {
		assumptions.delete(key)
	}
}

// A Type with every back edge replaced by the finite descriptor form the
// runtime reads. `prepare` readies each unfolded body as the rest of the
// descriptor was readied. See "Recursive Types" in DEVELOPMENT.md.
export function finiteDescriptor(
	type: common.Type,
	prepare: (body: common.Type) => common.Type,
): common.Type {
	let bound = new Map<string, string>()
	let nextName = 0

	let walk = (value: unknown): unknown => {
		if (Array.isArray(value)) {
			return value.map(walk)
		}

		if (value === null || typeof value !== "object") {
			return value
		}

		if ((value as { kind?: unknown }).kind !== "Recursive") {
			return Object.fromEntries(
				Object.entries(value).map(([key, held]) => [key, walk(held)]),
			)
		}

		let recursive = value as common.RecursiveType
		let key = typeKey(recursive)
		let name = bound.get(key)

		if (name !== undefined) {
			return {
				kind: "BackEdge",
				name,
			} satisfies common.BackEdgeDescriptor
		}

		name = String(nextName++)
		bound.set(key, name)

		try {
			return {
				kind: "Recursion",
				name,
				body: walk(prepare(unfoldRecursive(recursive))) as common.Type,
			} satisfies common.RecursionDescriptor
		} finally {
			bound.delete(key)
		}
	}

	return walk(prepare(type)) as common.Type
}
