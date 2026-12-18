import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { memberRead, rewriteArgument, rewriteExpression } from "./rewrite"
import type { Rewriting } from "./rewriting"

// A box, a box's witness at a bound, or a call on a box, each a call of a
// `$type` helper. See "Existentials" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function rewriteExistential(
	node:
		| common.typedSimple.ExistentialValueNode
		| common.typedSimple.OpenedConformanceNode
		| common.typedSimple.OpenedMethodInvocationNode,
	rewriting: Rewriting,
): estree.CallExpression {
	switch (node.nodeType) {
		case "ExistentialValue":
			return node.each === undefined
				? typeHelperCall("existential", [
						rewriteExpression(node.value, rewriting),
						rewriteExpression(node.witness, rewriting),
					])
				: boxedEach(
						rewriteExpression(node.value, rewriting),
						rewriteExpression(node.witness, rewriting),
						node.each,
					)
		case "OpenedConformance":
			return typeHelperCall("openedConformance", [
				stringArray(node.methods),
				stringArray(node.rewraps),
			])
		case "OpenedMethodInvocation":
			return typeHelperCall("openedCall", [
				rewriteExpression(node.receiver, rewriting),
				{ type: "Literal", value: node.member },
				{ type: "Literal", value: node.rewraps },
				...node.arguments.map((arg) => rewriteArgument(arg, rewriting)),
			])
	}
}

// A whole List or Dictionary, each part boxed: `List.map` and `Dictionary.map`
// down to the parts, around the witness read once.
function boxedEach(
	value: estree.Expression,
	witness: estree.Expression,
	each: Array<common.typed.BoxedStep>,
): estree.CallExpression {
	let shared: estree.Identifier = { type: "Identifier", name: "$witness" }

	return call(arrow(shared, boxedParts(value, each, 0, shared)), [witness])
}

function boxedParts(
	value: estree.Expression,
	each: Array<common.typed.BoxedStep>,
	depth: number,
	witness: estree.Identifier,
): estree.Expression {
	let step = each[depth]

	if (step === undefined) {
		return typeHelperCall("existential", [value, witness])
	}

	let part: estree.Identifier = { type: "Identifier", name: `$part${depth}` }
	let boxed = boxedParts(
		step === "items" ? part : memberRead(part, "value"),
		each,
		depth + 1,
		witness,
	)
	let namespace = step === "items" ? "List" : "Dictionary"

	return call(memberRead({ type: "Identifier", name: namespace }, "map"), [
		value,
		arrow(part, boxed),
	])
}

function arrow(
	parameter: estree.Identifier,
	body: estree.Expression,
): estree.ArrowFunctionExpression {
	return {
		type: "ArrowFunctionExpression",
		expression: true,
		params: [parameter],
		body,
	}
}

function call(
	callee: estree.Expression,
	args: Array<estree.Expression>,
): estree.CallExpression {
	return { type: "CallExpression", optional: false, callee, arguments: args }
}

function typeHelperCall(
	name: string,
	args: Array<estree.Expression>,
): estree.CallExpression {
	return call(memberRead({ type: "Identifier", name: "$type" }, name), args)
}

function stringArray(values: Array<string>): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: values.map((value) => ({ type: "Literal", value })),
	}
}
