import { describe, expect, it } from "bun:test"
import * as path from "node:path"

import { enrichDocument, parseDocument } from "@essence-lang/compiler/documents"
import { enrich } from "@essence-lang/compiler/enricher"
import { parseWithDiagnostics } from "@essence-lang/compiler/parser"
import type { common } from "@essence-lang/interfaces"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"
import {
	type CallHierarchyIncomingCall,
	CallHierarchyIncomingCallsRequest,
	type CallHierarchyOutgoingCall,
	CallHierarchyOutgoingCallsRequest,
	CallHierarchyPrepareRequest,
	type CallHierarchyItem as LspCallHierarchyItem,
} from "vscode-languageserver/node"

import { uriOf } from "../analyse"
import {
	type CallHierarchyCalls,
	findIncomingCalls,
	findOutgoingCalls,
	prepareCallHierarchy,
	singleDocument,
} from "../callHierarchy"
import { makeSessionWorkspace, startSession } from "./lspSession"

const filePath = "/nowhere/Main.es"

function analyse(source: string) {
	let { program } = parseWithDiagnostics(source)
	let { program: enrichedProgram } = enrich(program)

	return singleDocument(filePath, program, enrichedProgram)
}

function prepare(source: string, cursor: common.Cursor) {
	return prepareCallHierarchy(analyse(source), filePath, cursor)
}

function incoming(source: string, cursor: common.Cursor) {
	return findIncomingCalls(analyse(source), filePath, cursor)
}

function outgoing(source: string, cursor: common.Cursor) {
	return findOutgoingCalls(analyse(source), filePath, cursor)
}

// The expectations are about who calls whom and how often. Call Positions
// are asserted only where they carry the point of a test.
function summarise(calls: Array<CallHierarchyCalls>) {
	return calls.map((entry) => ({
		name: entry.item.name,
		kind: entry.item.kind,
		container: entry.item.container,
		calls: entry.ranges.length,
	}))
}

describe("Call Hierarchy", () => {
	it("should prepare an item on a Function declaration name", () => {
		let source = [
			"implementation {",
			"\tfunction helper(_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"}",
		].join("\n")

		expect(prepare(source, { line: 2, column: 11 })).toEqual({
			name: "helper",
			kind: "function",
			container: null,
			filePath,
			// The whole Statement, so that an Editor can reveal the
			// Function as it is written.
			range: {
				start: { line: 2, column: 2 },
				end: { line: 4, column: 3 },
			},
			selectionRange: {
				start: { line: 2, column: 11 },
				end: { line: 2, column: 17 },
			},
		})
	})

	it("should prepare a Method with the Namespace it belongs to", () => {
		let source = [
			"implementation {",
			"\tnamespace Doubler for Integer {",
			"\t\tdouble() -> Integer {",
			"\t\t\t<- @::add(@)",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		let item = prepare(source, { line: 3, column: 3 })

		expect(item?.name).toBe("double")
		expect(item?.kind).toBe("method")
		expect(item?.container).toBe("Doubler")
	})

	it("should prepare the same item from a call site as from the declaration", () => {
		let source = [
			"implementation {",
			"\tfunction helper(_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"",
			"\tfunction first() -> Integer {",
			"\t\t<- helper(1)",
			"\t}",
			"}",
		].join("\n")

		expect(prepare(source, { line: 7, column: 8 })).toEqual(
			prepare(source, { line: 2, column: 11 }),
		)
	})

	it("should prepare nothing on a Constant, even one holding a Function", () => {
		let source = [
			"implementation {",
			"\tconstant total = 1",
			"\tconstant double = (_ value: Integer) -> Integer {",
			"\t\t<- value::add(value)",
			"\t}",
			"",
			"\tTerminal.inspect(double(total)::toString())",
			"}",
		].join("\n")

		expect(prepare(source, { line: 2, column: 12 })).toBeNull()
		expect(prepare(source, { line: 3, column: 12 })).toBeNull()
	})

	it("should report incoming calls per calling Function and from the top level", () => {
		let source = [
			"implementation {",
			"\tfunction helper(_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"",
			"\tfunction first() -> Integer {",
			"\t\t<- helper(1)",
			"\t}",
			"",
			"\tfunction second() -> Integer {",
			"\t\t<- helper(2)::add(helper(3))",
			"\t}",
			"",
			"\tTerminal.inspect(helper(4)::toString())",
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{ name: "first", kind: "function", container: null, calls: 1 },
			{ name: "second", kind: "function", container: null, calls: 2 },
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})

	it("should report outgoing calls to a Function and to a Method, skipping builtins", () => {
		let source = [
			"implementation {",
			"\tfunction helper(_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"",
			"\tnamespace Doubler for Integer {",
			"\t\tdouble() -> Integer {",
			"\t\t\t<- @::add(@)",
			"\t\t}",
			"\t}",
			"",
			"\tfunction caller(_ value: Integer) -> Integer {",
			"\t\t<- helper(value::double())::add(1)",
			"\t}",
			"}",
		].join("\n")

		// `add` is a standard library Method with no Declaration in this
		// document, so it is left out.
		expect(summarise(outgoing(source, { line: 12, column: 11 }))).toEqual([
			{ name: "helper", kind: "function", container: null, calls: 1 },
			{
				name: "double",
				kind: "method",
				container: "Doubler",
				calls: 1,
			},
		])
	})

	it("should report a static Method called through its Namespace name", () => {
		let source = [
			"implementation {",
			"\tnamespace Greetings {",
			"\t\tstatic fallback() -> String {",
			'\t\t\t<- "Hello, stranger!"',
			"\t\t}",
			"",
			"\t\tstatic shout() -> String {",
			"\t\t\t<- Greetings.fallback()",
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 3, column: 10 }))).toEqual([
			{
				name: "shout",
				kind: "staticMethod",
				container: "Greetings",
				calls: 1,
			},
		])
	})

	it("should aggregate calls across an Overload set", () => {
		let source = [
			"implementation {",
			"\tnamespace Combiner for Integer {",
			"\t\toverload combine {",
			"\t\t\t(_ other: Integer) -> Integer {",
			"\t\t\t\t<- @::add(other)",
			"\t\t\t}",
			"",
			"\t\t\t(_ other: Integer, _ third: Integer) -> Integer {",
			"\t\t\t\t<- @::add(other)::add(third)",
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"",
			"\tfunction useBoth(_ value: Integer) -> Integer {",
			"\t\t<- value::combine(1)::combine(2, 3)",
			"\t}",
			"}",
		].join("\n")

		// Both Overloads share one name and so one Declaration, as renaming
		// treats them: one item with both calls.
		let calls = incoming(source, { line: 3, column: 12 })

		expect(summarise(calls)).toEqual([
			{
				name: "useBoth",
				kind: "function",
				container: null,
				calls: 2,
			},
		])

		expect(calls[0].ranges.map((range) => range.start)).toEqual([
			{ line: 15, column: 13 },
			{ line: 15, column: 25 },
		])
	})

	it("should report a recursive Function as its own caller and callee", () => {
		let source = [
			"implementation {",
			"\tfunction countdown(_ value: Integer) -> Integer {",
			"\t\tif value::isLessThan(1) {",
			"\t\t\t<- 0",
			"\t\t}",
			"",
			"\t\t<- countdown(value::subtract(1))",
			"\t}",
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{ name: "countdown", kind: "function", container: null, calls: 1 },
		])

		expect(summarise(outgoing(source, { line: 2, column: 11 }))).toEqual([
			{ name: "countdown", kind: "function", container: null, calls: 1 },
		])
	})

	it("should see a call made inside a Match Guard", () => {
		let source = [
			"implementation {",
			"\tfunction isBig(_ value: Integer) -> Boolean {",
			"\t\t<- value::isGreaterThan(100)",
			"\t}",
			"",
			"\tfunction describe(_ value: Integer) -> String {",
			"\t\t<- match value -> String {",
			'\t\t\tcase Integer where isBig(value) { <- "big" }',
			'\t\t\tcase Integer { <- "small" }',
			"\t\t}",
			"\t}",
			"}",
		].join("\n")

		let calls = incoming(source, { line: 2, column: 11 })

		expect(summarise(calls)).toEqual([
			{ name: "describe", kind: "function", container: null, calls: 1 },
		])

		expect(calls[0].ranges[0].start).toEqual({ line: 8, column: 23 })
	})

	it("should attribute a call inside a Function value to the enclosing named caller", () => {
		let source = [
			"implementation {",
			"\tfunction helper(_ value: Integer) -> Integer {",
			"\t\t<- value",
			"\t}",
			"",
			"\tfunction outer() -> Integer {",
			"\t\tconstant twice = (_ value: Integer) -> Integer {",
			"\t\t\t<- helper(value)",
			"\t\t}",
			"",
			"\t\t<- twice(2)",
			"\t}",
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{ name: "outer", kind: "function", container: null, calls: 1 },
		])
	})

	it("should attribute a call in a Namespace Property initialiser to the Property", () => {
		let source = [
			"implementation {",
			"\tfunction seedValue() -> Integer {",
			"\t\t<- 1",
			"\t}",
			"",
			"\tnamespace Holder {",
			"\t\tstatic seed = seedValue()",
			"\t}",
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{
				name: "seed",
				kind: "property",
				container: "Holder",
				calls: 1,
			},
		])
	})

	// A call on a Union receiver dispatches per member Type, so it calls
	// each member's Method from the one site.
	it("should credit a call dispatched on a Union receiver to each member's Method", () => {
		let source = [
			"implementation {",
			"\tnamespace Describer for Integer {",
			"\t\tdescribe() -> String {",
			'\t\t\t<- "a whole number"',
			"\t\t}",
			"\t}",
			"",
			"\tnamespace RationalDescriber for Rational {",
			"\t\tdescribe() -> String {",
			'\t\t\t<- "a fraction"',
			"\t\t}",
			"\t}",
			"",
			"\tconstant amount: Integer | Rational = 1",
			"\tconstant described = amount::describe()",
			"}",
		].join("\n")
		let caller = [
			{
				name: "implementation",
				kind: "implementation" as const,
				container: null,
				calls: 1,
			},
		]

		expect(summarise(incoming(source, { line: 3, column: 3 }))).toEqual(
			caller,
		)
		expect(summarise(incoming(source, { line: 9, column: 3 }))).toEqual(
			caller,
		)
	})

	// A Union-typed Argument no Overload takes whole splits the call by member,
	// and each Overload's set is one Method.
	it("should credit a call dispatched on its Argument to the Method", () => {
		let source = [
			"implementation {",
			"\tnamespace Greeter for String {",
			"\t\toverload greet {",
			"\t\t\t(_ count: Integer) -> String {",
			'\t\t\t\t<- "a count"',
			"\t\t\t}",
			"",
			"\t\t\t(_ flag: Boolean) -> String {",
			'\t\t\t\t<- "a flag"',
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"",
			"\tconstant either: Integer | Boolean = 1",
			'\tconstant greeted = "hi"::greet(either)',
			"}",
		].join("\n")

		expect(summarise(incoming(source, { line: 3, column: 12 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})
})

// `= @::length()` is a call made by the Declaration the default is written on,
// so it is an outgoing call of that Method.
describe("Call Hierarchy of a call written in a default", () => {
	let source = [
		"implementation {",
		"\tfunction length() -> Integer {",
		"\t\t<- 4",
		"\t}",
		"",
		"\tfunction upTo(_ end: Integer = length()) -> Integer {",
		"\t\t<- end",
		"\t}",
		"}",
	].join("\n")

	it("lists it among the caller's outgoing calls", () => {
		expect(summarise(outgoing(source, { line: 6, column: 11 }))).toEqual([
			{ name: "length", kind: "function", container: null, calls: 1 },
		])
	})

	it("lists the caller among the callee's incoming calls", () => {
		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{ name: "upTo", kind: "function", container: null, calls: 1 },
		])
	})
})

// A walk with no case for a `define` would report a Function called only from
// an arm as called by nobody.
describe("Call Hierarchy inside a define", () => {
	let source = [
		"implementation {",
		"\tfunction passes (_ score: Integer) -> Boolean {",
		"\t\t<- true",
		"\t}",
		"\tfunction fallback () -> String {",
		'\t\t<- "F"',
		"\t}",
		"\tfunction grade (_ score: Integer) -> String {",
		"\t\t<- define {",
		'\t\t\tas "A" if passes(score)',
		"\t\t\tas fallback() otherwise",
		"\t\t}",
		"\t}",
		"}",
	].join("\n")

	it("should find the caller of a Function called from an arm's condition", () => {
		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{
				name: "grade",
				kind: "function",
				container: null,
				calls: 1,
			},
		])
	})

	it("should list both arms' calls as outgoing from the caller", () => {
		expect(
			summarise(outgoing(source, { line: 8, column: 11 })).map(
				(entry) => entry.name,
			),
		).toEqual(["passes", "fallback"])
	})
})

// A walk with no case for `start` and `complete` would report the Functions
// called under them as called by nobody.
describe("Call Hierarchy through start and complete", () => {
	let source = [
		"implementation {",
		"\tfunction doubled(_ value: Integer) -> Future<Integer> {",
		"\t\t<- complete Async.deferred(() { <- value })",
		"\t}",
		"",
		"\tfunction twice(_ value: Integer) -> Future<Integer> {",
		"\t\t<- complete doubled(value)",
		"\t}",
		"",
		"\tconstant answer = complete twice(21)",
		"\tconstant running = start twice(21)",
		"}",
	].join("\n")

	it("should count a call under either Keyword as an incoming call", () => {
		expect(summarise(incoming(source, { line: 6, column: 11 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 2,
			},
		])
	})

	it("should see the call a completing body makes under the Keyword", () => {
		expect(summarise(outgoing(source, { line: 6, column: 11 }))).toEqual([
			{ name: "doubled", kind: "function", container: null, calls: 1 },
		])
	})
})

describe("Call Hierarchy of a Protocol-provided Method", () => {
	let source = [
		"implementation {",
		"\tfunction scaled(_ value: Rational) -> Rational {",
		"\t\t<- value",
		"\t}",
		"",
		"\tprotocol Shape {",
		"\t\tarea() -> Rational",
		"",
		"\t\tdoubled() -> Rational {",
		"\t\t\t<- scaled(@::area())::add(@::area())",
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
		"\tTerminal.inspect(square::doubled())",
		"}",
	].join("\n")

	it("should prepare it with the Protocol it belongs to", () => {
		let item = prepare(source, { line: 9, column: 3 })

		expect(item?.name).toBe("doubled")
		expect(item?.kind).toBe("method")
		expect(item?.container).toBe("Shape")
	})

	it("should prepare nothing on a requirement", () => {
		expect(prepare(source, { line: 7, column: 3 })).toBeNull()
	})

	it("should list what its body calls as its outgoing calls", () => {
		expect(summarise(outgoing(source, { line: 9, column: 3 }))).toEqual([
			{ name: "scaled", kind: "function", container: null, calls: 1 },
		])
	})

	it("should list it as a caller of what its body calls", () => {
		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{ name: "doubled", kind: "method", container: "Shape", calls: 1 },
		])
	})

	it("should list a conformer's call of it as an incoming call", () => {
		expect(summarise(incoming(source, { line: 9, column: 3 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})
})

describe("Call Hierarchy inside a refused value", () => {
	let source = [
		"implementation {",
		"\tfunction helper(_ value: Integer) -> List<Integer> {",
		"\t\t<- [value]",
		"\t}",
		"",
		"\tconstant first = helper(1)[0]",
		"\tconstant kept = [1]::removeEvery(where (item) {",
		"\t\tfunction keep(_ value: Integer) -> Boolean {",
		"\t\t\t<- true",
		"\t\t}",
		"",
		"\t\t<- keep(item)",
		"\t})[0]",
		"}",
	].join("\n")

	it("should count a call written in front of the brackets", () => {
		expect(summarise(incoming(source, { line: 2, column: 11 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})

	it("should prepare a Function declared in front of the brackets", () => {
		expect(prepare(source, { line: 8, column: 13 })?.name).toBe("keep")
		expect(summarise(incoming(source, { line: 8, column: 13 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})
})

describe("Call Hierarchy inside a Parameter's default", () => {
	let source = [
		"implementation {",
		"\tfunction run(_ f: () -> Integer = () -> Integer {",
		"\t\tfunction inner() -> Integer {",
		"\t\t\t<- 1",
		"\t\t}",
		"",
		"\t\t<- inner()",
		"\t}) -> Integer {",
		"\t\t<- f()",
		"\t}",
		"",
		"\tTerminal.inspect(run())",
		"}",
	].join("\n")

	it("should prepare a Function declared in the default", () => {
		expect(prepare(source, { line: 3, column: 12 })?.name).toBe("inner")
	})

	it("should credit the default's call to the Function it belongs to", () => {
		expect(summarise(incoming(source, { line: 3, column: 12 }))).toEqual([
			{ name: "run", kind: "function", container: null, calls: 1 },
		])
	})
})

describe("Call Hierarchy of a refinement's predicate", () => {
	let source = [
		"implementation {",
		"\tnamespace Checks for Integer {",
		"\t\tisSmall() -> Boolean {",
		"\t\t\t<- @::isLessThan(10)",
		"\t\t}",
		"\t}",
		"",
		"\ttype Small = Integer where @::isSmall()",
		"",
		"\tconstant value: Small = 3",
		"}",
	].join("\n")

	it("should count the predicate's call as an incoming call", () => {
		expect(summarise(incoming(source, { line: 3, column: 3 }))).toEqual([
			{
				name: "implementation",
				kind: "implementation",
				container: null,
				calls: 1,
			},
		])
	})
})

// Only the standard library declares natives, so the document is analysed as
// one of its files.
describe("Call Hierarchy of a native Method's default", () => {
	let source = [
		"declarations {",
		"\tnamespace Sizes for Integer {",
		"\t\tsize() -> Integer",
		"",
		"\t\tmeasured(to end: Integer = @::size()) -> Integer",
		"",
		"\t\tdoubled() -> Integer {",
		"\t\t\t<- @::add(@)",
		"\t\t}",
		"",
		"\t\ttripled() -> Integer {",
		"\t\t\t<- @::add(@)::add(@)",
		"\t\t}",
		"\t}",
		"}",
	].join("\n")

	let filePath = path.join(STDLIB_DIRECTORY, "Sizes.es")

	function analyseLibrary() {
		let { program } = parseDocument(source, filePath)
		let { program: enrichedProgram } = enrichDocument(program, filePath)

		return singleDocument(filePath, program, enrichedProgram)
	}

	it("should credit the call to the Method whose default makes it", () => {
		expect(
			summarise(
				findIncomingCalls(analyseLibrary(), filePath, {
					line: 3,
					column: 3,
				}),
			),
		).toEqual([
			{ name: "measured", kind: "method", container: "Sizes", calls: 1 },
		])
	})

	it("should list the call among that Method's outgoing calls", () => {
		expect(
			summarise(
				findOutgoingCalls(analyseLibrary(), filePath, {
					line: 5,
					column: 3,
				}),
			),
		).toEqual([
			{ name: "size", kind: "method", container: "Sizes", calls: 1 },
		])
	})
})

// The real Server over a workspace, since the files a call crosses need not be
// open.
describe("Call Hierarchy across files", () => {
	const shapes = [
		"implementation {",
		"\ttype Circle = { radius: Integer }",
		"\tnamespace Circles for Circle {",
		"\t\tarea() -> Integer {",
		"\t\t\t<- square(@.radius)",
		"\t\t}",
		"\t}",
		"\tfunction square(_ side: Integer) -> Integer {",
		"\t\t<- side::multiply(with side)",
		"\t}",
		"}",
		"",
		"export {",
		"\tCircle",
		"\tCircles",
		"\tsquare",
		"}",
	].join("\n")
	const files = {
		"Shapes.es": shapes,
		"Index.es":
			'implementation {}\n\nexport {\n\tfrom "./Shapes.es" { square as squared }\n}\n',
		"Aliased.es": [
			"import {",
			'\tfrom "./Shapes.es" { square as power }',
			"}",
			"",
			"implementation {",
			"\tfunction cube(_ side: Integer) -> Integer {",
			"\t\t<- power(side)::multiply(with side)",
			"\t}",
			"}",
			"",
			"export {",
			"\tcube",
			"}",
		].join("\n"),
		"Forwarded.es": [
			"import {",
			'\tfrom "./Index.es" { squared }',
			"}",
			"",
			"implementation {",
			"\tconstant nine = squared(3)",
			"\tconstant four = squared(2)",
			"}",
			"",
			"tests {",
			'\ttest "squares" {',
			"\t\texpect squared(1)::is(1)",
			"\t}",
			"}",
		].join("\n"),
		"Methods.es": [
			"import {",
			'\tfrom "./Shapes.es" {',
			"\t\tCircle",
			"\t\tCircles",
			"\t}",
			"}",
			"",
			"implementation {",
			"\tfunction cover(_ circle: Circle) -> Integer {",
			"\t\t<- circle::area()",
			"\t}",
			"}",
			"",
			"export {",
			"\tcover",
			"}",
		].join("\n"),
		// A `square` of its own, which is another Function.
		"Apart.es": [
			"implementation {",
			"\tfunction square(_ side: Integer) -> Integer {",
			"\t\t<- side",
			"\t}",
			"\tconstant one = square(1)",
			"}",
		].join("\n"),
	}

	// The Item where a name is first written in a file, and its calls in one
	// direction. Each is `File: name` with the text at each call.
	async function callsOf(
		fileName: keyof typeof files,
		name: string,
		direction: "incoming" | "outgoing",
	) {
		let workspace = makeSessionWorkspace(files)
		let session = startSession()
		let lines = files[fileName].split("\n")
		let line = lines.findIndex((each) => each.includes(name))

		try {
			await session.initialize([workspace.root])
			await session.open(workspace.pathOf(fileName), files[fileName])

			let { result: items } = await session.request<
				Array<LspCallHierarchyItem>
			>(CallHierarchyPrepareRequest.type, {
				textDocument: { uri: uriOf(workspace.pathOf(fileName)) },
				position: { line, character: lines[line]!.indexOf(name) },
			})
			let [item] = items
			let { result: calls } = await session.request<
				Array<CallHierarchyIncomingCall & CallHierarchyOutgoingCall>
			>(
				direction === "incoming"
					? CallHierarchyIncomingCallsRequest.type
					: CallHierarchyOutgoingCallsRequest.type,
				{ item },
			)

			return {
				item: labelOf(item!),
				calls: calls
					.map((call) => {
						let other =
							direction === "incoming" ? call.from : call.to
						let caller = direction === "incoming" ? other : item!
						let written =
							files[
								path.basename(caller.uri) as keyof typeof files
							].split("\n")

						return [
							labelOf(other),
							...call.fromRanges.map(({ start, end }) =>
								written[start.line]!.slice(
									start.character,
									end.character,
								),
							),
						]
					})
					.sort((left, right) => left[0]!.localeCompare(right[0]!)),
			}
		} finally {
			await session.dispose()
			workspace.dispose()
		}
	}

	function labelOf({ uri, name }: LspCallHierarchyItem): string {
		return `${path.basename(uri)}: ${name}`
	}

	it("should list the callers of an exported Function in other Modules", async () => {
		expect(await callsOf("Shapes.es", "square(_", "incoming")).toEqual({
			item: "Shapes.es: square",
			calls: [
				["Aliased.es: cube", "power"],
				["Forwarded.es: implementation", "squared", "squared"],
				["Forwarded.es: tests", "squared"],
				["Shapes.es: area", "square"],
			],
		})
	})

	it("should lead from a call to the Function another Module declares", async () => {
		expect(await callsOf("Forwarded.es", "squared(3)", "incoming")).toEqual(
			await callsOf("Shapes.es", "square(_", "incoming"),
		)
	})

	it("should list what a Function calls in other Modules", async () => {
		expect(await callsOf("Aliased.es", "cube(", "outgoing")).toEqual({
			item: "Aliased.es: cube",
			calls: [["Shapes.es: square", "power"]],
		})
	})

	it("should follow a Method through the Namespace that holds it", async () => {
		expect(await callsOf("Methods.es", "cover(", "outgoing")).toEqual({
			item: "Methods.es: cover",
			calls: [["Shapes.es: area", "area"]],
		})
		expect(await callsOf("Shapes.es", "area()", "incoming")).toEqual({
			item: "Shapes.es: area",
			calls: [["Methods.es: cover", "area"]],
		})
	})

	it("should keep a Function of the same name apart", async () => {
		expect(await callsOf("Apart.es", "square(_", "incoming")).toEqual({
			item: "Apart.es: square",
			calls: [["Apart.es: implementation", "square"]],
		})
	})
})
