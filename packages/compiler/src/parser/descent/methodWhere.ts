import type { common, parser } from "@essence-lang/interfaces"

import * as generators from "../nodeGenerators"
import { fail } from "./tokenStream"

// A Method's `where` after its return Type, as one Generic entry per name,
// each holding its bounds in order. See "Method bounds on Namespace Type
// Parameters" in packages/compiler/src/enricher/DEVELOPMENT.md.
export function methodWhereEntries(
	conditions: Array<parser.WhereConditionNode>,
	returnType: parser.TypeDeclarationNode | null,
	start: common.Position | undefined,
): Array<parser.GenericDeclarationNode> {
	if (conditions.length > 0 && returnType === null) {
		fail(
			"A Method's 'where' follows its return Type",
			start,
			"write the return Type before 'where'",
		)
	}

	let entries = new Map<string, parser.GenericDeclarationNode>()

	for (let condition of conditions) {
		let entry = entries.get(condition.generic.content)

		if (entry === undefined) {
			entries.set(condition.generic.content, {
				...generators.genericDeclarationNode(
					condition.generic,
					null,
					true,
					[condition.bound],
					condition.position,
				),
				inWhereClause: true,
			})
		} else {
			entry.bounds.push(condition.bound)
			entry.position = {
				start: entry.position.start,
				end: condition.position.end,
			}
		}
	}

	return [...entries.values()]
}
