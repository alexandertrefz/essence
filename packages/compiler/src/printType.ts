import type { common } from "@essence-lang/interfaces"

import {
	declaredSpelling,
	spellCaseChoice,
	spellRecordShape,
	spellType,
} from "./helpers/describe"

// The Type printer for editor features, the editor form of `spellType`. An
// inlay hint's Type can be applied as an edit. So a Parameter with a default
// has no `?` mark here, which would lex as part of its label.
export function printType(type: common.Type): string {
	return spellType(type, declaredSpelling, "editor")
}

// A Namespace's conformance list as declared, such as
// ` is Equatable, is Comparable where ItemType is Comparable`.
export function printConformanceClauses(
	conformsTo: Array<{
		name: string
		conditions: Array<{ generic: string; protocol: string }>
	}>,
): string {
	return conformsTo
		.map((clause, index) => {
			let where =
				clause.conditions.length === 0
					? ""
					: ` where ${clause.conditions
							.map(
								(condition) =>
									`${condition.generic} is ${condition.protocol}`,
							)
							.join(", ")}`

			return `${index === 0 ? " " : ", "}is ${clause.name}${where}`
		})
		.join("")
}

// The `Choice#Case` head, applied as `Step<Integer, String>#Done` when a Type
// Argument is bound. The Choice is named as declared, so no Module path reaches
// the editor.
export function caseHeader(caseType: common.CaseType): string {
	return `${spellCaseChoice(caseType, declaredSpelling, "editor")}#${caseType.name}`
}

// A Record with its members spelled out, for a Hover over its Alias's own
// Declaration.
export function printRecordWithMembers(type: common.RecordType): string {
	return spellRecordShape(type, declaredSpelling, "editor")
}

// A Case with its payload spelled out, for a Hover about the Case itself.
export function printCaseWithPayload(caseType: common.CaseType): string {
	let members = Object.entries(caseType.members).map(
		([memberName, memberType]) => `${memberName}: ${printType(memberType)}`,
	)

	return members.length === 0
		? caseHeader(caseType)
		: `${caseHeader(caseType)} { ${members.join(", ")} }`
}

// A Method's first Parameter is Self, which a `::` call does not pass.
export function withoutSelf(
	functionType: common.BaseFunction,
): common.BaseFunction {
	return {
		...functionType,
		parameterTypes: functionType.parameterTypes.slice(1),
	}
}

// The signatures a call can invoke, one per Overload and without Self. Null
// for anything not callable.
export function signaturesOf(
	type: common.Type,
): Array<common.BaseFunction> | null {
	switch (type.kind) {
		case "Function":
		case "StaticMethod":
			return [type]
		case "SimpleMethod":
			return [withoutSelf(type)]
		case "OverloadedStaticMethod":
			return type.overloads
		case "OverloadedMethod":
			return type.overloads.map(withoutSelf)
		default:
			return null
	}
}
