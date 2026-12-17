import type { common, enricher, parser } from "@essence-lang/interfaces"

import { hasLazyParameter } from "../helpers/lazyParameters"
import { matchesType } from "../types/index"
import { contextualFunctionTypes } from "./probes"

// A generic, lazy or overloaded Function named where a Function Type is
// expected is read as a Function literal that calls it. The call solves the
// Type Parameters, passes any witness, holds back a lazy Argument and picks
// the overload. See "Functions as values at a Function Type" in DEVELOPMENT.md.

type NameNode = parser.IdentifierNode | parser.LookupNode

// The label each Parameter of the called entry takes, null where it takes none.
type Labels = Array<string | null>

// One literal per written name and label list, so every probe and the final
// enrichment read the same Function Definition and its recordings.
let literals = new WeakMap<NameNode, Map<string, parser.FunctionValueNode>>()

function namedType(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): common.Type | null {
	if (node.nodeType === "Identifier") {
		return memberOf(node.content, scope)
	}

	if (node.nodeType === "Lookup" && node.base.nodeType === "Identifier") {
		let base = memberOf(node.base.content, scope)

		if (base?.kind === "Namespace") {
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

// The labels a literal calls a name with at an expected Type. Null where the
// name is read as written, and reported against as it stands. Only a Function
// Type without Type Parameters of its own pins the callee's, and only one of
// the callee's arity.
export function wrappedLabels(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
	expectedType: common.Type | null,
): Labels | null {
	if (expectedType?.kind !== "Function" || expectedType.generics.length > 0) {
		return null
	}

	let type = wrappedType(node, scope)

	if (type === null) {
		return null
	}

	if (
		type.kind === "OverloadedStaticMethod" ||
		type.kind === "OverloadedMethod"
	) {
		return overloadLabels(type.overloads, expectedType)
	}

	return "parameterTypes" in type &&
		type.parameterTypes.length === expectedType.parameterTypes.length
		? labelsOf(type.parameterTypes)
		: null
}

// Whether a name is a Function that a Function Type would wrap, so a
// container holding it reads its position.
export function namesWrappedFunction(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): boolean {
	return wrappedType(node, scope) !== null
}

// The generic, lazy or overloaded Function a name reads, or null.
function wrappedType(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): common.Type | null {
	let type = namedType(node, scope)

	if (type === null) {
		return null
	}

	let wrapped =
		type.kind === "OverloadedStaticMethod" ||
		type.kind === "OverloadedMethod" ||
		((type.kind === "Function" || type.kind === "StaticMethod") &&
			type.generics.length > 0) ||
		((type.kind === "SimpleMethod" ||
			type.kind === "Function" ||
			type.kind === "StaticMethod") &&
			hasLazyParameter(type))

	return wrapped ? type : null
}

// The labels the overloads of the expected arity share. Where their labels
// differ, only the overloads the expected Parameter Types fit are asked. Null
// where no single list is left, so the name stays refused.
function overloadLabels(
	overloads: Array<{
		generics: Array<unknown>
		parameterTypes: Array<common.Parameter>
	}>,
	expectedType: common.FunctionType,
): Labels | null {
	let sized = overloads.filter(
		(overload) =>
			overload.parameterTypes.length ===
			expectedType.parameterTypes.length,
	)
	let distinct = (entries: typeof sized) => [
		...new Map(
			entries.map((entry) => {
				let labels = labelsOf(entry.parameterTypes)

				return [JSON.stringify(labels), labels] as const
			}),
		).values(),
	]
	let lists = distinct(sized)

	if (lists.length > 1) {
		lists = distinct(
			sized.filter(
				(overload) =>
					overload.generics.length > 0 ||
					overload.parameterTypes.every((parameter, index) =>
						matchesType(
							parameter.type,
							expectedType.parameterTypes[index]!.type,
						),
					),
			),
		)
	}

	return lists.length === 1 ? lists[0]! : null
}

function labelsOf(parameters: Array<common.Parameter>): Labels {
	return parameters.map((parameter) => parameter.name)
}

// `(0a, 1a) { <- name(label: 0a, 1a) }`, every Node at the name's
// position. A Parameter's name opens with a digit, so no written name can
// collide with it. A label is passed where the callee declares one.
export function instantiatingLiteral(
	node: NameNode,
	labels: Labels,
): parser.FunctionValueNode {
	let key = JSON.stringify(labels)
	let byLabels = literals.get(node) ?? new Map()
	let known = byLabels.get(key)

	literals.set(node, byLabels)

	if (known !== undefined) {
		return known
	}

	let position = node.position
	let identifier = (content: string): parser.IdentifierNode => ({
		nodeType: "Identifier",
		content,
		position,
	})
	let names = labels.map((_, index) => `${index}a`)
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
						arguments: labels.map((label, index) => ({
							nodeType: "Argument",
							name: label === null ? null : identifier(label),
							value: identifier(names[index]!),
						})),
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

	byLabels.set(key, literal)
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

	for (let literal of literals.get(node)?.values() ?? []) {
		if (
			(contextualFunctionTypes.lookup(literal.value)?.expectedType ??
				null) !== null
		) {
			return literal
		}
	}

	return null
}

let synthesized = new WeakSet<parser.FunctionDefinitionNode>()

// Whether a Function Definition was written by `instantiatingLiteral` rather
// than by the program. Its Parameters show no inlay hint and are never unused.
export function isInstantiatingLiteral(
	node: parser.FunctionDefinitionNode,
): boolean {
	return synthesized.has(node)
}
