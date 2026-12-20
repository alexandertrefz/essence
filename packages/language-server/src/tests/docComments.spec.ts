import { describe, expect, it } from "bun:test"

import { enrich } from "@essence-lang/compiler/enricher"
import { parseWithDiagnostics } from "@essence-lang/compiler/parser"
import type { common } from "@essence-lang/interfaces"

import { findCompletions } from "../completion"
import { findHover } from "../hover"
import { findSignatureHelp } from "../signatureHelp"

function hover(source: string, cursor: common.Cursor) {
	let { program } = parseWithDiagnostics(source)
	let { program: enrichedProgram } = enrich(program)

	return findHover(enrichedProgram, cursor)
}

describe("Documentation Comments", () => {
	it("should attach a `///` block to the Function below it", () => {
		let source = [
			"implementation {",
			"\t/// Greets a subject by name.",
			"\t///",
			"\t/// Supports **markdown**.",
			"\tfunction greet (subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 5, column: 11 })?.documentation).toBe(
			"Greets a subject by name.\n\nSupports **markdown**.",
		)
	})

	it("should not treat an ordinary `//` Comment as Documentation", () => {
		let source = [
			"implementation {",
			"\t// a private note, not documentation",
			'\tconstant name = "Essence"',
			"}",
		].join("\n")

		expect(hover(source, { line: 3, column: 12 })?.documentation).toBeNull()
	})

	it("should not attach a block that a blank line separates", () => {
		let source = [
			"implementation {",
			"\t/// This documents nothing.",
			"",
			'\tconstant name = "Essence"',
			"}",
		].join("\n")

		expect(hover(source, { line: 4, column: 12 })?.documentation).toBeNull()
	})

	it("should document Constants, Types and Namespaces", () => {
		let source = [
			"implementation {",
			"\t/// The name this program greets.",
			'\tconstant name = "Essence"',
			"\t/// Anything that can be shown to a person.",
			"\ttype Showable = Integer | String",
			"\t/// Turns Integers into text.",
			"\tnamespace Stringify for Integer {",
			"\t\tstring() -> String {",
			'\t\t\t<- "one"',
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 3, column: 12 })?.documentation).toBe(
			"The name this program greets.",
		)
		expect(hover(source, { line: 5, column: 8 })?.documentation).toBe(
			"Anything that can be shown to a person.",
		)
		expect(hover(source, { line: 7, column: 12 })?.documentation).toBe(
			"Turns Integers into text.",
		)
	})

	it("should render `@param` and `@returns` into the Hover", () => {
		let source = [
			"implementation {",
			"\t/// Greets a subject.",
			"\t/// @param subject — who to greet",
			"\t/// @returns — the greeting",
			"\tfunction greet (subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 5, column: 11 })?.documentation).toBe(
			"Greets a subject.\n\n**subject** — who to greet\n\n**Returns** — the greeting",
		)
	})

	it("should show a positional Parameter under the name its body reads", () => {
		// The line is written `_`, the way the signature writes the
		// Parameter. What a reader is shown is the name the signature shows
		// next to it, since `_` names nothing on its own.
		let source = [
			"implementation {",
			"\t/// Greets a subject.",
			"\t/// @param _ — who to greet",
			"\tfunction greet (_ subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 4, column: 11 })?.documentation).toBe(
			"Greets a subject.\n\n**subject** — who to greet",
		)
	})

	it("should render a positionally matched Parameter under its label", () => {
		// The line names the internal name, which
		// `misnamed-documentation-parameter` reports. A tag documents the Parameter
		// at its position whatever it names, and a Hover shows the label.
		let source = [
			"implementation {",
			"\t/// Greets a subject.",
			"\t/// @param subject — who to greet",
			"\tfunction greet (to subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 4, column: 11 })?.documentation).toBe(
			"Greets a subject.\n\n**to** — who to greet",
		)
	})

	it("should match `@param` lines to Parameters by position", () => {
		let source = [
			"implementation {",
			"\t/// Joins two Strings.",
			"\t/// @param _ — the text to put first",
			"\t/// @param _ — the text to put after it",
			"\tfunction join (_ left: String, _ right: String) -> String {",
			"\t\t<- left::append(right)",
			"\t}",
			"\tjoin(",
			"}",
		].join("\n")

		let signature = findSignatureHelp(source, { line: 8, column: 7 })
			?.signatures[0]

		expect(signature?.parameters[0].documentation).toBe(
			"the text to put first",
		)
		expect(signature?.parameters[1].documentation).toBe(
			"the text to put after it",
		)
	})

	it("should show a `@param` next to the Parameter in Signature Help", () => {
		let source = [
			"implementation {",
			"\t/// Greets a subject.",
			"\t/// @param subject — who to greet",
			"\tfunction greet (subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"\tgreet(",
			"}",
		].join("\n")

		let signature = findSignatureHelp(source, { line: 7, column: 8 })
			?.signatures[0]

		// The tagged sections are lifted out of the description, since a
		// Parameter's text belongs next to the Parameter.
		expect(signature?.documentation).toBe("Greets a subject.")
		expect(signature?.parameters[0].documentation).toBe("who to greet")
	})

	it("should let a Parameter on its own line carry its own block", () => {
		let source = [
			"implementation {",
			"\tfunction greet (",
			"\t\t/// who to greet",
			"\t\tsubject: String,",
			"\t) -> String {",
			"\t\t<- subject",
			"\t}",
			"\tgreet(",
			"}",
		].join("\n")

		let signature = findSignatureHelp(source, { line: 8, column: 8 })
			?.signatures[0]

		expect(signature?.parameters[0].documentation).toBe("who to greet")
	})

	it("should not let the first Parameter claim the Function's own block", () => {
		let source = [
			"implementation {",
			"\t/// Greets a subject.",
			"\tfunction greet (subject: String) -> String {",
			"\t\t<- subject",
			"\t}",
			"\tgreet(",
			"}",
		].join("\n")

		let signature = findSignatureHelp(source, { line: 6, column: 8 })
			?.signatures[0]

		expect(signature?.documentation).toBe("Greets a subject.")
		expect(signature?.parameters[0].documentation).toBeNull()
	})

	it("should document each Overload separately, falling back to the set", () => {
		let source = [
			"implementation {",
			"\tnamespace Thing for Integer {",
			"\t\t/// Combines with another value.",
			"\t\toverload combine {",
			"\t\t\t/// Adds an Integer.",
			"\t\t\t(_ other: Integer) -> Integer {",
			"\t\t\t\t<- 42",
			"\t\t\t}",
			"\t\t\t(_ other: Integer, _ third: Integer) -> Integer {",
			"\t\t\t\t<- 42",
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"\t1::combine(",
			"}",
		].join("\n")

		let help = findSignatureHelp(source, { line: 14, column: 13 })

		expect(help?.signatures[0].documentation).toBe("Adds an Integer.")
		// The second Overload says nothing of its own, so what documents
		// the whole `overload` block applies to it.
		expect(help?.signatures[1].documentation).toBe(
			"Combines with another value.",
		)
	})

	it("should document a Namespace's static Property", () => {
		let source = [
			"implementation {",
			"\tnamespace Thing {",
			"\t\t/// The greeting used when nothing else fits.",
			'\t\tstatic fallback = "Hello, stranger!"',
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 4, column: 11 })?.documentation).toBe(
			"The greeting used when nothing else fits.",
		)
	})

	it("should document a Method where its name is declared", () => {
		let source = [
			"implementation {",
			"\tnamespace Stringify for Integer {",
			"\t\t/// Spells this Integer out as text.",
			"\t\ttext() -> String {",
			"\t\t\t<- @::toString()",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 4, column: 4 })?.documentation).toBe(
			"Spells this Integer out as text.",
		)
	})

	it("should carry Documentation on the builtin Namespaces", () => {
		let source = [
			"implementation {",
			'\tTerminal.inspect("a"::append("b"))',
			"}",
		].join("\n")

		expect(hover(source, { line: 2, column: 24 })?.documentation).toContain(
			"Joins another String onto the end of this one.",
		)

		// The Documentation is that of the entry the call reaches. A written `1`
		// proves it is above zero, and `namespace PositiveInteger` declares an
		// `add` of its own.
		let entry = findCompletions(
			["implementation {", "\t1::", "}"].join("\n"),
			{ line: 2, column: 5 },
		).find((completion) => completion.label === "add")

		expect(entry?.documentation).toContain(
			"Adds an Integer proven not to be negative to this PositiveInteger.",
		)
	})

	it("should show each `@example` as code under the rest", () => {
		let source = [
			"implementation {",
			"\t/// Doubles a number.",
			"\t///",
			"\t/// @example",
			"\t///   constant twice = double(2)",
			"\t///",
			"\t///   require twice::isGreaterThan(3) {",
			"\t///   \texpect twice::is(4)",
			"\t///   }",
			"\t///",
			"\t/// @returns — twice the number.",
			"\tfunction double(_ number: Integer) -> Integer {",
			"\t\t<- number::multiply(with 2)",
			"\t}",
			"}",
		].join("\n")

		expect(hover(source, { line: 12, column: 12 })?.documentation).toBe(
			[
				"Doubles a number.",
				"**Returns** — twice the number.",
				"**Example**",
				[
					"```essence",
					"constant twice = double(2)",
					"",
					"require twice::isGreaterThan(3) {",
					"\texpect twice::is(4)",
					"}",
					"```",
				].join("\n"),
			].join("\n\n"),
		)
	})

	it("should show several examples apart, inside a fence they can not close", () => {
		let source = [
			"implementation {",
			"\t/// @example",
			"\t///   expect one::is(1)",
			"\t/// @example",
			'\t///   constant fence = "```"',
			"\tconstant one = 1",
			"}",
		].join("\n")

		expect(hover(source, { line: 6, column: 12 })?.documentation).toBe(
			[
				"**Examples**",
				"```essence\nexpect one::is(1)\n```",
				'````essence\nconstant fence = "```"\n````',
			].join("\n\n"),
		)
	})

	describe("Links to the website", () => {
		let link = (name: string, page: string) =>
			`[\`${name}\` on essencelang.org](https://essencelang.org/docs/library/${page})`
		// The Hover at `|` in the one line of an implementation.
		let documentationAt = (line: string, before: Array<string> = []) =>
			hover(
				[
					"implementation {",
					...before,
					line.replace("|", ""),
					"}",
				].join("\n"),
				{ line: before.length + 2, column: line.indexOf("|") + 1 },
			)?.documentation ?? null

		it("should end a library member with its page, under its example", () => {
			let documentation = documentationAt(
				"constant lengths = List.of(integersFrom 1, through 3)::m|ap((n) { <- n })",
			)

			expect(documentation).toContain("**Example**\n\n```essence\n")
			expect(documentation).toEndWith(
				`\n\n${link("List::map", "list#map")}`,
			)
			expect(
				documentationAt(
					"constant range = List.o|f(integersFrom 1, through 3)",
				),
			).toEndWith(link("List.of", "list#of"))
		})

		it("should link a library Namespace, Protocol and Function", () => {
			expect(
				documentationAt(
					"constant range = Li|st.of(integersFrom 1, through 3)",
				),
			).toBe(link("List", "list"))
			expect(
				documentationAt(
					"namespace Size for Integer is Compa|rable { compare(to other: Integer) -> Ordering { <- #Same } }",
				),
			).toEndWith(link("Comparable", "protocols#Comparable"))
			expect(
				documentationAt(
					"constant sum = lo|op(from 1, through 3, startingWith 0, (n, sum) { <- sum::add(n) })",
				),
			).toEndWith(link("loop", "loop"))
		})

		it("should link a provided Method to the Protocol that wrote it", () => {
			expect(
				documentationAt("constant held = 5::cl|amp(between 1, and 3)"),
			).toEndWith(
				`Provided by \`Orderable\`.\n\n${link("Orderable", "protocols#Orderable")}`,
			)
		})

		it("should not link a declaration of the user's under a library name", () => {
			let clock = [
				"namespace Clock {",
				"\tstatic noon = 12",
				"\tstatic now() -> Integer { <- 12 }",
				"}",
			]

			expect(
				documentationAt("constant a = Cl|ock.now()", clock),
			).toBeNull()
			expect(
				documentationAt("constant a = Clock.no|w()", clock),
			).toBeNull()
			expect(
				documentationAt("constant a = Clock.no|on", clock),
			).toBeNull()
		})
	})
})
