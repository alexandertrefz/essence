import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { memberRead, rewriteArgument, rewriteExpression } from "./rewrite"

// A box, a box's witness at a bound, or a call on a box, each a call of a
// `$type` helper. See "Existentials" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function rewriteExistential(
	node:
		| common.typedSimple.ExistentialValueNode
		| common.typedSimple.OpenedConformanceNode
		| common.typedSimple.OpenedMethodInvocationNode,
): estree.CallExpression {
	switch (node.nodeType) {
		case "ExistentialValue":
			return typeHelperCall("existential", [
				rewriteExpression(node.value),
				rewriteExpression(node.witness),
			])
		case "OpenedConformance":
			return typeHelperCall("openedConformance", [
				stringArray(node.methods),
				stringArray(node.rewraps),
			])
		case "OpenedMethodInvocation":
			return typeHelperCall("openedCall", [
				rewriteExpression(node.receiver),
				{ type: "Literal", value: node.member },
				{ type: "Literal", value: node.rewraps },
				...node.arguments.map((arg) => rewriteArgument(arg)),
			])
	}
}

function typeHelperCall(
	name: string,
	args: Array<estree.Expression>,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead({ type: "Identifier", name: "$type" }, name),
		arguments: args,
	}
}

function stringArray(values: Array<string>): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: values.map((value) => ({ type: "Literal", value })),
	}
}
