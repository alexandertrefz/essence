import { lexer } from "@essence-lang/interfaces"

import type { TokenStream } from "./tokenStream"
import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType

// Reads past an `any` before a Protocol's name in a Type, and answers it. It is
// the word only where a name follows on its line, since no Type is written as
// two names. See "Existentials" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function readAnyWord(tokens: TokenStream): lexer.Token | null {
	let word = tokens.peek()
	let next = tokens.peek(1)

	if (
		word?.type !== TokenType.Identifier ||
		word.value !== "any" ||
		next === undefined ||
		next.position.start.line !== word.position.end.line ||
		!isIdentifierToken(next)
	) {
		return null
	}

	tokens.next()

	return word
}
