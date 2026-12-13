import type { common, lexer, parser } from "@essence-lang/interfaces"

import { secondary } from "../../diagnostics/index"
import { matcherNames } from "../../helpers/patterns"
import { ParseError } from "./tokenStream"

// The refusals written in and around a tests section. Their Helps spell the
// reader's own Matcher and value back. `…` stands for a span that runs over
// several lines, which the reader fills in.

// The text a one-line span was read from, for a Help that spells the
// reader's text back. A String Node holds decoded escapes, so it can not.
// Empty where the span reaches past the text.
export function writtenText(
	lines: Array<string>,
	position: common.Position,
): string {
	if (position.start.line !== position.end.line) {
		return ""
	}

	let line = lines[position.start.line - 1]

	if (line === undefined || position.end.column - 1 > line.length) {
		return ""
	}

	return line.slice(position.start.column - 1, position.end.column - 1)
}

// A Matcher and the value it was written over.
type Assertion = {
	matcher: parser.MatcherNode
	value: parser.ExpressionNode
}

function spelled(
	lines: Array<string>,
	assertion: Assertion,
): { matcher: string; value: string } {
	return {
		matcher: writtenText(lines, assertion.matcher.position) || "…",
		value: writtenText(lines, assertion.value.position) || "…",
	}
}

// Comparing keeps the keyword the reader wrote. A Type binds nothing, so it
// is asked with `KEYWORD VALUE: TYPE` instead.
function takeApartHelps(
	lines: Array<string>,
	keyword: string,
	assertion: Assertion,
): Array<string> {
	let { matcher, value } = spelled(lines, assertion)

	if (testedType(assertion.matcher) === assertion.matcher) {
		return [`Test the Type instead: '${keyword} ${value}: ${matcher}'.`]
	}

	return [
		`Take the value apart with 'constant': 'constant ${matcher} = ${value}'.`,
		`Or compare instead: '${keyword} ${value}::is(…)'.`,
	]
}

// The whole assertion respelled as a Type test, for the Quick Fix. Absent
// where the Matcher is no Type, or a span runs over several lines.
function typeTestData(
	lines: Array<string>,
	keyword: lexer.Token,
	assertion: Assertion,
	end: common.Position["end"],
): { data?: common.DiagnosticData } {
	let matcher = writtenText(lines, assertion.matcher.position)
	let value = writtenText(lines, assertion.value.position)

	if (
		testedType(assertion.matcher) !== assertion.matcher ||
		matcher === "" ||
		value === ""
	) {
		return {}
	}

	return {
		data: {
			kind: "type-test",
			range: { start: keyword.position.start, end },
			text: `${keyword.value} ${value}: ${matcher}`,
		},
	}
}

// `expect MATCHER = EXPR` and `require MATCHER = EXPR`. Only `constant` binds
// names. See "Assertions" in DEVELOPMENT.md.
export function refusedMatcherOnAssertion(
	lines: Array<string>,
	keyword: lexer.Token,
	matcher: parser.MatcherNode,
	value: parser.ExpressionNode,
): ParseError {
	return new ParseError(
		`A '${keyword.value}' can not take a value apart`,
		matcher.position,
		testedType(matcher) === matcher
			? "this Type stands where a name would"
			: "this would introduce a name",
		{
			code: "matcher-on-assertion",
			...typeTestData(
				lines,
				keyword,
				{ matcher, value },
				value.position.end,
			),
			notes: [
				"Only a 'constant' introduces names. In a test's body, a 'constant' whose Matcher declines fails the test, so 'expect' and 'require' each ask a Boolean.",
			],
			helps: takeApartHelps(lines, keyword.value, { matcher, value }),
		},
	)
}

// `EXPR is MATCHER`, a form this language does not have.
export function refusedMatcherAfterValue(
	lines: Array<string>,
	keyword: lexer.Token,
	is: lexer.Token,
	assertion: Assertion,
): ParseError {
	return new ParseError(
		"An assertion has no 'is' form",
		{ start: is.position.start, end: assertion.matcher.position.end },
		"this Matcher stands after the value",
		{
			code: "matcher-after-value",
			...typeTestData(
				lines,
				keyword,
				assertion,
				assertion.matcher.position.end,
			),
			notes: [
				"A name is introduced left of '=', in a Parameter, or in a Handler head — never on the right of anything.",
			],
			helps: takeApartHelps(lines, keyword.value, assertion),
		},
	)
}

// `constant 3 = x` in a test's body, where no `else` follows. A written value
// is no shape, so the line asks whether two values are equal. Each
// alternative is held to the same.
export function refuseLiteralConstant(
	lines: Array<string>,
	matcher: parser.MatcherNode,
	value: parser.ExpressionNode,
): void {
	if (matcher.nodeType === "OrMatcher") {
		for (let alternative of matcher.alternatives) {
			refuseLiteralConstant(lines, alternative, value)
		}

		return
	}

	if (matcher.nodeType !== "LiteralMatcher") {
		return
	}

	throw new ParseError(
		"A written value has no parts to name",
		matcher.position,
		"this is a value, not a shape",
		{
			code: "literal-in-constant",
			// The Quick Fix reads where the value ends off this Label, since
			// the Statement is dropped.
			labels: [secondary(value.position, "the value it asks about")],
			notes: [
				"A Constant's Matcher takes a value apart by its shape — a Case or a Pattern. A written value is not a shape: what it asks is whether the two are equal, and that is what 'Equatable::is' answers.",
			],
			// Spelled from what was written, as the Quick Fix spells its edit.
			helps: [
				`Compare instead: 'require ${writtenValueText(value)}::is(${
					writtenText(lines, matcher.position) || "…"
				})'.`,
			],
		},
	)
}

// The Type a Constant's Matcher would test, at its top or as an alternative.
export function testedType(
	matcher: parser.MatcherNode,
): parser.TypeDeclarationNode | null {
	if (matcher.nodeType === "OrMatcher") {
		return (
			matcher.alternatives
				.map(testedType)
				.find((type) => type !== null) ?? null
		)
	}

	return matcher.nodeType === "WildcardMatcher" ||
		matcher.nodeType === "LiteralMatcher" ||
		matcher.nodeType === "Pattern" ||
		matcher.nodeType === "ListPattern" ||
		matcher.nodeType === "CaseMatcher"
		? null
		: matcher
}

// `constant Integer = x else { … }`. The left of a Constant's `=` names a
// value or takes it apart, and is never a Type, so no spelling decides.
// See "Refutable constants" in DEVELOPMENT.md.
export function refuseTypeConstant(
	lines: Array<string>,
	keyword: common.Position,
	matcher: parser.MatcherNode,
	value: parser.ExpressionNode,
	insideTest: boolean,
): void {
	let type = testedType(matcher)

	if (type === null) {
		return
	}

	let typeText = writtenText(lines, type.position) || "…"
	let valueText = writtenText(lines, value.position)
	// The Quick Fix rewrites a lone Type in a test's body in place.
	let rewrite =
		insideTest && type === matcher && valueText !== ""
			? {
					data: {
						kind: "type-test" as const,
						range: {
							start: keyword.start,
							end: value.position.end,
						},
						text: `require ${valueText}: ${typeText}`,
					},
				}
			: {}

	throw new ParseError(
		"A Constant can not test a Type",
		type.position,
		"this is a Type, not a name or a Pattern",
		{
			code: "type-test-in-constant",
			...rewrite,
			notes: [
				"Left of a Constant's '=' stands a name or a Pattern that takes the value apart. A Type there would read the same word as a name in one line and a Type in another.",
			],
			helps: [
				insideTest
					? `Test the Type instead: 'require ${writtenValueText(value)}: ${typeText}'.`
					: `Test the Type with a 'match' arm: 'case ${typeText} { … }'.`,
			],
		},
	)
}

// The value a Constant was written over, spelled back where it is a name or
// a member path, and `…` otherwise.
function writtenValueText(value: parser.ExpressionNode): string {
	if (value.nodeType === "Identifier") {
		return value.content
	}

	if (value.nodeType === "Lookup") {
		let base = writtenValueText(value.base)

		return base === "…" ? "…" : `${base}.${value.member.content}`
	}

	return "…"
}

// `constant MATCHER = EXPR matches snapshot` in a test's body. A Matcher that
// names nothing, such as `#Empty`, leaves nothing to record but the value.
export function refusedSnapshotAfterMatcher(
	lines: Array<string>,
	snapshot: parser.SnapshotNode,
	assertion: Assertion,
): ParseError {
	let names = matcherNames(assertion.matcher)
	let { matcher, value } = spelled(lines, assertion)
	let taken = `constant ${matcher} = ${value}`
	let whole = `Or snapshot the value whole, where it is one that prints: 'expect ${value} matches snapshot'.`

	return new ParseError(
		"A snapshot records a value, and this line took one apart",
		snapshot.position,
		"there is no value here to record",
		{
			code: "snapshot-after-matcher",
			// The Matcher's names, for the Quick Fix that records one of them on
			// a line of its own.
			data: { kind: "introduced-names", names },
			notes: [
				"A snapshot is of the value an assertion is written over, printed as text. 'constant MATCHER = EXPR' is written over a shape instead: it asks what the value has to be and names its parts, so what there is to record is one of those names.",
			],
			helps:
				names.length === 0
					? [
							`Drop 'matches snapshot' — '${taken}' names nothing to record.`,
							whole,
						]
					: [
							`Record ${names.length === 1 ? "the name" : "a name"} on a line of its own: '${taken}' then 'expect ${names[0]} matches snapshot'.`,
							whole,
						],
		},
	)
}

// A `test` or a `suite` read where only Statements stand. One in a test's own
// body or in a block written in the tests section stands in that section
// already. So the edit moves it out of what holds it.
export function refusedTestItem(
	token: lexer.Token,
	standing: "test-body" | "block" | "outside",
): ParseError {
	if (standing === "test-body") {
		return new ParseError(
			`A '${token.value}' can not be written inside a test's body`,
			token.position,
			`this '${token.value}' stands in the body of another test`,
			{
				code: "test-outside-tests",
				notes: [
					"A test's body is what it runs, and a 'suite' is what groups tests.",
				],
				helps: [
					"Move it out beside the test it stands in, or group the two in a 'suite \"…\" { … }'.",
				],
			},
		)
	}

	if (standing === "block") {
		return new ParseError(
			`A '${token.value}' can not be written inside a block`,
			token.position,
			`this '${token.value}' stands in a block inside the tests section`,
			{
				code: "test-outside-tests",
				notes: [
					"A test is declared where the tests section or a 'suite' lists it, and a block, such as a Function's body or an 'if', runs only when something reaches it.",
				],
				helps: [
					"Move it out of the block, beside the test or suite the block is written in.",
				],
			},
		)
	}

	return new ParseError(
		`A '${token.value}' may only be written in the 'tests { … }' section`,
		token.position,
		`this '${token.value}' stands outside every tests section`,
		{
			code: "test-outside-tests",
			notes: [
				"The tests section is written below the implementation block, and a 'suite' groups the tests inside it.",
			],
			helps: [
				"Move it into the file's 'tests { … }' block, or open one below the implementation.",
			],
		},
	)
}
