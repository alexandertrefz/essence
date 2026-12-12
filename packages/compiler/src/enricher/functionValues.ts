import type { common } from "@essence-lang/interfaces"

// The Type a signature has once it is a value: the same Parameter Types, none
// of them omittable. None is labelled either, since a call through a value
// passes its Arguments by position. Only a name can stand for a Function or a
// Method, so only an Identifier or a Lookup changes. Returns the given Node
// when nothing is dropped. See "Function values" in DEVELOPMENT.md.
export function asValue(
	node: common.typed.ExpressionNode,
): common.typed.ExpressionNode {
	if (node.nodeType === "Identifier") {
		let type = asFunctionValueType(node.type)

		return type === node.type ? node : { ...node, type }
	}

	if (node.nodeType === "Lookup") {
		let type = asFunctionValueType(node.type)

		// The Lookup and its member Identifier share one Type.
		return type === node.type
			? node
			: { ...node, type, member: { ...node.member, type } }
	}

	return node
}

export function asFunctionValueType(type: common.Type): common.Type {
	switch (type.type) {
		case "Function":
		case "SimpleMethod":
		case "StaticMethod": {
			let parameterTypes = requiredParameters(type.parameterTypes)

			return parameterTypes === type.parameterTypes
				? type
				: { ...type, parameterTypes }
		}
		case "OverloadedMethod":
		case "OverloadedStaticMethod": {
			let overloads = type.overloads.map((overload) => {
				let parameterTypes = requiredParameters(overload.parameterTypes)

				return parameterTypes === overload.parameterTypes
					? overload
					: { ...overload, parameterTypes }
			})

			return overloads.every(
				(overload, index) => overload === type.overloads[index],
			)
				? type
				: { ...type, overloads }
		}
		default:
			return type
	}
}

// A Function taken as a value fills in no default, whole or per member, and
// takes no label. A partial default sets `defaultMembers` without
// `hasDefault`, so every default key is checked and dropped.
function requiredParameters(
	parameters: Array<common.Parameter>,
): Array<common.Parameter> {
	if (
		!parameters.some(
			(parameter) =>
				parameter.name !== null ||
				parameter.hasDefault ||
				parameter.defaultMembers !== undefined,
		)
	) {
		return parameters
	}

	return parameters.map(
		// oxlint-disable-next-line eslint/no-unused-vars -- the keys being dropped
		({ hasDefault, defaultMembers, defaultNesting, ...parameter }) => ({
			...parameter,
			name: null,
		}),
	)
}
