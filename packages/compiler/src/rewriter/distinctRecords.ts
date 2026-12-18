import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { memberRead, rewriteExpression } from "./rewrite"
import { renderIdentity, type Rewriting } from "./rewriting"

// A Record carrying a distinct Type's identities, read back by
// `$type.isValueOfType`. Each goes through `renderIdentity`, as a Case tag
// does, so the value and a Matcher's descriptor agree. See "Distinct Records"
// in packages/runtime/DEVELOPMENT.md.
export function rewriteDistinctRecord(
	node: common.typedSimple.DistinctRecordNode,
	rewriting: Rewriting,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "$type" },
			"distinctRecord",
		),
		arguments: [
			{
				type: "ArrayExpression",
				elements: node.tags.map((tag) => ({
					type: "Literal",
					value: renderIdentity(tag, rewriting),
				})),
			},
			rewriteExpression(node.value, rewriting),
		],
	}
}
