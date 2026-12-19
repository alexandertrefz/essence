import { readFileSync } from "node:fs"

import * as acorn from "acorn"

import type { BundleMap, GeneratedPosition } from "./maps"
import { demangleName } from "./names"
import {
	type Binding,
	bindingOf,
	type Scope,
	scopeAt,
	scopesOf,
	type ScopeTree,
} from "./scopes"
import { presentScopeVariableName } from "./variables"

// The compiled bundle read as JavaScript. It says which binding a name of the
// author's means at a place, and what the author called a binding. See "Names in
// the bundle" in DEVELOPMENT.md.

// What the compiler called a binding before the bundler renamed it, and the file
// that wrote it. The runtime's bindings have neither, since the map leaves them
// out.
type Origin = { name: string; source: string }

type BundleFunction = {
	start: number
	end: number
	// What the bundle calls it, or null for a function value.
	binding: Binding | null
	// Set on a Method: the Namespace's binding and the Method's compiled name.
	method: { owner: Binding | null; name: string } | null
	// Where the first statement of its body starts. Null for an empty one.
	entry: number | null
}

export class Bundle {
	private readonly lineStarts: Array<number>
	private readonly origins = new Map<Binding, Origin>()
	// What each file can name at the top of its Module, declared there or
	// imported, by the name the compiler gives it.
	private readonly topLevel = new Map<string, Map<string, Binding>>()
	private readonly functions: Array<BundleFunction>

	private constructor(
		readonly text: string,
		private readonly tree: ScopeTree,
		functions: Array<BoundFunction>,
		private readonly map: BundleMap,
	) {
		this.lineStarts = lineStartsOf(text)
		let bound = (name: acorn.Identifier | null) =>
			name === null
				? null
				: (bindingOf(name.name, scopeAt(tree.root, name.start)) ?? null)

		this.functions = functions.map(({ node, name, method }) => ({
			start: node.start,
			end: node.end,
			binding: bound(name),
			method:
				method === null
					? null
					: { owner: bound(method.owner), name: method.name },
			entry:
				node.body.type === "BlockStatement"
					? (node.body.body[0]?.start ?? null)
					: node.body.start,
		}))
		this.readOrigins()
	}

	// Null where the bundle does not parse, and then names are read as they are.
	static load(bundlePath: string, map: BundleMap): Bundle | null {
		try {
			return Bundle.parse(readFileSync(bundlePath, "utf-8"), map)
		} catch {
			return null
		}
	}

	static parse(text: string, map: BundleMap): Bundle {
		let functions: Array<BoundFunction> = []
		let program = acorn.parse(text, {
			ecmaVersion: "latest",
			sourceType: "module",
			allowHashBang: true,
		})
		let parents = new Map<acorn.AnyNode, acorn.AnyNode | null>()
		let tree = scopesOf(program, (node, parent) => {
			parents.set(node, parent)

			if (
				node.type === "FunctionDeclaration" ||
				node.type === "FunctionExpression" ||
				node.type === "ArrowFunctionExpression"
			) {
				functions.push({
					node,
					name: nameOf(node, parent),
					method: methodOf(parent, parents),
				})
			}
		})

		return new Bundle(text, tree, functions, map)
	}

	// The map names an identifier the bundler renamed, at its declaration and at
	// each use. A Method's Parameter has no mapping of its own, so a use names it.
	private readOrigins(): void {
		let mapped = new Map<number, { name: string | null; source: string }>()

		this.map.eachMapping(
			({ generatedLine, generatedColumn, source, name }) => {
				if (source !== null) {
					mapped.set(
						this.offsetOf({
							line: generatedLine,
							column: generatedColumn,
						}),
						{ name, source },
					)
				}
			},
		)

		let note = (binding: Binding, start: number) => {
			let found = mapped.get(start)

			if (found === undefined) {
				return
			}

			let { source } = found
			let name = found.name ?? binding.name

			if (binding.scope === this.tree.root) {
				let names = this.topLevel.get(source) ?? new Map()

				names.set(name, binding)
				this.topLevel.set(source, names)
			}

			if (!this.origins.has(binding)) {
				this.origins.set(binding, { name, source })
			}
		}

		for (let binding of bindingsIn(this.tree.root)) {
			note(binding, binding.start)
		}

		for (let { name, start, scope } of this.tree.references) {
			let binding = bindingOf(name, scope)

			// Only a name that was declared by the author: the runtime's are used
			// all over a file's code.
			if (
				binding !== undefined &&
				(binding.scope !== this.tree.root || this.origins.has(binding))
			) {
				note(binding, start)
			}
		}
	}

	// What the bundle calls the binding a name of the author's means at a place.
	// Null where it means none.
	generatedName(name: string, position: GeneratedPosition): string | null {
		let offset = this.offsetOf(position)

		for (
			let scope: Scope | null = scopeAt(this.tree.root, offset);
			scope !== null && scope !== this.tree.root;
			scope = scope.parent
		) {
			for (let binding of scope.bindings.values()) {
				// A Constant is named behind its declaration, and until then the
				// name means one further out.
				let isDeclared =
					binding.declaredUntil === null ||
					binding.declaredUntil <= offset

				if (
					isDeclared &&
					presentScopeVariableName(this.compiledName(binding)) ===
						name
				) {
					return binding.name
				}
			}
		}

		for (let [compiled, binding] of this.topLevelNames(position)) {
			if (presentScopeVariableName(compiled) === name) {
				return binding.name
			}
		}

		return null
	}

	// What the compiler called a binding in reach of a place. Null for one the
	// file at the place can not name, such as the runtime's.
	compiledNameAt(
		generated: string,
		position: GeneratedPosition,
	): string | null {
		let binding = bindingOf(
			generated,
			scopeAt(this.tree.root, this.offsetOf(position)),
		)

		if (binding === undefined) {
			return null
		}

		if (binding.scope !== this.tree.root) {
			return this.compiledName(binding)
		}

		for (let [name, each] of this.topLevelNames(position)) {
			if (each === binding) {
				return name
			}
		}

		return null
	}

	// What the compiler called the function around a place, or null where V8's
	// own name is the better one.
	functionNameAt(position: GeneratedPosition): string | null {
		let offset = this.offsetOf(position)
		let innermost: BundleFunction | null = null

		// A function follows the one it stands in.
		for (let each of this.functions) {
			if (each.start <= offset && offset < each.end) {
				innermost = each
			}
		}

		return innermost?.binding == null
			? null
			: this.compiledName(innermost.binding)
	}

	// Where a breakpoint on a function by its name goes: the first statement of
	// each one it may mean. `Circle.area` names a Method, and so does `area` alone.
	functionEntries(name: string): Array<GeneratedPosition> {
		let wanted = name
			.trim()
			.replace(/\(.*\)$/, "")
			.replace("::", ".")

		return this.functions.flatMap((each) => {
			let path = this.pathOf(each)

			if (
				each.entry === null ||
				path === null ||
				(path !== wanted && !path.endsWith(`.${wanted}`))
			) {
				return []
			}

			let position = this.positionOf(each.entry)

			// The runtime's functions have names too, and no source to stop in.
			return this.map.originalPositionFor(position) === null
				? []
				: [position]
		})
	}

	// How the author names a function, `greet` or `Circle.area`.
	private pathOf({ binding, method }: BundleFunction): string | null {
		if (method !== null) {
			let own = demangleName(method.name)

			return method.owner === null
				? own
				: `${demangleName(this.compiledName(method.owner))}.${own}`
		}

		return binding === null
			? null
			: demangleName(this.compiledName(binding))
	}

	private topLevelNames(
		position: GeneratedPosition,
	): ReadonlyMap<string, Binding> {
		let source = this.map.originalPositionFor(position)?.source

		return (
			(source === undefined ? undefined : this.topLevel.get(source)) ??
			new Map()
		)
	}

	private compiledName(binding: Binding): string {
		return this.origins.get(binding)?.name ?? binding.name
	}

	private positionOf(offset: number): GeneratedPosition {
		let line = this.lineStarts.findLastIndex((start) => start <= offset)

		return { line, column: offset - this.lineStarts[line]! }
	}

	private offsetOf({ line, column }: GeneratedPosition): number {
		return (this.lineStarts[line] ?? this.text.length) + column
	}
}

type FunctionNode =
	| acorn.FunctionDeclaration
	| acorn.AnonymousFunctionDeclaration
	| acorn.FunctionExpression
	| acorn.ArrowFunctionExpression

type BoundFunction = {
	node: FunctionNode
	name: acorn.Identifier | null
	method: { owner: acorn.Identifier | null; name: string } | null
}

// The name a function is bound to: its own, or that of the variable it is the
// value of.
function nameOf(
	node: FunctionNode,
	parent: acorn.AnyNode | null,
): acorn.Identifier | null {
	return node.type === "FunctionDeclaration" ? node.id : variableOf(parent)
}

function variableOf(parent: acorn.AnyNode | null): acorn.Identifier | null {
	return parent?.type === "VariableDeclarator" &&
		parent.id.type === "Identifier"
		? parent.id
		: null
}

// A Namespace is emitted as a class with its Methods as static ones.
function methodOf(
	parent: acorn.AnyNode | null,
	parents: Map<acorn.AnyNode, acorn.AnyNode | null>,
): BoundFunction["method"] {
	if (
		parent?.type !== "MethodDefinition" ||
		parent.key.type !== "Identifier" ||
		parent.computed
	) {
		return null
	}

	let owner = parents.get(parents.get(parent)!) ?? null

	return {
		owner:
			owner?.type === "ClassDeclaration"
				? owner.id
				: variableOf(
						owner === null ? null : (parents.get(owner) ?? null),
					),
		name: parent.key.name,
	}
}

function* bindingsIn(scope: Scope): Generator<Binding> {
	yield* scope.bindings.values()

	for (let child of scope.children) {
		yield* bindingsIn(child)
	}
}

// V8 and the map count a line at a line feed, as esbuild writes them.
function lineStartsOf(text: string): Array<number> {
	let starts = [0]

	for (
		let index = text.indexOf("\n");
		index !== -1;
		index = text.indexOf("\n", index + 1)
	) {
		starts.push(index + 1)
	}

	return starts
}
