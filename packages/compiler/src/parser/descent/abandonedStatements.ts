import { lexer } from "@essence-lang/interfaces"

import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType
type Token = lexer.Token

// The Keywords a Declaration opens with. `overload function` and `static`
// reach their name one Token further in.
const declarationKeywordTokenTypes = new Set([
	TokenType.KeywordConstant,
	TokenType.KeywordVariable,
	TokenType.KeywordFunction,
	TokenType.KeywordNamespace,
	TokenType.KeywordProtocol,
	TokenType.KeywordType,
	TokenType.KeywordChoice,
	TokenType.KeywordOverload,
	TokenType.KeywordStatic,
])

// The openings whose Declaration hoists, as the enricher's `isHoistable`
// decides. See "Abandoned Statements" in DEVELOPMENT.md.
export const hoistableKeywordTokenTypes = new Set([
	TokenType.KeywordFunction,
	TokenType.KeywordOverload,
	TokenType.KeywordType,
	TokenType.KeywordChoice,
	TokenType.KeywordNamespace,
	TokenType.KeywordProtocol,
])

// The Parameters a dropped head declared: each name before a `:` inside the
// brackets and outside every brace, where a `{ x: Integer }` Type names members.
function abandonedParameterNames(tokens: Array<Token>): Array<string> {
	let names: Array<string> = []
	let parens = 0
	let braces = 0

	for (let [step, token] of tokens.entries()) {
		if (token.type === TokenType.SymbolLeftParen) {
			parens++
		} else if (token.type === TokenType.SymbolRightParen) {
			parens--
		} else if (token.type === TokenType.SymbolLeftBrace) {
			braces++
		} else if (token.type === TokenType.SymbolRightBrace) {
			braces--
		} else if (
			parens > 0 &&
			braces === 0 &&
			isIdentifierToken(token) &&
			tokens[step + 1]?.type === TokenType.SymbolColon
		) {
			names.push(token.value)
		}
	}

	return names
}

// Whether an abandoned run could have opened a body, the only way a `<-`
// ends up outside a Function. See `parser.Recovery.headLines`.
export function abandonedRunOpensBody(tokens: Array<Token>): boolean {
	let opening = tokens[0]

	if (opening === undefined) {
		return false
	}

	return (
		opening.type === TokenType.KeywordFunction ||
		opening.type === TokenType.KeywordOverload ||
		opening.type === TokenType.KeywordStatic ||
		(isIdentifierToken(opening) &&
			tokens[1]?.type === TokenType.SymbolLeftParen)
	)
}

// The names an abandoned Statement would have declared, read off its
// Tokens. See "Abandoned Statements" in DEVELOPMENT.md.
export function abandonedDeclarationNames(tokens: Array<Token>): Array<string> {
	let index = 0

	while (
		tokens[index] !== undefined &&
		declarationKeywordTokenTypes.has(tokens[index]!.type)
	) {
		index++
	}

	let name = tokens[index]

	if (!isIdentifierToken(name)) {
		return []
	}

	let parameterNames = abandonedParameterNames(tokens)

	if (index === 0) {
		return tokens[1]?.type === TokenType.SymbolLeftParen
			? [name!.value, ...parameterNames]
			: []
	}

	let opening = tokens[0]!.type
	let declaresMembers =
		opening === TokenType.KeywordNamespace ||
		opening === TokenType.KeywordProtocol ||
		opening === TokenType.KeywordChoice
	let names = [name!.value, ...parameterNames]

	if (!declaresMembers) {
		return names
	}

	// Members stand one brace in, at the body's own level. A Type's braces in
	// a signature and every block a Method body opens are deeper.
	let depth = 0

	for (let step = index + 1; step < tokens.length; step++) {
		let token = tokens[step]!

		if (token.type === TokenType.SymbolLeftBrace) {
			depth++

			continue
		}

		if (token.type === TokenType.SymbolRightBrace) {
			depth--

			continue
		}

		if (depth !== 1) {
			continue
		}

		if (
			token.type === TokenType.SymbolHash &&
			isIdentifierToken(tokens[step + 1])
		) {
			names.push(tokens[step + 1]!.value)
		}

		if (
			token.type === TokenType.KeywordStatic &&
			isIdentifierToken(tokens[step + 1])
		) {
			names.push(tokens[step + 1]!.value)
		}

		if (
			isIdentifierToken(token) &&
			tokens[step + 1]?.type === TokenType.SymbolLeftParen
		) {
			names.push(token.value)
		}
	}

	return names
}
