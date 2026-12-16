import { lexer } from "@essence-lang/interfaces"

import type { TokenStream } from "./tokenStream"

const TokenType = lexer.TokenType

// Whether `from host` opens the next group of an import block. `host` is an
// ordinary name everywhere else. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function hostGroupAhead(tokens: TokenStream): boolean {
	let word = tokens.peek(1)

	return (
		tokens.peek()?.type === TokenType.KeywordFrom &&
		word?.type === TokenType.Identifier &&
		word.value === "host"
	)
}

// Whether `from javascript "./x.js"` opens the next group of an import block.
// `javascript` is an ordinary name everywhere else.
export function javascriptGroupAhead(tokens: TokenStream): boolean {
	let word = tokens.peek(1)

	return (
		tokens.peek()?.type === TokenType.KeywordFrom &&
		word?.type === TokenType.Identifier &&
		word.value === "javascript" &&
		tokens.peek(2)?.type === TokenType.LiteralString
	)
}
