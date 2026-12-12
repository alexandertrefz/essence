import { lexer, type parser } from "@essence-lang/interfaces"

import * as generators from "../nodeGenerators"
import { ParseError } from "./tokenStream"

const TokenType = lexer.TokenType
type Token = lexer.Token

// The Identifier rule of the grammar: every Keyword here is also a valid
// Identifier. See "Contextual keywords" in DEVELOPMENT.md.
export const identifierTokenTypes = new Set([
	TokenType.Identifier,
	TokenType.KeywordWith,
	TokenType.KeywordStatic,
	TokenType.KeywordCase,
	TokenType.KeywordInfer,
	TokenType.KeywordChoice,
	TokenType.KeywordImport,
	TokenType.KeywordExport,
	TokenType.KeywordFrom,
	TokenType.KeywordAs,
	TokenType.KeywordTests,
	TokenType.KeywordTest,
	TokenType.KeywordSuite,
	TokenType.KeywordBenchmark,
	TokenType.KeywordExpect,
	TokenType.KeywordRequire,
	TokenType.KeywordOtherwise,
	TokenType.KeywordStart,
	TokenType.KeywordComplete,
])

export function isIdentifierToken(token: Token | undefined): boolean {
	return token !== undefined && identifierTokenTypes.has(token.type)
}

// The reserved words, which still name a Record member, a step after `.` and
// a label, where no bare name can stand. See "Keywords as members and labels"
// in DEVELOPMENT.md.
const memberWordTokenTypes = new Set([
	TokenType.KeywordIf,
	TokenType.KeywordElse,
	TokenType.KeywordType,
	TokenType.KeywordConstant,
	TokenType.KeywordVariable,
	TokenType.KeywordFunction,
	TokenType.KeywordImplementation,
	TokenType.KeywordOverload,
	TokenType.KeywordMatch,
	TokenType.KeywordDefine,
	TokenType.KeywordNamespace,
	TokenType.KeywordProtocol,
	TokenType.KeywordFor,
	TokenType.LiteralTrue,
	TokenType.LiteralFalse,
])

export function isMemberWordToken(token: Token | undefined): boolean {
	return token !== undefined && memberWordTokenTypes.has(token.type)
}

// A label stands before its value, so a word that opens an Expression can't
// be one: `match x` and `define { … }` read as values.
export function isLabelWordToken(token: Token | undefined): boolean {
	return (
		isMemberWordToken(token) &&
		token!.type !== TokenType.KeywordMatch &&
		token!.type !== TokenType.KeywordDefine &&
		token!.type !== TokenType.LiteralTrue &&
		token!.type !== TokenType.LiteralFalse
	)
}

export function wordAsName(token: Token): parser.IdentifierNode {
	return generators.identifier(token.value, token.position)
}

// A reserved word where it would also bind a name, as in `{ type }`.
export function reservedMemberBinding(
	name: parser.IdentifierNode,
	spelling: string,
	role: "member" | "label" = "member",
): ParseError {
	return new ParseError(
		`'${name.content}' is a keyword, so it can't name a value`,
		name.position,
		`a ${role} only`,
		{
			code: "syntax-error",
			notes: [
				"A keyword may name a Record member or a label, but never a constant, variable, Parameter or Function.",
			],
			helps: [`Write '${spelling}'.`],
		},
	)
}
