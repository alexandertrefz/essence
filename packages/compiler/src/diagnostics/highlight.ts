import { type Color, Colors } from "@essence-lang/ariadne"
import { lexer } from "@essence-lang/interfaces"

import { Lexer } from "../lexer/index"

// The quiet styles of the source text a report quotes. They come from the Lexer
// alone, since many a reported file gets no further than that.

const TokenType = lexer.TokenType
type Token = lexer.Token

// No Label is drawn in these styles alone, since a labelled span is bold too. A
// name the reader chose keeps the terminal's own color, as it is most of what a
// report is about.
export const sourceStyles = {
	// Grammar rather than the reader's own words. A Comment is read past too.
	keyword: Colors.dim,
	comment: Colors.dim,
	// A shape rather than a color, since every color has a meaning already.
	type: Colors.italic,
	// The CLI draws a value from the reader's program in the same color.
	literal: Colors.magenta,
} as const

type SourceStyle = keyof typeof sourceStyles

const literals = new Set<lexer.TokenType>([
	TokenType.LiteralNumber,
	TokenType.LiteralString,
	TokenType.LiteralStringStart,
	TokenType.LiteralStringMiddle,
	TokenType.LiteralStringEnd,
	TokenType.LiteralTrue,
	TokenType.LiteralFalse,
])

// The Tokens behind which a word is a member, a Method or a Case.
const beforeName = new Set<lexer.TokenType>([
	TokenType.SymbolDot,
	TokenType.SymbolHash,
])

// The Keywords an Argument may open with. Any other one there is its label, as
// `with` is in `add(with 1)`.
const openExpression = new Set<lexer.TokenType>([
	TokenType.KeywordMatch,
	TokenType.KeywordDefine,
	TokenType.KeywordStart,
	TokenType.KeywordComplete,
])

function isKeyword(
	token: Token,
	[beforeLast, last]: [Token | undefined, Token | undefined],
	next: Token | undefined,
): boolean {
	if (!token.type.startsWith("Keyword")) {
		return false
	}

	let isMember =
		last !== undefined &&
		(beforeName.has(last.type) ||
			(last.type === TokenType.SymbolColon &&
				beforeLast?.type === TokenType.SymbolColon &&
				beforeLast.end === last.start))
	let isLabel =
		(last?.type === TokenType.SymbolLeftParen ||
			last?.type === TokenType.SymbolComma) &&
		!openExpression.has(token.type)
	let namesMember =
		next?.type === TokenType.SymbolEqual ||
		next?.type === TokenType.SymbolColon

	return !isMember && !isLabel && !namesMember
}

function styleOf(
	token: Token,
	before: [Token | undefined, Token | undefined],
	next: Token | undefined,
): SourceStyle | null {
	if (literals.has(token.type)) {
		return "literal"
	}

	if (
		token.type === TokenType.Comment ||
		token.type === TokenType.DocComment
	) {
		return "comment"
	}

	if (isKeyword(token, before, next)) {
		return "keyword"
	}

	// The case of its first letter tells a Type from a value. A Case has one too,
	// behind its `#`.
	return token.type === TokenType.Identifier &&
		/^\p{Lu}/u.test(token.value) &&
		before[1]?.type !== TokenType.SymbolHash
		? "type"
		: null
}

// The end of a Token's text. The `{` that opens a hole is the Token's last
// character, and belongs with the `}` that closes it.
function textEnd(token: Token): number {
	return token.type === TokenType.LiteralStringStart ||
		token.type === TokenType.LiteralStringMiddle
		? token.end - 1
		: token.end
}

// Everything up to a String that never closes. What stands after its quote is
// not known to be code or text, so it gets no style.
function tokensOf(sourceText: string): Array<Token> {
	let reader = new Lexer()
	let tokens: Array<Token> = []

	reader.reset(sourceText)

	try {
		for (
			let token = reader.next();
			token !== undefined;
			token = reader.next()
		) {
			tokens.push(token)
		}
	} catch {
		return tokens
	}

	return tokens
}

// The style of the character at an offset into the source, counted in UTF-16
// code units.
export function highlight(
	sourceText: string,
): (offset: number) => Color | null {
	let tokens = tokensOf(sourceText)
	let styles: Array<Color | null> = Array.from(
		{ length: sourceText.length },
		() => null,
	)

	for (let [index, token] of tokens.entries()) {
		let style = styleOf(
			token,
			[tokens[index - 2], tokens[index - 1]],
			tokens[index + 1],
		)

		if (style !== null) {
			styles.fill(sourceStyles[style], token.start, textEnd(token))
		}
	}

	return (offset) => styles[offset] ?? null
}
