import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import {
	namespaceMember,
	rewriteArgument,
	rewriteExpression,
	typeDescriptorExpression,
} from "./rewrite"

// A dispatched Method Invocation, as `$type.dispatchMethod(receiver, [args…],
// [[descriptor, Namespace.method, [conformances…], [[index, argument], …]],
// …])`. It runs the first case whose descriptors accept the receiver and the
// Arguments it tests; the Enricher orders them most specific first.
export function rewriteUnionMethodInvocation(
	node: common.typedSimple.UnionMethodInvocationNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "dispatchMethod" },
			computed: false,
		},
		arguments: [
			rewriteExpression(node.base),
			arrayOf(node.arguments.map((arg) => rewriteArgument(arg))),
			arrayOf(node.cases.map((each) => dispatchCaseElements(each))),
		],
	}
}

// One case of `dispatchMethod`: the receiver's descriptor, null where the
// receiver is no Union, the Method and its witnesses. Five lists follow: the
// case's own Arguments and the Parameters it leaves out. Then the member each
// split Argument is tested against, and the Arguments it widens and boxes.
// Each needs those before it, so only empty ones at the end are left off.
function dispatchCaseElements(
	dispatchCase: common.typedSimple.UnionMethodDispatchCase,
): estree.ArrayExpression {
	let trailing = [
		contextualArgumentOverrides(dispatchCase.contextualArguments),
		arrayOf(
			dispatchCase.omittedParameterIndices.map(
				(index): estree.Expression => ({
					type: "Literal",
					value: index,
				}),
			),
		),
		arrayOf(
			dispatchCase.argumentMembers.map(({ index, memberType }) =>
				arrayOf([
					{ type: "Literal", value: index },
					typeDescriptorExpression(
						memberType,
						"a Union dispatch case",
					),
				]),
			),
		),
		arrayOf(
			(dispatchCase.widenedArguments ?? []).map(
				(index): estree.Expression => ({
					type: "Literal",
					value: index,
				}),
			),
		),
		arrayOf(
			(dispatchCase.boxedArguments ?? []).map(
				({ index, witness, lazy }) =>
					arrayOf([
						{ type: "Literal", value: index },
						rewriteExpression(witness),
						...(lazy === true
							? [{ type: "Literal", value: true } as const]
							: []),
					]),
			),
		),
	]

	while (trailing.at(-1)?.elements.length === 0) {
		trailing.pop()
	}

	return arrayOf([
		dispatchCase.memberType === null
			? { type: "Literal", value: null }
			: typeDescriptorExpression(
					dispatchCase.memberType,
					"a Union dispatch case",
				),
		namespaceMember(dispatchCase.namespaceName, dispatchCase.methodName, {
			derivedDescriptor: dispatchCase.derivedDescriptor,
			omitsArguments: dispatchCase.omittedParameterIndices.length > 0,
			providedBy: dispatchCase.providedBy,
			derivedMembers: dispatchCase.derivedMembers,
		}),
		arrayOf(
			dispatchCase.conformanceArguments.map((arg) =>
				rewriteArgument(arg),
			),
		),
		...trailing,
	])
}

function arrayOf(elements: Array<estree.Expression>): estree.ArrayExpression {
	return { type: "ArrayExpression", elements }
}

// A dispatch branch's own Arguments, as `[index, argument]` pairs. The index
// does not count the receiver.
function contextualArgumentOverrides(
	contextualArguments: common.typedSimple.UnionMethodDispatchCase["contextualArguments"],
): estree.ArrayExpression {
	return arrayOf(
		contextualArguments.map((contextualArgument) =>
			arrayOf([
				{ type: "Literal", value: contextualArgument.index },
				rewriteArgument(contextualArgument.argument),
			]),
		),
	)
}
