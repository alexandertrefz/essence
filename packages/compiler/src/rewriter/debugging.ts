import type * as estree from "estree"

import { generateProgram } from "./generate"
import { MODULE_SCHEME } from "./moduleSources"
import { DEBUG_STORE, SCOPE_NAME } from "./names"
import { allRuntimeNames, runtimeImports } from "./rewrite"
import type { Rewriting } from "./rewriting"

// What a debugger evaluates Essence with: the running bundle's own runtime, and
// every name at the top of a Module. See "Debuggable bundles" in DEVELOPMENT.md.

// The Module that hands both over. No source Module can be spelled like it.
export const DEBUG_SPECIFIER = `${MODULE_SCHEME}$debug`

// The name each Module imports the hand-over under.
const DEBUG_ALIAS = "$debug"

export function debugModule(rewriting: Rewriting): string {
	let names = [...allRuntimeNames()]
	let imports = generateProgram({
		type: "Program",
		sourceType: "module",
		body: runtimeImports(new Set(names), rewriting),
	})

	return `${imports}
const store = (globalThis[Symbol.for(${JSON.stringify(DEBUG_STORE)})] ??= { modules: new Map() })
store.runtime = { ${names.join(", ")} }
export function expose(module, scope) {
	store.modules.set(module, scope)
	return scope
}
`
}

// The import and the Statement that expose a Module's top level, given the
// Statements that make it up. A getter per name reads the value at the time it is
// asked for, and keeps a name the bundler would drop as unused. One of them is
// `SCOPE_NAME` itself, so V8 keeps that for every function of the Module.
export function exposedScope(
	spelling: string,
	statements: ReadonlyArray<estree.Program["body"][number]>,
): Array<estree.ImportDeclaration | estree.VariableDeclaration> {
	let names = new Set([...declaredIn(statements), SCOPE_NAME])

	return [
		debugImport(),
		{
			type: "VariableDeclaration",
			kind: "const",
			declarations: [
				{
					type: "VariableDeclarator",
					id: { type: "Identifier", name: SCOPE_NAME },
					init: {
						type: "CallExpression",
						optional: false,
						callee: {
							type: "MemberExpression",
							computed: false,
							optional: false,
							object: { type: "Identifier", name: DEBUG_ALIAS },
							property: { type: "Identifier", name: "expose" },
						},
						arguments: [
							{ type: "Literal", value: spelling },
							{
								type: "ObjectExpression",
								properties: [...names].map(getterOf),
							},
						],
					},
				},
			],
		},
	]
}

function debugImport(): estree.ImportDeclaration {
	return {
		type: "ImportDeclaration",
		specifiers: [
			{
				type: "ImportNamespaceSpecifier",
				local: { type: "Identifier", name: DEBUG_ALIAS },
			},
		],
		attributes: [],
		source: {
			type: "Literal",
			value: DEBUG_SPECIFIER,
			raw: JSON.stringify(DEBUG_SPECIFIER),
		},
	}
}

function getterOf(name: string): estree.Property {
	return {
		type: "Property",
		kind: "get",
		computed: false,
		method: false,
		shorthand: false,
		key: { type: "Identifier", name },
		value: {
			type: "FunctionExpression",
			params: [],
			body: {
				type: "BlockStatement",
				body: [
					{
						type: "ReturnStatement",
						argument: { type: "Identifier", name },
					},
				],
			},
		},
	}
}

// The names Statements bind at their top level, imported ones included.
function declaredIn(
	statements: ReadonlyArray<estree.Program["body"][number]>,
): Array<string> {
	return statements.flatMap((statement) => {
		switch (statement.type) {
			case "ImportDeclaration":
				return statement.specifiers.map(({ local }) => local.name)
			case "FunctionDeclaration":
			case "ClassDeclaration":
				return [statement.id.name]
			case "VariableDeclaration":
				return statement.declarations.flatMap(({ id }) =>
					id.type === "Identifier" ? [id.name] : [],
				)
			default:
				return []
		}
	})
}
