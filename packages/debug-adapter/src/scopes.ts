import type * as acorn from "acorn"

// Which binding each name of a JavaScript text means. The bundler renames a
// binding whose name another one in reach has, so a name alone says nothing. See
// "Names in the bundle" in DEVELOPMENT.md.

export type Binding = {
	// The name the JavaScript text gives it.
	name: string
	// Where it is declared, as an offset into the text.
	start: number
	scope: Scope
	// Set on a `let`, a `const` and a `class`, which a name reaches only behind
	// their declaration.
	declaredUntil: number | null
	// Whether it stands for something of another module.
	isImported: boolean
}

export type Scope = {
	start: number
	end: number
	parent: Scope | null
	bindings: Map<string, Binding>
	children: Array<Scope>
	// Where a `var` of a nested block goes.
	isFunction: boolean
}

// A name read or written somewhere, as opposed to a property's.
export type Reference = {
	name: string
	start: number
	end: number
	scope: Scope
}

export type ScopeTree = { root: Scope; references: Array<Reference> }

type Walk = {
	scope: Scope
	references: Array<Reference>
	visit?: (node: acorn.AnyNode, parent: acorn.AnyNode | null) => void
}

// `visit` sees every node once, before what it holds.
export function scopesOf(
	root: acorn.AnyNode,
	visit?: (node: acorn.AnyNode, parent: acorn.AnyNode | null) => void,
): ScopeTree {
	let scope: Scope = {
		start: root.start,
		end: root.end,
		parent: null,
		bindings: new Map(),
		children: [],
		isFunction: true,
	}
	let walk: Walk = { scope, references: [], visit }

	walkNode(root, null, walk)

	return { root: scope, references: walk.references }
}

// What a name means where a reference to it stands.
export function bindingOf(
	name: string,
	scope: Scope | null,
): Binding | undefined {
	for (let each = scope; each !== null; each = each.parent) {
		let binding = each.bindings.get(name)

		if (binding !== undefined) {
			return binding
		}
	}

	return undefined
}

// The innermost Scope around an offset.
export function scopeAt(root: Scope, offset: number): Scope {
	let inner = root.children.find(
		(child) => child.start <= offset && offset < child.end,
	)

	return inner === undefined ? root : scopeAt(inner, offset)
}

function inner(
	node: { start: number; end: number },
	walk: Walk,
	isFunction = false,
): Walk {
	let scope: Scope = {
		start: node.start,
		end: node.end,
		parent: walk.scope,
		bindings: new Map(),
		children: [],
		isFunction,
	}

	walk.scope.children.push(scope)

	return { ...walk, scope }
}

function declare(
	pattern: acorn.AnyNode,
	walk: Walk,
	{ hoists = false, until = null as number | null, isImported = false } = {},
): void {
	for (let identifier of boundIdentifiers(pattern)) {
		let scope = walk.scope

		while (hoists && !scope.isFunction && scope.parent !== null) {
			scope = scope.parent
		}

		// A repeated `var` is one binding.
		if (!scope.bindings.has(identifier.name)) {
			scope.bindings.set(identifier.name, {
				name: identifier.name,
				start: identifier.start,
				scope,
				declaredUntil: until,
				isImported,
			})
		}
	}
}

function boundIdentifiers(pattern: acorn.AnyNode): Array<acorn.Identifier> {
	switch (pattern.type) {
		case "Identifier":
			return [pattern]
		case "ObjectPattern":
			return pattern.properties.flatMap((property) =>
				boundIdentifiers(
					property.type === "Property" ? property.value : property,
				),
			)
		case "ArrayPattern":
			return pattern.elements.flatMap((element) =>
				element === null ? [] : boundIdentifiers(element),
			)
		case "AssignmentPattern":
			return boundIdentifiers(pattern.left)
		case "RestElement":
			return boundIdentifiers(pattern.argument)
		default:
			return []
	}
}

// Declarations come first, so a name is bound before anything in its Scope is
// asked what it means. References are resolved by whoever reads them.
function walkNode(
	node: acorn.AnyNode,
	parent: acorn.AnyNode | null,
	walk: Walk,
): void {
	walk.visit?.(node, parent)

	let within = walk

	switch (node.type) {
		case "Identifier":
			walk.references.push({
				name: node.name,
				start: node.start,
				end: node.end,
				scope: walk.scope,
			})

			return
		case "VariableDeclaration":
			for (let declarator of node.declarations) {
				declare(declarator.id, walk, {
					hoists: node.kind === "var",
					until: node.kind === "var" ? null : declarator.end,
				})
			}

			break
		case "FunctionDeclaration":
			if (node.id !== null) {
				declare(node.id, walk)
			}

			within = withParameters(node, walk)
			break
		case "FunctionExpression":
		case "ArrowFunctionExpression":
			within = withParameters(node, walk)

			// A function's own name reaches its body alone.
			if (node.type === "FunctionExpression" && node.id != null) {
				declare(node.id, within)
			}

			break
		case "ClassDeclaration":
			if (node.id !== null) {
				declare(node.id, walk, { until: node.end })
			}

			break
		case "ClassExpression":
			within = inner(node, walk)

			if (node.id != null) {
				declare(node.id, within)
			}

			break
		case "BlockStatement":
		case "ForStatement":
		case "ForInStatement":
		case "ForOfStatement":
		case "SwitchStatement":
		case "StaticBlock":
			within = inner(node, walk)
			break
		case "CatchClause":
			within = inner(node, walk)

			if (node.param != null) {
				declare(node.param, within)
			}

			break
		case "ImportDeclaration":
			for (let specifier of node.specifiers) {
				declare(specifier.local, walk, { isImported: true })
			}

			return
	}

	for (let child of childrenOf(node)) {
		walkNode(child, node, within)
	}
}

function withParameters(
	node: acorn.Function | acorn.ArrowFunctionExpression,
	walk: Walk,
): Walk {
	let within = inner(node, walk, true)

	for (let parameter of node.params) {
		declare(parameter, within)
	}

	return within
}

// What a node holds in written order, without the names that are a property's
// or a label's and mean no binding.
function childrenOf(node: acorn.AnyNode): Array<acorn.AnyNode> {
	let skipped: Array<string> = []

	switch (node.type) {
		case "MemberExpression":
			skipped = node.computed ? [] : ["property"]
			break
		// In `{ radius }`, the key and the value are one name, and it is read.
		case "Property":
		case "MethodDefinition":
		case "PropertyDefinition":
			skipped = node.computed ? [] : ["key"]
			break
		case "LabeledStatement":
		case "BreakStatement":
		case "ContinueStatement":
			skipped = ["label"]
			break
		case "ExportSpecifier":
			skipped = ["exported"]
			break
		case "MetaProperty":
			return []
	}

	let children: Array<acorn.AnyNode> = []

	for (let [field, value] of Object.entries(node)) {
		if (skipped.includes(field)) {
			continue
		}

		for (let each of Array.isArray(value) ? value : [value]) {
			if (isNode(each)) {
				children.push(each)
			}
		}
	}

	return children.sort((left, right) => left.start - right.start)
}

function isNode(value: unknown): value is acorn.AnyNode {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { type?: unknown }).type === "string"
	)
}
