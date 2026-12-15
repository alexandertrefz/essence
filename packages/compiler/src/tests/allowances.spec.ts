import { describe, expect, it } from "bun:test"

import type { common, parser } from "@essence-lang/interfaces"

import { analyseSource } from "../analysis"
import { parseDocument } from "../documents"

// A `//! code: reason` line takes the warnings it names off the element that
// starts next. See "Allowing a warning" in
// packages/compiler/src/parser/DEVELOPMENT.md.

type Reported = { code: string; line: number; message: string }

function reportedOf(source: string, tests = true): Array<Reported> {
	return analyseSource(source, undefined, { tests }).diagnostics.map(
		(diagnostic) => ({
			code: diagnostic.code,
			line: diagnostic.position?.start.line ?? 0,
			message: diagnostic.message,
		}),
	)
}

function codesOf(source: string, tests = true): Array<string> {
	return reportedOf(source, tests).map(({ code, line }) => `${line} ${code}`)
}

// One Function holding the body, from line 3 on, read by the Program.
function inBody(body: string): string {
	return `implementation {
	function run() -> Integer {
${body}
	}

	Terminal.inspect(run())
}`
}

describe("Allowances", () => {
	describe("a '//!' line", () => {
		it("takes a warning off the Statement that starts next", () => {
			expect(
				codesOf(
					inBody(`		//! unused-name: the draft is read next week
		constant draft = 1
		constant spare = 2

		<- 0`),
				),
			).toEqual(["5 unused-name"])
		})

		it("takes a warning off a Parameter", () => {
			expect(
				codesOf(`implementation {
	function run(
		//! unused-name: the next version reads it
		later: Integer,
		unread: Integer,
	) -> Integer {
		<- 0
	}

	Terminal.inspect(run(later 1, unread 2))
}`),
			).toEqual(["5 unused-name"])
		})

		it("takes a warning off a whole match arm, across its lines", () => {
			expect(
				codesOf(
					inBody(`		constant value: Optional<Integer> = #Value(1)

		<- match value {
			case #Value(inner) { <- inner }
			//! unreachable-case: kept while the rules settle
			case #Value(other) {
				<- other
			}
			case #Empty { <- 0 }
		}`),
				),
			).toEqual([])
		})

		it("names several codes, and reports the one that took nothing", () => {
			expect(
				reportedOf(
					inBody(`		//! unused-name, unused-result: the draft is read next week
		constant draft = 1

		<- 0`),
				),
			).toEqual([
				{
					code: "unused-allow",
					line: 3,
					message: "This '//!' line takes no 'unused-result' off",
				},
			])
		})

		it("leaves a warning of another code where it is", () => {
			expect(
				codesOf(
					inBody(`		//! unused-result: the wrong code
		constant draft = 1

		<- 0`),
				),
			).toEqual(["3 unused-allow", "4 unused-name"])
		})

		it("gives a warning to the innermost line that names it", () => {
			expect(
				codesOf(`implementation {
	//! unused-name: weight is priced from next quarter
	function shipping(for weight: Integer) -> Integer {
		//! unused-name: the surcharge returns in March
		constant surcharge = 2

		<- 5
	}

	Terminal.inspect(shipping(for 3))
}`),
			).toEqual([])
		})
	})

	describe("beside a '///' block", () => {
		let below = `implementation {
	/// Answers what shipping costs.
	///
	/// @param for the weight
	//! unused-name, missing-documentation-separator: priced from next quarter
	function shipping(for weight: Integer) -> Integer {
		<- 5
	}

	Terminal.inspect(shipping(for 3))
}`
		let above = `implementation {
	//! unused-name, missing-documentation-separator: priced from next quarter
	/// Answers what shipping costs.
	///
	/// @param for the weight
	function shipping(for weight: Integer) -> Integer {
		<- 5
	}

	Terminal.inspect(shipping(for 3))
}`

		function descriptionOf(source: string): string | undefined {
			let statement = parseDocument(source).program.implementation!
				.nodes[0] as parser.FunctionStatementNode

			return statement.value.documentation?.description
		}

		it("leaves the block documenting the declaration", () => {
			expect(descriptionOf(below)).toBe("Answers what shipping costs.")
			expect(descriptionOf(above)).toBe("Answers what shipping costs.")
		})

		it("covers the block's warnings on either side of it", () => {
			expect(codesOf(below)).toEqual([])
			expect(codesOf(above)).toEqual([])
		})
	})

	describe("an unused line", () => {
		it("is not judged while the Program has an Error", () => {
			// `unused-name` waits for a Program with no Error, so the line
			// would always look unused.
			expect(
				codesOf(
					inBody(`		//! unused-name: the draft is read next week
		constant draft = 1

		<- "zero"`),
				),
			).toEqual(["6 return-type-mismatch"])
		})

		it("is not judged inside tests that were not analysed", () => {
			let source = `implementation {
	Terminal.inspect(1)
}

tests {
	test "one" {
		//! unused-name: nothing to allow here
		constant used = 1

		require used::is(1)
	}
}`

			expect(codesOf(source, false)).toEqual([])
			expect(codesOf(source, true)).toEqual(["7 unused-allow"])
		})
	})

	describe("a line written wrong", () => {
		function errorsOf(body: string): Array<Reported> {
			return reportedOf(inBody(`${body}\n\n\t\t<- 0`)).filter(
				({ code }) => code !== "unused-name",
			)
		}

		it("refuses a note", () => {
			expect(errorsOf("\t\t//! a note\n\t\tconstant a = 1")).toEqual([
				{
					code: "malformed-allow",
					line: 3,
					message: "A '//!' line holds only the warnings it allows",
				},
			])
		})

		it("refuses a line that names no code", () => {
			expect(errorsOf("\t\t//!: a reason\n\t\tconstant a = 1")).toEqual([
				{
					code: "malformed-allow",
					line: 3,
					message: "This '//!' line names no warning",
				},
			])
		})

		it("refuses a line with no reason", () => {
			expect(errorsOf("\t\t//! unused-name\n\t\tconstant a = 1")).toEqual(
				[
					{
						code: "malformed-allow",
						line: 3,
						message: "This '//!' line gives no reason",
					},
				],
			)
		})

		it("refuses a code not spelled as one", () => {
			expect(
				errorsOf("\t\t//! unused name: a reason\n\t\tconstant a = 1"),
			).toEqual([
				{
					code: "malformed-allow",
					line: 3,
					message: "'unused name' is not written as a warning's code",
				},
			])
		})

		it("refuses a code that names no warning, with a suggestion", () => {
			let diagnostics = analyseSource(
				inBody(
					"\t\t//! unused-nam: a reason\n\t\tconstant a = 1\n\n\t\t<- a",
				),
				undefined,
				{ tests: true },
			).diagnostics

			expect(
				diagnostics.map(({ code, message, data, position }) => ({
					code,
					message,
					data,
					column: position?.start.column,
				})),
			).toEqual([
				{
					code: "unallowable-code",
					message: "'unused-nam' is not a warning a source can draw",
					data: { kind: "suggestion", suggestion: "unused-name" },
					column: 7,
				},
			])
		})

		it("refuses the code of an Error, which keeps its level", () => {
			expect(
				errorsOf(
					"\t\t//! return-type-mismatch: a reason\n\t\tconstant a = 1",
				).map(({ code }) => code),
			).toEqual(["unallowable-code"])
		})

		it("refuses a line with code before it", () => {
			expect(
				errorsOf("\t\tconstant a = 1 //! unused-name: a reason"),
			).toEqual([
				{
					code: "misplaced-allow",
					line: 3,
					message: "This '//!' line covers nothing",
				},
			])
		})

		it("refuses a line its block closes after", () => {
			let diagnostics: Array<common.Diagnostic> = analyseSource(
				inBody("\t\t<- 0\n\t\t//! unused-name: a reason"),
				undefined,
				{ tests: true },
			).diagnostics

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"misplaced-allow",
			])
		})

		it("refuses a line at the end of the input", () => {
			expect(
				codesOf(
					"implementation {\n\tTerminal.inspect(1)\n}\n//! unused-name: a reason",
				),
			).toEqual(["4 misplaced-allow"])
		})
	})
})
