import { readFileSync } from "node:fs"

import { SCOPE_NAME } from "@essence-lang/compiler/rewriter/names"
import * as acorn from "acorn"

import { callsOf, type SourceCall } from "./calls"
import { isLibrarySource } from "./library"
import type { BundleMap, GeneratedPosition, OriginalPosition } from "./maps"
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

// A call of the bundle: where the name it calls stands, which is where V8 says
// the calling frame is while the call runs.
type BundleCall = {
	place: number
	start: number
	end: number
	callee: acorn.Identifier | acorn.MemberExpression
	// The Function values it is handed, which a call of the runtime may enter.
	closures: Array<number>
	statement: Span | null
}

// A statement, or the body of an arrow function that is an expression.
type Span = { start: number; end: number }

// One call of the paused statement that a step can enter.
export type CallTarget = {
	call: SourceCall
	// Where the calling frame stands while the call runs.
	places: Array<GeneratedPosition>
	// The first statement of each function the call may enter.
	entries: Array<GeneratedPosition>
	// What reads a Function value in the bundle, whose entry only the program
	// knows.
	value: string | null
}

export class Bundle {
	private readonly lineStarts: Array<number>
	// What the map says of each place: the name written there, where the bundler
	// changed it, and the file.
	private readonly names = new Map<
		number,
		{ name: string | null; source: string }
	>()
	private readonly origins = new Map<Binding, Origin>()
	// What each file can name at the top of its Module, declared there or
	// imported, by the name the compiler gives it.
	private readonly topLevel = new Map<string, Map<string, Binding>>()
	private readonly functions: Array<BundleFunction>
	private readonly calls: Array<BundleCall>
	private readonly statements: Array<Span>
	private readonly sourceCalls = new Map<string, Array<SourceCall>>()
	private readonly exposed: Array<ExposedModule>
	// The Scope that holds the top level of a Module. A server may run a module
	// inside a function of its own.
	private readonly top: Scope

	private constructor(
		readonly text: string,
		private readonly tree: ScopeTree,
		{ functions, calls, statements, exposed }: Collected,
		private readonly map: BundleMap,
	) {
		this.calls = calls
		this.statements = statements
		this.exposed = exposed
		this.top =
			exposed[0] === undefined
				? tree.root
				: scopeAt(tree.root, exposed[0].name.start)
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
			return Bundle.parseOrNull(readFileSync(bundlePath, "utf-8"), map)
		} catch {
			return null
		}
	}

	static parseOrNull(text: string, map: BundleMap): Bundle | null {
		try {
			return Bundle.parse(text, map)
		} catch {
			return null
		}
	}

	static parse(text: string, map: BundleMap): Bundle {
		let collected: Collected = {
			functions: [],
			calls: [],
			statements: [],
			exposed: [],
		}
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
				collected.functions.push({
					node,
					name: nameOf(node, parent),
					method: methodOf(parent, parents),
				})
			}

			let exposed = exposedModule(node)

			if (exposed !== null) {
				collected.exposed.push(exposed)
			}

			if (isStep(node, parent)) {
				collected.statements.push({ start: node.start, end: node.end })
			}

			if (node.type === "CallExpression") {
				let call = callOf(node, parents)

				if (call !== null) {
					collected.calls.push(call)
				}
			}
		})

		return new Bundle(text, tree, collected, map)
	}

	// The map names an identifier the bundler renamed, at its declaration and at
	// each use. A Method's Parameter has no mapping of its own, so a use names it.
	private readOrigins(): void {
		this.map.eachMapping(
			({ generatedLine, generatedColumn, source, name }) => {
				if (source !== null) {
					this.names.set(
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
			let found = this.names.get(start)

			if (found === undefined) {
				return
			}

			let { source } = found
			let name = found.name ?? binding.name

			if (binding.scope === this.top) {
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

		this.noteExposed()

		for (let { name, start, scope } of this.tree.references) {
			let binding = bindingOf(name, scope)

			// Only a name that was declared by the author: the runtime's are used
			// all over a file's code.
			if (
				binding !== undefined &&
				(binding.scope !== this.top || this.origins.has(binding))
			) {
				note(binding, start)
			}
		}
	}

	// A module served on its own has the names it imports as well, which the map
	// leaves out.
	private noteExposed(): void {
		let [source, ...others] = this.map.sources
		let members = this.exposed.flatMap((each) => each.members)

		if (source === undefined || others.length > 0) {
			return
		}

		let names = this.topLevel.get(source) ?? new Map<string, Binding>()

		this.topLevel.set(source, names)

		for (let { compiled, read } of members) {
			let binding = bindingOf(read.name, this.top)

			if (binding !== undefined && !this.origins.has(binding)) {
				this.origins.set(binding, { name: compiled, source })
				names.set(compiled, binding)
			}
		}
	}

	// What the bundle calls the binding a name of the author's means at a place.
	// Null where it means none.
	generatedName(name: string, position: GeneratedPosition): string | null {
		let offset = this.offsetOf(position)

		for (
			let scope: Scope | null = scopeAt(this.tree.root, offset);
			scope !== null && scope !== this.top;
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

	// The variable that holds the names at the top of a Module. Null where the
	// Module was not compiled for a debugger.
	scopeName(module: string): string | null {
		return (
			this.exposed.find((each) => each.module === module)?.name.name ??
			null
		)
	}

	// Whether V8's Scope that starts at a place holds the top level. It says that a
	// function's starts at its Parameters.
	isTopScope(position: GeneratedPosition): boolean {
		let offset = this.offsetOf(position)
		let { parent, start } = this.top

		return (
			offset === 0 ||
			(parent !== null && parent.start <= offset && offset <= start)
		)
	}

	// How the Module of a script that holds one is spelled.
	get spelling(): string | null {
		return this.exposed[0]?.module ?? null
	}

	// What the bundle calls a binding of the function around a place, given the
	// compiler's name for it. Null for one that is declared further out.
	localName(compiled: string, position: GeneratedPosition): string | null {
		let offset = this.offsetOf(position)

		for (
			let scope: Scope | null = scopeAt(this.tree.root, offset);
			scope !== null && scope !== this.top;
			scope = scope.parent
		) {
			for (let binding of scope.bindings.values()) {
				if (
					(binding.declaredUntil === null ||
						binding.declaredUntil <= offset) &&
					this.compiledName(binding) === compiled
				) {
					return binding.name
				}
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

		if (binding === undefined || encloses(binding.scope, this.top)) {
			return null
		}

		if (binding.scope !== this.top) {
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
		let binding = this.functionAt(position)?.binding ?? null

		return binding === null ? null : this.compiledName(binding)
	}

	private functionAt(position: GeneratedPosition): BundleFunction | null {
		return innermostAt(this.functions, this.offsetOf(position))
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
				path === null ||
				(path !== wanted && !path.endsWith(`.${wanted}`))
			) {
				return []
			}

			// The runtime's functions have names too, and no source to stop in. One
			// of the library's is only meant by its whole name.
			return this.mappedEntry(each.entry).filter(
				(position) =>
					path === wanted ||
					!isLibrarySource(
						this.map.originalPositionFor(position)!.source,
					),
			)
		})
	}

	// Where a breakpoint can stand between two lines of a source, counted from 1.
	// Each statement has a place, also one in the body of a Function literal.
	statementsIn(
		source: string,
		from: number,
		to: number,
	): Array<{ generated: GeneratedPosition; original: OriginalPosition }> {
		let found = new Map<
			string,
			{ generated: GeneratedPosition; original: OriginalPosition }
		>()

		for (let { start } of this.statements) {
			let generated = this.positionOf(start)
			let original = this.map.originalPositionFor(generated)

			if (
				original === null ||
				original.source !== source ||
				original.line < from ||
				original.line > to
			) {
				continue
			}

			let key = `${original.line}:${original.column}`

			if (!found.has(key)) {
				found.set(key, { generated, original })
			}
		}

		return [...found.values()].sort(
			({ original: left }, { original: right }) =>
				left.line - right.line || left.column - right.column,
		)
	}

	// The first statement at the top of each of the author's files, one of which is
	// the first the program runs.
	entryStatements(): Array<GeneratedPosition> {
		let found = new Map<string, GeneratedPosition>()

		for (let { start } of this.statements) {
			let generated = this.positionOf(start)
			let source = this.map.originalPositionFor(generated)?.source

			if (
				source !== undefined &&
				!found.has(source) &&
				!isLibrarySource(source) &&
				innermostAt(this.functions, start) === null
			) {
				found.set(source, generated)
			}
		}

		return [...found.values()]
	}

	// The calls still to come in the statement a frame stands in, as the source
	// writes them. One of the runtime's that takes no Function is left out: there
	// is nothing in it to step into.
	callTargets(position: GeneratedPosition): Array<CallTarget> {
		let offset = this.offsetOf(position)
		let source = this.map.originalPositionFor(position)?.source
		let statement = innermostAt(this.statements, offset)

		if (source === undefined || statement === null) {
			return []
		}

		// A call is made after its arguments, so a frame that stands in those has
		// it still to come.
		let calls = this.calls.filter(
			(call) =>
				call.end > offset &&
				call.statement?.start === statement.start &&
				call.statement.end === statement.end,
		)
		let targets = new Map<SourceCall, CallTarget>()

		for (let call of calls) {
			let written = this.sourceCallOf(call, calls, source)

			if (written === null) {
				continue
			}

			let { entries, value } = this.enteredBy(call)

			if (entries.length === 0 && value === null) {
				continue
			}

			// A call on a Union's value is one call for each of its members.
			let target = targets.get(written) ?? {
				call: written,
				places: [],
				entries: [],
				value: null,
			}

			target.places.push(this.positionOf(call.place))
			target.entries.push(...entries)
			target.value ??= value
			targets.set(written, target)
		}

		return [...targets.values()].sort(
			({ call: left }, { call: right }) =>
				left.position.start.line - right.position.start.line ||
				left.position.start.column - right.position.start.column,
		)
	}

	// A call is mapped to where the source's call starts, and calls the same name.
	// The calls of a chain start at one place, the outermost in both first.
	private sourceCallOf(
		call: BundleCall,
		calls: Array<BundleCall>,
		source: string,
	): SourceCall | null {
		let original = this.map.originalPositionFor(this.positionOf(call.place))
		let name = this.calledName(call)

		if (original === null) {
			return null
		}

		let written = this.callsIn(source).filter(
			(each) =>
				each.name === name &&
				each.start.line === original.line &&
				each.start.column === original.column + 1,
		)
		let depth = calls.filter((each) => {
			let other = this.map.originalPositionFor(
				this.positionOf(each.place),
			)

			return (
				each !== call &&
				each.start <= call.start &&
				each.end >= call.end &&
				this.calledName(each) === name &&
				other?.line === original.line &&
				other.column === original.column
			)
		}).length

		return (
			written.sort(
				({ end: left }, { end: right }) =>
					right.line - left.line || right.column - left.column,
			)[depth] ?? null
		)
	}

	private callsIn(source: string): Array<SourceCall> {
		let known = this.sourceCalls.get(source)

		if (known === undefined) {
			let text = this.map.sourceText(source)

			known = text === null ? [] : callsOf(text)
			this.sourceCalls.set(source, known)
		}

		return known
	}

	// The name a call calls, without its Namespace.
	private calledName({ callee, place }: BundleCall): string {
		let name =
			callee.type === "Identifier"
				? (this.names.get(place)?.name ?? callee.name)
				: (callee.property as acorn.Identifier).name

		return demangleName(name).split(".").at(-1)!
	}

	private enteredBy({ callee, closures }: BundleCall): {
		entries: Array<GeneratedPosition>
		value: string | null
	} {
		let owner = callee.type === "Identifier" ? callee : callee.object
		let binding =
			owner.type === "Identifier"
				? bindingOf(owner.name, scopeAt(this.tree.root, owner.start))
				: undefined
		let own = this.functions.filter((each) =>
			callee.type === "Identifier"
				? binding !== undefined && each.binding === binding
				: each.method !== null &&
					each.method.owner === binding &&
					each.method.name ===
						(callee.property as acorn.Identifier).name,
		)
		let mapped = own.flatMap(({ entry }) => this.mappedEntry(entry))

		if (mapped.length > 0) {
			return { entries: mapped, value: null }
		}

		// A Parameter or a Constant that holds a Function.
		if (
			own.length === 0 &&
			callee.type === "Identifier" &&
			binding !== undefined &&
			this.origins.has(binding)
		) {
			return { entries: [], value: callee.name }
		}

		// A Namespace of another module, whose Methods only the program knows.
		if (
			callee.type === "MemberExpression" &&
			owner.type === "Identifier" &&
			binding?.isImported === true &&
			this.origins.has(binding)
		) {
			return {
				entries: [],
				value: `${owner.name}.${(callee.property as acorn.Identifier).name}`,
			}
		}

		return {
			entries: this.functions
				.filter(({ start }) => closures.includes(start))
				.flatMap(({ entry }) => this.mappedEntry(entry)),
			value: null,
		}
	}

	private mappedEntry(entry: number | null): Array<GeneratedPosition> {
		if (entry === null) {
			return []
		}

		let position = this.positionOf(entry)

		return this.map.originalPositionFor(position) === null ? [] : [position]
	}

	// The first statement of the function that starts at a place, as V8 says where
	// a Function value was written.
	entryOfFunctionAt(position: GeneratedPosition): GeneratedPosition | null {
		return (
			this.mappedEntry(this.functionAt(position)?.entry ?? null)[0] ??
			null
		)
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

function encloses(outer: Scope, scope: Scope): boolean {
	return (
		scope.parent !== null &&
		(scope.parent === outer || encloses(outer, scope.parent))
	)
}

type FunctionNode =
	| acorn.FunctionDeclaration
	| acorn.AnonymousFunctionDeclaration
	| acorn.FunctionExpression
	| acorn.ArrowFunctionExpression

type Collected = {
	functions: Array<BoundFunction>
	calls: Array<BundleCall>
	statements: Array<Span>
	exposed: Array<ExposedModule>
}

// A Module compiled for a debugger. `name` is the variable that holds its names, and
// `read` the binding each of them is read off.
type ExposedModule = {
	module: string
	name: acorn.Identifier
	members: Array<{ compiled: string; read: acorn.Identifier }>
}

type BoundFunction = {
	node: FunctionNode
	name: acorn.Identifier | null
	method: { owner: acorn.Identifier | null; name: string } | null
}

// A debuggable Module opens with `const $scope = expose("./Main.es", { … })`. The
// bundler numbers the variables of one name.
function exposedModule(node: acorn.AnyNode): ExposedModule | null {
	if (
		node.type !== "VariableDeclarator" ||
		node.id.type !== "Identifier" ||
		node.init?.type !== "CallExpression" ||
		node.id.name.replace(/\d+$/, "") !== SCOPE_NAME
	) {
		return null
	}

	let [module, scope] = node.init.arguments

	if (
		module?.type !== "Literal" ||
		typeof module.value !== "string" ||
		scope?.type !== "ObjectExpression"
	) {
		return null
	}

	return {
		module: module.value,
		name: node.id,
		members: scope.properties.flatMap((property) => {
			let read = readBy(property)

			return read === null ? [] : [read]
		}),
	}
}

// What a getter such as `get size() { return size }` hands out. Null for one that
// reads off a server's import, which is no name of its own.
function readBy(
	property: acorn.Property | acorn.SpreadElement,
): ExposedModule["members"][number] | null {
	if (
		property.type !== "Property" ||
		property.key.type !== "Identifier" ||
		property.key.name === SCOPE_NAME ||
		property.value.type !== "FunctionExpression"
	) {
		return null
	}

	let [answer] = property.value.body.body

	return answer?.type === "ReturnStatement" &&
		answer.argument?.type === "Identifier"
		? { compiled: property.key.name, read: answer.argument }
		: null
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

// Of functions or statements in written order, the innermost around an offset:
// each follows the one it stands in.
function innermostAt<Each extends Span>(
	all: Array<Each>,
	offset: number,
): Each | null {
	return (
		all.findLast(({ start, end }) => start <= offset && offset < end) ??
		null
	)
}

const steps = new Set<acorn.AnyNode["type"]>([
	"ExpressionStatement",
	"VariableDeclaration",
	"ReturnStatement",
	"ThrowStatement",
	"IfStatement",
	"SwitchStatement",
	"WhileStatement",
	"DoWhileStatement",
	"ForStatement",
	"ForOfStatement",
	"ForInStatement",
])

// What a program runs one at a time.
function isStep(node: acorn.AnyNode, parent: acorn.AnyNode | null): boolean {
	return (
		steps.has(node.type) ||
		(parent?.type === "ArrowFunctionExpression" &&
			parent.body === node &&
			node.type !== "BlockStatement")
	)
}

function callOf(
	node: acorn.CallExpression,
	parents: Map<acorn.AnyNode, acorn.AnyNode | null>,
): BundleCall | null {
	let { callee } = node
	let name =
		callee.type === "Identifier"
			? callee
			: callee.type === "MemberExpression" &&
				  !callee.computed &&
				  callee.property.type === "Identifier"
				? callee.property
				: null

	if (
		name === null ||
		(callee.type !== "Identifier" && callee.type !== "MemberExpression")
	) {
		return null
	}

	let statement: acorn.AnyNode | null = node

	while (
		statement !== null &&
		!isStep(statement, parents.get(statement) ?? null)
	) {
		statement = parents.get(statement) ?? null
	}

	return {
		place: name.start,
		start: node.start,
		end: node.end,
		callee,
		closures: node.arguments
			.filter(
				({ type }) =>
					type === "FunctionExpression" ||
					type === "ArrowFunctionExpression",
			)
			.map(({ start }) => start),
		statement:
			statement === null
				? null
				: { start: statement.start, end: statement.end },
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
