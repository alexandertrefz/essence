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
		case "ExistentialTypeDeclaration":
			return `any ${node.protocols.map(spellWrittenBound).join(", is ")}`
	}
}

// A written bound, as in `Comparable`, `Convertible<Kelvin>` or
// `Container<Item = Integer>`.
export function spellWrittenBound(
	bound: parser.BoundNode | parser.ConformanceClauseNode,
): string {
	let entries = [
		...bound.arguments.map(spellWrittenType),
		...(bound.nodeType === "Bound" ? bound.fixes : []).map(
			(fix) => `${fix.name.content} = ${spellWrittenType(fix.type)}`,
		),
	]

	return entries.length === 0
		? bound.protocol.content
		: `${bound.protocol.content}<${entries.join(", ")}>`
}
