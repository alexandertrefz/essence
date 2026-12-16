import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { printType } from "../printType"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"
import { analysedDiagnosticsFor } from "./followedHelps"

// An expected Type reaches every literal at any depth. See "Expected Types
// reach every literal" in packages/compiler/src/enricher/DEVELOPMENT.md.

const statusAndTask = `choice Status {
		Open,
		Finished,
	}

	type Task = { title: String, status: Status }`

function codesFor(body: string): Array<string> {
	return analysedDiagnosticsFor(`implementation {\n${body}\n}`)
		.filter((diagnostic) => diagnostic.severity === "error")
		.map((diagnostic) => diagnostic.code)
}

// Runs the emitted Program and captures what `Terminal.inspect` prints.
async function run(body: string): Promise<Array<string>> {
	let parsed = parseWithDiagnostics(`implementation {\n${body}\n}`)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(enriched.diagnostics).toEqual([])
	expect(validate(enriched.program)).toEqual([])

	let javascript = rewrite(optimise(simplify(enriched.program)))
	let directory = mkdtempSync(join(tmpdir(), "essence-bidirectional-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, javascript)

	let output: Array<string> = []
	let originalLog = console.log

	console.log = (...args: Array<unknown>) => {
		output.push(args.map((arg) => String(arg)).join(" "))
	}

	try {
		await import(file)
	} finally {
		console.log = originalLog
		rmSync(directory, { recursive: true, force: true })
	}

	return output
}

// The printed Type of each Constant's value, in order.
function valueTypes(body: string): Array<string> {
	let parsed = parseWithDiagnostics(`implementation {\n${body}\n}`)
	let enriched = enrich(parsed.program)

	expect(enriched.diagnostics).toEqual([])

	return enriched.program.implementation.nodes.flatMap((node) =>
		node.nodeType === "ConstantDeclarationStatement"
			? [printType(node.value.type)]
			: [],
	)
}

describe("An expected Type", () => {
	describe("reaching written containers", () => {
		it("fits a List of Records that differ in a bare Case, from an annotation, a return Type and a member", async () => {
			expect(
				await run(`
					${statusAndTask}
					type Board = { tasks: List<Task> }

					constant tasks: List<Task> = [
						{ title = "a", status = #Open },
						{ title = "b", status = #Finished },
					]

					function made() -> List<Task> {
						<- [{ title = "c", status = #Open }, { title = "d", status = #Finished }]
					}

					constant board: Board = {
						tasks = [{ title = "e", status = #Open }, { title = "f", status = #Finished }],
					}

					Terminal.inspect(tasks::length())
					Terminal.inspect(made()::length())
					Terminal.inspect(board.tasks::length())`),
			).toEqual(["2", "2", "2"])
		})

		it("makes a List or Dictionary literal the Type it was checked against", () => {
			expect(
				valueTypes(`
					${statusAndTask}

					constant tasks: List<Task> = [{ title = "a", status = #Open }]
					constant byName: Dictionary<String, Task> = [
						"a" = { title = "a", status = #Open },
					]
					constant loose = [{ title = "a", status = #Open }]`),
			).toEqual([
				"List<Task>",
				"Dictionary<String, Task>",
				"List<{ title: String, status: Status#Open }>",
			])
		})
	})

	describe("reaching a Function literal", () => {
		it("types its Parameters from an annotation, a member, a return Type, a List item and a Dictionary value", async () => {
			expect(
				await run(`
					constant increment: (_: Integer) -> Integer = (value) { <- value::add(1) }
					constant operations: { double: (_: Integer) -> Integer } = {
						double = (value) { <- value::multiply(with 2) },
					}
					constant steps: List<(_: Integer) -> Integer> = [(value) { <- value::add(10) }]
					constant named: Dictionary<String, (_: Integer) -> Integer> = [
						"negate" = (value) { <- value::negate() },
					]

					function adder(of amount: Integer) -> (_: Integer) -> Integer {
						<- (value) { <- value::add(amount) }
					}

					Terminal.inspect(increment(1))
					Terminal.inspect(operations.double(4))
					Terminal.inspect(steps::length())
					Terminal.inspect(named::length())
					Terminal.inspect(adder(of 5)(1))`),
			).toEqual(["2", "8", "1", "1", "6"])
		})

		it("types the arms of a define from the Constant's annotation", async () => {
			expect(
				await run(`
					constant upward = true
					constant picked: (_: Integer) -> Integer = define {
						as (value) { <- value::add(1) } if upward
						as (value) { <- value } otherwise
					}

					Terminal.inspect(picked(1))`),
			).toEqual(["2"])
		})

		it("types a literal inside a written Record or List passed as an Argument", async () => {
			expect(
				await run(`
					function applied(_ holder: { f: (_: Integer) -> Integer }) -> Integer {
						<- holder.f(1)
					}

					function counted(_ steps: List<(_: Integer) -> Integer>) -> Integer {
						<- steps::length()
					}

					Terminal.inspect(applied({ f = (value) { <- value::add(1) } }))
					Terminal.inspect(counted([(value) { <- value }, (value) { <- value }]))`),
			).toEqual(["2", "2"])
		})

		it("reports a body that does not answer the expected Type once", () => {
			expect(
				codesFor(
					'constant wrong: (_: Integer) -> Integer = (value) { <- "x" }',
				),
			).toEqual(["return-type-mismatch"])
		})

		it("still refuses a literal nothing expects a Function Type of", () => {
			expect(
				codesFor("constant increment = (value) { <- value::add(1) }"),
			).toEqual(["uninferable-parameter-type"])
		})
	})

	describe("met by a Union", () => {
		it("fits where every member fits", async () => {
			expect(
				await run(`
					type Named = { name: String }
					type Visitor = { name: String, age: Integer } | { name: String, city: String }
					type Small = Integer where @::isLessThan(10)
					type Even = Integer where @::isEven()

					function label(_ thing: Named) -> String {
						<- thing.name
					}

					function widened(_ value: Small | Even) -> Integer {
						<- value
					}

					constant visitor: Visitor = { name = "Ada", age = 36 }
					constant small: Small = 3

					Terminal.inspect(label(visitor))
					Terminal.inspect(widened(small))`),
			).toEqual(['"Ada"', "3"])
		})

		it("refuses where one member does not fit", () => {
			expect(
				codesFor(`
					type Named = { name: String }

					function label(_ thing: Named) -> String {
						<- thing.name
					}

					constant visitor: { name: String } | { city: String } = { city = "Oslo" }

					Terminal.inspect(label(visitor))`),
			).toEqual(["argument-type-mismatch"])
		})
	})

	describe("reaching a Match", () => {
		it("gives a Match without an arrow its Type from a return Type, an annotation and a Parameter", async () => {
			expect(
				await run(`
					${statusAndTask}

					function label(_ status: Status) -> String {
						<- match status {
							case #Open { <- "open" }
							case #Finished { <- "done" }
						}
					}

					function shout(_ text: String) -> String {
						<- text::uppercase()
					}

					function pick<Item>(_ items: List<Item>, fallback fallback: Item) -> Item {
						<- match items::firstItem() {
							case #Value(item) { <- item }
							case #Empty { <- fallback }
						}
					}

					constant status: Status = #Finished
					constant next: Status = match status {
						case #Open { <- #Finished }
						case #Finished { <- match status { case #Open { <- #Finished } case #Finished { <- #Open } } }
					}

					Terminal.inspect(label(status))
					Terminal.inspect(shout(match next {
						case #Open { <- "open" }
						case #Finished { <- "done" }
					}))
					Terminal.inspect(pick([4, 5], fallback 0))`),
			).toEqual(['"done"', '"OPEN"', "4"])
		})

		it("refuses a Match without an arrow where nothing expects a Type", () => {
			expect(
				codesFor(`
					${statusAndTask}

					constant status: Status = #Open
					constant label = match status {
						case #Open { <- "open" }
						case #Finished { <- "done" }
					}`),
			).toEqual(["match-without-type"])
		})

		it("refuses one passed to a Type Parameter, which the call decides", () => {
			expect(
				codesFor(`
					${statusAndTask}

					constant status: Status = #Open

					Terminal.inspect(match status {
						case #Open { <- "open" }
						case #Finished { <- "done" }
					})`),
			).toEqual(["match-without-type"])
		})
	})

	describe("reaching a call's open Type Parameters", () => {
		it("binds what the Arguments leave open from an annotation and a return Type", async () => {
			expect(
				await run(`
					function emptied<Item>() -> List<Item> {
						<- []
					}

					function nothing<Item is Printable>() -> Optional<Item> {
						<- #Empty
					}

					function names() -> List<String> {
						<- emptied()
					}

					constant counts: List<Integer> = emptied()
					constant maybe: Optional<String> = nothing()

					Terminal.inspect(counts::append(3))
					Terminal.inspect(names()::append("Ada"))
					Terminal.inspect(maybe)`),
			).toEqual(["[ 3 ]", '[ "Ada" ]', "Optional#Empty"])
		})

		it("leaves one undecided where two Union members would bind it differently", () => {
			expect(
				codesFor(`
					function emptied<Item>() -> List<Item> {
						<- []
					}

					constant either: List<Integer> | List<String> = emptied()`),
			).toEqual(["uninferable-type-parameter"])
		})
	})

	describe("written at a call as Type Arguments", () => {
		it("binds a Function's and a static Method's Type Parameters", async () => {
			expect(
				await run(`
					function emptied<Item>() -> List<Item> {
						<- []
					}

					function largest<Item is Comparable>(_ items: List<Item>, or fallback: Item) -> Item {
						<- items::sort()::lastItem()::value(defaultingTo fallback)
					}

					constant names = emptied<String>()

					Terminal.inspect(names::append("Ada"))
					Terminal.inspect(largest<Integer>([3, 1], or 0))
					Terminal.inspect(Dictionary.of<String, Integer>([]))`),
			).toEqual(['[ "Ada" ]', "3", "[=]"])
		})

		it("checks the Arguments, the count and the bounds against them", () => {
			expect(
				codesFor(`
					function identity<Value>(_ value: Value) -> Value {
						<- value
					}

					function sorted<Item is Comparable>(_ items: List<Item>) -> List<Item> {
						<- items::sort()
					}

					function plain(_ value: Integer) -> Integer {
						<- value
					}

					Terminal.inspect(identity<Integer>("x"))
					Terminal.inspect(identity<Integer, String>(1))
					Terminal.inspect(plain<Integer>(1))
					Terminal.inspect(sorted<{ a: Integer }>([]))`),
			).toEqual([
				"argument-type-mismatch",
				"wrong-type-argument-count",
				"wrong-type-argument-count",
				"unsatisfied-bound",
			])
		})

		it("keeps a Type Argument that names the callee's own Type Parameter", async () => {
			expect(
				await run(`
					type Box<Value> = distinct { run: (_: Integer) -> Value }

					namespace Box<Value> for Box<Value> {
						static holding(_ seed: Value) -> Box<Value> {
							<- Box<Value>({ run = (_) { <- seed } })
						}

						again() -> Box<Value> {
							constant inner = @

							<- Box<Value>({ run = (number) { <- inner.run(number) } })
						}
					}

					Terminal.inspect(Box.holding("a")::again().run(1))`),
			).toEqual(['"a"'])
		})
	})
})
