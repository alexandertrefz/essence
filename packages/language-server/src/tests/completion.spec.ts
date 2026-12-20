import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { canonicalPath } from "@essence-lang/compiler/documents"
import { Lexer } from "@essence-lang/compiler/lexer"
import { parseWithDiagnostics } from "@essence-lang/compiler/parser"
import { lexer } from "@essence-lang/interfaces"

import { buildCallSnippet } from "../callSnippets"
import { findCompletions } from "../completion"
import { createWorkspace } from "../workspace"
import { isPostfix } from "./postfixEntries"

// Without what a `.` can write around the value before it, which
// `postfixCompletions.spec.ts` covers.
function labelsOf(source: string, cursor: { line: number; column: number }) {
	return findCompletions(source, cursor)
		.filter((entry) => !isPostfix(entry))
		.map((entry) => entry.label)
}

function entryFor(
	source: string,
	cursor: { line: number; column: number },
	label: string,
) {
	return findCompletions(source, cursor).find(
		(entry) => entry.label === label,
	)
}

function kindsOf(source: string, cursor: { line: number; column: number }) {
	return findCompletions(source, cursor).map((entry) => entry.kind)
}

function keywordsOf(source: string, cursor: { line: number; column: number }) {
	return findCompletions(source, cursor)
		.filter((entry) => entry.kind === "keyword")
		.map((entry) => entry.label)
}

// The source and the cursor of lines in which a `‸` marks the cursor.
function atMarker(lines: Array<string>) {
	let line = lines.findIndex((text) => text.includes("‸"))

	return {
		source: lines.join("\n").replace("‸", ""),
		cursor: { line: line + 1, column: lines[line]!.indexOf("‸") + 1 },
	}
}

describe("Completion", () => {
	// A dotted key names members of the value being updated, one level at a
	// time, so it is a reading of its own. See "Probes" in
	// packages/language-server/DEVELOPMENT.md.
	describe("Path keys", () => {
		const config = [
			"implementation {",
			"\ttype Tls = { enabled: Boolean }",
			"\ttype Server = { host: String, port: Integer, tls: Tls }",
			"\ttype Config = { name: String, server: Server }",
			"",
			"\tconstant config: Config = {",
			'\t\tname = "api",',
			'\t\tserver = { host = "h", port = 80, tls = { enabled = false } },',
			"\t}",
		]

		let after = (key: string) =>
			[...config, `\tconstant deep = { config with ${key} }`, "}"].join(
				"\n",
			)

		it("should list the members one step in", () => {
			expect(
				labelsOf(after("server."), { line: 10, column: 39 }),
			).toEqual(["host", "port", "tls"])
		})

		it("should list the members two steps in", () => {
			expect(
				labelsOf(after("server.tls."), { line: 10, column: 43 }),
			).toEqual(["enabled"])
		})

		it("should list them with a step already half typed", () => {
			expect(
				labelsOf(after("server.po"), { line: 10, column: 41 }),
			).toEqual(["host", "port", "tls"])
		})

		// Read as an ordinary member access, `server.` here would answer the
		// Constant's members, which have nothing to do with the update.
		it("should read the value updated rather than a name in Scope", () => {
			let source = [
				...config,
				"\tconstant server = { unrelated = 1 }",
				"\tconstant deep = { config with server. }",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 11, column: 39 })).toEqual([
				"host",
				"port",
				"tls",
			])
		})

		it("should list the members inside a braced descend", () => {
			let source = [
				...config,
				"\tconstant deep = { config with server.{ tls. } }",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 10, column: 45 })).toEqual([
				"enabled",
			])
		})

		it("should list the members a descend is about to open on", () => {
			let source = [
				...config,
				"\tconstant deep = { config with server. }",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 10, column: 39 })).toEqual([
				"host",
				"port",
				"tls",
			])
		})

		it("should leave an ordinary member access alone", () => {
			let source = [
				...config,
				"\tconstant port = config.server.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 10, column: 32 })).toEqual([
				"host",
				"port",
				"tls",
			])
		})

		// An Argument and a Case payload are merged into a default, so a path
		// key inside one reaches into the Parameter's or the Case's Record.
		describe("in a Literal merged into a default", () => {
			const connect = [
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
			]

			it("should list the members one step into an Argument", () => {
				let source = [
					...connect,
					"\tconstant deep = connect(using { server. })",
					"}",
				].join("\n")

				expect(labelsOf(source, { line: 19, column: 41 })).toEqual([
					"host",
					"port",
					"tls",
				])
			})

			it("should list the members two steps in", () => {
				let source = [
					...connect,
					"\tconstant deep = connect(using { server.tls. })",
					"}",
				].join("\n")

				expect(labelsOf(source, { line: 19, column: 45 })).toEqual([
					"enabled",
				])
			})

			it("should list the members inside a braced descend", () => {
				let source = [
					...connect,
					"\tconstant deep = connect(using { server.{ tls. } })",
					"}",
				].join("\n")

				expect(labelsOf(source, { line: 19, column: 47 })).toEqual([
					"enabled",
				])
			})

			it("should list the members one step into a payload", () => {
				let source = [
					"implementation {",
					"\ttype Limits = { calls: Integer, burst: Integer }",
					"",
					"\tchoice Fetch {",
					"\t\tGet { url: String, limits: Limits } = {",
					"\t\t\tlimits = { calls = 1, burst = 2 },",
					"\t\t},",
					"\t}",
					"",
					'\tconstant a: Fetch = #Get({ url = "/x", limits. })',
					"}",
				].join("\n")

				expect(labelsOf(source, { line: 10, column: 48 })).toEqual([
					"calls",
					"burst",
				])
			})
		})
	})

	describe("Record members", () => {
		it("should list members after a bare dot", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada", lastName = "Lovelace" }',
				"\tperson.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 3, column: 9 })).toEqual([
				"firstName",
				"lastName",
			])
		})

		it("should list members with a partial name already typed", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada", lastName = "Lovelace" }',
				"\tperson.fir",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 3, column: 12 })).toEqual([
				"firstName",
				"lastName",
			])
		})

		it("should work nested inside an open call", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada" }',
				"\tfunction show (value: String) -> String {",
				"\t\t<- value",
				"\t}",
				"\tshow(person.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 6, column: 14 })).toEqual([
				"firstName",
			])
		})

		// The head of an `if` closed with the brackets alone has no body, so the
		// Parser drops it with the member access. A further reading gives it one.
		it("should work in the head of an if", () => {
			let source = [
				"implementation {",
				"\tconstant cell = { alive = true, age = 3 }",
				"\tfunction check() -> Boolean {",
				"\t\tif cell.",
				"\t\t<- true",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 4, column: 11 })).toEqual([
				"alive",
				"age",
			])
		})

		it("should work in the head of an else if", () => {
			let source = [
				"implementation {",
				"\tconstant cell = { alive = true, age = 3 }",
				"\tif true {",
				"\t} else if cell.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 4, column: 17 })).toEqual([
				"alive",
				"age",
			])
		})

		// A `match` wants its return Type before its block, so its head
		// is a reading of its own.
		it("should work in the head of a match", () => {
			let source = [
				"implementation {",
				"\tconstant cell = { alive = true, age = 3 }",
				"\tconstant answer = match cell.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 3, column: 31 })).toEqual([
				"alive",
				"age",
			])
		})

		it("should work after a String holding an escaped quote", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada", lastName = "Lovelace" }',
				'\tconstant size = "5\\" screen"',
				"\tconstant names = [person.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 4, column: 27 })).toEqual([
				"firstName",
				"lastName",
			])
		})

		it("should carry the member's Type as detail", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada" }',
				"\tperson.",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 3, column: 9 })

			expect(entries[0]).toEqual({
				label: "firstName",
				kind: "member",
				detail: "String",
				tier: 2,
			})
		})
	})

	describe("Namespace static access", () => {
		it("should list Properties and Methods after a dot", () => {
			let source = [
				"implementation {",
				"\tnamespace Thing {",
				'\t\tstatic label = "hi"',
				"\t\tstatic show() -> String {",
				'\t\t\t<- "42"',
				"\t\t}",
				"\t}",
				"\tThing.",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 8, column: 8 })).toEqual([
				"label",
				"show",
			])
		})
	})

	describe("Methods after ::", () => {
		it("should list a builtin Type's Methods", () => {
			let source = ["implementation {", '\t"Hello"::', "}"].join("\n")

			let labels = labelsOf(source, { line: 2, column: 11 })

			expect(labels).toContain("append")
			expect(labels).toContain("isEmpty")
		})

		it("should union builtin and custom Namespace Methods for the same Type", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"\t42::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 7, column: 6 })

			expect(labels).toContain("string")
			expect(labels).toContain("add")
		})

		// A Protocol's provided Methods are Methods of every conformer. They are
		// offered beside the written ones, unless the Namespace wrote one of the
		// name.
		it("should list a Protocol's provided Methods beside the written ones", () => {
			let source = [
				"implementation {",
				"\tprotocol Shape {",
				"\t\tarea() -> Rational",
				"",
				"\t\tdescribe() -> String {",
				'\t\t\t<- "area {@::area()}"',
				"\t\t}",
				"\t}",
				"",
				"\ttype Square = { side: Rational }",
				"",
				"\tnamespace Squares for Square is Shape {",
				"\t\tarea() -> Rational {",
				"\t\t\t<- @.side",
				"\t\t}",
				"\t}",
				"",
				"\tconstant square: Square = { side = 3/1 }",
				"\tsquare::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 19, column: 10 })

			expect(labels).toContain("area")
			expect(labels).toContain("describe")
		})

		it("should list a provided Method inherited from an extended Protocol", () => {
			let source = [
				"implementation {",
				"\tprotocol Sized {",
				"\t\tsize() -> Integer",
				"",
				"\t\tisEmpty() -> Boolean {",
				"\t\t\t<- @::size()::is(0)",
				"\t\t}",
				"\t}",
				"",
				"\tprotocol Listed is Sized {",
				"\t\tfirst() -> Integer",
				"\t}",
				"",
				"\ttype Bag = { count: Integer }",
				"",
				"\tnamespace Bags for Bag is Listed {",
				"\t\tsize() -> Integer {",
				"\t\t\t<- @.count",
				"\t\t}",
				"",
				"\t\tfirst() -> Integer {",
				"\t\t\t<- 0",
				"\t\t}",
				"\t}",
				"",
				"\tconstant bag: Bag = { count = 2 }",
				"\tbag::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 27, column: 7 })

			expect(labels).toContain("size")
			expect(labels).toContain("first")
			expect(labels).toContain("isEmpty")
		})

		it("should offer the written Method where a Namespace overrode a provided one", () => {
			let source = [
				"implementation {",
				"\tprotocol Shape {",
				"\t\tarea() -> Rational",
				"",
				"\t\tdescribe() -> String {",
				'\t\t\t<- "area {@::area()}"',
				"\t\t}",
				"\t}",
				"",
				"\ttype Square = { side: Rational }",
				"",
				"\tnamespace Squares for Square is Shape {",
				"\t\tarea() -> Rational {",
				"\t\t\t<- @.side",
				"\t\t}",
				"",
				"\t\tdescribe() -> String {",
				'\t\t\t<- "a square"',
				"\t\t}",
				"\t}",
				"",
				"\tconstant square: Square = { side = 3/1 }",
				"\tsquare::",
				"}",
			].join("\n")

			let entries = findCompletions(source, {
				line: 23,
				column: 10,
			}).filter((entry) => entry.label === "describe")

			expect(entries.length).toBe(1)
		})

		it("should list the provided Methods of a bounded Type Parameter", () => {
			let source = [
				"implementation {",
				"\tprotocol Shape {",
				"\t\tarea() -> Rational",
				"",
				"\t\tdescribe() -> String {",
				'\t\t\t<- "area {@::area()}"',
				"\t\t}",
				"\t}",
				"",
				"\tfunction say<Item is Shape>(_ item: Item) -> String {",
				"\t\t<- item::",
				"\t}",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 11, column: 12 })

			expect(labels).toContain("area")
			expect(labels).toContain("describe")
		})

		it("should list a Protocol's Methods on an `any P` box", () => {
			let source = [
				"implementation {",
				"\tprotocol Shape {",
				"\t\tarea() -> Rational",
				"",
				"\t\tdescribe() -> String {",
				'\t\t\t<- "area {@::area()}"',
				"\t\t}",
				"\t}",
				"",
				"\tfunction say(_ item: any Shape) -> String {",
				"\t\t<- item::",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 11, column: 12 }).sort()).toEqual([
				"area",
				"describe",
			])
		})

		it("should list a Namespace's Methods `for any P` beside the Protocol's", () => {
			let source = [
				"implementation {",
				"\tprotocol Shape {",
				"\t\tarea() -> Integer",
				"\t}",
				"",
				"\tnamespace ShapeBoxes for any Shape {",
				"\t\tdoubled() -> Integer {",
				"\t\t\t<- @::area()::multiply(with 2)",
				"\t\t}",
				"\t}",
				"",
				"\tfunction say(_ item: any Shape) -> Integer {",
				"\t\t<- item::",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 13, column: 12 }).sort()).toEqual([
				"area",
				"doubled",
			])
		})

		// The nested `Sized` shadows the top-level one and is another
		// Protocol, so its bound reaches its own Methods and none of the other's.
		it("should list the Methods of a bound on a Protocol declared in a body", () => {
			let source = [
				"implementation {",
				"\tprotocol Sized {",
				"\t\tsize() -> Integer",
				"\t}",
				"",
				"\tfunction inner() -> Integer {",
				"\t\tprotocol Sized {",
				"\t\t\tcount() -> Integer",
				"\t\t}",
				"",
				"\t\tfunction gauge <Item is Sized>(_ item: Item) -> Integer {",
				"\t\t\t<- item::",
				"\t\t}",
				"",
				"\t\t<- 1",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 12, column: 13 })).toEqual([
				"count",
			])
		})

		it("should list the Methods of every bound a Type Parameter carries", () => {
			let source = [
				"implementation {",
				"\tprotocol Sized {",
				"\t\tsize() -> Integer",
				"\t}",
				"",
				"\tprotocol Named {",
				"\t\tname() -> String",
				"\t}",
				"",
				"\tfunction outer() -> Integer {",
				"\t\tfunction gauge<Item is Sized, is Named>(_ item: Item) -> Integer {",
				"\t\t\t<- item::",
				"\t\t}",
				"",
				"\t\t<- 1",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 12, column: 13 })).toEqual([
				"name",
				"size",
			])
		})

		// The builtin `for List<ItemType>` is listed first, but the call
		// dispatches to the narrower `for List<Integer>`, whose signature is
		// shown.
		it("should show the signature of the Namespace the call resolves to", () => {
			let source = [
				"implementation {",
				"\tnamespace IntegerTally for List<Integer> {",
				"\t\tfirstItem() -> Integer {",
				"\t\t\t<- 0",
				"\t\t}",
				"\t}",
				"\tconstant numbers: List<Integer> = [1, 2]",
				"\tnumbers::",
				"}",
			].join("\n")

			let entries = findCompletions(source, {
				line: 8,
				column: 11,
			}).filter((entry) => entry.label === "firstItem")

			expect(entries.map((entry) => entry.detail)).toEqual([
				"() -> Integer",
			])
		})

		it("should keep every Overload where no Namespace is more specific", () => {
			let source = [
				"implementation {",
				"\tconstant numbers: List<Integer> = [1, 2]",
				"\tnumbers::",
				"}",
			].join("\n")

			let entries = findCompletions(source, {
				line: 3,
				column: 11,
			}).filter((entry) => entry.label === "firstItem")

			expect(entries.map((entry) => entry.detail)).toEqual([
				"<ItemType>() -> Optional<ItemType>",
				"<ItemType>(where: (_: ItemType) -> Boolean) -> Optional<ItemType>",
				"<ItemType>(defaultingTo: lazy ItemType) -> ItemType",
				"<ItemType>(where: (_: ItemType) -> Boolean, defaultingTo: lazy ItemType) -> ItemType",
			])
		})

		// The Enricher refuses this call, since both Namespaces match a
		// `List<Unknown>` receiver. Completion still offers what either has,
		// since the receiver is undecided while it is typed.
		it("should still list Methods for an undecided receiver", () => {
			let source = [
				"implementation {",
				"\tnamespace FlatTag<ItemType> for List<ItemType> {",
				"\t\ttag() -> String {",
				'\t\t\t<- "flat"',
				"\t\t}",
				"\t}",
				"\tnamespace NestedTag<ItemType> for List<List<ItemType>> {",
				"\t\ttag() -> Integer {",
				"\t\t\t<- 1",
				"\t\t}",
				"\t}",
				"\tconstant items = []",
				"\titems::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 13, column: 9 })

			expect(labels).toContain("tag")
			expect(labels).toContain("isEmpty")
		})

		it("should see a Namespace declared after the cursor", () => {
			let source = [
				"implementation {",
				"\t42::",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 2, column: 6 })).toContain("string")
		})

		// The Choice derives these, so Completion mirrors that rule.
		it("should list a Choice's derived 'is' and 'isNot'", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"",
				"\tconstant red: Colour = #Red",
				"\tred::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 8, column: 7 })

			expect(labels).toContain("is")
			expect(labels).toContain("isNot")
		})

		// Printing is derived only where the Namespace declares `is Printable`,
		// and Completion mirrors that.
		it("should list a Choice's derived 'toString' where a Namespace declares 'is Printable'", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"",
				"\tnamespace Colour for Colour is Printable { }",
				"",
				"\tconstant red: Colour = #Red",
				"\tred::",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 10, column: 7 })).toContain(
				"toString",
			)
		})

		it("should not list 'toString' where no Namespace declares it Printable", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"",
				"\tconstant red: Colour = #Red",
				"\tred::",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 8, column: 7 })).not.toContain(
				"toString",
			)
		})

		it("should list a written 'is' once, not beside the derived one", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"",
				"\tnamespace Colour for Colour {",
				"\t\tis(_ other: Colour) -> Boolean {",
				"\t\t\t<- true",
				"\t\t}",
				"\t}",
				"",
				"\tconstant red: Colour = #Red",
				"\tred::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 14, column: 7 })

			expect(labels.filter((label) => label === "is")).toEqual(["is"])
		})

		it("should list Protocol Methods on a bounded Type Parameter", () => {
			let source = [
				"implementation {",
				"\tfunction describeValue <Value is Printable>(_ value: Value) -> String {",
				"\t\t<- value::",
				"\t}",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 3, column: 13 })

			expect(labels).toContain("toString")
		})

		it("should list a user Protocol's Methods on a bounded Type Parameter", () => {
			let source = [
				"implementation {",
				"\tprotocol Sizable {",
				"\t\tsize() -> Integer",
				"\t}",
				"\tfunction measure <Value is Sizable>(_ value: Value) -> Integer {",
				"\t\t<- value::",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 6, column: 13 })).toContain("size")
		})

		// No payload of `Pair` names `B`, so `Sames` answers no `Pair<Integer,
		// String>`, as the call would be refused. `Pair<Integer, Integer>` takes
		// it. See "Phantom Type Arguments" in
		// packages/compiler/src/enricher/DEVELOPMENT.md.
		it("should offer no Method whose target takes another phantom Type Argument", () => {
			let after = (receiver: string) =>
				atMarker([
					"implementation {",
					"\tchoice Pair<A, B> {",
					"\t\tLeft { a: A },",
					"\t\tNeither,",
					"\t}",
					"",
					"\tnamespace Sames<Item> for Pair<Item, Item> {",
					"\t\tsameLabel() -> String {",
					'\t\t\t<- "same"',
					"\t\t}",
					"\t}",
					"",
					`\tconstant p = ${receiver}`,
					"\tp::‸",
					"}",
				])
			let offered = (receiver: string) => {
				let { source, cursor } = after(receiver)

				return labelsOf(source, cursor)
			}

			expect(
				offered("Pair<Integer, String>#Left({ a = 1 })"),
			).not.toContain("sameLabel")
			expect(offered("Pair<Integer, Integer>#Left({ a = 1 })")).toContain(
				"sameLabel",
			)
		})

		it("should filter by an explicit Namespace specifier", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"\t42::<Stringify>",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 7, column: 18 })).toEqual([
				"string",
			])
		})

		// A written value proves what it can about itself where a Method is
		// looked up on it. `4::` offers the Methods of every Namespace the proof
		// reaches.
		describe("on a written receiver", () => {
			const evenInteger = [
				"implementation {",
				"	type Even = Integer where @::isEven()",
				"",
				"	namespace EvenInteger for Even {",
				"		halved() -> String {",
				'			<- "half"',
				"		}",
				"	}",
				"",
			]

			it("should offer a refined Namespace's Methods", () => {
				let source = [...evenInteger, "\t4::", "}"].join("\n")

				expect(labelsOf(source, { line: 10, column: 5 })).toContain(
					"halved",
				)
			})

			it("should withhold them from a receiver the proof misses", () => {
				let source = [...evenInteger, "\t3::", "}"].join("\n")

				expect(labelsOf(source, { line: 10, column: 5 })).not.toContain(
					"halved",
				)
			})

			it("should withhold them from a computed receiver", () => {
				let source = [
					...evenInteger,
					"\tconstant four = 2::add(2)",
					"\tfour::",
					"}",
				].join("\n")

				expect(labelsOf(source, { line: 11, column: 8 })).not.toContain(
					"halved",
				)
			})

			// The signature is the one the call reaches: the total entry
			// `namespace PositiveInteger` writes, not `Integer`'s.
			it("should describe the entry the proof reaches", () => {
				let source = ["implementation {", "\t4::", "}"].join("\n")

				expect(
					entryFor(source, { line: 2, column: 5 }, "squareRoot")
						?.detail,
				).toBe("(toPlaces?: NonNegativeInteger) -> PositiveRational")
			})

			// The receiver is a difference, since a sum of two written Integers
			// would carry a `PositiveInteger` proof here.
			it("should describe the base entry for a computed receiver", () => {
				let source = [
					"implementation {",
					"\tconstant four = 6::subtract(2)",
					"\tfour::",
					"}",
				].join("\n")

				expect(
					entryFor(source, { line: 3, column: 8 }, "squareRoot")
						?.detail,
				).toBe("(toPlaces?: NonNegativeInteger) -> Optional<Rational>")
			})
		})

		it("should not offer static Methods through ::", () => {
			let source = [
				"implementation {",
				"\tnamespace Thing {",
				"\t\tstatic create() -> Integer {",
				"\t\t\t<- 42",
				"\t\t}",
				"\t}",
				"\t1::",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 7, column: 4 })).not.toContain(
				"create",
			)
		})

		it("should strip Self from the displayed signature", () => {
			let source = ["implementation {", '\t"Hello"::', "}"].join("\n")

			let entries = findCompletions(source, { line: 2, column: 11 })
			let append = entries.find((entry) => entry.label === "append")

			expect(append?.detail).toBe("(_ String) -> String")
		})

		it("should offer only dispatchable Methods on a Union-typed receiver", () => {
			// Both members are Printable and Equatable, so `toString` and `is`
			// dispatch across the Union. `add` belongs to Integer alone.
			let source = [
				"implementation {",
				"\tconstant value: Integer | String = 5",
				"\tvalue::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 3, column: 9 })

			expect(labels).toContain("toString")
			expect(labels).toContain("is")
			expect(labels).not.toContain("add")
		})

		it("should offer member Methods on a Number receiver", () => {
			let source = [
				"implementation {",
				"\tconstant number: Number = 5",
				"\tnumber::",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 3, column: 10 })

			expect(labels).toContain("multiply")
			expect(labels).toContain("toString")
		})
	})

	describe("Scope completion", () => {
		it("should list names visible at the cursor, including builtins", () => {
			let source = [
				"implementation {",
				'\tconstant worldName = "World"',
				"\tfunction greet (subject: String) -> String {",
				"\t\t<- ",
				"\t}",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 4, column: 6 })

			expect(labels).toContain("subject")
			expect(labels).toContain("worldName")
			expect(labels).toContain("greet")
			expect(labels).toContain("Terminal")
		})

		it("should respect shadowing — the Parameter wins over the outer Constant", () => {
			let source = [
				"implementation {",
				"\tconstant value = 1",
				"\tfunction show (value: String) -> String {",
				"\t\t<- ",
				"\t}",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 4, column: 6 })
			let matches = entries.filter((entry) => entry.label === "value")

			expect(matches).toHaveLength(1)
			expect(matches[0].kind).toBe("parameter")
		})

		it("should switch to the Type space after a colon", () => {
			let source = [
				"implementation {",
				"\tconstant answer = 1",
				"\ttype Name = String",
				"\tconstant value: ",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 4, column: 18 })

			expect(labels).toContain("Name")
			expect(labels).toContain("String")
			expect(labels).not.toContain("answer")
		})

		it("should see a hoisted Function used before its declaration", () => {
			let source = [
				"implementation {",
				"\tconstant result = ",
				"\tfunction compute () -> Integer {",
				"\t\t<- 1",
				"\t}",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 2, column: 20 })).toContain(
				"compute",
			)
		})

		it("should not offer a Constant declared after the cursor", () => {
			let source = [
				"implementation {",
				"\tconstant early = 1",
				"",
				"\tconstant later = 2",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 3, column: 2 })

			expect(labels).toContain("early")
			expect(labels).not.toContain("later")
		})

		it("should not offer a Constant to its own value Expression", () => {
			let source = ["implementation {", "\tconstant value = ", "}"].join(
				"\n",
			)

			expect(labelsOf(source, { line: 2, column: 19 })).not.toContain(
				"value",
			)
		})

		it("should fall through to an outer name the inner one will shadow", () => {
			let source = [
				"implementation {",
				"\tconstant value = 1",
				"\tfunction show () -> Integer {",
				"",
				"\t\tconstant value = 2",
				"\t\t<- value",
				"\t}",
				"}",
			].join("\n")

			// The inner `value` is not declared yet, so the outer one is
			// what resolves here.
			expect(labelsOf(source, { line: 4, column: 3 })).toContain("value")
		})
	})

	describe("Case completion after #", () => {
		let boxChoice = [
			"implementation {",
			"\tchoice Box<Value> {",
			"\t\tHolding { value: Value },",
			"\t\tEmpty,",
			"\t}",
		]

		it("should offer an applied Choice's Cases with instantiated payloads under an annotation", () => {
			let source = [
				...boxChoice,
				"\tconstant b: Box<Integer> = #",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 6, column: 30 })

			expect(entries.map((entry) => [entry.label, entry.detail])).toEqual(
				[
					["Holding", "Box<Integer>#Holding { value: Integer }"],
					["Empty", "Box<Integer>#Empty"],
				],
			)
			expect(entries.every((entry) => entry.kind === "case")).toBe(true)
		})

		it("should complete a partially typed Case name, still instantiated", () => {
			let source = [
				...boxChoice,
				"\tconstant b: Box<Integer> = #Ho",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 6, column: 32 })

			expect(entries.map((entry) => entry.label)).toContain("Holding")
			expect(
				entries.find((entry) => entry.label === "Holding")?.detail,
			).toBe("Box<Integer>#Holding { value: Integer }")
		})

		// With no expectation the scan mirrors `findCaseTypesInScope`. A generic
		// Choice offers its Cases with their payloads abstract.
		it("should offer a generic Choice's Cases for a bare # with no expectation", () => {
			let source = [...boxChoice, "\tconstant b = #", "}"].join("\n")

			let entries = findCompletions(source, { line: 6, column: 16 })

			expect(entries.map((entry) => [entry.label, entry.detail])).toEqual(
				[
					["Holding", "Box#Holding { value: Value }"],
					["Empty", "Box#Empty"],
				],
			)
		})

		it("should narrow to one Choice after a written prefix", () => {
			let source = [
				"implementation {",
				"\tchoice Box<Value> {",
				"\t\tHolding { value: Value },",
				"\t\tEmpty,",
				"\t}",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"\tconstant b = Colour#",
				"}",
			].join("\n")

			expect(
				findCompletions(source, { line: 10, column: 22 }).map(
					(entry) => entry.label,
				),
			).toEqual(["Red", "Green"])
		})

		it("should preselect the first Case once an expectation names one Choice", () => {
			let source = [
				...boxChoice,
				"\tconstant b: Box<Integer> = #",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 6, column: 30 })

			expect(entries.map((entry) => entry.preselect)).toEqual([
				true,
				false,
			])
		})

		// A scan over every Choice in scope has no basis for a preselection.
		it("should preselect nothing for a bare # with no expectation", () => {
			let source = [...boxChoice, "\tconstant b = #", "}"].join("\n")

			expect(
				findCompletions(source, { line: 6, column: 16 }).some(
					(entry) => entry.preselect,
				),
			).toBe(false)
		})

		it("should offer Cases from every Choice in scope for a bare #", () => {
			let source = [
				"implementation {",
				"\tchoice Box<Value> {",
				"\t\tHolding { value: Value },",
				"\t\tEmpty,",
				"\t}",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"\tconstant b = #",
				"}",
			].join("\n")

			let labels = findCompletions(source, { line: 10, column: 16 }).map(
				(entry) => entry.label,
			)

			expect(labels).toContain("Holding")
			expect(labels).toContain("Red")
			expect(labels).toContain("Green")
		})

		it("should instantiate a non-generic Choice's Cases too", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"\tconstant c: Colour = #",
				"}",
			].join("\n")

			expect(
				findCompletions(source, { line: 6, column: 24 }).map(
					(entry) => entry.label,
				),
			).toEqual(["Red", "Green"])
		})

		// A Guard is an ordinary Expression, so the Argument pins the Choice
		// down. `Shape` is in scope and stays out of the list.
		it("should narrow to the expected Choice inside a Match Guard", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"\tchoice Shape {",
				"\t\tCircle,",
				"\t\tSquare,",
				"\t}",
				"",
				"\tfunction isRed (_ colour: Colour) -> Boolean {",
				"\t\t<- match colour -> Boolean {",
				"\t\t\tcase #Red { <- true }",
				"\t\t\tcase _    { <- false }",
				"\t\t}",
				"\t}",
				"",
				"\tconstant amount: Integer | String = 4",
				"\tconstant label = match amount -> String {",
				'\t\tcase Integer where isRed(#) { <- "red" }',
				'\t\tcase Integer { <- "other" }',
				"\t\tcase String { <- @ }",
				"\t}",
				"}",
			].join("\n")

			expect(
				findCompletions(source, { line: 20, column: 29 }).map(
					(entry) => entry.label,
				),
			).toEqual(["Red", "Green"])
		})
	})

	describe("Argument labels", () => {
		it("should offer the callee's Parameter labels inside a call", () => {
			let source = [
				"implementation {",
				"\tfunction greet (subject: String) -> String {",
				"\t\t<- subject",
				"\t}",
				"\tgreet()",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 5, column: 8 })
			let label = entries.find((entry) => entry.label === "subject")

			expect(label?.kind).toBe("label")
			expect(label?.detail).toBe("String")
		})

		it("should still offer the names in Scope alongside the labels", () => {
			let source = [
				"implementation {",
				"\tfunction greet (subject: String) -> String {",
				"\t\t<- subject",
				"\t}",
				'\tconstant worldName = "World"',
				"\tgreet()",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 6, column: 8 })).toContain(
				"worldName",
			)
		})

		it("should not offer a label that is already used at the call site", () => {
			let source = [
				"implementation {",
				"\tfunction pair (first: Integer, second: Integer) -> Integer {",
				"\t\t<- first",
				"\t}",
				"\tpair(first 1, )",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 5, column: 16 })

			expect(labels).toContain("second")
			expect(labels).not.toContain("first")
		})

		it("should not offer labels for a label-less Parameter", () => {
			let source = [
				"implementation {",
				"\tfunction show (_ value: Integer) -> Integer {",
				"\t\t<- value",
				"\t}",
				"\tshow()",
				"}",
			].join("\n")

			expect(
				findCompletions(source, { line: 5, column: 7 }).some(
					(entry) => entry.kind === "label",
				),
			).toBe(false)
		})
	})

	describe("Record literal members", () => {
		it("should offer the members of the annotated Record Type", () => {
			let source = [
				"implementation {",
				"\ttype Person = { firstName: String, lastName: String }",
				"\tconstant person: Person = {  }",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 3, column: 29 })
			let member = entries.find((entry) => entry.label === "firstName")

			expect(member?.kind).toBe("member")
			expect(member?.detail).toBe("String")
			expect(entries.map((entry) => entry.label)).toContain("lastName")
		})

		it("should not offer a member that is already written", () => {
			let source = [
				"implementation {",
				"\ttype Person = { firstName: String, lastName: String }",
				'\tconstant person: Person = { firstName = "Ada",  }',
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 3, column: 48 })

			expect(labels).toContain("lastName")
			expect(labels).not.toContain("firstName")
		})

		it("should offer members for a Record passed as an Argument", () => {
			let source = [
				"implementation {",
				"\ttype Person = { firstName: String }",
				"\tfunction show (_ person: Person) -> String {",
				"\t\t<- person.firstName",
				"\t}",
				"\tshow({  })",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 6, column: 9 })).toContain(
				"firstName",
			)
		})
	})

	// A member and a binding of the same name are one offer, since a bare name
	// in a Record Literal is the whole member. The offer says so.
	describe("Record literal members that a binding can fill", () => {
		it("says a member can be written as its name alone", () => {
			let source = [
				"implementation {",
				"\ttype Person = { firstName: String, lastName: String }",
				'\tconstant firstName = "Ada"',
				"\tconstant person: Person = {  }",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 4, column: 29 })

			expect(
				entries.find((entry) => entry.label === "firstName")?.detail,
			).toBe("String (or 'firstName' alone)")
			expect(
				entries.find(
					(entry) =>
						entry.label === "lastName" && entry.kind === "member",
				)?.detail,
			).toBe("String")
		})

		it("offers the member exactly once", () => {
			let source = [
				"implementation {",
				"\ttype Person = { firstName: String }",
				'\tconstant firstName = "Ada"',
				"\tconstant person: Person = {  }",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 4, column: 29 })

			expect(
				entries.filter(
					(entry) =>
						entry.label === "firstName" && entry.kind === "member",
				),
			).toHaveLength(1)
		})

		// The shorthand does not reach an update's key list, where a bare key
		// such as `firstName` in `{ base with lastName = "M", firstName }` is
		// refused. The list's span ends at its last value, so the reading with
		// the document's tail recovers the cursor.
		it("says nothing of the sort inside an update's key list", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada", lastName = "L" }',
				'\tconstant firstName = "Grace"',
				'\tconstant renamed = { person with lastName = "M", first }',
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 4, column: 55 })

			expect(
				entries.find(
					(entry) =>
						entry.label === "firstName" && entry.kind === "member",
				)?.detail,
			).toBe("String")
		})

		// The braced right-hand side is a Record Literal, and its members come
		// from the left side's Type.
		it("offers the left side's members inside a braced right-hand side", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada", lastName = "L" }',
				'\tconstant firstName = "Grace"',
				"\tconstant renamed = { person with {  } }",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 4, column: 37 })

			expect(
				entries.find((entry) => entry.label === "firstName")?.detail,
			).toBe("String (or 'firstName' alone)")
			expect(entries.map((entry) => entry.label)).toContain("lastName")
		})
	})

	describe("Namespace specifiers after ::<", () => {
		it("should offer Namespaces matching the receiver, not Types", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"\t42::<",
				"}",
			].join("\n")

			let entries = findCompletions(source, { line: 7, column: 7 })

			expect(entries.map((entry) => entry.label)).toContain("Stringify")
			expect(entries.every((entry) => entry.kind === "namespace")).toBe(
				true,
			)
		})

		it("should offer Namespaces with a partial specifier typed", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"\t42::<Str",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 7, column: 10 })).toContain(
				"Stringify",
			)
		})

		it("should not offer a Namespace whose target Type does not match", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				'\t"text"::<',
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 7, column: 11 })).not.toContain(
				"Stringify",
			)
		})
	})

	describe("Call snippets", () => {
		let thing = [
			"implementation {",
			"\tnamespace Thing {",
			"\t\tstatic create() -> Integer {",
			"\t\t\t<- 42",
			"\t\t}",
			"\t\tstatic greet(subject: String) -> String {",
			"\t\t\t<- subject",
			"\t\t}",
			"\t\tstatic show(_ value: Integer) -> Integer {",
			"\t\t\t<- value",
			"\t\t}",
			"\t\tstatic pair(_ first: Integer, and second: Integer) -> Integer {",
			"\t\t\t<- first",
			"\t\t}",
			"\t}",
			"\tThing.",
			"}",
		].join("\n")
		let afterThing = { line: 16, column: 8 }

		it("should write a labelled Parameter's label and leave its value a tabstop", () => {
			expect(entryFor(thing, afterThing, "greet")?.snippet).toBe(
				"greet(subject ${1})",
			)
		})

		it("should write a label-less Parameter as a bare tabstop", () => {
			expect(entryFor(thing, afterThing, "show")?.snippet).toBe(
				"show(${1})",
			)
		})

		it("should write a mixed Parameter list", () => {
			expect(entryFor(thing, afterThing, "pair")?.snippet).toBe(
				"pair(${1}, and ${2})",
			)
		})

		it("should write bare parentheses for a callable without Parameters", () => {
			expect(entryFor(thing, afterThing, "create")?.snippet).toBe(
				"create()",
			)
		})

		// Through the Namespace the receiver is the first Argument, so the Self
		// Parameter a `::` call never writes is written here. A provided Method is
		// never offered through the Namespace spelling.
		it("should keep the receiver Parameter when a Method is reached through the Namespace", () => {
			let source = ["implementation {", "\tNumber.", "}"].join("\n")

			expect(
				entryFor(source, { line: 2, column: 9 }, "compare")?.snippet,
			).toBe("compare(${1}, to ${2})")
		})

		it("should strip the receiver Parameter for the same Method through ::", () => {
			let source = ["implementation {", "\t5::", "}"].join("\n")

			expect(
				entryFor(source, { line: 2, column: 5 }, "compare")?.snippet,
			).toBe("compare(to ${1})")
		})

		it("should write the labels of a Function in Scope", () => {
			let source = [
				"implementation {",
				"\tfunction greet (subject: String) -> String {",
				"\t\t<- subject",
				"\t}",
				"\t",
				"}",
			].join("\n")

			expect(entryFor(source, { line: 5, column: 2 }, "greet")).toEqual({
				label: "greet",
				kind: "function",
				detail: "(subject: String) -> String",
				documentation: null,
				snippet: "greet(subject ${1})",
				labelDetail: null,
				tier: 3,
			})
		})

		// A Constant holding a Function is as often passed on as called, so
		// nothing is inserted for it.
		it("should not write a call for a Constant holding a Function", () => {
			let source = [
				"implementation {",
				"\tconstant greet = (subject: String) -> String {",
				"\t\t<- subject",
				"\t}",
				"\t",
				"}",
			].join("\n")

			expect(
				entryFor(source, { line: 5, column: 2 }, "greet")?.snippet,
			).toBe(null)
		})

		// A trailing run of omittable Parameters is left out of the snippet. One
		// with a required Parameter after it stays, or the tabstops would land in
		// the wrong places.
		it("should leave a trailing default out of the snippet", () => {
			expect(
				buildCallSnippet("scaled", {
					generics: [],
					parameterTypes: [
						{ name: null, type: { kind: "Integer" } },
						{
							name: "by",
							type: { kind: "Integer" },
							hasDefault: true,
						},
					],
					returnType: { kind: "Integer" },
				}),
			).toBe("scaled(${1})")
		})

		it("should keep a default a required Parameter follows", () => {
			expect(
				buildCallSnippet("cut", {
					generics: [],
					parameterTypes: [
						{
							name: "from",
							type: { kind: "Integer" },
							hasDefault: true,
						},
						{ name: "to", type: { kind: "Integer" } },
					],
					returnType: { kind: "Integer" },
				}),
			).toBe("cut(from ${1}, to ${2})")
		})

		it("should escape the snippet syntax a name could contain", () => {
			expect(
				buildCallSnippet("call", {
					generics: [],
					parameterTypes: [
						{ name: "with$}", type: { kind: "String" } },
					],
					returnType: { kind: "String" },
				}),
			).toBe("call(with\\$\\} ${1})")
		})

		describe("Overloads", () => {
			let shout = [
				"implementation {",
				"\tnamespace Shout for String {",
				"\t\toverload twice {",
				"\t\t\t() -> String {",
				"\t\t\t\t<- @",
				"\t\t\t}",
				"",
				"\t\t\t(with separator: String) -> String {",
				"\t\t\t\t<- @",
				"\t\t\t}",
				"\t\t}",
				"\t}",
				'\t"hi"::',
				"}",
			].join("\n")

			it("should offer one item per Overload, each with its own snippet", () => {
				let entries = findCompletions(shout, {
					line: 13,
					column: 8,
				}).filter((entry) => entry.label === "twice")

				expect(entries.map((entry) => entry.snippet)).toEqual([
					"twice()",
					"twice(with ${1})",
				])
			})

			// The label is the same, since the Editor filters on what was typed,
			// so the signature tail tells them apart.
			it("should tell the Overloads apart by their signature tails", () => {
				let entries = findCompletions(shout, {
					line: 13,
					column: 8,
				}).filter((entry) => entry.label === "twice")

				expect(entries.map((entry) => entry.labelDetail)).toEqual([
					"() -> String",
					"(with: String) -> String",
				])
			})

			it("should leave a Method with one signature without a label detail", () => {
				expect(entryFor(thing, afterThing, "greet")?.labelDetail).toBe(
					null,
				)
			})
		})
	})

	describe("Keywords", () => {
		it("should offer the Statement Keywords at the start of a Statement", () => {
			let source = ["implementation {", "\t", "}"].join("\n")

			let keywords = keywordsOf(source, { line: 2, column: 2 })

			expect(keywords).toContain("constant")
			expect(keywords).toContain("function")
			expect(keywords).toContain("match")
			expect(keywords).not.toContain("true")
		})

		it("should offer the Expression Keywords inside an Expression", () => {
			let source = ["implementation {", "\tconstant value = ", "}"].join(
				"\n",
			)

			expect(keywordsOf(source, { line: 2, column: 19 })).toEqual([
				"match",
				"define",
				"start",
				"complete",
				"true",
				"false",
			])
		})

		// Accepted, a word the Lexer reads as a name would be an unknown name. A
		// Keyword the Parser refuses would be reported where it stands.
		it("should offer only Keywords the Parser starts an Expression with", () => {
			let head = "\tconstant value = "
			let source = ["implementation {", head, "}"].join("\n")

			let unparsed = keywordsOf(source, {
				line: 2,
				column: head.length + 1,
			}).filter((keyword) => {
				let reader = new Lexer()

				reader.reset(keyword)

				let refused = parseWithDiagnostics(
					["implementation {", head + keyword, "}"].join("\n"),
				).diagnostics.some(
					(diagnostic) =>
						diagnostic.position?.start.line === 2 &&
						diagnostic.position.start.column === head.length + 1,
				)

				return (
					reader.next()?.type === lexer.TokenType.Identifier ||
					refused
				)
			})

			expect(unparsed).toEqual([])
		})

		// Both asynchrony words are legal at the head of a Statement, though the
		// Statement parser does not dispatch on either, so they are offered
		// there.
		it("should offer both asynchrony Keywords at the start of a Statement", () => {
			let source = ["implementation {", "\t", "}"].join("\n")

			let keywords = keywordsOf(source, { line: 2, column: 2 })

			expect(keywords).toContain("start")
			expect(keywords).toContain("complete")
		})

		// `as` and `otherwise` continue a `define` arm rather than start an
		// Expression, so `expressionKeywords` leaves them out.
		it("should not offer the words a define arm is continued with", () => {
			let source = ["implementation {", "\tconstant value = ", "}"].join(
				"\n",
			)

			let keywords = keywordsOf(source, { line: 2, column: 19 })

			expect(keywords).not.toContain("as")
			expect(keywords).not.toContain("otherwise")
		})

		it("should not offer Keywords after a dot", () => {
			let source = [
				"implementation {",
				'\tconstant person = { firstName = "Ada" }',
				"\tperson.",
				"}",
			].join("\n")

			expect(kindsOf(source, { line: 3, column: 9 })).not.toContain(
				"keyword",
			)
		})

		it("should not offer Keywords after ::", () => {
			let source = ["implementation {", '\t"Hello"::', "}"].join("\n")

			expect(kindsOf(source, { line: 2, column: 11 })).not.toContain(
				"keyword",
			)
		})

		it("should not offer Keywords after #", () => {
			let source = [
				"implementation {",
				"\tchoice Colour {",
				"\t\tRed,",
				"\t\tGreen,",
				"\t}",
				"\tconstant c: Colour = #",
				"}",
			].join("\n")

			expect(kindsOf(source, { line: 6, column: 24 })).not.toContain(
				"keyword",
			)
		})

		// No Keyword names a Type, so the Type space offers none.
		it("should not offer Keywords in the Type space", () => {
			let source = ["implementation {", "\tconstant value: ", "}"].join(
				"\n",
			)

			expect(keywordsOf(source, { line: 2, column: 18 })).toEqual([])
		})
	})

	describe("The Type space", () => {
		it("should switch after a conformance clause's 'is'", () => {
			let source = [
				"implementation {",
				"\tconstant answer = 1",
				"\ttype Name = String",
				"\tnamespace Thing for Integer is ",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 4, column: 33 })

			expect(labels).toContain("Printable")
			expect(labels).not.toContain("answer")
		})

		it("should switch after a Generic bound's 'is'", () => {
			let source = [
				"implementation {",
				"\tfunction show <Value is ",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 2, column: 32 })).toContain(
				"Printable",
			)
		})

		// `parseType` is the only place the Parser consumes a Pipe, so
		// one can never mean anything but a Union.
		it("should switch after a Union's pipe", () => {
			let source = [
				"implementation {",
				"\tconstant answer = 1",
				"\ttype Name = String",
				"\tconstant value: Integer | ",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 4, column: 28 })

			expect(labels).toContain("Name")
			expect(labels).not.toContain("answer")
		})

		it("should switch after a comma inside a Generic Argument list", () => {
			let source = [
				"implementation {",
				"\tconstant answer = 1",
				"\ttype Name = String",
				"\tconstant pair: Dictionary<String, ",
				"}",
			].join("\n")

			let labels = labelsOf(source, { line: 4, column: 36 })

			expect(labels).toContain("Name")
			expect(labels).not.toContain("answer")
		})

		it("should stay in the value space after a comma inside an Argument list", () => {
			let source = [
				"implementation {",
				"\tfunction pair (first: Integer, second: Integer) -> Integer {",
				"\t\t<- first",
				"\t}",
				"\tpair(first 1, ",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 5, column: 16 })).toContain(
				"Terminal",
			)
		})

		// Comments and Strings are blanked before the text is read, or the
		// `is` of a sentence would switch spaces.
		it("should ignore an 'is' written inside a Comment", () => {
			let source = [
				"implementation {",
				"\tconstant value = 1 // which is ",
				"\t",
				"}",
			].join("\n")

			expect(labelsOf(source, { line: 3, column: 2 })).toContain(
				"Terminal",
			)
		})
	})

	describe("Scope entry detail and documentation", () => {
		it("should carry a Constant's Type and its /// description", () => {
			let source = [
				"implementation {",
				"\t/// The name of the world.",
				'\tconstant worldName = "World"',
				"\t",
				"}",
			].join("\n")

			expect(
				entryFor(source, { line: 4, column: 2 }, "worldName"),
			).toEqual({
				label: "worldName",
				kind: "constant",
				detail: "String",
				documentation: "The name of the world.",
				snippet: null,
				labelDetail: null,
				tier: 3,
			})
		})

		it("should carry a Parameter's Type and its @param text", () => {
			let source = [
				"implementation {",
				"\t/// Greets someone.",
				"\t///",
				"\t/// @param subject — who to greet",
				"\tfunction greet (subject: String) -> String {",
				"\t\t<- ",
				"\t}",
				"}",
			].join("\n")

			let entry = entryFor(source, { line: 6, column: 6 }, "subject")

			expect(entry?.kind).toBe("parameter")
			expect(entry?.detail).toBe("String")
			expect(entry?.documentation).toBe("who to greet")
		})

		// A Namespace prints as its own name, which the label already says, so
		// the detail shows its target Type.
		it("should carry a Namespace's target Type", () => {
			let source = [
				"implementation {",
				"\tnamespace Stringify for Integer {",
				"\t\tstring() -> String {",
				'\t\t\t<- "one"',
				"\t\t}",
				"\t}",
				"\t",
				"}",
			].join("\n")

			expect(
				entryFor(source, { line: 7, column: 2 }, "Stringify")?.detail,
			).toBe("for Integer")
		})

		it("should carry a Type Alias's aliased Type", () => {
			let source = [
				"implementation {",
				"\ttype Name = String",
				"\tconstant value: ",
				"}",
			].join("\n")

			expect(
				entryFor(source, { line: 3, column: 18 }, "Name")?.detail,
			).toBe("String")
		})

		// A Namespace Type keeps only each Property's Type, so a
		// Property's `///` block has to be read off the declaration itself.
		it("should carry a Namespace Property's /// description", () => {
			let source = [
				"implementation {",
				"\tnamespace Thing {",
				"\t\t/// What to greet with.",
				'\t\tstatic label = "hi"',
				"\t}",
				"\tThing.",
				"}",
			].join("\n")

			let entry = entryFor(source, { line: 6, column: 8 }, "label")

			expect(entry?.kind).toBe("property")
			expect(entry?.documentation).toBe("What to greet with.")
		})
	})

	describe("Sorting tiers", () => {
		let source = [
			"implementation {",
			'\tconstant worldName = "World"',
			"\tfunction greet (subject: String) -> String {",
			"\t\t<- ",
			"\t}",
			"}",
		].join("\n")
		let inBody = { line: 4, column: 6 }

		it("should rank a Parameter above a top level Declaration above a builtin", () => {
			expect(entryFor(source, inBody, "subject")?.tier).toBe(1)
			expect(entryFor(source, inBody, "worldName")?.tier).toBe(3)
			expect(entryFor(source, inBody, "greet")?.tier).toBe(3)
			expect(entryFor(source, inBody, "Terminal")?.tier).toBe(4)
		})

		it("should rank Keywords last", () => {
			expect(entryFor(source, inBody, "match")?.tier).toBe(5)
		})

		it("should rank a Method beside the Scope it was reached through", () => {
			let receiver = ["implementation {", '\t"Hello"::', "}"].join("\n")

			expect(
				entryFor(receiver, { line: 2, column: 11 }, "append")?.tier,
			).toBe(2)
		})
	})
})

// A source declaration is enriched into the builtin Scope, and
// `builtinMemberOrder` keeps the table's order. `Boolean` shows the order
// within a Namespace, and a nested Optional the order between two.
describe("Completion of a converted standard library Namespace", () => {
	it("should offer Boolean's own Methods in the order it declares them", () => {
		let source = ["implementation {", "\ttrue::", "}"].join("\n")

		// The Protocol witnesses, then the Methods answering a Boolean, then the
		// provided Methods per Protocol in `builtinProtocolOrder`. See "Member
		// order" in packages/standard-library/DEVELOPMENT.md.
		expect(labelsOf(source, { line: 2, column: 8 })).toEqual([
			"is",
			"compare",
			"toString",
			"negate",
			"and",
			"or",
			"exclusiveOr",
			"isNot",
			"isLessThan",
			"isLessThanOrEqualTo",
			"isGreaterThan",
			"isGreaterThanOrEqualTo",
		])
	})

	it("should offer Optional's own Methods ahead of the ones a nested Optional adds", () => {
		let source = [
			"implementation {",
			"\tconstant value: Optional<Optional<Integer>> = #Value(#Value(1))",
			"\tvalue::",
			"}",
		].join("\n")

		// `flatten` comes last, since `NestedOptional` is listed after
		// `Optional`. `Optional` writes `is` and `isNot` itself, and an Overload
		// completes once per entry.
		expect(labelsOf(source, { line: 3, column: 9 })).toEqual([
			"is",
			"is",
			"isNot",
			"isNot",
			"toString",
			"hasValue",
			"hasValue",
			"isEmpty",
			"value",
			"map",
			"andThen",
			"keep",
			"or",
			"pair",
			"toList",
			"toResult",
			"flatten",
		])
	})
})

// The Compiler derives `cases` for a Choice whose Cases carry no payload, so
// a listing of written members would miss it. It is a static, so no `::`
// listing offers it.
describe("Completion of a Choice's derived Case listing", () => {
	it("should offer the derived static on a builtin mode Choice", () => {
		let source = [
			"import {",
			'\tfrom "essence:string" { Side }',
			"}",
			"",
			"implementation {",
			"\tSide.",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 6, column: 7 }, "cases")).toMatchObject(
			{
				kind: "staticMethod",
				detail: "() -> NonEmptyList<Side>",
			},
		)
	})

	it("should offer it on a Namespace a Program wrote over its own Choice", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"",
			"\tnamespace Colour for Colour is Printable { }",
			"",
			"\tColour.",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 9, column: 9 }, "cases")?.detail).toBe(
			"() -> NonEmptyList<Colour>",
		)
	})

	it("should not offer it through '::'", () => {
		let source = [
			"implementation {",
			"\tconstant side: Side = #Start",
			"\tside::",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 8 })).not.toContain("cases")
	})

	// A Choice with no Namespace, and a bounded Type Parameter, read their
	// members off a Namespace nobody declared. The probe's made-up member types
	// such a base as an Error, so the name is resolved instead.
	it("should offer it on a Choice with no Namespace at all", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"",
			"\tColour.",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 7, column: 9 }, "cases")).toMatchObject(
			{
				kind: "staticMethod",
				detail: "() -> NonEmptyList<Colour>",
			},
		)
	})

	// The tests block is a child Scope of the implementation, so a test names
	// the file's Choice as the implementation does.
	it("should offer it inside the tests block", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"}",
			"",
			"tests {",
			'\ttest "lists the Cases" {',
			"\t\tconstant all = Colour.",
			"\t}",
			"}",
		].join("\n")

		expect(
			entryFor(source, { line: 10, column: 25 }, "cases")?.detail,
		).toBe("() -> NonEmptyList<Colour>")
	})

	it("should offer it on a Type Parameter bound to 'Enumerable'", () => {
		let source = [
			"implementation {",
			"\tfunction countOf <Mode is Enumerable>(_ example: Mode) -> Integer {",
			"\t\t<- Mode.",
			"\t}",
			"}",
		].join("\n")

		// `NonEmptyList` bare, since the editor form of `spellType` prints a
		// refinement unapplied when its Type Arguments are all Type Parameters.
		expect(entryFor(source, { line: 3, column: 11 }, "cases")?.detail).toBe(
			"() -> NonEmptyList",
		)
	})

	// A Namespace writing `cases` answers wherever it is reached, so the
	// listing offers that Method rather than the derived one.
	it("should offer a written 'cases' through the Choice's own name", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"",
			"\tnamespace Colours for Colour is Enumerable {",
			"\t\tstatic cases() -> NonEmptyList<Colour> {",
			"\t\t\t<- [#Red]",
			"\t\t}",
			"\t}",
			"",
			"\tColour.",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 13, column: 9 }, "cases")?.detail).toBe(
			"() -> NonEmptyList<Colour>",
		)
	})

	// Not on a value of the Choice. `cases` is a static, and `red.` and
	// `Colour.` carry the same Type, so the name in front of the dot decides.
	it("should not offer it on a value of the Choice", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"",
			"\tconstant red: Colour = #Red",
			"",
			"\tred.",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 9, column: 6 })).toEqual([])
	})

	it("should not offer it on a Namespace over a Choice with a payload", () => {
		let source = [
			"implementation {",
			"\tchoice Shape {",
			"\t\tCircle { radius: Integer },",
			"\t}",
			"",
			"\tnamespace Shape for Shape { }",
			"",
			"\tShape.",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 8 })).not.toContain("cases")
	})
})

// `targetTypeMatches` asks whether a Namespace targets a value as the Enricher
// does. The receiver's Type Parameter is spelled as the Namespace's own, the
// collision its renaming avoids.
describe("Completion through a Parameter spelled like a Namespace's", () => {
	const source = [
		"implementation {",
		"\tfunction distinct<Item is Equatable>(_ items: List<Item>) -> Integer {",
		"\t\t<- items::removeDuplicates()::length()",
		"\t}",
		"",
		"\tnamespace Pairing<Item> for { left: Item, right: Item } {",
		"\t\tdiffering() -> Integer where Item is Equatable {",
		"\t\t\t<- distinct([@.left, @.right])",
		"\t\t}",
		"\t}",
		"",
		"\tfunction viaNamespaceMethod<Item is Equatable>(",
		"\t\t_ pair: { left: List<Item>, right: List<Item> },",
		"\t) -> Integer {",
		"\t\t<- pair::",
		"\t}",
		"}",
	].join("\n")

	it("should offer the bounded Method of the Namespace that targets it", () => {
		expect(labelsOf(source, { line: 15, column: 12 })).toContain(
			"differing",
		)
	})
})

// A Protocol-bounded Type Parameter reads its members off the Namespace the
// Enricher makes for the bound. Completion reads the name in front of the dot.
describe("Completion of a Protocol-bounded Type Parameter", () => {
	it("should offer a static the bound requires", () => {
		let source = [
			"implementation {",
			"\tprotocol Named {",
			"\t\tstatic label() -> String",
			"\t}",
			"",
			"\tfunction describe <Kind is Named>(_ example: Kind) -> String {",
			"\t\t<- Kind.",
			"\t}",
			"}",
		].join("\n")

		expect(
			entryFor(source, { line: 7, column: 11 }, "label"),
		).toMatchObject({
			kind: "staticMethod",
			detail: "() -> String",
		})
	})

	// An instance Method reached through the Type's name takes the receiver
	// as its first Argument, as in `Item.is(a, b)`.
	it("should offer the instance Methods of a builtin bound", () => {
		let source = [
			"implementation {",
			"\tfunction same <Item is Equatable>(_ a: Item, _ b: Item) -> Boolean {",
			"\t\t<- Item.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 11 })).toEqual([
			"is",
			"isNot",
		])
	})

	// A Method the Protocol wrote a body for is a Method of every conformer,
	// so it stands beside the requirements.
	it("should offer a Method the bound provides", () => {
		let source = [
			"implementation {",
			"\tprotocol Shape {",
			"\t\tarea() -> Rational",
			"",
			"\t\tdescribe() -> String {",
			'\t\t\t<- "area {@::area()}"',
			"\t\t}",
			"\t}",
			"",
			"\tfunction tell <Figure is Shape>(_ example: Figure) -> String {",
			"\t\t<- Figure.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 11, column: 13 })).toEqual([
			"area",
			"describe",
		])
	})

	// A Namespace Method and a Namespace both declare Type Parameters. The
	// name in front of the dot is read in the innermost Scope declaring it.
	it("should offer the bound of a Namespace Method's own Type Parameter", () => {
		let source = [
			"implementation {",
			"\tprotocol Named {",
			"\t\tstatic label() -> String",
			"\t}",
			"",
			"\tnamespace Box for Integer {",
			"\t\tstatic describe <Kind is Named>(_ example: Kind) -> String {",
			"\t\t\t<- Kind.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 12 })).toEqual(["label"])
	})

	it("should offer the bound of the Namespace's own Type Parameter", () => {
		let source = [
			"implementation {",
			"\tprotocol Named {",
			"\t\tstatic label() -> String",
			"\t}",
			"",
			"\ttype Box<ItemType> = { item: ItemType }",
			"",
			"\tnamespace Boxes <Kind is Named> for Box<Kind> {",
			"\t\tstatic describe() -> String {",
			"\t\t\t<- Kind.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 10, column: 12 })).toEqual(["label"])
	})

	// A bound carries what its Protocol extends, so both sets of members
	// are offered.
	it("should offer what the bound extends as well", () => {
		let source = [
			"implementation {",
			"\tprotocol Sized {",
			"\t\tstatic minimum() -> Integer",
			"\t}",
			"",
			"\tprotocol Named is Sized {",
			"\t\tstatic label() -> String",
			"\t}",
			"",
			"\tfunction describe <Kind is Named>(_ example: Kind) -> String {",
			"\t\t<- Kind.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 11, column: 11 })).toEqual([
			"minimum",
			"label",
		])
	})

	// `Enumerable` requires the Case listing and nothing else.
	it("should offer nothing but the Case listing under an 'Enumerable' bound", () => {
		let source = [
			"implementation {",
			"\tfunction countOf <Mode is Enumerable>(_ example: Mode) -> Integer {",
			"\t\t<- Mode.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 11 })).toEqual(["cases"])
	})

	// An unbounded Type Parameter reaches nothing, as in the Enricher. It
	// still shadows a Choice of the same name further out.
	it("should offer nothing on an unbounded Type Parameter", () => {
		let source = [
			"implementation {",
			"\tfunction identity <Item>(_ example: Item) -> Item {",
			"\t\t<- Item.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 11 })).toEqual([])
	})

	// The Type Parameter is nearer than the Choice of its name, so the bound
	// answers.
	it("should read the innermost declaration of the name", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"",
			"\tfunction pick <Colour is Equatable>(_ a: Colour) -> Boolean {",
			"\t\t<- Colour.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 13 })).toEqual([
			"is",
			"isNot",
		])
	})

	// The bound is read where the Type Parameter is declared. A Protocol
	// declared in the enclosing body shadows the top-level one of its name.
	it("should offer the members of a bound declared in a body", () => {
		let source = [
			"implementation {",
			"\tprotocol Sized {",
			"\t\tstatic minimum() -> Integer",
			"\t\tsize() -> Integer",
			"\t}",
			"",
			"\tfunction inner() -> Integer {",
			"\t\tprotocol Sized {",
			"\t\t\tstatic smallest() -> Integer",
			"\t\t\tcount() -> Integer",
			"\t\t}",
			"",
			"\t\tfunction gauge <Item is Sized>(_ item: Item) -> Integer {",
			"\t\t\t<- Item.",
			"\t\t}",
			"",
			"\t\t<- 1",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 14, column: 12 })).toEqual([
			"smallest",
			"count",
		])
	})

	// A Protocol the other arm of an `if` or a `match` declares is out of
	// reach here. The bound names the top-level Protocol.
	it("should read a bound past a Protocol the other arm of an 'if' declares", () => {
		let source = [
			"implementation {",
			"\tprotocol Sized {",
			"\t\tstatic minimum() -> Integer",
			"\t}",
			"",
			"\tfunction pick(_ flag: Boolean) -> Integer {",
			"\t\tif flag {",
			"\t\t\tfunction gauge <Item is Sized>(_ item: Item) -> Integer {",
			"\t\t\t\t<- Item.",
			"\t\t\t}",
			"",
			"\t\t\t<- 1",
			"\t\t} else {",
			"\t\t\tprotocol Sized {",
			"\t\t\t\tstatic smallest() -> Integer",
			"\t\t\t}",
			"",
			"\t\t\t<- 2",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 9, column: 13 })).toEqual(["minimum"])
	})

	it("should read a bound past a Protocol another Handler declares", () => {
		let source = [
			"implementation {",
			"\tprotocol Sized {",
			"\t\tstatic minimum() -> Integer",
			"\t}",
			"",
			"\tfunction pick(_ value: Integer) -> Integer {",
			"\t\t<- match value -> Integer {",
			"\t\t\tcase 0 {",
			"\t\t\t\tfunction gauge <Item is Sized>(_ item: Item) -> Integer {",
			"\t\t\t\t\t<- Item.",
			"\t\t\t\t}",
			"",
			"\t\t\t\t<- 1",
			"\t\t\t}",
			"\t\t\tcase Integer {",
			"\t\t\t\tprotocol Sized {",
			"\t\t\t\t\tstatic smallest() -> Integer",
			"\t\t\t\t}",
			"",
			"\t\t\t\t<- 2",
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 10, column: 14 })).toEqual(["minimum"])
	})

	// A name holding a value answers with the value, and an undeclared name
	// with nothing. The Type space is read only where the base names no value.
	it("should offer nothing on a name that holds a value", () => {
		let source = [
			"implementation {",
			"\tconstant count = 2",
			"",
			"\tcount.",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 4, column: 8 })).toEqual([])
	})

	it("should offer nothing on a name in no Scope", () => {
		let source = ["implementation {", "\tNotAThing.", "}"].join("\n")

		expect(labelsOf(source, { line: 2, column: 12 })).toEqual([])
	})
})

// An `if` arm and a `match` Handler are Scopes of their own. A name one
// declares is out of reach in its sibling, so the name means the outer one.
describe("Completion of a name a sibling arm declares", () => {
	it("should read the name past the other arm of an 'if'", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t}",
			"",
			"\tfunction pick(_ flag: Boolean) -> Integer {",
			"\t\tif flag {",
			"\t\t\tconstant listed = Colour.",
			"\t\t\t<- 1",
			"\t\t} else {",
			"\t\t\ttype Colour = { hue: Integer }",
			"",
			"\t\t\t<- 2",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 29 })).toEqual(["cases"])
	})

	it("should read the name past another Handler of a 'match'", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t}",
			"",
			"\tfunction pick(_ value: Integer) -> Integer {",
			"\t\t<- match value -> Integer {",
			"\t\t\tcase 0 {",
			"\t\t\t\tconstant listed = Colour.",
			"\t\t\t\t<- 1",
			"\t\t\t}",
			"\t\t\tcase Integer {",
			"\t\t\t\ttype Colour = { hue: Integer }",
			"",
			"\t\t\t\t<- 2",
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 9, column: 30 })).toEqual(["cases"])
	})
})

// A label a call may leave out is still offered, says so, and sorts below the
// labels the call must write.
describe("Completion of a label a call may leave out", () => {
	let source = [
		"implementation {",
		"\tfunction cut (from start: Integer = 0, to end: Integer) -> Integer {",
		"\t\t<- end",
		"\t}",
		"\tcut(",
		"}",
	].join("\n")

	it("should offer it, marked as omittable", () => {
		expect(entryFor(source, { line: 5, column: 6 }, "from")?.detail).toBe(
			"Integer (may be left out)",
		)
	})

	it("should rank it below a label the call still needs", () => {
		let entries = findCompletions(source, { line: 5, column: 6 })
		let from = entries.find((entry) => entry.label === "from")
		let to = entries.find((entry) => entry.label === "to")

		expect(from?.tier).toBeGreaterThan(to!.tier)
	})
})

// A member the Parameter's default fills in is offered, says so, and ranks
// below the members the Argument must write.
describe("Completion of a member a default fills in", () => {
	let source = [
		"implementation {",
		"	type Options = { host: String, retries: Integer }",
		"",
		"	function connect(using options: Options = { retries = 3 }) -> String {",
		"		<- options.host",
		"	}",
		"",
		"	constant open = connect(using { ",
		"}",
	].join("\n")

	it("should offer it, marked as omittable", () => {
		expect(
			entryFor(source, { line: 8, column: 34 }, "retries")?.detail,
		).toBe("Integer (may be left out)")
	})

	it("should leave a member the default does not fill in alone", () => {
		expect(entryFor(source, { line: 8, column: 34 }, "host")?.detail).toBe(
			"String",
		)
	})

	it("should rank it below a member the Argument still needs", () => {
		let entries = findCompletions(source, { line: 8, column: 34 })
		let retries = entries.find((entry) => entry.label === "retries")
		let host = entries.find((entry) => entry.label === "host")

		expect(retries?.tier).toBeGreaterThan(host!.tier)
	})
})

// A `= expression` default is an Expression position like any other.
describe("Completion inside a Parameter's default", () => {
	it("should list a Record's members after a dot", () => {
		let source = [
			"implementation {",
			'	constant person = { firstName = "Ada", lastName = "Lovelace" }',
			"",
			"	function greet(_ name: String = person.) -> String {",
			"		<- name",
			"	}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 4, column: 41 })).toEqual([
			"firstName",
			"lastName",
		])
	})

	it("should list Methods after a ::", () => {
		let source = [
			"implementation {",
			'	function greet(_ name: String = "x"::) -> String {',
			"		<- name",
			"	}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 2, column: 39 })).toContain("trim")
	})

	// A default is read against its own Parameter's Type, so a bare Case
	// offers that Parameter's Choice.
	it("should offer the Parameter's own Choice for a bare Case", () => {
		let source = [
			"implementation {",
			"	choice Edge {",
			"		Front,",
			"		Back,",
			"	}",
			"",
			"	function edge(at side: Edge = #) -> Edge {",
			"		<- side",
			"	}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 7, column: 33 })).toEqual([
			"Front",
			"Back",
		])
	})
})

// A call written inside a default is offered the same labels as a call
// anywhere else.
describe("Completion of a label inside a Parameter's default", () => {
	it("should offer the labels of a call written in a default", () => {
		let source = [
			"implementation {",
			"\tfunction cut(from start: Integer, to end: Integer) -> Integer {",
			"\t\t<- end::subtract(start)",
			"\t}",
			"",
			"\tfunction span(_ width: Integer = cut(from 0, ) -> Integer {",
			"\t\t<- width",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 6, column: 46 })).toContain("to")
	})
})

describe("Completion inside a Protocol-provided Method body", () => {
	let within = (line: string) =>
		[
			"implementation {",
			"\tchoice Size { Small, Large }",
			"\tchoice Colour { Red, Blue }",
			"",
			"\tprotocol Ranked {",
			"\t\tisAbove(_ mark: Integer) -> Boolean",
			"",
			"\t\tsize(_ mark: Integer) -> Size {",
			"\t\t\tconstant flipped = @::isAbove(mark)::negate()",
			`\t\t\t${line}`,
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

	it("should list a Parameter's Methods after a ::", () => {
		expect(
			labelsOf(within("<- mark::"), { line: 10, column: 13 }),
		).toContain("isNot")
	})

	it("should list the Protocol's own Methods after @::", () => {
		expect(labelsOf(within("<- @::"), { line: 10, column: 10 })).toEqual([
			"isAbove",
			"size",
		])
	})

	it("should offer the Choice the body returns for a bare Case", () => {
		expect(labelsOf(within("<- #"), { line: 10, column: 8 })).toEqual([
			"Small",
			"Large",
		])
	})

	it("should carry the Types of the names the body declares", () => {
		let source = within("<- ")

		expect(
			entryFor(source, { line: 10, column: 7 }, "flipped")?.detail,
		).toBe("Boolean")
		expect(entryFor(source, { line: 10, column: 7 }, "mark")?.detail).toBe(
			"Integer",
		)
	})
})

// A `#` inside a Case payload's default expects the Type of the member it
// fills in.
describe("Case completion inside a Case payload default", () => {
	// A default may name a Constant of this Module, and a name in it probes as
	// a name anywhere else does.
	it("should offer a Constant a default may name", () => {
		let source = [
			"implementation {",
			'\tconstant standardHeaders: List<String> = ["Accept"]',
			"",
			"\tchoice Fetch {",
			"\t\tGet { url: String, headers: List<String> } = { headers = stand },",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 62 })).toContain(
			"standardHeaders",
		)
	})

	it("should offer the member's own Choice after a bare #", () => {
		let source = [
			"implementation {",
			"\tchoice Edge {",
			"\t\tStart,",
			"\t\tEnd,",
			"\t}",
			"",
			"\tchoice Move {",
			"\t\tStep { at: Edge, by: Integer } = { at = # },",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 44 })).toEqual([
			"Start",
			"End",
		])
	})

	// A leading dot probes as `.lspProbeMember`, and the Enricher desugars the
	// path into a Function. The probe meets an ordinary Lookup off the
	// Parameter's Type.
	describe("member paths", () => {
		let head = [
			"implementation {",
			"\ttype Maker = { town: String, founded: Integer }",
			"\ttype Product = { name: String, maker: Maker, tags: List<String> }",
			"\tconstant products: List<Product> = []",
		]

		let after = (line: string) =>
			labelsOf([...head, line, "}"].join("\n"), {
				line: head.length + 1,
				column: line.length + 1,
			})

		it("lists the members a leading dot can name", () => {
			expect(after("\tconstant x = products::map(.")).toEqual([
				"name",
				"maker",
				"tags",
			])
		})

		it("lists the members a step further in", () => {
			expect(after("\tconstant x = products::map(.maker.")).toEqual([
				"town",
				"founded",
			])
		})

		it("lists them for a path being typed", () => {
			expect(after("\tconstant x = products::map(.ma")).toEqual([
				"name",
				"maker",
				"tags",
			])
		})

		it("lists them behind a label", () => {
			expect(after("\tconstant x = products::everyItem(where .")).toEqual(
				["name", "maker", "tags"],
			)
		})

		it("lists them under an annotation", () => {
			expect(after("\tconstant f: (_: Product) -> String = .")).toEqual([
				"name",
				"maker",
				"tags",
			])
		})

		it("lists them where the Parameter Type is still being inferred", () => {
			let source = [
				...head,
				"\tfunction keyed<Item, Key>(",
				"\t\t_ items: List<Item>,",
				"\t\ton key: (_: Item) -> Key,",
				"\t) -> List<Key> {",
				"\t\t<- items::map(key)",
				"\t}",
				"\tconstant x = keyed(products, on .",
				"}",
			]

			expect(
				labelsOf(source.join("\n"), {
					line: source.length - 1,
					column: (source[source.length - 2] ?? "").length + 1,
				}),
			).toEqual(["name", "maker", "tags"])
		})

		it("offers nothing where the position names no Function", () => {
			expect(after("\tconstant x = .")).toEqual([])
			expect(after("\tconstant x = products::sort(by .")).toEqual([])
		})

		it("offers nothing off a step that has no members", () => {
			expect(after("\tconstant x = products::map(.tags.")).toEqual([])
		})
	})
})

// A `define` with no `otherwise` arm is refused, so these rest on the arm
// tails `probe.ts` appends. An arm's value and Condition need different
// tails.
describe("Completion inside a define arm", () => {
	it("should complete a Method on a receiver in an arm's value", () => {
		let source = [
			"implementation {",
			"\tfunction shout (_ name: String) -> String {",
			"\t\t<- define {",
			"\t\t\tas name::",
			'\t\t\tas "" otherwise',
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		let labels = labelsOf(source, { line: 4, column: 13 })

		expect(labels).toContain("isEmpty")
		expect(labels).toContain("hasCharacters")
	})

	it("should complete a Method on a receiver in an arm's condition", () => {
		let source = [
			"implementation {",
			"\tfunction grade (_ score: Integer) -> String {",
			"\t\t<- define {",
			'\t\t\tas "A" if score::',
			'\t\t\tas "F" otherwise',
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		let labels = labelsOf(source, { line: 4, column: 21 })

		expect(labels).toContain("add")
		expect(labels).toContain("isNot")
	})

	// The text cut at the cursor has lost the `otherwise` that closes the
	// block, which the ` otherwise` tail restores.
	it("should complete a member in the otherwise arm's value", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction show (_ team: Team) -> String {",
			"\t\t<- define {",
			'\t\t\tas "none" if true',
			"\t\t\tas team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 6, column: 12 })).toEqual([
			"name",
			"points",
		])
	})

	// An arm may open braces of its own, and the tail still belongs at the end
	// of the `define`'s block, not the innermost one.
	it("should complete inside a brace an arm's value opened", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction show (_ team: Team) -> { label: String } {",
			"\t\t<- define {",
			"\t\t\tas { label = team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 22 })).toEqual([
			"name",
			"points",
		])
	})

	// The `define`'s block is the `{` after its return Type, however many
	// brackets that Type writes of its own.
	it("should complete inside an arm's brace under a Record return Type", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction show (_ team: Team) -> { label: String } {",
			"\t\t<- define -> { label: String } {",
			"\t\t\tas { label = team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 22 })).toEqual([
			"name",
			"points",
		])
	})

	it("should complete inside an arm's brace under a Function return Type", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction bonus (_ team: Team) -> (_: Integer) -> Integer {",
			"\t\t<- define -> (_: Integer) -> Integer {",
			"\t\t\tas (_ extra: Integer) -> Integer { <- team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 47 })).toEqual([
			"name",
			"points",
		])
	})

	it("should complete inside an arm's brace under a Generic return Type", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction show (_ team: Team) -> List<{ label: String }> {",
			"\t\t<- define -> List<{ label: String }> {",
			"\t\t\tas [{ label = team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 23 })).toEqual([
			"name",
			"points",
		])
	})

	// A `define` inside another's arm needs both blocks closed: the inner by
	// the cursor's tail, the outer by its missing `otherwise`.
	it("should complete inside a define written inside an arm", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String, points: Integer }",
			"\tfunction show (_ team: Team) -> String {",
			"\t\t<- define {",
			"\t\t\tas define {",
			"\t\t\t\tas team.",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 6, column: 13 })).toEqual([
			"name",
			"points",
		])
	})

	// A `#` probe keeps the whole document with a stand-in Case, so the
	// expected Type is read off the arm.
	it("should offer the expected Choice's Cases in an arm's value", () => {
		let source = [
			"implementation {",
			"\tchoice Grade {",
			"\t\tPass,",
			"\t\tFail,",
			"\t}",
			"",
			"\tfunction grade (_ score: Integer) -> Grade {",
			"\t\t<- define {",
			"\t\t\tas # if score::isGreaterThan(90)",
			"\t\t\tas #Fail otherwise",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 9, column: 8 })).toEqual([
			"Pass",
			"Fail",
		])
	})
})

// The readings are built from the text before the cursor, so a declaration
// after it is in none of them. The reading that carries the document's tail
// answers.
describe("Completion of a declaration written below the cursor", () => {
	it("should offer the Case listing of a Choice declared below", () => {
		let source = [
			"implementation {",
			"\tconstant listed = Colour.",
			"",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t\tGreen,",
			"\t}",
			"}",
		].join("\n")

		expect(
			entryFor(source, { line: 2, column: 27 }, "cases"),
		).toMatchObject({
			kind: "staticMethod",
			detail: "() -> NonEmptyList<Colour>",
		})
	})

	it("should offer the statics of a Namespace declared below", () => {
		let source = [
			"implementation {",
			"\tconstant best = Colours.",
			"",
			"\tnamespace Colours for Integer {",
			"\t\tstatic favourite() -> Integer {",
			"\t\t\t<- 1",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 2, column: 26 })).toEqual(["favourite"])
	})

	it("should offer the members of a Type declared below", () => {
		let source = [
			"implementation {",
			"\tfunction show (_ team: Team) -> String {",
			"\t\t<- team.",
			"\t}",
			"",
			"\ttype Team = { name: String, points: Integer }",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 11 })).toEqual([
			"name",
			"points",
		])
	})

	// A `::` receiver is answered from the same reading. A Function hoists, so
	// the call reaches the same Type either side of its declaration.
	it("should read a receiver through a Function declared below", () => {
		let below = [
			"implementation {",
			"\tconstant loud = shout()::",
			"",
			"\tfunction shout () -> String {",
			'\t\t<- "hi"',
			"\t}",
			"}",
		].join("\n")
		let above = [
			"implementation {",
			"\tfunction shout () -> String {",
			'\t\t<- "hi"',
			"\t}",
			"",
			"\tconstant loud = shout()::",
			"}",
		].join("\n")

		let labels = labelsOf(below, { line: 2, column: 27 })

		expect(labels).toEqual(labelsOf(above, { line: 6, column: 27 }))
		expect(labels).toContain("hasCharacters")
	})

	// The tail is the rest of the file, so an unbalanced document leaves that
	// reading unparseable, and the others still answer.
	it("should still answer where the document does not balance", () => {
		let source = [
			"implementation {",
			"\ttype Team = { name: String }",
			"",
			"\tfunction show (_ team: Team) -> String {",
			"\t\t<- team.",
		].join("\n")

		expect(labelsOf(source, { line: 5, column: 11 })).toEqual(["name"])
	})
})

// A Function literal is the only Scope an Expression opens. The name in front
// of a `.` sees its Type Parameters and declarations.
describe("Completion of a name a Function literal declares", () => {
	it("should offer the bound of a literal's own Type Parameter", () => {
		let source = [
			"implementation {",
			"\tconstant same = <Item is Equatable>(_ a: Item) -> Boolean {",
			"\t\t<- Item.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 11 })).toEqual([
			"is",
			"isNot",
		])
	})

	it("should offer a Choice declared in a literal's body", () => {
		let source = [
			"implementation {",
			"\tconstant pick = (_ index: Integer) -> Integer {",
			"\t\tchoice Colour {",
			"\t\t\tRed,",
			"\t\t\tGreen,",
			"\t\t}",
			"",
			"\t\tconstant listed = Colour.",
			"\t\t<- index",
			"\t}",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 8, column: 28 }, "cases")?.detail).toBe(
			"() -> NonEmptyList<Colour>",
		)
	})

	// A literal written as an Argument, which the walk reaches as it reaches
	// any Expression.
	it("should offer a Choice declared in a literal written as an Argument", () => {
		let source = [
			"implementation {",
			"\tfunction apply (_ make: (Integer) -> Integer) -> Integer {",
			"\t\t<- make(1)",
			"\t}",
			"",
			"\tconstant used = apply((_ index: Integer) -> Integer {",
			"\t\tchoice Colour {",
			"\t\t\tRed,",
			"\t\t}",
			"",
			"\t\tconstant listed = Colour.",
			"\t\t<- index",
			"\t})",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 11, column: 28 })).toEqual(["cases"])
	})

	// A Choice declared in the Function around the literal is in reach inside
	// it.
	it("should still offer a Choice the Function around the literal declares", () => {
		let source = [
			"implementation {",
			"\tfunction run () -> Integer {",
			"\t\tchoice Colour {",
			"\t\t\tRed,",
			"\t\t}",
			"",
			"\t\tconstant pick = (_ index: Integer) -> Integer {",
			"\t\t\tconstant listed = Colour.",
			"\t\t\t<- index",
			"\t\t}",
			"",
			"\t\t<- pick(1)",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 8, column: 29 })).toEqual(["cases"])
	})

	// The literal's Type Parameter stands nearer than the Choice outside it.
	it("should read the literal's Type Parameter over an outer Choice", () => {
		let source = [
			"implementation {",
			"\tchoice Colour {",
			"\t\tRed,",
			"\t}",
			"",
			"\tconstant same = <Colour is Equatable>(_ a: Colour) -> Boolean {",
			"\t\t<- Colour.",
			"\t}",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 7, column: 13 })).toEqual([
			"is",
			"isNot",
		])
	})

	// A literal the cursor does not stand in declares nothing in reach.
	it("should offer nothing a literal beside the cursor declares", () => {
		let source = [
			"implementation {",
			"\tconstant pick = (_ index: Integer) -> Integer {",
			"\t\tchoice Colour {",
			"\t\t\tRed,",
			"\t\t}",
			"",
			"\t\t<- index",
			"\t}",
			"",
			"\tconstant listed = Colour.",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 10, column: 27 })).toEqual([])
	})
})

// A probe of a Module links against the dependencies the document was linked
// against, so imported names resolve. It runs against a real directory, as
// `workspace.spec.ts` does.
describe("Completion in a Module", () => {
	let directories: Array<string> = []

	afterEach(() => {
		for (let directory of directories) {
			rmSync(directory, { recursive: true, force: true })
		}

		directories = []
	})

	function makeFiles(files: Record<string, string>): {
		root: string
		pathOf: (name: string) => string
	} {
		let root = canonicalPath(
			mkdtempSync(path.join(tmpdir(), "essence-module-completion-")),
		)

		directories.push(root)

		for (let [name, contents] of Object.entries(files)) {
			writeFileSync(path.join(root, name), contents)
		}

		return {
			root,
			pathOf: (name: string) => canonicalPath(path.join(root, name)),
		}
	}

	const colours = [
		"implementation {",
		"\tchoice Colour {",
		"\t\tRed,",
		"\t\tGreen,",
		"\t}",
		"",
		"\tnamespace Palette for Colour is Printable {",
		"\t\tstatic primary() -> Colour {",
		"\t\t\t<- #Red",
		"\t\t}",
		"\t}",
		"",
		"\tprotocol Named {",
		"\t\tstatic label() -> String",
		"\t}",
		"",
		"\tfunction shade(_ colour: Colour) -> Colour {",
		"\t\t<- colour",
		"\t}",
		"}",
		"",
		"export {",
		"\tColour",
		"\tNamed",
		"\tPalette",
		"\tshade",
		"}",
		"",
	].join("\n")

	const main = [
		"import {",
		'\tfrom "./Colours.es" {',
		"\t\tColour",
		"\t\tNamed",
		"\t\tPalette",
		"\t\tshade",
		"\t}",
		"}",
		"",
		"implementation {",
		"\tconstant red: Colour = #Red",
		"}",
		"",
	].join("\n")

	// The line after the Constant, inside the implementation and after every
	// declaration the readings need. The cursor ends the line.
	function writing(line: string): {
		source: string
		cursor: { line: number; column: number }
	} {
		let lines = main.split("\n")
		let index = lines.findIndex((entry) => entry.includes("constant red"))

		return {
			source: [
				...lines.slice(0, index + 1),
				`\t${line}`,
				...lines.slice(index + 1),
			].join("\n"),
			cursor: { line: index + 2, column: line.length + 2 },
		}
	}

	function offeredFor(line: string, files: Record<string, string> = {}) {
		let { pathOf } = makeFiles({
			"Colours.es": colours,
			"Main.es": main,
			...files,
		})
		let { source, cursor } = writing(line)

		return findCompletions(source, cursor, { filePath: pathOf("Main.es") })
	}

	function labelsFor(line: string, files: Record<string, string> = {}) {
		return offeredFor(line, files)
			.filter((entry) => !isPostfix(entry))
			.map((entry) => entry.label)
	}

	it("should offer the Case listing of an imported Choice", () => {
		expect(
			offeredFor("constant listed = Colour.").find(
				(entry) => entry.label === "cases",
			),
		).toMatchObject({
			kind: "staticMethod",
			detail: "() -> NonEmptyList<Colour>",
		})
	})

	// An Error receiver would match every Namespace, so `red::` must offer only
	// what a Colour reaches.
	it("should offer an imported value's own Methods", () => {
		let labels = labelsFor("constant shown = red::")

		expect(labels).toEqual(["is", "isNot", "toString"])
	})

	it("should offer the Methods of an imported Function's result", () => {
		expect(labelsFor("constant shown = shade(red)::")).toEqual([
			"is",
			"isNot",
			"toString",
		])
	})

	it("should offer the statics of an imported Namespace", () => {
		expect(labelsFor("constant first = Palette.")).toEqual([
			"primary",
			"cases",
		])
	})

	// An imported Protocol used as a bound resolves. The name in front of the
	// dot reads its members off the Namespace made for the bound.
	it("should offer a static an imported Protocol requires as a bound", () => {
		let { pathOf } = makeFiles({ "Colours.es": colours, "Main.es": main })
		let source = [
			...main.split("\n").slice(0, -2),
			"",
			"\tfunction describe <Kind is Named>(_ example: Kind) -> String {",
			"\t\t<- Kind.",
			"\t}",
			"}",
			"",
		].join("\n")

		expect(
			findCompletions(
				source,
				{ line: 14, column: 11 },
				{ filePath: pathOf("Main.es") },
			).map((entry) => entry.label),
		).toEqual(["label"])
	})

	// The same answers through the Workspace, which reads the linked
	// dependencies off the analysis it holds.
	it("should answer the same from the analysis the Workspace holds", () => {
		let { root, pathOf } = makeFiles({
			"Colours.es": colours,
			"Main.es": main,
		})
		let workspace = createWorkspace()

		workspace.setFolders([root])

		let mainPath = pathOf("Main.es")
		let { source, cursor } = writing("constant shown = red::")

		expect(
			findCompletions(source, cursor, {
				filePath: mainPath,
				analysis: workspace.documentOf(mainPath),
			}).map((entry) => entry.label),
		).toEqual(["is", "isNot", "toString"])
	})

	// A specifier may name a file not written yet. The rest of the block still
	// binds, and the unresolved name answers as an unknown receiver does.
	it("should still answer where a specifier names no file", () => {
		let unresolved = main.replace(
			'\tfrom "./Colours.es" {',
			'\tfrom "./Gone.es" { missing }\n\tfrom "./Colours.es" {',
		)
		let { pathOf } = makeFiles({
			"Colours.es": colours,
			"Main.es": unresolved,
		})
		let lines = unresolved.split("\n")
		let index = lines.findIndex((entry) => entry.includes("constant red"))
		let line = "constant shown = red::"
		let source = [
			...lines.slice(0, index + 1),
			`\t${line}`,
			...lines.slice(index + 1),
		].join("\n")

		expect(
			findCompletions(
				source,
				{ line: index + 2, column: line.length + 2 },
				{ filePath: pathOf("Main.es") },
			).map((entry) => entry.label),
		).toEqual(["is", "isNot", "toString"])
	})

	// A name holding a value answers with the value. `red` is a Colour, which
	// has no members.
	it("should offer nothing on a value named after nothing it imports", () => {
		expect(labelsFor("constant member = red.")).toEqual([])
	})
})

describe("Completion inside an interpolation hole", () => {
	let person =
		'\tconstant person = { firstName = "Ada", lastName = "Lovelace" }'

	it("should list the members of a name written in the hole", () => {
		let source = [
			"implementation {",
			person,
			'\tconstant greeting = "Hi {person.',
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 3, column: 34 })).toEqual([
			"firstName",
			"lastName",
		])
	})

	it("should list them in a hole written in an Argument", () => {
		let source = [
			"implementation {",
			person,
			"\tfunction show (_ text: String) -> String {",
			"\t\t<- text",
			"\t}",
			'\tshow("Hi {person.',
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 6, column: 19 })).toEqual([
			"firstName",
			"lastName",
		])
	})
})

// The walk over the typed Program that says which Choice a bare `#` belongs
// to reaches under `complete` only through a case for it.
describe("Completion under start and complete", () => {
	let lines = [
		"implementation {",
		"\tchoice Suit { Hearts, Spades }",
		"\tchoice Colour { Red, Black }",
		"\tfunction started(_ suit: Suit) -> Future<Integer> {",
		"\t\t<- complete Async.deferred(() { <- 1 })",
		"\t}",
		"",
		"\tconstant answer = complete started(#)",
		"}",
	]

	it("should offer the Cases the Parameter expects inside the operand", () => {
		expect(labelsOf(lines.join("\n"), { line: 8, column: 38 })).toEqual([
			"Hearts",
			"Spades",
		])
	})

	// The receiver of a Method written behind a `complete` is the value
	// waited for, not the Future.
	it("should offer the Methods of the value a complete answers with", () => {
		let source = [
			"implementation {",
			"\tfunction doubled(_ value: Integer) -> Future<Integer> {",
			"\t\t<- complete Async.deferred(() { <- value })",
			"\t}",
			"",
			"\tconstant answer = complete doubled(21)",
			"\tconstant shown = answer::to",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 7, column: 29 })).toContain("toString")
	})

	// Both Types are builtins in the table the Type reading offers from. The
	// name is offered and the writer adds the Type Argument, as for `Optional`
	// and `Result`.
	it("should offer Future and Started where a Type is written", () => {
		let source = [
			"implementation {",
			"\tfunction doubled(_ value: Integer) -> Fut",
			"}",
		].join("\n")

		let labels = labelsOf(source, { line: 2, column: 42 })

		expect(labels).toContain("Future")
		expect(labels).toContain("Started")
		expect(labels).toContain("Optional")
		expect(labels).toContain("Result")
	})
})

describe("Completion inside a refused value", () => {
	it("should offer the Choice a call's Parameter expects for a bare Case", () => {
		let source = [
			"implementation {",
			"\tchoice Size { Small, Large }",
			"\tchoice Colour { Red, Blue }",
			"",
			"\tfunction pick(_ size: Size) -> List<Integer> {",
			"\t\t<- [1]",
			"\t}",
			"",
			"\tconstant first = pick(#)[0]",
			"}",
		].join("\n")

		expect(labelsOf(source, { line: 9, column: 25 })).toEqual([
			"Small",
			"Large",
		])
	})

	it("should carry the Type of a name a Function literal there declares", () => {
		let source = [
			"implementation {",
			"\tconstant first = [1]::removeEvery(where (item) { <- item })[0]",
			"}",
		].join("\n")

		expect(entryFor(source, { line: 2, column: 55 }, "item")?.detail).toBe(
			"Integer",
		)
	})
})

// Completion's walks over the typed Program reach every kind of node. A cursor
// in any child answers as it would anywhere else.
describe("Completion inside each kind of node", () => {
	describe("a member's receiver", () => {
		let head = [
			"implementation {",
			"\ttype Point = { x: Integer, y: Integer }",
			"\tconstant point: Point = { x = 1, y = 2 }",
			"\tchoice Shape { Dot { at: Point } }",
			"",
		]

		let tests = (lines: Array<string>) => [
			...head,
			"}",
			"",
			"tests {",
			...lines,
			"}",
		]

		it.each([
			[
				"a Constant's value",
				[...head, "\tconstant picked = point.‸", "}"],
			],
			[
				"a Variable's value",
				[...head, "\tvariable picked = point.‸", "}"],
			],
			[
				"an assignment",
				[...head, "\tvariable picked = 0", "\tpicked = point.‸", "}"],
			],
			[
				"a Function's body",
				[
					...head,
					"\tfunction pick() -> Integer {",
					"\t\t<- point.‸",
					"\t}",
					"}",
				],
			],
			[
				"a Function's Parameter default",
				[
					...head,
					"\tfunction pick(_ at: Integer = point.‸) -> Integer {",
					"\t\t<- at",
					"\t}",
					"}",
				],
			],
			[
				"an if's Condition",
				[
					...head,
					"\tfunction pick() -> Integer {",
					"\t\tif point.‸ {",
					"\t\t\t<- 1",
					"\t\t}",
					"",
					"\t\t<- 2",
					"\t}",
					"}",
				],
			],
			[
				"an if's body",
				[
					...head,
					"\tfunction pick() -> Integer {",
					"\t\tif true {",
					"\t\t\t<- point.‸",
					"\t\t}",
					"",
					"\t\t<- 2",
					"\t}",
					"}",
				],
			],
			[
				"an else body",
				[
					...head,
					"\tfunction pick() -> Integer {",
					"\t\tif true {",
					"\t\t\t<- 1",
					"\t\t} else {",
					"\t\t\t<- point.‸",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a static property",
				[
					...head,
					"\tnamespace Picks {",
					"\t\tstatic picked = point.‸",
					"\t}",
					"}",
				],
			],
			[
				"a Namespace Method's body",
				[
					...head,
					"\tnamespace Picks {",
					"\t\tstatic pick() -> Integer {",
					"\t\t\t<- point.‸",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a Namespace Method's Parameter default",
				[
					...head,
					"\tnamespace Picks {",
					"\t\tstatic pick(_ at: Integer = point.‸) -> Integer {",
					"\t\t\t<- at",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"an Overload's body",
				[
					...head,
					"\tnamespace Picks {",
					"\t\toverload static pick {",
					"\t\t\t() -> Integer {",
					"\t\t\t\t<- 1",
					"\t\t\t}",
					"",
					"\t\t\t(_ at: Integer) -> Integer {",
					"\t\t\t\t<- point.‸",
					"\t\t\t}",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a provided Method's body",
				[
					...head,
					"\tprotocol Picking {",
					"\t\tpick() -> Integer {",
					"\t\t\t<- point.‸",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a Method call's Argument",
				[...head, "\tconstant picked = point.x::add(point.‸)", "}"],
			],
			[
				"a Function call's Argument",
				[
					...head,
					"\tfunction twice(_ value: Integer) -> Integer {",
					"\t\t<- value",
					"\t}",
					"",
					"\tconstant picked = twice(point.‸)",
					"}",
				],
			],
			[
				"a Record literal's member",
				[...head, "\tconstant picked = { at = point.‸ }", "}"],
			],
			[
				"an update's value",
				[...head, "\tconstant moved = { point with x = point.‸ }", "}"],
			],
			["a List literal", [...head, "\tconstant picked = [point.‸]", "}"]],
			[
				"a Dictionary's value",
				[...head, '\tconstant picked = ["a" = point.‸]', "}"],
			],
			[
				"a match's subject",
				[
					...head,
					"\tconstant picked = match point.‸ -> Integer {",
					"\t\tcase _ {",
					"\t\t\t<- 1",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a match arm's Guard",
				[
					...head,
					"\tconstant picked = match point -> Integer {",
					"\t\tcase _ where point.‸ {",
					"\t\t\t<- 1",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a match arm's body",
				[
					...head,
					"\tconstant picked = match point -> Integer {",
					"\t\tcase _ {",
					"\t\t\t<- point.‸",
					"\t\t}",
					"\t}",
					"}",
				],
			],
			[
				"a Function literal's body",
				[
					...head,
					"\tconstant pick = () -> Integer {",
					"\t\t<- point.‸",
					"\t}",
					"}",
				],
			],
			[
				"a Case payload",
				[...head, "\tconstant picked = #Dot({ at = point.‸ })", "}"],
			],
			[
				"a Case payload default",
				[
					...head,
					"\tchoice Mark {",
					"\t\tAt { x: Integer } = { x = point.‸ },",
					"\t}",
					"}",
				],
			],
			[
				"a test's body",
				tests([
					'\ttest "picks" {',
					"\t\tconstant picked = point.‸",
					"\t}",
				]),
			],
			[
				"an expect",
				tests(['\ttest "picks" {', "\t\texpect point.‸", "\t}"]),
			],
			[
				"a require's asserted value",
				tests([
					'\ttest "picks" {',
					"\t\tconstant { x = 1 } = point.‸",
					"\t}",
				]),
			],
		])("should list a Record's members after a dot in %s", (_, lines) => {
			let { source, cursor } = atMarker(lines)

			expect(labelsOf(source, cursor)).toEqual(["x", "y"])
		})

		it("should list the Methods of @ in a refinement's predicate", () => {
			let { source, cursor } = atMarker([
				"implementation {",
				"\ttype Small = Integer where @::‸",
				"}",
			])

			expect(labelsOf(source, cursor)).toContain("isLessThan")
		})
	})

	describe("a Case's expected Type", () => {
		let head = [
			"implementation {",
			"\tchoice Edge { Front, Back }",
			"\tchoice Size { Small, Large }",
			"\tchoice Box { Packed { edge: Edge } }",
			"",
			"\tfunction place(_ edge: Edge) -> Edge {",
			"\t\t<- edge",
			"\t}",
			"",
		]

		let casesAt = (lines: Array<string>) => {
			let { source, cursor } = atMarker([...head, ...lines, "}"])

			return findCompletions(source, cursor).map(
				(entry) =>
					`${entry.label}${entry.preselect ? " (preselected)" : ""}`,
			)
		}

		it.each([
			["an annotated Constant", ["\tconstant picked: Edge = #‸"]],
			["an annotated Variable", ["\tvariable picked: Edge = #‸"]],
			[
				"a Function's return",
				["\tfunction pick() -> Edge {", "\t\t<- #‸", "\t}"],
			],
			[
				"a Function's Parameter default",
				[
					"\tfunction pick(_ at: Edge = #‸) -> Edge {",
					"\t\t<- at",
					"\t}",
				],
			],
			["a Function call's Argument", ["\tconstant picked = place(#‸)"]],
			[
				"a Record literal's member",
				["\tconstant picked: { edge: Edge } = { edge = #‸ }"],
			],
			["a List literal", ["\tconstant picked: List<Edge> = [#‸]"]],
			[
				"a Dictionary's key",
				["\tconstant picked: Dictionary<Edge, Integer> = [#‸ = 1]"],
			],
			[
				"a Dictionary's value",
				['\tconstant picked: Dictionary<String, Edge> = ["a" = #‸]'],
			],
			[
				"an update's value",
				[
					"\tconstant first: { edge: Edge } = { edge = #Front }",
					"\tconstant picked: { edge: Edge } = { first with edge = #‸ }",
				],
			],
			[
				"a match arm's body",
				[
					"\tconstant picked: Edge = match true -> Edge {",
					"\t\tcase true {",
					"\t\t\t<- #‸",
					"\t\t}",
					"\t\tcase false {",
					"\t\t\t<- #Back",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a define arm",
				[
					"\tconstant picked: Edge = define {",
					"\t\tas #‸ if true",
					"\t\tas #Back otherwise",
					"\t}",
				],
			],
			[
				"a define's otherwise arm",
				[
					"\tconstant picked: Edge = define {",
					"\t\tas #Front if true",
					"\t\tas #‸ otherwise",
					"\t}",
				],
			],
			[
				"a Case payload",
				["\tconstant picked: Box = #Packed({ edge = #‸ })"],
			],
			[
				"a Case payload default",
				[
					"\tchoice Crate {",
					"\t\tHeld { edge: Edge } = { edge = #‸ },",
					"\t}",
				],
			],
			[
				"a Namespace Method's return",
				[
					"\tnamespace Edges {",
					"\t\tstatic first() -> Edge {",
					"\t\t\t<- #‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a Namespace Method's Parameter default",
				[
					"\tnamespace Edges {",
					"\t\tstatic first(_ at: Edge = #‸) -> Edge {",
					"\t\t\t<- at",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a provided Method's return",
				[
					"\tprotocol Edged {",
					"\t\tedge() -> Edge {",
					"\t\t\t<- #‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a Function literal's return",
				["\tconstant pick = () -> Edge {", "\t\t<- #‸", "\t}"],
			],
			[
				"a test's body",
				[
					"}",
					"",
					"tests {",
					'\ttest "picks" {',
					"\t\tconstant picked: Edge = #‸",
					"\t}",
				],
			],
			[
				"a refinement's predicate",
				["\ttype Backward = Edge where place(#‸)::is(@)"],
			],
			[
				"an if's body",
				[
					"\tfunction pick(_ flag: Boolean) -> Edge {",
					"\t\tif flag {",
					"\t\t\t<- #‸",
					"\t\t}",
					"",
					"\t\t<- #Back",
					"\t}",
				],
			],
			[
				"an else body",
				[
					"\tfunction pick(_ flag: Boolean) -> Edge {",
					"\t\tif flag {",
					"\t\t\t<- #Back",
					"\t\t} else {",
					"\t\t\t<- #‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a match arm under a wider return",
				[
					"\tfunction flip(_ size: Size) -> Edge | Size {",
					"\t\t<- match size -> Edge {",
					"\t\t\tcase #Small {",
					"\t\t\t\t<- #‸",
					"\t\t\t}",
					"\t\t\tcase #Large {",
					"\t\t\t\t<- #Back",
					"\t\t\t}",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a match arm in a Method call's Argument",
				[
					"\tconstant edges: List<Edge> = [#Front]",
					"\tconstant size: Size = #Small",
					"\tconstant more = edges::append(match size -> Edge {",
					"\t\tcase #Small {",
					"\t\t\t<- #‸",
					"\t\t}",
					"\t\tcase #Large {",
					"\t\t\t<- #Back",
					"\t\t}",
					"\t})",
				],
			],
		])("should offer the expected Choice's Cases in %s", (_, lines) => {
			expect(casesAt(lines)).toEqual(["Front (preselected)", "Back"])
		})

		it.each([
			[
				"a Method call's Argument",
				["\tconstant same = place(#Front)::is(#‸)"],
			],
			["an unannotated Constant", ["\tconstant picked = #‸"]],
		])("should offer every Choice's Cases in %s", (_, lines) => {
			expect(casesAt(lines)).toEqual([
				"Front",
				"Back",
				"Small",
				"Large",
				"Packed",
			])
		})

		// A call that leaves an Argument out pairs the rest with Parameters by
		// label, as the Compiler does.
		it("should offer the Choice of the Parameter a label names", () => {
			expect(
				casesAt([
					"\tfunction lay(at edge: Edge = #Front, sized size: Size) -> Size {",
					"\t\t<- size",
					"\t}",
					"",
					"\tconstant laid = lay(sized #‸)",
				]),
			).toEqual(["Small (preselected)", "Large"])
		})
	})

	describe("a declared name's detail", () => {
		it.each([
			[
				"a Function's body",
				[
					"\tfunction pick(_ count: Integer) -> Integer {",
					"\t\tconstant inner = 1",
					"\t\t<- inner‸",
					"\t}",
				],
			],
			[
				"an if's body",
				[
					"\tfunction pick(_ count: Integer) -> Integer {",
					"\t\tif true {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- inner‸",
					"\t\t}",
					"",
					"\t\t<- count",
					"\t}",
				],
			],
			[
				"an else body",
				[
					"\tfunction pick(_ count: Integer) -> Integer {",
					"\t\tif true {",
					"\t\t\t<- count",
					"\t\t} else {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- inner‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a match arm's body",
				[
					"\tfunction pick(_ count: Integer) -> Integer {",
					"\t\t<- match true -> Integer {",
					"\t\t\tcase true {",
					"\t\t\t\tconstant inner = 1",
					"\t\t\t\t<- inner‸",
					"\t\t\t}",
					"\t\t\tcase false {",
					"\t\t\t\t<- count",
					"\t\t\t}",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a Function literal's body",
				[
					"\tconstant picks = [1]::map((_ count: Integer) -> Integer {",
					"\t\tconstant inner = 1",
					"\t\t<- inner‸",
					"\t})",
				],
			],
			[
				"a Namespace Method's body",
				[
					"\tnamespace Picks {",
					"\t\tstatic pick(_ count: Integer) -> Integer {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- inner‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"an Overload's body",
				[
					"\tnamespace Picks {",
					"\t\toverload static pick {",
					"\t\t\t() -> Integer {",
					"\t\t\t\t<- 1",
					"\t\t\t}",
					"",
					"\t\t\t(_ count: Integer) -> Integer {",
					"\t\t\t\tconstant inner = 1",
					"\t\t\t\t<- inner‸",
					"\t\t\t}",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a provided Method's body",
				[
					"\tprotocol Picking {",
					"\t\tpick(_ count: Integer) -> Integer {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- inner‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a Function literal in a Parameter default",
				[
					"\tfunction apply(",
					"\t\t_ step: (_: Integer) -> Integer = (_ count: Integer) -> Integer {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- inner‸",
					"\t\t},",
					"\t) -> Integer {",
					"\t\t<- step(1)",
					"\t}",
				],
			],
			// The Compiler refuses both, but they are read as they are typed.
			[
				"a Function literal in a Case payload default",
				[
					"\tchoice Job {",
					"\t\tRun { step: (_: Integer) -> Integer } = {",
					"\t\t\tstep = (_ count: Integer) -> Integer {",
					"\t\t\t\tconstant inner = 1",
					"\t\t\t\t<- inner‸",
					"\t\t\t},",
					"\t\t},",
					"\t}",
				],
			],
			[
				"a Function literal in a refinement's predicate",
				[
					"\ttype Small = List<Integer> where @::hasOnlyItems(",
					"\t\twhere (_ count: Integer) -> Boolean {",
					"\t\t\tconstant inner = 1",
					"\t\t\t<- count::isLessThan(inner‸)",
					"\t\t},",
					"\t)",
				],
			],
		])("should carry the Types of the names %s declares", (_, lines) => {
			let { source, cursor } = atMarker([
				"implementation {",
				...lines,
				"}",
			])

			expect(entryFor(source, cursor, "inner")?.detail).toBe("Integer")
			expect(entryFor(source, cursor, "count")?.detail).toBe("Integer")
		})

		it.each([
			[
				"a test's body",
				[
					'\ttest "picks" {',
					"\t\tconstant inner = 1",
					"\t\texpect inner‸::is(1)",
					"\t}",
				],
			],
			[
				"a suite's test",
				[
					'\tsuite "picks" {',
					'\t\ttest "picks" {',
					"\t\t\tconstant inner = 1",
					"\t\t\texpect inner‸::is(1)",
					"\t\t}",
					"\t}",
				],
			],
		])("should carry the Type of a name %s declares", (_, lines) => {
			let { source, cursor } = atMarker([
				"implementation {",
				"}",
				"",
				"tests {",
				...lines,
				"}",
			])

			expect(entryFor(source, cursor, "inner")?.detail).toBe("Integer")
		})

		it("should carry a Method Parameter's @param text", () => {
			let { source, cursor } = atMarker([
				"implementation {",
				"\tnamespace Picks {",
				"\t\t/// Picks one.",
				"\t\t///",
				"\t\t/// @param count — how many to pick",
				"\t\tstatic pick(_ count: Integer) -> Integer {",
				"\t\t\t<- count‸",
				"\t\t}",
				"\t}",
				"}",
			])

			expect(entryFor(source, cursor, "count")?.documentation).toBe(
				"how many to pick",
			)
		})
	})

	describe("a Namespace Property's documentation", () => {
		let namespace = (indent: string) => [
			`${indent}namespace Thing {`,
			`${indent}\t/// What to greet with.`,
			`${indent}\tstatic label = "hi"`,
			`${indent}}`,
			"",
		]

		it.each([
			[
				"a Function's body",
				[
					"\tfunction greet() -> String {",
					...namespace("\t\t"),
					"\t\t<- Thing.‸",
					"\t}",
				],
			],
			[
				"an if's body",
				[
					"\tfunction greet() -> String {",
					"\t\tif true {",
					...namespace("\t\t\t"),
					"\t\t\t<- Thing.‸",
					"\t\t}",
					"",
					'\t\t<- ""',
					"\t}",
				],
			],
			[
				"a Function literal's body",
				[
					"\tconstant greet = () -> String {",
					...namespace("\t\t"),
					"\t\t<- Thing.‸",
					"\t}",
				],
			],
			[
				"a Namespace Method's body",
				[
					"\tnamespace Greetings {",
					"\t\tstatic greet() -> String {",
					...namespace("\t\t\t"),
					"\t\t\t<- Thing.‸",
					"\t\t}",
					"\t}",
				],
			],
			[
				"a match arm's body",
				[
					"\tconstant greeting = match true -> String {",
					"\t\tcase true {",
					...namespace("\t\t\t"),
					"\t\t\t<- Thing.‸",
					"\t\t}",
					"\t\tcase false {",
					'\t\t\t<- ""',
					"\t\t}",
					"\t}",
				],
			],
		])(
			"should carry the description of a Property %s declares",
			(_, lines) => {
				let { source, cursor } = atMarker([
					"implementation {",
					...lines,
					"}",
				])

				expect(entryFor(source, cursor, "label")?.documentation).toBe(
					"What to greet with.",
				)
			},
		)

		// A Namespace of the same name in a body is another Namespace, whose
		// descriptions are not the top level one's.
		it.each([
			["a Function's body", "\tfunction greet() -> String {"],
			["a Function literal's body", "\tconstant greet = () -> String {"],
		])(
			"should read the Namespace the dot names when %s declares its name too",
			(_, opener) => {
				let { source, cursor } = atMarker([
					"implementation {",
					"\tnamespace Thing {",
					"\t\t/// Top level.",
					'\t\tstatic label = "hi"',
					"\t}",
					"",
					opener,
					"\t\tnamespace Thing {",
					"\t\t\t/// Inner.",
					'\t\t\tstatic label = "inner"',
					"\t\t}",
					"",
					"\t\t<- Thing.label",
					"\t}",
					"",
					"\tconstant shown = Thing.‸",
					"}",
				])

				expect(entryFor(source, cursor, "label")?.documentation).toBe(
					"Top level.",
				)
			},
		)
	})
})
