import type { common, enricher, parser } from "@essence-lang/interfaces"

import { contextualFunctionTypes } from "./probes"

// A generic Function named where a Function Type is expected is read as a
// Function literal that calls it. The call solves the Type Parameters and
// passes any witness, so `[1, 2]::map(shown)` works for a bounded `shown`.
// See "Generic Functions as values" in DEVELOPMENT.md.

type NameNode = parser.IdentifierNode | parser.LookupNode

// One literal per written name, so every probe and the final enrichment read
// the same Function Definition and its recordings.
let literals = new WeakMap<NameNode, parser.FunctionValueNode>()

// The generic Function or static Method a name stands for, or null. Asked
// without reporting, since a name that does not resolve is read as written.
export function namedGenericFunction(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): common.FunctionType | common.StaticMethodType | null {
	let type = namedType(node, scope)

	if (
		type !== null &&
		(type.type === "Function" || type.type === "StaticMethod") &&
		type.generics.length > 0
	) {
		return type
	}

	return null
}

function namedType(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): common.Type | null {
	if (node.nodeType === "Identifier") {
		return memberOf(node.content, scope)
	}

	if (node.nodeType === "Lookup" && node.base.nodeType === "Identifier") {
		let base = memberOf(node.base.content, scope)

		if (base?.type === "Namespace") {
			return base.methods[node.member.content] ?? null
		}
	}

	return null
}

function memberOf(name: string, scope: enricher.Scope): common.Type | null {
	for (
		let searchScope: enricher.Scope | null = scope;
		searchScope !== null;
		searchScope = searchScope.parent
	) {
		let member = searchScope.members[name]

		if (member != null) {
			return member
		}
	}

	return null
}

// Whether a name is read as a literal at an expected Type. Only a Function
// Type without Type Parameters of its own pins the callee's, and only one of
// the callee's arity. Any other is reported against the name as written.
export function instantiates(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
	expectedType: common.Type | null,
): node is NameNode {
	if (expectedType?.type !== "Function" || expectedType.generics.length > 0) {
		return false
	}

	let named = namedGenericFunction(node, scope)

	return (
		named !== null &&
		named.parameterTypes.length === expectedType.parameterTypes.length
	)
}

// `(0a, 1a) { <- name(label: 0a, 1a) }`, every Node at the name's
// position. A Parameter's name opens with a digit, so no written name can
// collide with it. A label is passed where the callee declares one.
export function instantiatingLiteral(
	node: NameNode,
	type: common.FunctionType | common.StaticMethodType,
): parser.FunctionValueNode {
	let known = literals.get(node)

	if (known !== undefined) {
		return known
	}

	let position = node.position
	let identifier = (content: string): parser.IdentifierNode => ({
		nodeType: "Identifier",
		content,
		position,
	})
	let names = type.parameterTypes.map((_, index) => `${index}a`)
	let literal: parser.FunctionValueNode = {
		nodeType: "FunctionValue",
		value: {
			nodeType: "FunctionDefinition",
			parameters: names.map((name) => ({
				nodeType: "Parameter",
				externalName: null,
				internalName: identifier(name),
				type: null,
				defaultValue: null,
				position,
				documentation: null,
			})),
			generics: [],
			returnType: null,
			body: [
				{
					nodeType: "ReturnStatement",
					expression: {
						nodeType: "FunctionInvocation",
						name: node,
						arguments: type.parameterTypes.map(
							(parameter, index) => ({
								nodeType: "Argument",
								name:
									parameter.name === null
										? null
										: identifier(parameter.name),
								value: identifier(names[index]!),
							}),
						),
						position,
					},
					position,
				},
			],
			documentation: null,
			parameterListPosition: position,
		},
		position,
	}

	literals.set(node, literal)
	synthesized.add(literal.value)

	return literal
}

// The literal a call's committed reading took for a name, or null where it
// read the name as written.
export function decidedInstantiation(
	node: parser.ExpressionNode,
): parser.FunctionValueNode | null {
	if (node.nodeType !== "Identifier" && node.nodeType !== "Lookup") {
		return null
	}

	let literal = literals.get(node)

	if (
		literal === undefined ||
		(contextualFunctionTypes.lookup(literal.value)?.expectedType ??
			null) === null
	) {
		return null
	}

	return literal
}

let synthesized = new WeakSet<parser.FunctionDefinitionNode>()

// Whether a Function Definition was written by `instantiatingLiteral` rather
// than by the program. Its Parameters show no inlay hint and are never unused.
export function isInstantiatingLiteral(
	node: parser.FunctionDefinitionNode,
): boolean {
	return synthesized.has(node)
}
