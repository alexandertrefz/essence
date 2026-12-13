// The words a Type Alias recognises by content, since neither is a Keyword.
// Each reads past its word and answers whether it was there.

import { lexer, type parser } from "@essence-lang/interfaces"

import type { TokenStream } from "./tokenStream"
import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType

// `distinct` before an Alias's Type. It opens the form only where a Type
// follows on its line, so a Type named `distinct` still reads as one.
export function readDistinctWord(tokens: TokenStream): boolean {
	let word = tokens.peek()
	let next = tokens.peek(1)

	if (
		word?.type !== TokenType.Identifier ||
		word.value !== "distinct" ||
		next === undefined ||
		next.position.start.line !== word.position.end.line ||
		!(
			isIdentifierToken(next) ||
			next.type === TokenType.SymbolLeftBrace ||
			next.type === TokenType.SymbolLeftParen
		)
	) {
		return false
	}

	tokens.next()

	return true
}

// The `where` that opens a checked refinement's clause, recognised as in
// `parseOptionalGuard`. On the next line, `where` opens the clause only if it
// does not begin a Statement of its own.
export function readWhereWord(
	tokens: TokenStream,
	type: parser.TypeDeclarationNode,
): boolean {
	let word = tokens.peek()

	if (word?.type !== TokenType.Identifier || word.value !== "where") {
		return false
	}

	if (
		word.position.start.line !== type.position.end.line &&
		tokens.beginsOwnStatement()
	) {
		return false
	}

	tokens.next()

	return true
}
