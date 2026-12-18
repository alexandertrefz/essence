import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { fitsWritten } from "../helpers/predicateEval"
import { buildUnion } from "../types/algebra"
import type { Admission } from "../types/existentialAdmission"

// The Type a `define` answers, beside `matchAnswer.ts` for a Match. See "define
// arms" in DEVELOPMENT.md.

// What a `define` answers where the position offered a Type: the offers its
// arms took. See "define arms" in DEVELOPMENT.md.
export function settledAnswerType(
	expectedType: common.Type,
	answers: Array<common.typed.ExpressionNode>,
	admission: Admission,
): common.Type {
	let offered =
		expectedType.kind === "Union" &&
		expectedType.name === undefined &&
		expectedType.alias === undefined
			? expectedType.types
			: [expectedType]

	if (offered.length < 2) {
		return expectedType
	}

	let taken = offered.filter((offer) =>
		answers.some((answer) => fitsWritten(offer, answer, admission)),
	)

	if (
		taken.length === offered.length ||
		!answers.every((answer) =>
			taken.some((offer) => fitsWritten(offer, answer, admission)),
		)
	) {
		return expectedType
	}

	return buildUnion(taken)
}
// An arm decided no Type, as a bare Case does, and the `define` had none to
// hand it. The arrow always works, so it leads the Helps. An Argument position
// hands nothing down, since a call picks its Overload by the Arguments.
export function reportUndecidedAnswerType(
	node: parser.DefineNode,
	undecided: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"Nothing decides what this 'define' answers",
		node.position,
		{
			code: "define-without-answer-type",
			labels: [
				primary(node.position, "this 'define' has no answer Type"),
				secondary(
					undecided.position,
					"this arm has none of its own to lend it",
				),
			],
			notes: [
				"A 'define' takes its answer Type from its arrow, from the position it stands in, or from what its arms answer with — and an arm that decides no Type Arguments of its own leaves nothing to take.",
			],
			helps: [
				"Write the answer Type on the 'define' itself: 'define -> Type { … }' — it is pushed into every arm.",
				"Or annotate the Declaration it stands in, where it stands in one. An Argument position hands nothing down: a call picks its Overload BY the Arguments, so no Parameter Type is decided before they are read.",
			],
		},
	)
}
