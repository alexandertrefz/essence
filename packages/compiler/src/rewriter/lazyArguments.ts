import type * as estree from "estree"

import { memberRead } from "./rewrite"

// `$helpers.lazy(() => expression)`: a Function that evaluates the Argument
// the first time the callee reads it and answers the same value after. The
// validator refuses a `complete` inside, so the arrow holds no `await`. See
// "Lazy Parameters" in packages/compiler/src/parser/DEVELOPMENT.md.
export function heldBack(expression: estree.Expression): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead({ type: "Identifier", name: "$helpers" }, "lazy"),
		arguments: [
			{
				type: "ArrowFunctionExpression",
				expression: true,
				params: [],
				body: expression,
			},
		],
	}
}
