import type { common } from "@essence-lang/interfaces"

// What a Match Handler's test asks, alternatives included. A Handler with
// alternatives holds no test of its own: each alternative holds one.
// See "Alternatives" in packages/compiler/src/enricher/DEVELOPMENT.md.

export type MatchHandler = common.typed.MatchNode["handlers"][number]

// The test half of a Handler or of one of its alternatives.
export type HandlerTest = Pick<
	MatchHandler,
	| "matcher"
	| "matcherPosition"
	| "literal"
	| "memberLiterals"
	| "memberTypes"
	| "listLengths"
>

// Each alternative's test, or the Handler's own.
export function testsOf(handler: MatchHandler): Array<HandlerTest> {
	return handler.alternatives ?? [handler]
}

// Whether a Handler covers its Matcher's whole Type: no literal, member
// literal, payload requirement, count of items or Guard in any alternative.
export function isUnconditionalHandler(handler: MatchHandler): boolean {
	return (
		handler.guard === null &&
		testsOf(handler).every(
			(test) =>
				test.literal === null &&
				test.memberLiterals === null &&
				test.memberTypes === null &&
				test.listLengths === null,
		)
	)
}

// Whether the Handler's emitted test is its whole question. A payload
// requirement is part of the test; a literal, a count of items or a Guard
// decides after it.
export function claimsWhatItsTestAccepts(handler: MatchHandler): boolean {
	return (
		handler.guard === null &&
		testsOf(handler).every(
			(test) =>
				test.literal === null &&
				test.memberLiterals === null &&
				test.listLengths === null,
		)
	)
}

// Whether every alternative of a Handler names one written value, as
// `case 0 | 1` does.
export function namesOnlyValues(handler: MatchHandler): boolean {
	return testsOf(handler).every((test) => test.literal !== null)
}
