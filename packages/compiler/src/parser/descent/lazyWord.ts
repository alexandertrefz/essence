import { type common, lexer, type parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../../diagnostics/index"
import type { TokenStream } from "./tokenStream"
import { isIdentifierToken } from "./words"

const TokenType = lexer.TokenType

// Reads past a `lazy` before a Parameter's Type, and answers it. It is the
// word only where a Type follows on its line, so a Type named `lazy` still
// reads as one. See "Lazy Parameters" in DEVELOPMENT.md.
export function readLazyWord(tokens: TokenStream): lexer.Token | null {
	let word = tokens.peek()
	let next = tokens.peek(1)

	if (
		word?.type !== TokenType.Identifier ||
		word.value !== "lazy" ||
		next === undefined ||
		next.position.start.line !== word.position.end.line ||
		!(
			isIdentifierToken(next) ||
			next.type === TokenType.SymbolLeftParen ||
			next.type === TokenType.SymbolLeftBrace
		)
	) {
		return null
	}

	tokens.next()

	return word
}

// Reports a `lazy` where no Argument can be held back. Only a declared
// Function's or Method's Parameter can be lazy, since a call to it is the one
// place that sees the word.
export function refuseMisplacedLazy(
	position: common.Position,
	label: string,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError("This Parameter can not be lazy", position, {
		code: "misplaced-lazy",
		labels: [primary(position, label)],
		notes: [
			"Only a declared Function's or Method's Parameter can be lazy. A call to it holds the Argument back until the body reads it.",
		],
		helps: ["Remove 'lazy'."],
	})
}

// Marks the Parameter lazy, or refuses the word. A literal is called through a
// Function Type, which holds no Argument back, and a Pattern takes its value
// apart on entry.
export function attachLazyWord(
	parameter: parser.ParameterNode,
	word: lexer.Token | null,
	isLiteral: boolean,
	diagnostics: Diagnostics,
): void {
	if (word === null) {
		return
	}

	let internalName = parameter.internalName

	if (isLiteral) {
		refuseMisplacedLazy(
			word.position,
			"a Function literal's Parameter can not be lazy",
			diagnostics,
		)
	} else if (
		internalName?.nodeType === "Pattern" ||
		internalName?.nodeType === "ListPattern"
	) {
		refuseMisplacedLazy(
			word.position,
			"a Pattern takes the value apart before the body reads it",
			diagnostics,
		)
	} else {
		parameter.lazyPosition = word.position
	}
}

// Reads past a `lazy` in a Function Type's Parameter, and refuses it.
export function refuseFunctionTypeLazy(
	tokens: TokenStream,
	diagnostics: Diagnostics,
): void {
	let word = readLazyWord(tokens)

	if (word !== null) {
		refuseMisplacedLazy(
			word.position,
			"a Function Type's Parameter can not be lazy",
			diagnostics,
		)
	}
}
