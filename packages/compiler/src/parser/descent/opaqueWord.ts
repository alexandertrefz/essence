import { lexer } from "@essence-lang/interfaces"

import type { TokenStream } from "./tokenStream"
import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType

// Reads past an `opaque` before an export entry's name, and answers it. It is
// the word only where a name other than `as` follows on its line, so an export
// named `opaque` still reads as one.
export function readOpaqueWord(tokens: TokenStream): lexer.Token | null {
	let word = tokens.peek()
	let next = tokens.peek(1)

	if (
		word?.type !== TokenType.Identifier ||
		word.value !== "opaque" ||
		next === undefined ||
		next.type === TokenType.KeywordAs ||
		next.position.start.line !== word.position.end.line ||
		!isIdentifierToken(next)
	) {
		return null
	}

	tokens.next()

	return word
}
