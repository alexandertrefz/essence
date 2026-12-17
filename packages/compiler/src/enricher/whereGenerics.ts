import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { spellWrittenBound } from "../helpers/spellWritten"
import { closestMatch } from "../helpers/suggest"
import { findParserChild, type ParserNode } from "../visitor/index"

// A `where` condition naming no Type Parameter of its Namespace. Declaring the
// name compiles only where the target Type names it, since the target is all
// that proves a condition at a use site. Otherwise a near miss of a Type
// Parameter the target names, and no other condition binds, is offered.
export function reportUnknownWhereGeneric(
	condition: parser.WhereConditionNode,
	clause: parser.ConformanceClauseNode,
	namespace: parser.NamespaceDefinitionStatementNode,
	diagnostics: Diagnostics,
): void {
	let name = condition.generic.content
	let target = namespace.targetType
	let named = target !== null && namesType(target, name)
	let bound = new Set(clause.conditions.map((other) => other.generic.content))
	let suggestion = named
		? null
		: closestMatch(
				name,
				namespace.generics
					.map((generic) => generic.name.content)
					.filter(
						(candidate) =>
							!bound.has(candidate) &&
							target !== null &&
							namesType(target, candidate),
					),
			)

	diagnostics.reportError(
		`'${name}' is not a Type Parameter of this Namespace`,
		condition.generic.position,
		{
			code: "unknown-where-generic",
			labels: [
				primary(condition.generic.position, "no such Type Parameter"),
			],
			notes:
				named || suggestion !== null
					? []
					: [
							`The target Type never names '${name}', so a Type Parameter of that name would have nothing to prove the condition with.`,
						],
			helps: [
				named
					? `Declare it in the Namespace's Generic list: '<${name}>'.`
					: suggestion === null
						? "Drop this condition."
						: `Did you mean '${suggestion}'?`,
			],
			// The name as the condition wrote it, for the Quick Fix that
			// declares it, or the near miss it is changed to.
			...(named
				? { data: { kind: "undeclared-parameter", name } }
				: suggestion === null
					? {}
					: { data: { kind: "suggestion", suggestion } }),
		},
	)
}

function namesType(target: parser.TypeDeclarationNode, name: string): boolean {
	let names = (node: ParserNode): true | undefined =>
		(node.nodeType === "IdentifierTypeDeclaration" &&
			node.type.content === name) ||
		findParserChild(node, names)
			? true
			: undefined

	return names(target) === true
}

// The bounds a clause's `where` conditions put on each Type Parameter, in the
// order written. Two conditions on one Type Parameter compose into one bound.
export function whereBoundsByGeneric(
	conditions: Array<parser.WhereConditionNode>,
): Map<string, Array<parser.BoundNode>> {
	let bounds = new Map<string, Array<parser.BoundNode>>()

	for (let condition of conditions) {
		let name = condition.generic.content

		bounds.set(name, [...(bounds.get(name) ?? []), condition.bound])
	}

	return bounds
}

// A bound on the Namespace's own Type Parameter, written in the Method's
// `<…>`. It belongs in a `where` after the return Type, which a Quick Fix
// moves it to.
export function reportListedMethodBound(
	entry: parser.GenericDeclarationNode,
	methodName: string,
	diagnostics: Diagnostics,
): void {
	let parameter = entry.name.content
	let conditions = entry.bounds
		.map((bound) => `${parameter} is ${spellWrittenBound(bound)}`)
		.join(", ")

	diagnostics.reportError(
		`A bound on the Namespace's '${parameter}' is written after the return Type`,
		entry.position,
		{
			code: "misplaced-method-bound",
			labels: [
				primary(
					entry.position,
					`'${parameter}' is the Namespace's own`,
				),
			],
			notes: [
				`The receiver binds '${parameter}' at every call to '${methodName}', so the Method declares no '${parameter}' of its own. It only bounds the Namespace's, in a 'where'.`,
			],
			helps: [
				`Write 'where ${conditions}' after '${methodName}'s return Type.`,
			],
			data: { kind: "misplaced-method-bound" as const, parameter },
		},
	)
}

// A Method's `where` condition naming no Type Parameter of its Namespace.
export function reportUnknownMethodWhereGeneric(
	entry: parser.GenericDeclarationNode,
	form: Array<parser.GenericDeclarationNode>,
	type: common.NamespaceType,
	diagnostics: Diagnostics,
): void {
	let name = entry.name.content
	let suggestion = closestMatch(
		name,
		type.generics
			.map((generic) => generic.name)
			.filter(
				(candidate) =>
					!form.some(
						(other) =>
							other.inWhereClause !== true &&
							other.name.content === candidate,
					),
			),
	)

	diagnostics.reportError(
		`'${name}' is not a Type Parameter of this Namespace`,
		entry.name.position,
		{
			code: "unknown-where-generic",
			labels: [primary(entry.name.position, "no such Type Parameter")],
			notes: [
				"A Method's 'where' bounds its Namespace's Type Parameters. A Type Parameter the Method declares is bounded in its '<…>'.",
			],
			helps: [
				suggestion === null
					? `Declare it in the Method's own list, bounded there: '<${name} is ${spellWrittenBound(entry.bounds[0]!)}>'.`
					: `Did you mean '${suggestion}'?`,
			],
			...(suggestion === null
				? {}
				: { data: { kind: "suggestion" as const, suggestion } }),
		},
	)
}
