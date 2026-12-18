import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { memberRead, rewriteExpression } from "./rewrite"
import type { Rewriting } from "./rewriting"

// `$helpers.lazy(() => expression)`: a Function that evaluates the Argument
// the first time the callee reads it and answers the same value after. A
// pooled constant is the same value anyway, so its arrow stands alone. The
// validator refuses a `complete` inside, so the arrow holds no `await`. See
// "Lazy Parameters" in packages/compiler/src/parser/DEVELOPMENT.md.
export function heldBack(
	expression: common.typedSimple.ExpressionNode,
	rewriting: Rewriting,
): estree.Expression {
	let arrow: estree.ArrowFunctionExpression = {
		type: "ArrowFunctionExpression",
		expression: true,
		params: [],
		body: rewriteExpression(expression, rewriting),
	}

	return expression.nodeType === "Intrinsic" &&
		expression.kind === "pooled-reference"
		? arrow
		: {
				type: "CallExpression",
				optional: false,
				callee: memberRead(
					{ type: "Identifier", name: "$helpers" },
					"lazy",
				),
				arguments: [arrow],
			}
}
