import { describe, expect, it } from "bun:test"

import { lexer } from "@essence-lang/interfaces"

import { stripPosition, stripPositionFromArray } from "../helpers/nodes"
import { Lexer } from "../lexer/index"

const TokenType = lexer.TokenType
type SimpleToken = lexer.SimpleToken

describe("Lexer", () => {
	it("should handle empty input", () => {
		let lexer = new Lexer()
		let input: string
		let output: undefined

		input = ""
		output = undefined

		lexer.reset(input)

		expect<ReturnType<typeof lexer.next>>(lexer.next()).toEqual(output)
	})

	describe("Linebreaks", () => {
		it("should lex linebreaks", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "\n"
			output = {
				value: "\n",
				type: TokenType.Linebreak,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex multiple linebreaks", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "\n\n"
			output = [
				{
					value: "\n",
					type: TokenType.Linebreak,
				},
				{
					value: "\n",
					type: TokenType.Linebreak,
				},
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})

		it("should lex linebreak after other tokens", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "identifier\n"
			output = [
				{ value: "identifier", type: TokenType.Identifier },
				{ value: "\n", type: TokenType.Linebreak },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})
	})

	describe("Strings", () => {
		it("should lex empty strings", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = '""'
			output = {
				value: "",
				type: TokenType.LiteralString,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex simple strings", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = '"test"'
			output = {
				value: "test",
				type: TokenType.LiteralString,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex complex strings", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = '"test test"'
			output = {
				value: "test test",
				type: TokenType.LiteralString,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should not lex open strings", () => {
			let lexer = new Lexer()
			let input: string

			input = '"test'

			lexer.reset(input)

			expect(() => lexer.next()).toThrow()
		})

		it("should decode escapes into the value", () => {
			let lexer = new Lexer()

			lexer.reset('"a\\nb\\t\\"c\\\\d\\re"')

			expect(stripPosition(lexer.next())).toEqual({
				value: 'a\nb\t"c\\d\re',
				type: TokenType.LiteralString,
			})
			expect(lexer.errors).toEqual([])
		})

		it("should report an unknown escape but keep lexing", () => {
			let lexer = new Lexer()

			lexer.reset('"bad \\q here"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "bad q here",
				type: TokenType.LiteralString,
			})
			expect(lexer.errors).toHaveLength(1)
			expect(lexer.errors[0].code).toBe("invalid-escape")
		})

		// These specs hold the value a `\u{…}` escape decodes to, and nothing for
		// a refused one. `parserDiagnostics.spec.ts` holds the reports.
		it("should decode a Unicode escape into the character it names", () => {
			let lexer = new Lexer()

			lexer.reset('"\\u{1B}[0m and \\u{1F600} and \\u{e9}"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "\u001B[0m and \u{1F600} and é",
				type: TokenType.LiteralString,
			})
			expect(lexer.errors).toEqual([])
		})

		// U+0000 is a Unicode scalar value like any other. The emitted
		// JavaScript writes it as `\0`.
		it("should accept the null character", () => {
			let lexer = new Lexer()

			lexer.reset('"a\\u{0}b"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "a\u0000b",
				type: TokenType.LiteralString,
			})
			expect(lexer.errors).toEqual([])
		})

		// The value does not keep the digits' case. The formatter reprints a
		// Literal from the source, so the reader's spelling survives there.
		it("should read hexadecimal digits in either case", () => {
			let lexer = new Lexer()

			lexer.reset('"\\u{1f600}\\u{1F600}"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "\u{1F600}\u{1F600}",
				type: TokenType.LiteralString,
			})
		})

		// A Literal is not normalised. Equating `e\u{301}` with `é` belongs to `is`
		// and `compare`, and a composing Lexer would leave no way to write the
		// decomposed spelling. The expectation uses a JavaScript escape, since a
		// normalising tool would compose the raw characters in this file.
		it("should leave the code points it was given uncomposed", () => {
			let lexer = new Lexer()

			lexer.reset('"e\\u{301}"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "e\u0301",
				type: TokenType.LiteralString,
			})
			expect(lexer.errors).toEqual([])
		})

		// The ohm sign U+2126 normalises to U+03A9 and the kelvin sign U+212A to
		// `K`, one code point each. A Lexer normalising each decoded character
		// would pass the combining-mark spec and still rewrite these.
		it("should leave a character that composes by itself alone", () => {
			for (let [written, value] of [
				["\\u{2126}", "\u2126"],
				["\\u{212A}", "\u212a"],
			] as Array<[string, string]>) {
				let lexer = new Lexer()

				lexer.reset(`"${written}"`)

				expect([written, stripPosition(lexer.next())]).toEqual([
					written,
					{ value, type: TokenType.LiteralString },
				])
				expect([written, lexer.errors]).toEqual([written, []])
			}
		})

		// A refused escape contributes no character, and the rest of the String
		// still lexes. See "Recovery" in packages/compiler/src/lexer/DEVELOPMENT.md.
		it("should refuse every malformed Unicode escape and keep lexing", () => {
			let refusals: Array<[string, string, string]> = [
				['"a\\u{}b"', "ab", "malformed-unicode-escape"],
				['"a\\u{1G}b"', "ab", "malformed-unicode-escape"],
				['"a\\u{0000041}b"', "ab", "malformed-unicode-escape"],
				['"a\\u{110000}b"', "ab", "unicode-escape-out-of-range"],
				['"a\\u{D800}b"', "ab", "surrogate-unicode-escape"],
				['"a\\u{DFFF}b"', "ab", "surrogate-unicode-escape"],
				// `\u001Bz` takes four digits and leaves the `z`, as JavaScript does.
				['"a\\u001Bz"', "az", "unbraced-unicode-escape"],
				['"a\\u1B}z"', "az", "unbraced-unicode-escape"],
				['"a\\uz"', "az", "unbraced-unicode-escape"],
			]

			for (let [input, value, code] of refusals) {
				let lexer = new Lexer()

				lexer.reset(input)

				expect([input, stripPosition(lexer.next())]).toEqual([
					input,
					{ value, type: TokenType.LiteralString },
				])
				expect([
					input,
					...lexer.errors.map((error) => error.code as string),
				]).toEqual([input, code])
			}
		})

		// An unclosed `\u{` could swallow the file. The scan stops before the
		// closing quote or a hole's `{`, so each still does its work.
		it("should stop an unclosed Unicode escape at the closing quote", () => {
			let lexer = new Lexer()

			lexer.reset('"\\u{1B" + rest')

			expect(stripPosition(lexer.next())).toEqual({
				value: "",
				type: TokenType.LiteralString,
			})
			expect(lexer.errors.map((error) => error.code)).toEqual([
				"malformed-unicode-escape",
			])
		})

		it("should stop an unclosed Unicode escape at a hole", () => {
			let lexer = new Lexer()

			lexer.reset('"\\u{{ name }tail"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "", type: TokenType.LiteralStringStart },
				{ value: "name", type: TokenType.Identifier },
				{ value: "tail", type: TokenType.LiteralStringEnd },
			])
			expect(lexer.errors.map((error) => error.code)).toEqual([
				"malformed-unicode-escape",
			])
		})

		// A hole is lexed through `lexToken`, so a String inside it reads its
		// escapes like any other.
		it("should read a Unicode escape inside a hole's own String", () => {
			let lexer = new Lexer()

			lexer.reset('"a{ "\\u{1B}" }b"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "a", type: TokenType.LiteralStringStart },
				{ value: "\u001B", type: TokenType.LiteralString },
				{ value: "b", type: TokenType.LiteralStringEnd },
			])
			expect(lexer.errors).toEqual([])
		})

		// `\{u{1B}}` is an escaped brace, a `u`, and a hole, not a `\u` escape.
		it("should leave an escaped brace in front of a 'u' alone", () => {
			let lexer = new Lexer()

			lexer.reset('"\\{u{1B}}"')

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual([
				{ value: "{u", type: TokenType.LiteralStringStart },
				{ value: "1", type: TokenType.LiteralNumber },
			])
		})

		it("should read an escaped brace as a literal brace, not a hole", () => {
			let lexer = new Lexer()

			lexer.reset('"a \\{ b \\} c"')

			expect(stripPosition(lexer.next())).toEqual({
				value: "a { b } c",
				type: TokenType.LiteralString,
			})
		})

		it("should split a hole into Start/Expression/End tokens", () => {
			let lexer = new Lexer()

			lexer.reset('"Hello, {name}!"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "Hello, ", type: TokenType.LiteralStringStart },
				{ value: "name", type: TokenType.Identifier },
				{ value: "!", type: TokenType.LiteralStringEnd },
			])
		})

		it("should mark chunks between holes as Middle", () => {
			let lexer = new Lexer()

			lexer.reset('"{a} and {b}"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "", type: TokenType.LiteralStringStart },
				{ value: "a", type: TokenType.Identifier },
				{ value: " and ", type: TokenType.LiteralStringMiddle },
				{ value: "b", type: TokenType.Identifier },
				{ value: "", type: TokenType.LiteralStringEnd },
			])
		})

		it("should balance Record braces inside a hole against the hole's own", () => {
			let lexer = new Lexer()

			lexer.reset('"outer { {a = 1} } end"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "outer ", type: TokenType.LiteralStringStart },
				{ value: "{", type: TokenType.SymbolLeftBrace },
				{ value: "a", type: TokenType.Identifier },
				{ value: "=", type: TokenType.SymbolEqual },
				{ value: "1", type: TokenType.LiteralNumber },
				{ value: "}", type: TokenType.SymbolRightBrace },
				{ value: " end", type: TokenType.LiteralStringEnd },
			])
			expect(lexer.next()).toBeUndefined()
		})

		it("should lex a String nested inside a hole", () => {
			let lexer = new Lexer()

			lexer.reset('"outer {"inner {x}"} done"')

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "outer ", type: TokenType.LiteralStringStart },
				{ value: "inner ", type: TokenType.LiteralStringStart },
				{ value: "x", type: TokenType.Identifier },
				{ value: "", type: TokenType.LiteralStringEnd },
				{ value: " done", type: TokenType.LiteralStringEnd },
			])
		})

		it("should throw on a hole that is never closed", () => {
			let lexer = new Lexer()

			lexer.reset('"open {x')

			expect(() => {
				lexer.next()
				lexer.next()
				lexer.next()
			}).toThrow()
		})
	})

	describe("Comments", () => {
		it("should lex comments", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "// Comment"
			output = {
				value: "// Comment",
				type: TokenType.Comment,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex comments with a linebreak after", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "// Comment\n"
			output = [
				{
					value: "// Comment",
					type: TokenType.Comment,
				},
				{
					value: "\n",
					type: TokenType.Linebreak,
				},
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})

		it("should lex a doubled sigil as a Documentation Comment", () => {
			let lexer = new Lexer()

			lexer.reset("/// Documentation")

			expect(stripPosition(lexer.next())).toEqual({
				value: "/// Documentation",
				type: TokenType.DocComment,
			})
		})

		it("should still lex a spaced out sigil as an ordinary Comment", () => {
			let lexer = new Lexer()

			lexer.reset("// // not documentation")

			expect(stripPosition(lexer.next())).toEqual({
				value: "// // not documentation",
				type: TokenType.Comment,
			})
		})

		it("should lex four slashes and a value comment as ordinary Comments", () => {
			let lexer = new Lexer()

			lexer.reset("//// a rule\n//? asked")

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "//// a rule", type: TokenType.Comment },
				{ value: "\n", type: TokenType.Linebreak },
				{ value: "//? asked", type: TokenType.Comment },
			])
		})

		it("should read a fraction written against a Comment as a fraction", () => {
			let lexer = new Lexer()

			lexer.reset("3/4// three quarters")

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "3", type: TokenType.LiteralNumber },
				{ value: "/", type: TokenType.SymbolSlash },
				{ value: "4", type: TokenType.LiteralNumber },
				{ value: "// three quarters", type: TokenType.Comment },
			])
		})

		it("should lex a nested block Comment across lines as one Comment", () => {
			let lexer = new Lexer()

			lexer.reset("/* outer\n/* inner */\nstill */ x")

			let comment = lexer.next()!

			expect(comment.type).toBe(TokenType.Comment)
			expect(comment.value).toBe("/* outer\n/* inner */\nstill */")
			expect(comment.position).toEqual({
				start: { line: 1, column: 1 },
				end: { line: 3, column: 9 },
			})
			let name = lexer.next()!

			expect(stripPosition(name)).toEqual({
				value: "x",
				type: TokenType.Identifier,
			})
			expect(name.position.start).toEqual({ line: 3, column: 10 })
			expect(lexer.errors).toEqual([])
		})

		it("should report an unclosed block Comment at its opening", () => {
			let lexer = new Lexer()

			lexer.ignore(TokenType.Comment)
			lexer.reset("x /* never\nclosed")

			expect(stripPosition(lexer.next())).toEqual({
				value: "x",
				type: TokenType.Identifier,
			})
			expect(lexer.next()).toBeUndefined()
			expect(lexer.errors).toEqual([
				{
					message: "This block Comment is never closed",
					position: {
						start: { line: 1, column: 3 },
						end: { line: 1, column: 5 },
					},
					code: "unclosed-comment",
				},
			])
		})

		it("should lex a former sigil as a Comment and report the sigil alone", () => {
			let lexer = new Lexer()

			lexer.ignore(TokenType.Comment)
			lexer.reset("§§ doc\n§? asked\n§ note")

			let tokens = [lexer.next(), lexer.next(), lexer.next()]

			expect(tokens.map((token) => token?.type)).toEqual([
				TokenType.Linebreak,
				TokenType.Linebreak,
				undefined,
			])
			expect(lexer.errors.map((error) => error.position)).toEqual([
				{ start: { line: 1, column: 1 }, end: { line: 1, column: 3 } },
				{ start: { line: 2, column: 1 }, end: { line: 2, column: 3 } },
				{ start: { line: 3, column: 1 }, end: { line: 3, column: 2 } },
			])
			expect(new Set(lexer.errors.map((error) => error.code))).toEqual(
				new Set(["former-comment"]),
			)
		})
	})

	describe("Identifiers", () => {
		it("should lex identifiers without whitespace", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "identifier"
			output = {
				value: "identifier",
				type: TokenType.Identifier,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex identifiers with whitespace in front", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "   identifier"
			output = {
				value: "identifier",
				type: TokenType.Identifier,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex identifiers with whitespace after", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "identifier  "
			output = {
				value: "identifier",
				type: TokenType.Identifier,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex identifiers separated by Symbols", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "identifier.identifier2"
			output = [
				{ value: "identifier", type: TokenType.Identifier },
				{ value: ".", type: TokenType.SymbolDot },
				{ value: "identifier2", type: TokenType.Identifier },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual(output)
		})

		it("should end an identifier at a Comment written against it", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "y// doubled later"
			output = [
				{ value: "y", type: TokenType.Identifier },
				{ value: "// doubled later", type: TokenType.Comment },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})

		it("should end a Keyword at a Comment written against it", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "else// note"
			output = [
				{ value: "else", type: TokenType.KeywordElse },
				{ value: "// note", type: TokenType.Comment },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})

		it("should end an identifier at a String written against it", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = 'name"text"'
			output = [
				{ value: "name", type: TokenType.Identifier },
				{ value: "text", type: TokenType.LiteralString },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual(output)
		})
	})

	describe("Booleans", () => {
		it("should lex true", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "true"
			output = {
				value: "true",
				type: TokenType.LiteralTrue,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex false", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "false"
			output = {
				value: "false",
				type: TokenType.LiteralFalse,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})
	})

	describe("Keywords", () => {
		it("should lex if", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "if"
			output = {
				value: "if",
				type: TokenType.KeywordIf,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex else", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "else"
			output = {
				value: "else",
				type: TokenType.KeywordElse,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex type", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "type"
			output = {
				value: "type",
				type: TokenType.KeywordType,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex variable", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "variable"
			output = {
				value: "variable",
				type: TokenType.KeywordVariable,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex constant", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "constant"
			output = {
				value: "constant",
				type: TokenType.KeywordConstant,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex function", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "function"
			output = {
				value: "function",
				type: TokenType.KeywordFunction,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex static", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "static"
			output = {
				value: "static",
				type: TokenType.KeywordStatic,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex implementation", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "implementation"
			output = {
				value: "implementation",
				type: TokenType.KeywordImplementation,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex overload", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "overload"
			output = {
				value: "overload",
				type: TokenType.KeywordOverload,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex match", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "match"
			output = {
				value: "match",
				type: TokenType.KeywordMatch,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex case", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "case"
			output = {
				value: "case",
				type: TokenType.KeywordCase,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex define", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "define"
			output = {
				value: "define",
				type: TokenType.KeywordDefine,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		// `otherwise` lexes as a Keyword everywhere, and the Parser reads it as a
		// name by its place. See "Contextual keywords" in
		// packages/compiler/src/parser/DEVELOPMENT.md.
		it("should lex otherwise", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "otherwise"
			output = {
				value: "otherwise",
				type: TokenType.KeywordOtherwise,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex with", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "with"
			output = {
				value: "with",
				type: TokenType.KeywordWith,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex protocol", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "protocol"
			output = {
				value: "protocol",
				type: TokenType.KeywordProtocol,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex is as an Identifier", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "is"
			output = {
				value: "is",
				type: TokenType.Identifier,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex import", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "import"
			output = {
				value: "import",
				type: TokenType.KeywordImport,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex export", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "export"
			output = {
				value: "export",
				type: TokenType.KeywordExport,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex from", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "from"
			output = {
				value: "from",
				type: TokenType.KeywordFrom,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex as", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "as"
			output = {
				value: "as",
				type: TokenType.KeywordAs,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex tests", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "tests"
			output = {
				value: "tests",
				type: TokenType.KeywordTests,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex test", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "test"
			output = {
				value: "test",
				type: TokenType.KeywordTest,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex suite", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "suite"
			output = {
				value: "suite",
				type: TokenType.KeywordSuite,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex benchmark", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "benchmark"
			output = {
				value: "benchmark",
				type: TokenType.KeywordBenchmark,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex expect", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "expect"
			output = {
				value: "expect",
				type: TokenType.KeywordExpect,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex require", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "require"
			output = {
				value: "require",
				type: TokenType.KeywordRequire,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		// `from` and `as` lex as Keywords even as Argument labels. See
		// "Contextual keywords" in packages/compiler/src/parser/DEVELOPMENT.md.
		it("should lex a Module Keyword written as an Argument label", () => {
			let lexer = new Lexer()
			let input: string
			let output: Array<SimpleToken>

			input = "slice(from 1)"
			output = [
				{ value: "slice", type: TokenType.Identifier },
				{ value: "(", type: TokenType.SymbolLeftParen },
				{ value: "from", type: TokenType.KeywordFrom },
				{ value: "1", type: TokenType.LiteralNumber },
				{ value: ")", type: TokenType.SymbolRightParen },
			]

			lexer.reset(input)

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual(output)
		})
	})

	describe("Symbols", () => {
		it("should lex @", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "@"
			output = {
				value: "@",
				type: TokenType.SymbolAt,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex |", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "|"
			output = {
				value: "|",
				type: TokenType.SymbolPipe,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex (", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "("
			output = {
				value: "(",
				type: TokenType.SymbolLeftParen,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex )", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = ")"
			output = {
				value: ")",
				type: TokenType.SymbolRightParen,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex {", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "{"
			output = {
				value: "{",
				type: TokenType.SymbolLeftBrace,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex }", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "}"
			output = {
				value: "}",
				type: TokenType.SymbolRightBrace,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex [", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "["
			output = {
				value: "[",
				type: TokenType.SymbolLeftBracket,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex ]", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "]"
			output = {
				value: "]",
				type: TokenType.SymbolRightBracket,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex ,", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = ","
			output = {
				value: ",",
				type: TokenType.SymbolComma,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex .", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "."
			output = {
				value: ".",
				type: TokenType.SymbolDot,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex :", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = ":"
			output = {
				value: ":",
				type: TokenType.SymbolColon,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex =", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "="
			output = {
				value: "=",
				type: TokenType.SymbolEqual,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex -", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "-"
			output = {
				value: "-",
				type: TokenType.SymbolDash,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex <", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "<"
			output = {
				value: "<",
				type: TokenType.SymbolLeftAngle,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex >", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = ">"
			output = {
				value: ">",
				type: TokenType.SymbolRightAngle,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex _", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "_"
			output = {
				value: "_",
				type: TokenType.SymbolUnderscore,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("starts a name with a '_' that opens a word before a letter", () => {
			let lexer = new Lexer()
			let tokens = (input: string) => {
				lexer.reset(input)

				let read: Array<SimpleToken> = []

				for (let token = lexer.next(); token; token = lexer.next()) {
					read.push({ value: token.value, type: token.type })
				}

				return read
			}

			expect(tokens("_unused")).toEqual([
				{ value: "_unused", type: TokenType.Identifier },
			])
			expect(tokens("(_: x")).toEqual([
				{ value: "(", type: TokenType.SymbolLeftParen },
				{ value: "_", type: TokenType.SymbolUnderscore },
				{ value: ":", type: TokenType.SymbolColon },
				{ value: "x", type: TokenType.Identifier },
			])
			// A `_` in the middle of a name stays the Symbol, so `my_value`
			// is still refused.
			expect(tokens("my_value")).toEqual([
				{ value: "my", type: TokenType.Identifier },
				{ value: "_", type: TokenType.SymbolUnderscore },
				{ value: "value", type: TokenType.Identifier },
			])
		})

		it("should lex ~", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "~"
			output = {
				value: "~",
				type: TokenType.SymbolTilde,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})
	})

	describe("Numbers", () => {
		it("should lex 1", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "1"
			output = {
				value: "1",
				type: TokenType.LiteralNumber,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex 1000", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "1000"
			output = {
				value: "1000",
				type: TokenType.LiteralNumber,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex 1000 with a linebreak following", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "1000\n"
			output = {
				value: "1000",
				type: TokenType.LiteralNumber,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex 1000 with a space following", () => {
			let lexer = new Lexer()
			let input: string
			let output: SimpleToken

			input = "1000 "
			output = {
				value: "1000",
				type: TokenType.LiteralNumber,
			}

			lexer.reset(input)

			expect(stripPosition(lexer.next())).toEqual(output)
		})

		it("should lex a valid Number without reporting an error", () => {
			let lexer = new Lexer()

			lexer.reset("1000")
			lexer.next()

			expect(lexer.errors).toEqual([])
		})

		// Essence has no hexadecimal, binary or exponent form. See "Number
		// Literals" in packages/compiler/src/lexer/DEVELOPMENT.md.
		for (let malformed of ["0xFF", "0b101", "0o17", "1e5", "12abc"]) {
			it(`should report ${malformed} as an invalid Number`, () => {
				let lexer = new Lexer()

				lexer.reset(malformed)

				let token = lexer.next()

				expect(token?.type).toBe(TokenType.LiteralNumber)
				expect(lexer.errors).toHaveLength(1)
				expect(lexer.errors[0].message).toBe(
					`'${malformed}' is not a valid Number`,
				)
				expect(lexer.errors[0].position).toEqual({
					start: { line: 1, column: 1 },
					end: { line: 1, column: malformed.length + 1 },
				})
			})
		}

		it("should keep only the digits of an invalid Number", () => {
			let lexer = new Lexer()

			lexer.reset("12abc")

			expect(lexer.next()?.value).toBe("12")
		})

		it("should not leave the letters of an invalid Number behind", () => {
			let lexer = new Lexer()

			lexer.reset("0xFF")
			lexer.next()

			expect(lexer.next()).toBeUndefined()
		})

		it("should end a Number at a String written against it", () => {
			let lexer = new Lexer()

			lexer.reset('5"text"')

			expect(
				stripPositionFromArray([lexer.next(), lexer.next()]),
			).toEqual([
				{ value: "5", type: TokenType.LiteralNumber },
				{ value: "text", type: TokenType.LiteralString },
			])
			expect(lexer.errors).toEqual([])
		})

		it("should forget the errors of the previous input on reset", () => {
			let lexer = new Lexer()

			lexer.reset("1e5")
			lexer.next()

			lexer.reset("5")
			lexer.next()

			expect(lexer.errors).toEqual([])
		})
	})

	describe("Windows line endings", () => {
		it("should keep a '\\r' out of an Identifier", () => {
			let lexer = new Lexer()

			lexer.reset("name\r\nother")

			expect(
				stripPositionFromArray([
					lexer.next(),
					lexer.next(),
					lexer.next(),
				]),
			).toEqual([
				{ value: "name", type: TokenType.Identifier },
				{ value: "\n", type: TokenType.Linebreak },
				{ value: "other", type: TokenType.Identifier },
			])
		})

		it("should keep a '\\r' out of a Number", () => {
			let lexer = new Lexer()

			lexer.reset("1\r\n")

			expect(stripPosition(lexer.next())).toEqual({
				value: "1",
				type: TokenType.LiteralNumber,
			})
			expect(lexer.errors).toEqual([])
		})

		it("should end a Comment before the '\\r' of its line", () => {
			let lexer = new Lexer()

			lexer.reset("// note\r\n")

			expect(stripPosition(lexer.next())).toEqual({
				value: "// note",
				type: TokenType.Comment,
			})
		})
	})

	describe("Byte order marks", () => {
		it("should read a byte order mark as whitespace", () => {
			let lexer = new Lexer()

			lexer.reset("\uFEFFimplementation")

			expect(stripPosition(lexer.next())).toEqual({
				value: "implementation",
				type: TokenType.KeywordImplementation,
			})
		})
	})

	// `source.slice(start, end)` must be the Token as written, which differs
	// from its value for a quoted String, a decoded escape or a malformed Number.
	// `stripPosition` hides the offsets from every other spec.
	describe("Offsets", () => {
		function offsetsOf(input: string): Array<[number, number, string]> {
			let lexer = new Lexer()

			lexer.reset(input)

			let spans: Array<[number, number, string]> = []
			let token = lexer.next()

			while (token !== undefined) {
				spans.push([token.start, token.end, token.type])
				token = lexer.next()
			}

			return spans
		}

		it("should span each Token exactly", () => {
			expect(offsetsOf("constant x = 1")).toEqual([
				[0, 8, TokenType.KeywordConstant],
				[9, 10, TokenType.Identifier],
				[11, 12, TokenType.SymbolEqual],
				[13, 14, TokenType.LiteralNumber],
			])
		})

		it("should include a String's quotes, which its value does not", () => {
			expect(offsetsOf('"ab"')).toEqual([[0, 4, TokenType.LiteralString]])
		})

		it("should span an escape as it was written", () => {
			expect(offsetsOf('"a\\nb"')).toEqual([
				[0, 6, TokenType.LiteralString],
			])
		})

		it("should span every chunk and hole of an interpolated String", () => {
			expect(offsetsOf('"a{b}c"')).toEqual([
				[0, 3, TokenType.LiteralStringStart],
				[3, 4, TokenType.Identifier],
				[5, 7, TokenType.LiteralStringEnd],
			])
		})

		it("should span a malformed Number, which its value does not", () => {
			expect(offsetsOf("0xFF")).toEqual([[0, 4, TokenType.LiteralNumber]])
		})

		it("should span a Comment without its line break", () => {
			expect(offsetsOf("// note\n")).toEqual([
				[0, 7, TokenType.Comment],
				[7, 8, TokenType.Linebreak],
			])
		})

		it("should carry on counting across lines", () => {
			expect(offsetsOf("a\nbb\nccc")).toEqual([
				[0, 1, TokenType.Identifier],
				[1, 2, TokenType.Linebreak],
				[2, 4, TokenType.Identifier],
				[4, 5, TokenType.Linebreak],
				[5, 8, TokenType.Identifier],
			])
		})

		// The `}` that closes a hole belongs to no Token, so the spans of an
		// interpolated String do not cover every character between its quotes.
		it("should slice the written Token back out of the source", () => {
			let source = 'constant greeting = "Hello, {name}!"\n// note\n'
			let lexer = new Lexer()

			lexer.reset(source)

			let written: Array<string> = []
			let token = lexer.next()

			while (token !== undefined) {
				written.push(source.slice(token.start, token.end))
				token = lexer.next()
			}

			expect(written).toEqual([
				"constant",
				"greeting",
				"=",
				'"Hello, {',
				"name",
				'!"',
				"\n",
				"// note",
				"\n",
			])
		})
	})
})
