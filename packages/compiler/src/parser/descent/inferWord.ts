import { lexer } from "@essence-lang/interfaces"

import { primary, reportError } from "../../diagnostics/index"
import type { TokenStream } from "./tokenStream"
import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType

// Reads past an `infer` written before a Type Parameter's name and reports
// it. Where a Type Parameter stands decides whether it is inferred, so no
// word says it. `<infer>` alone still declares a Type Parameter named
// `infer`.
export function refuseInferWord(tokens: TokenStream): void {
	let word = tokens.peek()

	if (
		word?.type !== TokenType.Identifier ||
		word.value !== "infer" ||
		!isIdentifierToken(tokens.peek(1))
	) {
		return
	}

	tokens.next()

	reportError("A Type Parameter takes no 'infer'", word.position, {
		code: "syntax-error",
		labels: [primary(word.position, "remove this word")],
		notes: [
			"A Function's, a Method's and a Namespace's Type Parameters are inferred from each call, and a Choice's and a Type Alias's are applied at each use.",
		],
		helps: ["Remove 'infer'."],
	})
}
