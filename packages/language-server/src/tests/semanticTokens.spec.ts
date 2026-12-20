import { describe, expect, it } from "bun:test"

import { enrich } from "@essence-lang/compiler/enricher"
import { parseWithDiagnostics } from "@essence-lang/compiler/parser"

import {
	encodeSemanticTokens,
	findSemanticTokens,
	semanticTokenModifiers,
	semanticTokenTypes,
} from "../semanticTokens"

function tokensOf(source: string) {
	let { program } = parseWithDiagnostics(source)
	let { program: enrichedProgram } = enrich(program)

	return findSemanticTokens(program, enrichedProgram)
}

function tokenAt(source: string, line: number, column: number) {
	return tokensOf(source).find(
		(token) => token.line === line && token.column === column,
	)
}

describe("Semantic Tokens", () => {
	// The first step colours because the key list was written, and the rest
	// because the Lookups the Enricher synthesized stand where the steps do.
	it("should classify every step of a path key as a property", () => {
		let source = [
			"implementation {",
			"\ttype Tls = { enabled: Boolean }",
			"\ttype Server = { host: String, port: Integer, tls: Tls }",
			"\ttype Config = { name: String, server: Server }",
			"",
			"\tconstant config: Config = {",
			'\t\tname = "api",',
			'\t\tserver = { host = "h", port = 80, tls = { enabled = false } },',
			"\t}",
			"\tconstant deep = { config with server.tls.enabled = true }",
			"}",
		].join("\n")

		expect(tokenAt(source, 10, 32)?.type).toBe("property")
		expect(tokenAt(source, 10, 39)?.type).toBe("property")
		expect(tokenAt(source, 10, 43)?.type).toBe("property")
	})

	// A Literal merged into a default has path keys but no synthesized Lookups.
	// Its later steps colour off the occurrences `memberPositions` puts in the
	// rename index.
	it("should classify every step of a merged path key as a property", () => {
		let source = [
			"implementation {",
			"\ttype Tls = { enabled: Boolean }",
			"\ttype Server = { host: String, port: Integer, tls: Tls }",
			"\ttype Config = { name: String, server: Server }",
			"",
			"\t/// Answers the host.",
			"\t///",
			"\t/// @param using — how to connect.",
			"\t/// @returns — the host.",
			"\tfunction connect(",
			"\t\tusing config: Config = {",
			'\t\t\tname = "api",',
			'\t\t\tserver = { host = "h", port = 80, tls = { enabled = false } },',
			"\t\t},",
			"\t) -> String {",
			"\t\t<- config.server.host",
			"\t}",
			"",
			"\tconstant deep = connect(using { server.tls.enabled = true })",
			"}",
		].join("\n")

		expect(tokenAt(source, 19, 34)?.type).toBe("property")
		expect(tokenAt(source, 19, 41)?.type).toBe("property")
		expect(tokenAt(source, 19, 45)?.type).toBe("property")
	})

	it("should classify a Constant as a readonly variable declaration", () => {
		let source = ["implementation {", "\tconstant value = 1", "}"].join(
			"\n",
		)

		let token = tokenAt(source, 2, 11)

		expect(token?.type).toBe("variable")
		expect(token?.modifiers).toContain("readonly")
		expect(token?.modifiers).toContain("declaration")
	})

	it("should not mark a Variable readonly, and not mark uses as declarations", () => {
		let source = [
			"implementation {",
			"\tvariable count = 1",
			"\tconstant other = count",
			"}",
		].join("\n")

		let declaration = tokenAt(source, 2, 11)
		let use = tokenAt(source, 3, 19)

		expect(declaration?.modifiers).not.toContain("readonly")
		expect(declaration?.modifiers).toContain("declaration")
		expect(use?.type).toBe("variable")
		expect(use?.modifiers).not.toContain("declaration")
	})

	// `on _` binds no name, and its label colours where it is declared and
	// where a call writes it.
	it("should colour the label of a Parameter that binds no name", () => {
		let source = [
			"implementation {",
			"\tconstant flat = (on _: Integer) -> Integer { <- 1 }",
			"\tflat(on 2)",
			"}",
		].join("\n")

		expect(tokenAt(source, 2, 19)).toEqual({
			line: 2,
			column: 19,
			length: 2,
			type: "parameter",
			modifiers: ["declaration", "readonly"],
		})
		expect(tokenAt(source, 3, 7)?.type).toBe("parameter")
	})

	// A provided Method's body is walked as a Function Definition. A Parameter
	// colours as a Parameter, and the Protocol an extension names as a Type.
	it("should colour the names inside a provided Protocol Method", () => {
		let source = [
			"implementation {",
			"\tprotocol Sized is Comparable {",
			"\t\tsize() -> Integer",
			"",
			"\t\tsmallerThan(_ other: Integer) -> Boolean {",
			"\t\t\t<- @::size()::isLessThan(other)",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		let ancestor = tokenAt(source, 2, 20)
		let parameter = tokenAt(source, 5, 17)
		let use = tokenAt(source, 6, 29)

		expect(ancestor?.type).toBe("type")
		expect(parameter?.type).toBe("parameter")
		expect(parameter?.modifiers).toContain("declaration")
		expect(use?.type).toBe("parameter")
		expect(use?.modifiers).not.toContain("declaration")
	})

	it("should distinguish Namespaces, Types and Generics", () => {
		let source = [
			"implementation {",
			"\ttype Name = String",
			"\tnamespace Stringify for Integer {",
			"\t\tstring() -> String {",
			'\t\t\t<- "one"',
			"\t\t}",
			"\t}",
			"\tfunction first<T>(_ items: List<T>) -> T {",
			"\t\t<- items::item(at 0)",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 2, 7)?.type).toBe("type")
		expect(tokenAt(source, 3, 12)?.type).toBe("namespace")
		expect(tokenAt(source, 8, 17)?.type).toBe("typeParameter")
	})

	it("should classify a generic Choice's Type Parameters like a Type Alias's", () => {
		let source = [
			"implementation {",
			"\tchoice Box<Value> {",
			"\t\tHolding { value: Value },",
			"\t\tEmpty,",
			"\t}",
			"}",
		].join("\n")

		// `Box` is the Choice's Type; `Value` in the header and in the
		// payload are its Type Parameter; `value` is a Record member Property.
		expect(tokenAt(source, 2, 9)?.type).toBe("type")
		expect(tokenAt(source, 2, 13)?.type).toBe("typeParameter")
		expect(tokenAt(source, 3, 13)?.type).toBe("property")
		expect(tokenAt(source, 3, 20)?.type).toBe("typeParameter")
	})

	it("should classify Parameters and Methods", () => {
		let source = [
			"implementation {",
			"\tnamespace Thing for Integer {",
			"\t\tshow(subject: String) -> String {",
			"\t\t\t<- subject",
			"\t\t}",
			"\t\tstatic create() -> Integer {",
			"\t\t\t<- 42",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 3, 3)?.type).toBe("method")
		expect(tokenAt(source, 3, 8)?.type).toBe("parameter")

		let staticToken = tokenAt(source, 6, 10)

		expect(staticToken?.type).toBe("method")
		expect(staticToken?.modifiers).toContain("static")
	})

	it("should emit Tokens sorted by Position without overlaps", () => {
		let source = [
			"implementation {",
			"\tconstant a = 1",
			"\tconstant b = a",
			"\tconstant c = b",
			"}",
		].join("\n")

		let tokens = tokensOf(source)

		for (let index = 1; index < tokens.length; index++) {
			let previous = tokens[index - 1]
			let current = tokens[index]

			expect(
				current.line > previous.line ||
					(current.line === previous.line &&
						current.column > previous.column),
			).toBe(true)
		}
	})

	describe("encoding", () => {
		it("should encode Tokens as deltas in quintuples", () => {
			let data = encodeSemanticTokens([
				{
					line: 2,
					column: 11,
					length: 5,
					type: "variable",
					modifiers: ["declaration"],
				},
				{
					line: 2,
					column: 20,
					length: 3,
					type: "function",
					modifiers: [],
				},
				{
					line: 4,
					column: 2,
					length: 4,
					type: "type",
					modifiers: [],
				},
			])

			expect(data).toEqual([
				// First Token: deltas are from line 1, column 1.
				1,
				10,
				5,
				semanticTokenTypes.indexOf("variable"),
				0b001,
				// Same line, so the column delta is relative.
				0,
				9,
				3,
				semanticTokenTypes.indexOf("function"),
				0,
				// New line, so the column delta is absolute.
				2,
				1,
				4,
				semanticTokenTypes.indexOf("type"),
				0,
			])
		})

		it("should encode an empty Token list as no data", () => {
			expect(encodeSemanticTokens([])).toEqual([])
		})
	})
})

describe("Semantic Tokens for capabilities", () => {
	// The text each marked Token covers, with its line.
	let marked = (source: string, tests = false) => {
		let { program } = parseWithDiagnostics(source)
		let { program: enrichedProgram } = enrich(program, { tests })
		let lines = source.split("\n")

		return findSemanticTokens(program, enrichedProgram)
			.filter((token) => token.modifiers.includes("capability"))
			.map(
				({ line, column, length, type }) =>
					`${line} ${type} ${lines[line - 1]!.slice(column - 1, column - 1 + length)}`,
			)
	}

	it("should mark a host name and what is called on it", () => {
		let source = [
			"import {",
			"\tfrom host { terminal }",
			"}",
			"",
			"implementation {",
			'\tconstant text = "a"::append("b")',
			"\tterminal::print(text)",
			"}",
		].join("\n")

		expect(marked(source)).toEqual([
			"2 variable terminal",
			"7 variable terminal",
			"7 method print",
		])
		expect(tokenAt(source, 2, 14)?.modifiers).toContain("declaration")
		expect(tokenAt(source, 7, 12)?.modifiers).toContain("defaultLibrary")
	})

	it("should mark a Parameter that takes a capability, not its label", () => {
		expect(
			marked(
				[
					"implementation {",
					"\tfunction greet(_ name: String, into out: Terminal) -> {} {",
					"\t\tout::print(name)",
					"\t\t<- {}",
					"\t}",
					"}",
				].join("\n"),
			),
		).toEqual(["2 parameter out", "3 parameter out", "3 method print"])
	})

	it("should mark the host's random draws, not a seeded source's", () => {
		expect(
			marked(
				[
					"import {",
					"\tfrom host { random }",
					'\tfrom "essence:randomness" { Randomness }',
					"}",
					"",
					"implementation {",
					"\tconstant drawn = random::drawInteger(between 1, and 6)",
					"\tconstant seeded = Randomness.seeded(7)",
					"\tconstant again = seeded::drawInteger(between 1, and 6)",
					"}",
				].join("\n"),
			),
		).toEqual([
			"2 variable random",
			"7 variable random",
			"7 method drawInteger",
		])
	})

	it("should mark a capability the Module defined, and its member", () => {
		expect(
			marked(
				[
					"import {",
					"\tfrom host { logger: Logger }",
					"}",
					"",
					"implementation {",
					"\ttype Logger = { log: (_: String) -> {} }",
					'\tlogger.log("started")',
					"}",
				].join("\n"),
			),
		).toEqual(["2 variable logger", "7 variable logger", "7 property log"])
	})

	it("should mark a capability in a test's body", () => {
		expect(
			marked(
				[
					"import {",
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {}",
					"",
					"tests {",
					'\ttest "prints" {',
					'\t\tterminal::print("a")',
					"\t}",
					"}",
				].join("\n"),
				true,
			),
		).toEqual([
			"2 variable terminal",
			"9 variable terminal",
			"9 method print",
		])
	})
})

describe("Semantic Tokens for Cases", () => {
	let source = [
		"implementation {",
		"\tchoice Operation {",
		"\t\tAdd { amount: Integer },",
		"\t\tClear,",
		"\t}",
		"\tfunction weigh(_ operation: Operation) -> Integer {",
		"\t\tconstant weight = match operation -> Integer {",
		"\t\t\tcase #Add { <- 1 }",
		"\t\t\tcase Operation#Clear { <- 0 }",
		"\t\t}",
		"\t\t<- weight",
		"\t}",
		"\tconstant added = Operation#Add({ amount = 1 })",
		"\tconstant cleared = #Clear",
		"}",
	].join("\n")

	it("should classify a declared Case as an enumMember declaration", () => {
		let add = tokenAt(source, 3, 3)
		let clear = tokenAt(source, 4, 3)

		expect(add?.type).toBe("enumMember")
		expect(add?.modifiers).toContain("declaration")
		expect(clear?.type).toBe("enumMember")
		expect(clear?.modifiers).toContain("declaration")
	})

	it("should classify a constructed Case as an enumMember", () => {
		let qualified = tokenAt(source, 13, 29)
		let bare = tokenAt(source, 14, 22)

		expect(qualified?.type).toBe("enumMember")
		expect(qualified?.modifiers).not.toContain("declaration")
		expect(bare?.type).toBe("enumMember")
	})

	it("should classify a Case Matcher as an enumMember", () => {
		expect(tokenAt(source, 8, 10)?.type).toBe("enumMember")
		expect(tokenAt(source, 9, 19)?.type).toBe("enumMember")
	})

	it("should leave the Choice prefix of a qualified Case a Type", () => {
		// The `#` belongs to neither Token, since the Case's Position covers its
		// name alone, as at its declaration.
		let value = tokenAt(source, 13, 19)
		let matcher = tokenAt(source, 9, 9)

		expect(value?.type).toBe("type")
		expect(value?.length).toBe("Operation".length)
		expect(matcher?.type).toBe("type")
		expect(tokenAt(source, 13, 28)).toBeUndefined()
		expect(tokenAt(source, 14, 21)).toBeUndefined()
	})

	it("should keep the merged Tokens sorted and free of overlaps", () => {
		let tokens = tokensOf(source)

		for (let index = 1; index < tokens.length; index++) {
			let previous = tokens[index - 1]
			let current = tokens[index]

			expect(
				current.line > previous.line ||
					(current.line === previous.line &&
						current.column > previous.column),
			).toBe(true)
		}
	})
})

describe("Semantic Tokens of a Case written in a refutable Constant", () => {
	let source = [
		"implementation {",
		"\tchoice Holder {",
		"\t\tFull { amount: Integer },",
		"\t\tEmpty,",
		"\t}",
		"}",
		"tests {",
		'\ttest "reads the holder" {',
		"\t\tconstant holder: Holder = #Full({ amount = 3 })",
		"\t\tconstant #Full(content) = holder",
		"\t\texpect content.amount::is(3)",
		"\t}",
		"}",
	].join("\n")

	it("should colour the Case as an enum member", () => {
		expect(tokenAt(source, 10, 13)).toEqual({
			line: 10,
			column: 13,
			length: 4,
			type: "enumMember",
			modifiers: [],
		})
	})

	it("should colour the binding as a readonly variable declaration", () => {
		expect(tokenAt(source, 10, 18)?.modifiers).toEqual([
			"declaration",
			"readonly",
		])
	})
})

describe("Semantic Tokens of a Case written in a refinement predicate", () => {
	// A predicate admits literal Arguments only, so this one is refused. The
	// Case is coloured off the Parser AST all the same.
	it("should colour the Case as an enum member", () => {
		let source = [
			"implementation {",
			"\tchoice Size { Small, Large }",
			"\ttype Sizes = List<Size> where @::contains(#Large)",
			"}",
		].join("\n")

		expect(tokenAt(source, 3, 45)?.type).toBe("enumMember")
	})
})

describe("Semantic Tokens for the standard library", () => {
	it("should mark builtin Types and Namespaces as defaultLibrary", () => {
		let source = [
			"implementation {",
			"\tconstant text: String = String.from(1)",
			"}",
		].join("\n")

		let type = tokenAt(source, 2, 17)
		let namespace = tokenAt(source, 2, 26)

		expect(type?.type).toBe("type")
		expect(type?.modifiers).toContain("defaultLibrary")
		expect(namespace?.type).toBe("namespace")
		expect(namespace?.modifiers).toContain("defaultLibrary")
	})

	it("should not mark the user's own names as defaultLibrary", () => {
		let source = [
			"implementation {",
			"\ttype Text = String",
			'\tconstant text: Text = "hi"',
			"}",
		].join("\n")

		expect(tokenAt(source, 2, 7)?.modifiers).not.toContain("defaultLibrary")
		expect(tokenAt(source, 3, 11)?.modifiers).not.toContain(
			"defaultLibrary",
		)
		expect(tokenAt(source, 3, 17)?.modifiers).not.toContain(
			"defaultLibrary",
		)
	})
})

describe("the Semantic Token legend", () => {
	// Tokens are encoded as indices into these arrays, so entries are only
	// appended. An insertion recolours everything after it.
	it("should carry the new entries at its end", () => {
		expect(semanticTokenTypes.at(-1)).toBe("enumMember")
		expect(semanticTokenModifiers.at(-1)).toBe("capability")
	})

	it("should keep the indices the encoding depends on stable", () => {
		expect(semanticTokenTypes.slice(0, 8)).toEqual([
			"namespace",
			"type",
			"typeParameter",
			"parameter",
			"variable",
			"property",
			"function",
			"method",
		])
		expect(semanticTokenModifiers.slice(0, 3)).toEqual([
			"declaration",
			"readonly",
			"static",
		])
	})
})

describe("Semantic Tokens in where clauses", () => {
	it("should classify where-clause mentions as Generics and Protocols", () => {
		let source = [
			"implementation {",
			"\tprotocol Sizable {",
			"\t\tsize() -> Integer",
			"\t}",
			"\tnamespace Boxy<Item> for { value: Item }",
			"\t\tis Sizable where Item is Sizable",
			"\t{",
			"\t\tsize() -> Integer {",
			"\t\t\t<- @.value::size()",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 6, 6)?.type).toBe("type")
		expect(tokenAt(source, 6, 20)?.type).toBe("typeParameter")
		expect(tokenAt(source, 6, 28)?.type).toBe("type")
	})
})

// A default stands outside every body, and the Case walk must reach a
// `= #Case` there too.
describe("Semantic Tokens of a Case written in a default", () => {
	it("should colour a bare Case as an enum member", () => {
		let source = [
			"implementation {",
			"\tchoice Side {",
			"\t\tStart,",
			"\t\tEnd,",
			"\t}",
			"",
			"\tfunction pick(at side: Side = #Start) -> Side {",
			"\t\t<- side",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 7, 33)?.type).toBe("enumMember")
	})
})

// A Case Matcher may stand inside another Matcher, and the Case walk reaches
// it there.
describe("Semantic Tokens of a nested Case Matcher", () => {
	it("should colour a Case inside a Pattern and inside parentheses", () => {
		let source = [
			"implementation {",
			"\tchoice Reason { Cycle { at: Integer }, Missing }",
			"\tchoice Outcome { Done, Failure { reason: Reason } }",
			"",
			"\tconstant outcome: Outcome = #Done",
			"",
			"\tTerminal.inspect(match outcome -> Integer {",
			"\t\tcase #Failure(#Cycle({ at }))         { <- at }",
			"\t\tcase #Failure({ reason = #Missing }) { <- 0 }",
			"\t\tcase _                              { <- 1 }",
			"\t})",
			"}",
		].join("\n")

		expect(tokenAt(source, 8, 18)?.type).toBe("enumMember")
		expect(tokenAt(source, 9, 29)?.type).toBe("enumMember")
	})

	it("should colour every Case among alternatives, and every binder", () => {
		let source = [
			"implementation {",
			"\tchoice Reason { Cycle { at: Integer }, Missing { at: Integer }, Other }",
			"",
			"\tconstant reason: Reason = #Other",
			"",
			"\tTerminal.inspect(match { reason } -> Integer {",
			"\t\tcase { reason = #Cycle(at) | #Missing(at) } { <- at }",
			"\t\tcase { reason = #Other }                    { <- 0 }",
			"\t})",
			"}",
		].join("\n")

		expect(tokenAt(source, 7, 20)?.type).toBe("enumMember")
		expect(tokenAt(source, 7, 33)?.type).toBe("enumMember")
		expect(tokenAt(source, 7, 26)?.type).toBe("variable")
		expect(tokenAt(source, 7, 41)?.type).toBe("variable")
	})

	it("should colour a Case among a List Pattern's items, and each binder", () => {
		let source = [
			"implementation {",
			"\tchoice Shape { Circle { radius: Integer }, Point }",
			"",
			"\tconstant shapes: List<Shape> = []",
			"",
			"\tTerminal.inspect(match shapes -> Integer {",
			"\t\tcase [#Circle(size), ...rest] { <- size::add(rest::length()) }",
			"\t\tcase _                        { <- 0 }",
			"\t})",
			"}",
		].join("\n")

		expect(tokenAt(source, 7, 10)?.type).toBe("enumMember")
		expect(tokenAt(source, 7, 17)?.type).toBe("variable")
		expect(tokenAt(source, 7, 27)?.type).toBe("variable")
	})
})

// A bare member is two symbols at one Position, and Tokens may not overlap.
// `sortTokens` keeps the first, and the rename index records the value before
// the member, so it colours as a Pattern's bare binder does.
describe("Semantic Tokens of a Record Literal's shorthand member", () => {
	let source = [
		"implementation {",
		"\ttype Point = { x: Integer, y: Integer }",
		"",
		"\tconstant x = 1",
		"",
		"\tconstant point: Point = { x, y = 2 }",
		"}",
	].join("\n")

	it("colours a bare member as the value it reads", () => {
		expect(tokenAt(source, 6, 28)).toEqual({
			line: 6,
			column: 28,
			length: 1,
			type: "variable",
			modifiers: ["readonly"],
		})
	})

	it("colours a member that spelled its value as a property", () => {
		expect(tokenAt(source, 6, 31)?.type).toBe("property")
	})

	// An overlapping pair would corrupt every later Token, since the encoding
	// is a chain of deltas.
	it("writes one Token at the bare member, not two", () => {
		expect(
			tokensOf(source).filter(
				(token) => token.line === 6 && token.column === 28,
			),
		).toHaveLength(1)
	})
})

// A Case payload's default stands outside every body, like a Parameter's.
describe("Semantic Tokens of a Case written in a payload default", () => {
	// A default may name a Constant of the Module, whose value is baked into
	// the Case Type. The walk meets an Expression like any other.
	it("should colour a Constant a default names as a readonly variable", () => {
		let source = [
			"implementation {",
			'\tconstant standardHeaders: List<String> = ["Accept"]',
			"",
			"\tchoice Fetch {",
			"\t\tGet { url: String, headers: List<String> } = {",
			"\t\t\theaders = standardHeaders,",
			"\t\t},",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 6, 14)).toMatchObject({
			type: "variable",
			modifiers: ["readonly"],
			length: 15,
		})
	})

	it("should colour a bare Case as an enum member", () => {
		let source = [
			"implementation {",
			"\tchoice Side {",
			"\t\tStart,",
			"\t\tEnd,",
			"\t}",
			"",
			"\tchoice Move {",
			"\t\tStep { at: Side, by: Integer } = { at = #Start },",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 8, 44)?.type).toBe("enumMember")
	})

	// A path's steps colour because the rename index records them off the
	// Lookups the Enricher synthesizes, each at the span of its step.
	it("should colour every step of a member path as a property", () => {
		let source = [
			"implementation {",
			"\ttype Maker = { town: String }",
			"\ttype Product = { name: String, maker: Maker }",
			"\tconstant products: List<Product> = []",
			"\tconstant towns = products::map(.maker.town)",
			"}",
		].join("\n")

		expect(tokenAt(source, 5, 34)).toMatchObject({
			type: "property",
			length: 5,
		})
		expect(tokenAt(source, 5, 40)).toMatchObject({
			type: "property",
			length: 4,
		})
	})
})

describe("Semantic Tokens inside a define", () => {
	let source = [
		"implementation {",
		"\tchoice Grade {",
		"\t\tPass,",
		"\t\tFail,",
		"\t}",
		"",
		"\tfunction grade (_ score: Integer) -> Grade {",
		"\t\t<- define {",
		"\t\t\tas #Pass if score::isGreaterThan(90)",
		"\t\t\tas #Fail otherwise",
		"\t\t}",
		"\t}",
		"}",
	].join("\n")

	// A Case resolves through its Choice, not a Scope, so Cases are coloured
	// off the Parser AST. That walk must reach both halves of an arm.
	it("should classify a Case written in an arm's value as an enumMember", () => {
		expect(tokenAt(source, 9, 8)?.type).toBe("enumMember")
		expect(tokenAt(source, 10, 8)?.type).toBe("enumMember")
	})

	it("should classify a Parameter read in an arm's condition", () => {
		expect(tokenAt(source, 9, 16)?.type).toBe("parameter")
	})
})

// The two Types are builtins and colour off the index, which they must reach.
// `collectCases` walks the Parser AST and must reach a Case under `start`.
describe("Semantic Tokens around start and complete", () => {
	let source = [
		"implementation {",
		"\tfunction held(_ value: Optional<Integer>) -> Future<Integer> {",
		"\t\t<- complete Async.deferred(() { <- value::value(defaultingTo 0) })",
		"\t}",
		"",
		"\tconstant running: Started<Integer> = start held(#Value(1))",
		"\tTerminal.inspect(complete running)",
		"}",
	].join("\n")

	it("should classify Future and Started as standard library Types", () => {
		expect(tokenAt(source, 2, 47)).toEqual({
			line: 2,
			column: 47,
			length: 6,
			type: "type",
			modifiers: ["readonly", "defaultLibrary"],
		})
		expect(tokenAt(source, 6, 20)).toEqual({
			line: 6,
			column: 20,
			length: 7,
			type: "type",
			modifiers: ["readonly", "defaultLibrary"],
		})
	})

	it("should colour a Case written under the Keyword", () => {
		expect(tokenAt(source, 6, 51)?.type).toBe("enumMember")
	})
})

describe("Semantic Tokens of a Case written in a Protocol-provided Method", () => {
	it("should colour a Case in the body as an enum member", () => {
		let source = [
			"implementation {",
			"\tchoice Size { Small, Large }",
			"",
			"\tprotocol Sized {",
			"\t\tsize() -> Integer",
			"",
			"\t\tbucket() -> Size {",
			"\t\t\t<- #Large",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(tokenAt(source, 8, 8)?.type).toBe("enumMember")
	})
})

describe("Semantic Tokens of a Case written in a refused value", () => {
	it("should colour a Case in front of the brackets as an enum member", () => {
		let source = [
			"implementation {",
			"\tchoice Size { Small, Large }",
			"\tconstant first = [#Small, #Large][0]",
			"}",
		].join("\n")

		expect(tokenAt(source, 3, 21)?.type).toBe("enumMember")
		expect(tokenAt(source, 3, 29)?.type).toBe("enumMember")
	})
})
