import { describe, expect, it } from "bun:test"

import { parseWithDiagnostics } from "@essence-lang/compiler/parser"

import { findSelectionRanges } from "../selectionRanges"

function selectionRangesOf(
	source: string,
	cursor: { line: number; column: number },
) {
	let { program } = parseWithDiagnostics(source)

	return findSelectionRanges(program, cursor)
}

describe("Selection Ranges", () => {
	it("should widen from the Identifier out to the implementation block", () => {
		let source = [
			"implementation {",
			"\tconstant greeting = value",
			"}",
		].join("\n")

		let ranges = selectionRangesOf(source, { line: 2, column: 22 })

		// Innermost first: the Identifier, the Statement, then the
		// implementation block.
		expect(ranges[0].start).toEqual({ line: 2, column: 22 })
		expect(ranges[0].end).toEqual({ line: 2, column: 27 })
		expect(ranges[ranges.length - 1].start.line).toBe(1)
		expect(ranges[ranges.length - 1].end.line).toBe(3)
	})

	it("should step through nested invocations innermost first", () => {
		let source = [
			"implementation {",
			"\tfunction identity (_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"\tTerminal.inspect(identity(identity(1)))",
			"}",
		].join("\n")

		// The cursor sits on the `1` inside the innermost call.
		let ranges = selectionRangesOf(source, { line: 5, column: 37 })

		expect(ranges.slice(0, 4)).toEqual([
			// The literal, then each enclosing call, then `Terminal.inspect(…)`.
			{
				start: { line: 5, column: 37 },
				end: { line: 5, column: 38 },
			},
			{
				start: { line: 5, column: 28 },
				end: { line: 5, column: 39 },
			},
			{
				start: { line: 5, column: 19 },
				end: { line: 5, column: 40 },
			},
			{
				start: { line: 5, column: 2 },
				end: { line: 5, column: 41 },
			},
		])

		// Widening ends at the implementation block.
		expect(ranges[ranges.length - 1]).toEqual({
			start: { line: 1, column: 1 },
			end: { line: 6, column: 2 },
		})
	})

	it("should return nothing outside the implementation block", () => {
		let source = ["implementation {", "\tconstant value = 1", "}"].join(
			"\n",
		)

		expect(selectionRangesOf(source, { line: 4, column: 1 })).toEqual([])
	})

	describe("inside a Match Handler", () => {
		let source = [
			"implementation {",
			"\ttype Point = { x: Integer, y: Integer }",
			"",
			"\tfunction describe (_ value: Integer | Point) -> String {",
			"\t\t<- match value -> String {",
			'\t\t\tcase 0 { <- "zero" }',
			'\t\t\tcase Integer where @::isNegative() { <- "negative" }',
			'\t\t\tcase Integer { <- "positive" }',
			'\t\t\tcase { x = 0, y: Integer } { <- "the y axis" }',
			'\t\t\tcase { x: Integer, y: Integer } { <- "elsewhere" }',
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		// The Match is the next range out in both cases, since a Handler has no
		// Position of its own.
		it("should start at the Guard the cursor is in", () => {
			let ranges = selectionRangesOf(source, { line: 7, column: 30 })

			expect(ranges[0]).toEqual({
				start: { line: 7, column: 23 },
				end: { line: 7, column: 38 },
			})
			expect(ranges[1].start).toEqual({ line: 5, column: 6 })
		})

		it("should start at a Record Matcher's member literal", () => {
			let ranges = selectionRangesOf(source, { line: 9, column: 15 })

			expect(ranges[0]).toEqual({
				start: { line: 9, column: 15 },
				end: { line: 9, column: 16 },
			})
			expect(ranges[1].start).toEqual({ line: 5, column: 6 })
		})

		it("should start at the body Statement for an ordinary Case", () => {
			let ranges = selectionRangesOf(source, { line: 8, column: 26 })

			expect(ranges[0]).toEqual({
				start: { line: 8, column: 22 },
				end: { line: 8, column: 32 },
			})
			expect(ranges[ranges.length - 1]).toEqual({
				start: { line: 1, column: 1 },
				end: { line: 13, column: 2 },
			})
		})
	})
})

// A default is a span inside no body. A walk that missed it would jump from
// the name to the whole Declaration.
describe("Selection Ranges inside a default", () => {
	it("should widen from a name in a default out through the default", () => {
		let source = [
			"implementation {",
			"\tconstant fallback = 1",
			"",
			"\tfunction scaled(_ factor: Integer = fallback) -> Integer {",
			"\t\t<- factor",
			"\t}",
			"}",
		].join("\n")

		let ranges = selectionRangesOf(source, { line: 4, column: 40 })

		expect(ranges[0]).toEqual({
			start: { line: 4, column: 38 },
			end: { line: 4, column: 46 },
		})
	})
})

// A Case payload's default is a span inside no body either. A walk that missed
// it would jump from the name to the whole Choice.
describe("Selection Ranges inside a Case payload default", () => {
	it("should widen from a name in a payload default out through the default", () => {
		let source = [
			"implementation {",
			"\tconstant none = 0",
			"",
			"\tchoice Fetch {",
			"\t\tGet { retries: Integer } = { retries = none },",
			"\t}",
			"}",
		].join("\n")

		let ranges = selectionRangesOf(source, { line: 5, column: 42 })

		expect(ranges[0]).toEqual({
			start: { line: 5, column: 42 },
			end: { line: 5, column: 46 },
		})
	})

	it("should widen from a path's step to the whole path", () => {
		let source = [
			"implementation {",
			"\ttype Maker = { town: String }",
			"\ttype Product = { maker: Maker }",
			"\tconstant products: List<Product> = []",
			"\tconstant towns = products::map(.maker.town)",
			"}",
		].join("\n")

		let ranges = selectionRangesOf(source, { line: 5, column: 41 })

		expect(ranges[0]).toEqual({
			start: { line: 5, column: 40 },
			end: { line: 5, column: 44 },
		})
		expect(ranges[1]).toEqual({
			start: { line: 5, column: 33 },
			end: { line: 5, column: 44 },
		})
	})
})

// An arm's Position covers its whole `as … if …`, so it stands on the chain
// between what is written in it and the `define`. A Match Handler has no
// Position to give.
describe("Selection Ranges inside a define", () => {
	let source = [
		"implementation {",
		"\tfunction grade (_ score: Integer) -> String {",
		"\t\t<- define {",
		'\t\t\tas "A" if score::isGreaterThan(90)',
		'\t\t\tas "F" otherwise',
		"\t\t}",
		"\t}",
		"}",
	].join("\n")

	let arm = {
		start: { line: 4, column: 4 },
		end: { line: 4, column: 38 },
	}
	let block = {
		start: { line: 3, column: 6 },
		end: { line: 6, column: 4 },
	}

	it("should widen from a name in a condition to its arm and then the block", () => {
		let ranges = selectionRangesOf(source, { line: 4, column: 14 })
		let armIndex = ranges.findIndex(
			(range) =>
				range.start.line === arm.start.line &&
				range.start.column === arm.start.column,
		)
		let blockIndex = ranges.findIndex(
			(range) =>
				range.start.line === block.start.line &&
				range.start.column === block.start.column,
		)

		expect(ranges).toContainEqual(arm)
		expect(ranges).toContainEqual(block)
		// Innermost first, so the arm stands in front of the block it is
		// an arm of.
		expect(armIndex).toBeLessThan(blockIndex)
	})

	it("should hand out the otherwise arm as its own range", () => {
		expect(
			selectionRangesOf(source, { line: 5, column: 8 }),
		).toContainEqual({
			start: { line: 5, column: 4 },
			end: { line: 5, column: 20 },
		})
	})
})

// The operand is a span inside the Keyword's, so a selection widens from the
// call to the whole `complete …`, then to the Statement. A walk that missed the
// Keywords would jump from the call to the Statement.
describe("Selection Ranges around start and complete", () => {
	let source = [
		"implementation {",
		"\tfunction doubled(_ value: Integer) -> Future<Integer> {",
		"\t\t<- complete Async.deferred(() { <- value })",
		"\t}",
		"",
		"\tconstant answer = complete doubled(",
		"\t\t21,",
		"\t)",
		"}",
	].join("\n")

	it("should step from the call out through the Keyword", () => {
		let ranges = selectionRangesOf(source, { line: 6, column: 29 })

		expect(ranges.slice(0, 3)).toEqual([
			{
				start: { line: 6, column: 29 },
				end: { line: 6, column: 36 },
			},
			{
				start: { line: 6, column: 29 },
				end: { line: 8, column: 3 },
			},
			{
				start: { line: 6, column: 20 },
				end: { line: 8, column: 3 },
			},
		])
	})

	it("should reach an Argument written under the Keyword", () => {
		let ranges = selectionRangesOf(source, { line: 7, column: 3 })

		expect(ranges[0]).toEqual({
			start: { line: 7, column: 3 },
			end: { line: 7, column: 5 },
		})
	})
})

describe("Selection Ranges inside a Protocol-provided Method body", () => {
	it("should widen from a name in the body out through the Method", () => {
		let source = [
			"implementation {",
			"\tprotocol Ranked {",
			"\t\tisAbove(_ mark: Integer) -> Boolean",
			"",
			"\t\tisAtMost(_ mark: Integer) -> Boolean {",
			"\t\t\tconstant flipped = @::isAbove(mark)::negate()",
			"\t\t\t<- flipped",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 6, column: 34 })).toEqual([
			{ start: { line: 6, column: 34 }, end: { line: 6, column: 38 } },
			{ start: { line: 6, column: 23 }, end: { line: 6, column: 39 } },
			{ start: { line: 6, column: 23 }, end: { line: 6, column: 49 } },
			{ start: { line: 6, column: 4 }, end: { line: 6, column: 49 } },
			{ start: { line: 5, column: 11 }, end: { line: 8, column: 4 } },
			{ start: { line: 2, column: 2 }, end: { line: 9, column: 3 } },
			{ start: { line: 1, column: 1 }, end: { line: 10, column: 2 } },
		])
	})
})

describe("Selection Ranges inside a refused value", () => {
	it("should widen from a name in front of the brackets out through them", () => {
		let source = [
			"implementation {",
			"\tconstant primes = [2, 3, 5]",
			"\tconstant first = primes::reverse()[0]",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 3, column: 20 })).toEqual([
			{ start: { line: 3, column: 19 }, end: { line: 3, column: 25 } },
			{ start: { line: 3, column: 19 }, end: { line: 3, column: 36 } },
			{ start: { line: 3, column: 19 }, end: { line: 3, column: 39 } },
			{ start: { line: 3, column: 2 }, end: { line: 3, column: 39 } },
			{ start: { line: 1, column: 1 }, end: { line: 4, column: 2 } },
		])
	})
})

describe("Selection Ranges inside a refinement predicate", () => {
	it("should widen from an Argument out through the predicate's call", () => {
		let source = [
			"implementation {",
			"\ttype Positive = Integer where @::isGreaterThan(0)",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 2, column: 49 })).toEqual([
			{ start: { line: 2, column: 49 }, end: { line: 2, column: 50 } },
			{ start: { line: 2, column: 32 }, end: { line: 2, column: 51 } },
			{ start: { line: 2, column: 2 }, end: { line: 2, column: 51 } },
			{ start: { line: 1, column: 1 }, end: { line: 3, column: 2 } },
		])
	})
})

// Only the standard library may write an `overload function` block, but the
// Parser keeps the block it refuses.
describe("Selection Ranges inside an overload function block", () => {
	it("should widen from a name in a body out through its Function", () => {
		let source = [
			"implementation {",
			"\toverload function describe {",
			"\t\t(_ value: Integer) -> String {",
			'\t\t\t<- "integer"',
			"\t\t}",
			"",
			"\t\t(_ value: String) -> String {",
			"\t\t\t<- value::append(value)",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 8, column: 8 })).toEqual([
			{ start: { line: 8, column: 7 }, end: { line: 8, column: 12 } },
			{ start: { line: 8, column: 7 }, end: { line: 8, column: 27 } },
			{ start: { line: 8, column: 4 }, end: { line: 8, column: 27 } },
			{ start: { line: 7, column: 3 }, end: { line: 9, column: 4 } },
			{ start: { line: 2, column: 2 }, end: { line: 10, column: 3 } },
			{ start: { line: 1, column: 1 }, end: { line: 11, column: 2 } },
		])
	})
})

describe("Selection Ranges inside a native Method's default", () => {
	it("should widen from a name in the default out through the default", () => {
		let source = [
			"declarations {",
			"\tnamespace Text for String {",
			"\t\tslice(to end: Integer = @::length()) -> String",
			"\t}",
			"}",
		].join("\n")
		let { program } = parseWithDiagnostics(source, {
			allowDeclarationsHeader: true,
		})

		expect(findSelectionRanges(program, { line: 3, column: 27 })).toEqual([
			{ start: { line: 3, column: 27 }, end: { line: 3, column: 28 } },
			{ start: { line: 3, column: 27 }, end: { line: 3, column: 38 } },
			{ start: { line: 2, column: 2 }, end: { line: 4, column: 3 } },
			{ start: { line: 1, column: 1 }, end: { line: 5, column: 2 } },
		])
	})
})

describe("Selection Ranges inside a snapshot", () => {
	it("should widen from the recorded text out through the assertion", () => {
		let source = [
			"implementation {",
			"}",
			"tests {",
			'\ttest "spells a number" {',
			'\t\texpect 3::toString() matches snapshot "3"',
			"\t}",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 5, column: 42 })).toEqual([
			{ start: { line: 5, column: 41 }, end: { line: 5, column: 44 } },
			{ start: { line: 5, column: 3 }, end: { line: 5, column: 44 } },
			{ start: { line: 4, column: 2 }, end: { line: 6, column: 3 } },
			{ start: { line: 3, column: 1 }, end: { line: 7, column: 2 } },
		])
	})

	it("should widen from a stored snapshot's name out through the assertion", () => {
		let source = [
			"implementation {",
			"}",
			"tests {",
			'\ttest "spells a number" {',
			'\t\texpect 3::toString() matches snapshot from "the-number"',
			"\t}",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 5, column: 48 })).toEqual([
			{ start: { line: 5, column: 46 }, end: { line: 5, column: 58 } },
			{ start: { line: 5, column: 3 }, end: { line: 5, column: 58 } },
			{ start: { line: 4, column: 2 }, end: { line: 6, column: 3 } },
			{ start: { line: 3, column: 1 }, end: { line: 7, column: 2 } },
		])
	})
})

// An unclosed String swallows lines, and the Statements recovered after it
// share its last column. A chain must nest, so only the first one counts.
describe("Selection Ranges in a half-typed body", () => {
	it("should widen from the first Statement holding the cursor", () => {
		let source = [
			"implementation {",
			"\tfunction greet(count: Integer) -> String {",
			'\t\t<- "Hello, {co',
			"\t}",
			"",
			'\tTerminal.inspect(greet(first "Hello!", second "Hi"))',
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 6, column: 32 })).toEqual([
			{ start: { line: 3, column: 6 }, end: { line: 6, column: 32 } },
			{ start: { line: 3, column: 3 }, end: { line: 6, column: 32 } },
			{ start: { line: 2, column: 2 }, end: { line: 6, column: 51 } },
			{ start: { line: 1, column: 1 }, end: { line: 6, column: 51 } },
		])
	})
})

// Statements and Expressions are the levels of the chain. What stands between
// them, and is written inside one of them, widens to the level around it.
describe("Selection Ranges around names, Types and Matchers", () => {
	let source = [
		"implementation {",
		"\tchoice Holder {",
		"\t\tFull { amount: Integer },",
		"\t\tEmpty,",
		"\t}",
		"",
		"\tfunction weigh(_ holder: Holder) -> Integer {",
		"\t\tconstant total: Integer = 2",
		"\t\t<- match holder -> Integer {",
		"\t\t\tcase #Full(content) { <- content.amount::add(total) }",
		"\t\t\tcase #Empty { <- 0 }",
		"\t\t}",
		"\t}",
		"",
		"\tconstant label = match 3 -> String {",
		'\t\tcase 0 { <- "none" }',
		'\t\tcase Integer { <- "some" }',
		"\t}",
		"}",
	].join("\n")

	it("should give a declared name no range of its own", () => {
		expect(selectionRangesOf(source, { line: 8, column: 12 })[0]).toEqual({
			start: { line: 8, column: 3 },
			end: { line: 8, column: 30 },
		})
	})

	it("should give a Type annotation no range of its own", () => {
		expect(selectionRangesOf(source, { line: 8, column: 19 })[0]).toEqual({
			start: { line: 8, column: 3 },
			end: { line: 8, column: 30 },
		})
	})

	it("should give a Matcher's binding no range of its own", () => {
		expect(selectionRangesOf(source, { line: 10, column: 15 })[0]).toEqual({
			start: { line: 9, column: 6 },
			end: { line: 12, column: 4 },
		})
	})

	it("should give a literal Matcher's value no range of its own", () => {
		expect(selectionRangesOf(source, { line: 16, column: 8 })[0]).toEqual({
			start: { line: 15, column: 19 },
			end: { line: 18, column: 3 },
		})
	})
})

describe("Selection Ranges on a test's Modifier", () => {
	it("should widen from a Modifier's reason out through the test", () => {
		let source = [
			"implementation {",
			"}",
			"tests {",
			'\ttest "spells" skipped "waiting on the parser" {',
			"\t\texpect true",
			"\t}",
			"}",
		].join("\n")

		expect(selectionRangesOf(source, { line: 4, column: 30 })).toEqual([
			{ start: { line: 4, column: 24 }, end: { line: 4, column: 47 } },
			{ start: { line: 4, column: 2 }, end: { line: 6, column: 3 } },
			{ start: { line: 3, column: 1 }, end: { line: 7, column: 2 } },
		])
	})
})
