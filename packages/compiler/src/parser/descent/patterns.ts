import { type common, lexer, type parser } from "@essence-lang/interfaces"

import { primary, reportError } from "../../diagnostics/index"
import * as generators from "../nodeGenerators"
import { describeToken, fail, type TokenStream } from "./tokenStream"
import {
	isIdentifierToken,
	isMemberWordToken,
	reservedMemberBinding,
} from "./words"

const TokenType = lexer.TokenType
type Token = lexer.Token

// The Token types that begin a literal Matcher, as in `case 0`, `case 1/2`
// and `case "a"`. `LiteralStringStart` is here so `parseLiteralMatcherValue`
// can say why a String with holes can not be matched.
export const literalMatcherTokenTypes = new Set([
	TokenType.LiteralNumber,
	TokenType.SymbolDash,
	TokenType.LiteralString,
	TokenType.LiteralStringStart,
	TokenType.LiteralTrue,
	TokenType.LiteralFalse,
])

// What the Matcher and Pattern readers borrow from the parser. They read the
// same Token stream and share its nesting budget.
export type PatternHost = {
	tokens: TokenStream
	parseIdentifier: () => parser.IdentifierNode
	parseMemberName: () => parser.IdentifierNode
	parseType: () => parser.TypeDeclarationNode
	// One Type without the Union `|`, which a Matcher reads as its own.
	parseGenericType: () => parser.TypeDeclarationNode
	parseNumberLiteral: () => parser.IntegerValueNode | parser.RationalValueNode
	refuseListContinuation: (closing: lexer.TokenType, opening: Token) => void
	reportDuplicateNames: (
		entries: Array<{ name: parser.IdentifierNode }>,
		kind: string,
		code: common.DiagnosticCode,
	) => void
	recordAbandonedDeclaration: (
		name: string,
		position: common.Position,
		hoistable: boolean,
	) => void
	nested: <T>(read: () => T) => T
}

// Matchers and the Patterns inside them. See "Patterns" in DEVELOPMENT.md.
export class PatternReader {
	constructor(private host: PatternHost) {}

	private get tokens(): TokenStream {
		return this.host.tokens
	}

	// `allowsWholeValueBinder` is false in a Match Handler, where `@` already
	// names the narrowed value. Alternatives are separated by `|`, and Types
	// written next to each other stay one Union Type.
	parseMatcher(allowsWholeValueBinder = false): parser.MatcherNode {
		let alternatives = [
			this.parseMatcherAlternative(allowsWholeValueBinder),
		]

		while (this.tokens.peek()?.type === TokenType.SymbolPipe) {
			this.tokens.next()
			alternatives.push(
				this.parseMatcherAlternative(allowsWholeValueBinder),
			)
		}

		let joined = joinAdjacentTypes(alternatives)

		if (joined.length === 1) {
			return joined[0]!
		}

		return generators.orMatcher(joined, spanOf(joined))
	}

	// A Match Handler's Matcher, where `_` stands alone. A `require` refuses
	// `_` anywhere in its Matcher on its own.
	parseHandlerMatcher(): parser.MatcherNode {
		let matcher = this.parseMatcher()
		let wildcard =
			matcher.nodeType === "OrMatcher"
				? matcher.alternatives.find(
						(alternative) =>
							alternative.nodeType === "WildcardMatcher",
					)
				: undefined

		return wildcard === undefined
			? matcher
			: refuseWildcardAlternative(wildcard)
	}

	// `_` is a wildcard only in Matcher position; elsewhere it marks an
	// unlabelled Parameter. A Type is read without its `|`, which
	// `parseMatcher` reads.
	private parseMatcherAlternative(
		allowsWholeValueBinder: boolean,
	): SingleMatcher {
		let token = this.tokens.peek()

		if (token?.type === TokenType.SymbolUnderscore) {
			this.tokens.next()

			return generators.wildcardMatcher(token.position)
		}

		if (token !== undefined && literalMatcherTokenTypes.has(token.type)) {
			let value = this.parseLiteralMatcherValue()

			return generators.literalMatcher(value, value.position)
		}

		// A Record in Matcher position is a Pattern, which admits `name = value`
		// and binding members as well as `name: Type`.
		if (token?.type === TokenType.SymbolLeftBrace) {
			return this.parsePattern(allowsWholeValueBinder)
		}

		if (this.caseMatcherFollows()) {
			return this.parseCaseMatcher()
		}

		return this.host.nested(() => this.host.parseGenericType())
	}

	// `#Add`, or `CalculatorOperation#Add` naming the Choice.
	private caseMatcherFollows(): boolean {
		let token = this.tokens.peek()

		return (
			token?.type === TokenType.SymbolHash ||
			(isIdentifierToken(token) &&
				this.tokens.peek(1)?.type === TokenType.SymbolHash)
		)
	}

	// `case #Add` resolves against the matched value's Union, and
	// `case CalculatorOperation#Add` names the Choice. Either may bind or take
	// apart a payload. Nested Cases share the parser's nesting budget.
	private parseCaseMatcher(): parser.CaseMatcherNode {
		return this.host.nested(() => {
			let start = this.tokens.peek()!.position.start
			let choice =
				this.tokens.peek()?.type === TokenType.SymbolHash
					? null
					: this.host.parseIdentifier()

			this.tokens.expect(TokenType.SymbolHash)

			let caseName = this.host.parseIdentifier()
			let binding = this.parseCaseBinder()

			return generators.caseMatcher(
				choice,
				caseName,
				binding?.node ?? null,
				{
					start,
					end: binding?.end ?? caseName.position.end,
				},
			)
		})
	}

	// The payload binder of a Case Matcher, in parentheses: a name, a Pattern
	// as in `#Rectangle({ width, height })`, or a value Pattern as in
	// `#Failure(#Cycle)`. Braces would open the arm's block, so
	// `case #Add { left = 0 }` stays a block. A name has no alternatives.
	private parseCaseBinder(): {
		node: parser.CaseBinderNode
		// The closing parenthesis, which ends the Matcher's span.
		end: common.Cursor
	} | null {
		if (this.tokens.peek()?.type !== TokenType.SymbolLeftParen) {
			return null
		}

		let leftParen = this.tokens.expect(TokenType.SymbolLeftParen)
		let token = this.tokens.peek()

		let binding: parser.CaseBinderNode =
			token?.type === TokenType.SymbolLeftBrace ||
			this.valuePatternFollows()
				? this.alternativesOf(() => this.parseBinderAlternative())
				: this.host.parseIdentifier()

		let closing = this.tokens.expectClosing(
			TokenType.SymbolRightParen,
			leftParen,
		)

		return { node: binding, end: closing.position.end }
	}

	// One alternative in a Case's parentheses: a Pattern, a written value or a
	// Case.
	private parseBinderAlternative():
		| parser.PatternNode
		| parser.LiteralMatcherValueNode
		| parser.CaseMatcherNode {
		if (this.tokens.peek()?.type === TokenType.SymbolLeftBrace) {
			return this.parsePattern()
		}

		return this.parseValueAlternative()
	}

	// One alternative, or several separated by `|` as an `OrPattern`.
	private alternativesOf<
		Alternative extends parser.OrPatternNode["alternatives"][number],
	>(read: () => Alternative): Alternative | parser.OrPatternNode {
		let first = read()

		if (this.tokens.peek()?.type !== TokenType.SymbolPipe) {
			return first
		}

		let alternatives: Array<Alternative> = [first]

		while (this.tokens.peek()?.type === TokenType.SymbolPipe) {
			this.tokens.next()
			alternatives.push(read())
		}

		return generators.orPattern(alternatives, spanOf(alternatives))
	}

	// A written value or a Case.
	private valuePatternFollows(): boolean {
		let token = this.tokens.peek()

		return (
			(token !== undefined && literalMatcherTokenTypes.has(token.type)) ||
			this.caseMatcherFollows()
		)
	}

	// What a member written `name = …` is checked against: a written value,
	// or a Case that may take its own payload apart, or alternatives of them.
	private parseValuePattern(): parser.ValuePatternNode {
		return this.alternativesOf(() => this.parseValueAlternative())
	}

	private parseValueAlternative():
		| parser.LiteralMatcherValueNode
		| parser.CaseMatcherNode {
		if (this.caseMatcherFollows()) {
			return this.parseCaseMatcher()
		}

		let token = this.tokens.peek()

		if (token !== undefined && !literalMatcherTokenTypes.has(token.type)) {
			fail(
				`Expected a value or a Case but found ${describeToken(token)}.`,
				token.position,
				"expected a Number, a String, a Boolean or a Case",
			)
		}

		return this.parseLiteralMatcherValue()
	}

	// A Pattern names the parts of a value, in every position that takes
	// one apart: a Matcher, a Case payload, a Parameter and a Declaration.
	// `allowsBinder` is false only at the top level of a Matcher, where `@`
	// already names the whole value.
	parsePattern(allowsBinder = true): parser.PatternNode {
		return this.host.nested(() => this.readPattern(allowsBinder))
	}

	private readPattern(allowsBinder: boolean): parser.PatternNode {
		let leftBrace = this.tokens.expect(TokenType.SymbolLeftBrace)

		let members: Array<[string, parser.PatternMemberNode]> = []

		if (this.tokens.peek()?.type !== TokenType.SymbolRightBrace) {
			members.push(this.parsePatternMember())

			while (this.tokens.peek()?.type === TokenType.SymbolComma) {
				this.tokens.next()

				if (this.tokens.peek()?.type === TokenType.SymbolRightBrace) {
					break
				}

				this.host.refuseListContinuation(
					TokenType.SymbolRightBrace,
					leftBrace,
				)

				members.push(this.parsePatternMember())
			}
		}

		let rightBrace = this.tokens.expectClosing(
			TokenType.SymbolRightBrace,
			leftBrace,
		)

		this.host.reportDuplicateNames(
			members.map(([, member]) => member),
			"Member",
			"duplicate-member",
		)

		let binder = this.parseWholeValueBinder(allowsBinder)

		return generators.pattern(Object.fromEntries(members), binder, {
			start: leftBrace.position.start,
			end: (binder ?? rightBrace).position.end,
		})
	}

	// `name` binds the member, `name: Type` also constrains its Type, and
	// `name = …` checks it against a value Pattern.
	private parsePatternMember(): [string, parser.PatternMemberNode] {
		let word = this.tokens.peek()
		let name = this.host.parseMemberName()

		if (this.tokens.peek()?.type === TokenType.SymbolEqual) {
			this.tokens.next()

			let value = this.parseValuePattern()

			return [
				name.content,
				generators.patternValueMember(name, value, {
					start: name.position.start,
					end: value.position.end,
				}),
			]
		}

		let type: parser.TypeDeclarationNode | null = null

		if (this.tokens.peek()?.type === TokenType.SymbolColon) {
			this.tokens.next()

			type = this.host.parseType()
		}

		let binder = this.parseMemberBinder()

		// `{ type }` would bind a reserved word as a name.
		if (binder === null && isMemberWordToken(word)) {
			throw reservedMemberBinding(name, `${name.content} as …`)
		}

		return [
			name.content,
			generators.patternTypeMember(name, type, binder, {
				start: name.position.start,
				end: (binder ?? type ?? name).position.end,
			}),
		]
	}

	// `as` binds a member under another name or a nested Pattern. It is a
	// binder only when a name or `{` follows, so `{ as as as }` binds a member
	// called `as` under that name. Nested Patterns may be alternatives.
	private parseMemberBinder(): parser.PatternBinderNode | null {
		if (!this.binderFollows()) {
			return null
		}

		this.tokens.expect(TokenType.KeywordAs)

		if (this.tokens.peek()?.type === TokenType.SymbolLeftBrace) {
			return this.alternativesOf(() => this.parsePattern())
		}

		return this.host.parseIdentifier()
	}

	// `} as name`: one name for the whole value, alongside its members' names.
	private parseWholeValueBinder(
		allowsBinder: boolean,
	): parser.IdentifierNode | null {
		if (
			this.tokens.peek()?.type !== TokenType.KeywordAs ||
			!isIdentifierToken(this.tokens.peek(1))
		) {
			return null
		}

		let keyword = this.tokens.next()
		let name = this.host.parseIdentifier()

		if (allowsBinder) {
			return name
		}

		// Reported and dropped rather than thrown, so the arm still parses.
		let position = { start: keyword.position.start, end: name.position.end }

		reportError(
			"A Matcher's Pattern can not name the whole value",
			position,
			{
				code: "redundant-pattern-binder",
				labels: [primary(position, "'@' already names it")],
				notes: [
					"Inside an arm, '@' is the scrutinee narrowed to what the Matcher established — which is exactly what this would name a second time.",
				],
				// Both edits, since rewriting the body alone leaves the binder.
				helps: [
					`Drop the 'as ${name.content}' and write '@' where '${name.content}' was meant.`,
				],
			},
		)

		// Recorded as abandoned, so the body's reads of the name are not
		// reported as undeclared. See "Abandoned Statements" in DEVELOPMENT.md.
		this.host.recordAbandonedDeclaration(name.content, name.position, false)

		return null
	}

	// Whether the `as` at the cursor opens a binder rather than being a name.
	private binderFollows(): boolean {
		if (this.tokens.peek()?.type !== TokenType.KeywordAs) {
			return false
		}

		let next = this.tokens.peek(1)

		return (
			isIdentifierToken(next) || next?.type === TokenType.SymbolLeftBrace
		)
	}

	// A Matcher compares against a written literal only: `size = expected`
	// does not read a Constant `expected`.
	parseLiteralMatcherValue(): parser.LiteralMatcherValueNode {
		let token = this.tokens.peek()

		if (token === undefined) {
			fail("Unexpected end of input.", this.tokens.endPosition())
		}

		switch (token.type) {
			case TokenType.SymbolDash:
			case TokenType.LiteralNumber:
				return this.host.parseNumberLiteral()
			case TokenType.LiteralString:
				this.tokens.next()
				return generators.stringValueNode(token.value, token.position)
			case TokenType.LiteralTrue:
				this.tokens.next()
				return generators.booleanValueNode(true, token.position)
			case TokenType.LiteralFalse:
				this.tokens.next()
				return generators.booleanValueNode(false, token.position)
			// An interpolated String's holes are evaluated, so it is no fixed
			// value to compare against.
			case TokenType.LiteralStringStart:
				fail(
					"An interpolated String can not be matched against — a Matcher compares one written literal, and a hole is evaluated.",
					token.position,
					"write a plain String Literal here",
				)
			default:
				fail(
					`Expected a literal value but found ${describeToken(token)}.`,
					token.position,
					"expected a Number, a String or a Boolean",
				)
		}
	}
}

// From the first node's start to the last one's end.
function spanOf(nodes: Array<{ position: common.Position }>): common.Position {
	return {
		start: nodes[0]!.position.start,
		end: nodes[nodes.length - 1]!.position.end,
	}
}

type SingleMatcher = Exclude<parser.MatcherNode, parser.OrMatcherNode>

// `_` takes every value, so its fellow alternatives add nothing. Reported and
// kept alone, so the arm still parses as `case _`.
function refuseWildcardAlternative(
	wildcard: SingleMatcher,
): parser.WildcardMatcherNode {
	reportError("A '_' can not stand among alternatives", wildcard.position, {
		code: "wildcard-alternative",
		labels: [primary(wildcard.position, "this already takes every value")],
		notes: [
			"An arm matches when any of its alternatives does, and '_' always does, so the others never decide anything.",
		],
		helps: ["Write 'case _' on its own, or drop the '_'."],
	})

	return generators.wildcardMatcher(wildcard.position)
}

function isTypeMatcher(
	matcher: SingleMatcher,
): matcher is parser.TypeDeclarationNode {
	return (
		matcher.nodeType !== "WildcardMatcher" &&
		matcher.nodeType !== "LiteralMatcher" &&
		matcher.nodeType !== "Pattern" &&
		matcher.nodeType !== "CaseMatcher"
	)
}

// Types written next to each other become one Union Type, as outside a
// Matcher, so `case Integer | String` is still one Matcher.
function joinAdjacentTypes(
	alternatives: Array<SingleMatcher>,
): Array<SingleMatcher> {
	let joined: Array<SingleMatcher> = []
	let run: Array<parser.TypeDeclarationNode> = []
	let closeRun = () => {
		if (run.length === 1) {
			joined.push(run[0]!)
		} else if (run.length > 1) {
			joined.push(generators.unionTypeDeclaration(run, spanOf(run)))
		}

		run = []
	}

	for (let alternative of alternatives) {
		if (isTypeMatcher(alternative)) {
			run.push(alternative)

			continue
		}

		closeRun()
		joined.push(alternative)
	}

	closeRun()

	return joined
}
