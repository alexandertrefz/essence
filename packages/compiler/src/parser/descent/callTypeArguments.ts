import { lexer, type parser } from "@essence-lang/interfaces"

import type { TokenStream } from "./tokenStream"
import { isAdjacent } from "./words"

const TokenType = lexer.TokenType

// `identity<Integer>(1)`: Type Arguments on a call, written flush after the
// callee and flush before the `(`. Asked before the operator table, which
// would read the `<` as a comparison.
export function callTypeArgumentsAhead(
	tokens: TokenStream,
	callee: parser.ExpressionNode,
): boolean {
	let leftAngle = tokens.peek()

	if (
		leftAngle?.type !== TokenType.SymbolLeftAngle ||
		!isAdjacent(callee.position, leftAngle.position)
	) {
		return false
	}

	let depth = 0

	// Bounded and on one line, so unbalanced angles never scan the file.
	for (let offset = 0; offset < 64; offset++) {
		let token = tokens.peek(offset)

		if (
			token === undefined ||
			token.position.start.line !== callee.position.end.line
		) {
			return false
		}

		if (token.type === TokenType.SymbolLeftAngle) {
			depth++

			continue
		}

		let previous = offset === 0 ? undefined : tokens.peek(offset - 1)
		// The `>` of a Function Type's `->` closes nothing.
		let arrow =
			previous?.type === TokenType.SymbolDash &&
			isAdjacent(previous.position, token.position)

		if (token.type !== TokenType.SymbolRightAngle || arrow) {
			continue
		}

		depth--

		if (depth > 0) {
			continue
		}

		let following = tokens.peek(offset + 1)

		return (
			following?.type === TokenType.SymbolLeftParen &&
			isAdjacent(token.position, following.position)
		)
	}

	return false
}
