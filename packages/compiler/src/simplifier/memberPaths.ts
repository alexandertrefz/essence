import type { common } from "@essence-lang/interfaces"

// The one Parameter of the Function a path is written out as. No source can
// spell `_0`, and it is the name `simplifyParameter` gives an unnamed
// Parameter.
// See "Member paths" in packages/compiler/src/enricher/DEVELOPMENT.md.
const memberPathParameterName = "_0"

// The Function literal a path stands for, which the rest of the pipeline
// reads as if the author had written it. Each Lookup takes the span of the
// step it reads. The Parameter and the name the body reads it under stand at
// the first step, so the leading dot is inside the Function's span only.
export function memberPathFunction(
	node: common.typed.MemberPathNode,
): common.typed.FunctionValueNode {
	let rootPosition = node.steps[0].position
	let expression: common.typed.ExpressionNode = {
		nodeType: "Identifier",
		content: memberPathParameterName,
		position: rootPosition,
		type: node.rootType,
	}

	for (let step of node.steps) {
		expression = {
			nodeType: "Lookup",
			base: expression,
			member: step,
			position: { start: rootPosition.start, end: step.position.end },
			type: step.type,
		}
	}

	return {
		nodeType: "FunctionValue",
		value: {
			nodeType: "FunctionDefinition",
			generics: [],
			parameters: [
				{
					nodeType: "Parameter",
					externalName: null,
					internalName: {
						nodeType: "Identifier",
						content: memberPathParameterName,
						position: rootPosition,
						type: node.rootType,
					},
					position: rootPosition,
					type: node.rootType,
					inferredType: null,
					defaultValue: null,
				},
			],
			body: [
				{
					nodeType: "ReturnStatement",
					expression,
					position: node.position,
				},
			],
			returnType: node.type.returnType,
			inferredReturnType: null,
			parameterListPosition: node.position,
			headPosition: node.position,
		},
		position: node.position,
		type: node.type,
	}
}
