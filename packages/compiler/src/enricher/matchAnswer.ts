import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary } from "../diagnostics/index"
import { genericNamesMentioned } from "../types/walks"
import { type Enrichment } from "./enrichment"
import { findTypeInScope, resolveType } from "./resolvers"

// What a Match answers: the Type its arrow writes, or else the one expected
// where it stands. See "Match answer Types" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function matchAnswerType(
	node: parser.MatchNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): common.Type {
	if (node.returnType !== null) {
		return resolveType(node.returnType, enrichment)
	}

	if (
		expectedType !== null &&
		expectedType.kind !== "Unknown" &&
		decidedHere(expectedType, enrichment.scope)
	) {
		return expectedType
	}

	let head = { start: node.position.start, end: node.value.position.end }

	enrichment.diagnostics.reportError(
		"This 'match' does not say what it answers",
		head,
		{
			code: "match-without-type",
			labels: [primary(head, "nothing here expects a Type of it")],
			notes: [
				"A 'match' answers with the Type its arrow writes, or else with the Type expected where it stands: a declared return Type, an annotation or a Parameter.",
			],
			helps: [
				"Write the Type after the value: 'match <value> -> <Type> { … }'.",
			],
		},
	)

	return { kind: "Error" }
}

// A callee's Type Parameter is decided by the call, so it says nothing yet. One
// the surrounding body declares is a Type there.
function decidedHere(type: common.Type, scope: enricher.Scope): boolean {
	return [...genericNamesMentioned(type)].every((name) => {
		let found = findTypeInScope(name, scope)

		return found?.kind === "GenericUse" && found.name === name
	})
}
