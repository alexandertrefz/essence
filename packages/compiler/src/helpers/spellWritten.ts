import type { parser } from "@essence-lang/interfaces"

// A written Type as its source spells it, with the formatter's spacing. A
// Diagnostic quotes it before anything resolves it.
export function spellWrittenType(node: parser.TypeDeclarationNode): string {
	switch (node.nodeType) {
		case "IdentifierTypeDeclaration":
			return node.type.content
		case "MemberTypeDeclaration":
			return `${node.base.content}.${node.member.content}`
		case "RecordTypeDeclaration":
			return `{ ${Object.values(node.members)
				.map(
					(member) =>
						`${member.name.content}: ${spellWrittenType(member.type)}`,
				)
				.join(", ")} }`
		case "UnionTypeDeclaration":
			return node.types.map(spellWrittenType).join(" | ")
		case "FunctionTypeDeclaration":
			return `(${node.parameterTypes
				.map(
					(parameter) =>
						`${parameter.externalName?.content ?? "_"}: ${spellWrittenType(parameter.type)}`,
				)
				.join(", ")}) -> ${spellWrittenType(node.returnType)}`
		case "GenericTypeDeclaration":
			return `${spellWrittenType(node.baseType)}<${node.generics
				.map(spellWrittenType)
				.join(", ")}>`
	}
}

// A written bound, as in `Comparable` or `Convertible<Kelvin>`.
export function spellWrittenBound(
	bound: parser.BoundNode | parser.ConformanceClauseNode,
): string {
	return bound.arguments.length === 0
		? bound.protocol.content
		: `${bound.protocol.content}<${bound.arguments.map(spellWrittenType).join(", ")}>`
}
