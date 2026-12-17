import type { common } from "@essence-lang/interfaces"

import { ASSERTION_QUESTIONS } from "../helpers/assertionVocabulary"
import { flattenUnionMembers } from "../types/walks"

// The Helps of `expect-not-boolean`, from the questions the enricher found the
// value answers.

// The questions the value answers, and the `constant` line that takes it apart
// by its first Case where it holds one. A value the enricher never asked is
// offered every question.
export function expectNotBooleanHelps(
	value: common.typed.ExpressionNode,
	answered: Array<string> | undefined,
): Array<string> {
	let questions =
		answered ?? ASSERTION_QUESTIONS.map((question) => question.spelling)
	let taking = takingItApart(value)

	return [
		questions.length === 0
			? `Write a Boolean Expression in its place — what it holds answers none of ${ASSERTION_QUESTIONS.slice(
					0,
					-1,
				)
					.map((question) => question.spelling)
					.join(", ")} and ${ASSERTION_QUESTIONS.at(-1)?.spelling}.`
			: `Ask a question of it: ${questions.join(", ")}.`,
		...(taking === null ? [] : [taking]),
	]
}

// A name is spelled back, anything else as `…`.
function takingItApart(value: common.typed.ExpressionNode): string | null {
	let members =
		value.type.kind === "Union"
			? flattenUnionMembers(value.type)
			: [value.type]
	let first = members.find((member) => member.kind === "Case")

	if (first === undefined || first.kind !== "Case") {
		return null
	}

	let named = value.nodeType === "Identifier" ? value.content : "…"

	// A Case that carries nothing has no parts, so it is compared.
	return Object.keys(first.members).length === 0
		? `Or ask for the Case instead: 'require ${named}::is(#${first.name})'.`
		: `Or take it apart instead: 'constant #${first.name}(…) = ${named}'.`
}
