// The questions `expect-not-boolean` offers, each a Method an assertion asks
// of a value, with whether it takes a second value of the same Type. The
// enricher asks which of them a value answers, and the validator offers those.
export const ASSERTION_QUESTIONS = [
	{ method: "is", comparing: true, spelling: "'::is(…)'" },
	{
		method: "isGreaterThan",
		comparing: true,
		spelling: "'::isGreaterThan(…)'",
	},
	{ method: "hasItems", comparing: false, spelling: "'::hasItems()'" },
]
