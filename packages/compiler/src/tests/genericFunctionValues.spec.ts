import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { analyseSource } from "../analysis"
import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"

// A generic, overloaded or lazy Function named where a Function Type is
// expected, read as a literal that calls it. See "Functions as values at a
// Function Type" in packages/compiler/src/enricher/DEVELOPMENT.md.

const declarations = `
	protocol Sized {
		size() -> Integer
	}

	namespace Sizes for String is Sized {
		size() -> Integer {
			<- @::length()
		}
	}

	namespace Tools {
		static measured<T is Sized>(_ value: T) -> Integer {
			<- value::size()
		}

		static paired<A, B>(_ first: A, with second: B) -> { first: A, second: B } {
			<- { first, second }
		}
	}

	function shown<T is Printable>(_ value: T) -> String {
		<- "<{value}>"
	}

	function identity<T>(_ value: T) -> T {
		<- value
	}

	namespace Scale {
		overload static by {
			(_ value: Integer) -> Integer {
				<- value::multiply(with 2)
			}

			(_ value: Integer, times factor: Integer) -> Integer {
				<- value::multiply(with factor)
			}

			(_ value: String) -> String {
				<- value::append("!")
			}
		}

		overload static pick {
			(_ a: Integer, first b: Integer) -> Integer {
				<- a
			}

			(_ a: Integer, second b: Integer) -> Integer {
				<- b
			}
		}
	}

	function echo(_ value: lazy Integer) -> Integer {
		<- value
	}
`

function program(body: string): string {
	return `implementation {\n${declarations}\n${body}\n}\n`
}

function codesOf(body: string): Array<string> {
	return analyseSource(program(body))
		.diagnostics.filter((diagnostic) => diagnostic.severity === "error")
		.map((diagnostic) => diagnostic.code)
}

function generate(body: string): string {
	let parsed = parseWithDiagnostics(program(body))

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(
		enriched.diagnostics.map((diagnostic) => diagnostic.message),
	).toEqual([])
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(optimise(simplify(enriched.program)))
}

async function run(body: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-generic-values-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, generate(body))

	let written: Array<string> = []
	let originalLog = console.log

	console.log = (...args: Array<unknown>) => {
		written.push(args.map((argument) => String(argument)).join(" "))
	}

	try {
		await import(file)
	} finally {
		console.log = originalLog
		rmSync(directory, { recursive: true, force: true })
	}

	return written
}

describe("A generic Function at a Function Type", () => {
	it("should pass a bounded Function to a Parameter", async () => {
		expect(
			await run(`
				Terminal.inspect([1, 2]::map(shown))
				Terminal.inspect(["ab", "c"]::map(Tools.measured))
			`),
		).toEqual(['[ "<1>", "<2>" ]', "[ 2, 1 ]"])
	})

	it("should store one under an annotation", async () => {
		expect(
			await run(`
				constant show: (_: Integer) -> String = shown
				constant pair: (_: Integer, _: String) -> { first: Integer, second: String } = Tools.paired
				constant table: { show: (_: Boolean) -> String } = { show = shown }

				Terminal.inspect(show(3))
				Terminal.inspect(pair(1, "x"))
				Terminal.inspect(table.show(true))
			`),
		).toEqual(['"<3>"', '{ first = 1, second = "x" }', '"<true>"'])
	})

	it("should pass an unbounded Function too", async () => {
		expect(
			await run(`
				function apply(_ rule: (_: Integer) -> Integer, to value: Integer) -> Integer {
					<- rule(value)
				}

				Terminal.inspect([1, 2]::map(identity))
				Terminal.inspect(apply(identity, to 4))
			`),
		).toEqual(["[ 1, 2 ]", "4"])
	})

	// The Type Parameter of each `shown` is decided by the `map` around it.
	it("should decide nested calls one level at a time", async () => {
		expect(
			await run(`
				Terminal.inspect([[1], [2]]::map(shown))
				Terminal.inspect([1, 2]::map(shown)::map(shown))
			`),
		).toEqual(['[ "<[1]>", "<[2]>" ]', '[ "<<1>>", "<<2>>" ]'])
	})

	it("should fill a Parameter's default", async () => {
		expect(
			await run(`
				function described(_ value: Integer, by rule: (_: Integer) -> String = shown) -> String {
					<- rule(value)
				}

				Terminal.inspect(described(5))
			`),
		).toEqual(['"<5>"'])
	})

	// Its generic Type stays, so each call through it decides `T` again.
	it("should keep an unbounded Function stored without a Function Type", async () => {
		expect(
			await run(`
				constant same = identity

				Terminal.inspect(same(1))
				Terminal.inspect(same("a"))
			`),
		).toEqual(["1", '"a"'])
	})
})

describe("A generic Function that no Function Type decides", () => {
	it("should refuse a bounded one stored without an annotation", () => {
		expect(codesOf("constant show = shown")).toEqual([
			"protocol-bound-function-value",
		])
	})

	it("should refuse a Function Type of another arity", () => {
		expect(codesOf("constant show: () -> String = shown")).toEqual([
			"protocol-bound-function-value",
		])
	})

	// The call the literal makes reports, at the name.
	it("should report an unsatisfied bound at the name", () => {
		let declaration =
			"constant show: (_: (_: Integer) -> Integer) -> String = shown"
		let source = program(declaration)
		let errors = analyseSource(source).diagnostics.filter(
			(diagnostic) => diagnostic.severity === "error",
		)

		expect(errors.map((diagnostic) => diagnostic.code)).toEqual([
			"unsatisfied-bound",
		])
		expect(errors[0]!.position!.start).toEqual({
			line: source.split("\n").indexOf(declaration) + 1,
			column: declaration.lastIndexOf("shown") + 1,
		})
	})

	it("should report a return Type the call does not answer", () => {
		expect(
			codesOf("constant show: (_: Integer) -> Integer = shown"),
		).toEqual(["return-type-mismatch"])
	})
})

describe("An overloaded Function at a Function Type", () => {
	it("should call the overload the Parameter Types pick", async () => {
		expect(
			await run(`
				constant scaled: (_: Integer, _: Integer) -> Integer = Scale.by

				Terminal.inspect([1, 2]::map(Scale.by))
				Terminal.inspect(["a"]::map(Scale.by))
				Terminal.inspect(scaled(3, 4))
			`),
		).toEqual(["[ 2, 4 ]", '[ "a!" ]', "12"])
	})

	// A Method takes its receiver first, as it does whenever it is a value.
	it("should read an overloaded Method with its receiver first", async () => {
		expect(
			await run(`
				constant add: (_: Integer, _: Integer) -> Integer = Integer.add

				Terminal.inspect(add(1, 2))
			`),
		).toEqual(["3"])
	})

	it("should refuse overloads only their labels tell apart", () => {
		expect(
			codesOf(
				"constant chosen: (_: Integer, _: Integer) -> Integer = Scale.pick",
			),
		).toEqual(["overloaded-function-value"])
	})

	it("should refuse one stored without an annotation", () => {
		expect(codesOf("constant scaled = Scale.by")).toEqual([
			"overloaded-function-value",
		])
	})
})

describe("A lazy Function at a Function Type", () => {
	// A call through the value has evaluated its Argument, so the literal
	// hands it on as it is.
	it("should call the Function with the Argument it was handed", async () => {
		expect(
			await run(`
				constant both: (_: Boolean, _: Boolean) -> Boolean = Boolean.and

				Terminal.inspect([1, 2]::map(echo))
				Terminal.inspect(both(true, false))
			`),
		).toEqual(["[ 1, 2 ]", "false"])
	})

	it("should refuse one stored without an annotation", () => {
		expect(codesOf("constant stored = echo")).toEqual([
			"lazy-function-value",
		])
	})
})

// A container Argument reads its position, so each name inside it meets the
// Function Type its member declares.
describe("A Function named inside a container Argument", () => {
	const takers = `
		function settled(_ rules: { rule: (_: Integer, _: Integer) -> Integer }) -> Integer {
			<- rules.rule(2, 3)
		}

		function summed(_ rules: List<(_: Integer) -> Integer>) -> Integer {
			<- rules::map((rule) { <- rule(4) })::sum()
		}

		function counted(_ rules: Dictionary<String, (_: Integer) -> Integer>) -> Integer {
			<- rules::length()
		}
	`

	it("should wrap a Record member, a List item and a Dictionary value", async () => {
		expect(
			await run(`${takers}
				Terminal.inspect(settled({ rule = Integer.add }))
				Terminal.inspect(summed([Scale.by, identity, echo]))
				Terminal.inspect(counted(["twice" = Scale.by]))
			`),
		).toEqual(["5", "16", "1"])
	})

	it("should wrap one nested a level deeper", async () => {
		expect(
			await run(`
				function deepest(_ groups: List<{ rule: (_: Integer) -> Integer }>) -> Integer {
					<- groups::map((group) { <- group.rule(5) })::sum()
				}

				Terminal.inspect(deepest([{ rule = Scale.by }, { rule = identity }]))
			`),
		).toEqual(["15"])
	})

	it("should still refuse one no Function Type decides", () => {
		expect(
			codesOf(`
				function kept(_ rules: List<{}>) -> Integer {
					<- rules::length()
				}

				constant count = kept([Scale.by])`),
		).toContain("overloaded-function-value")
	})
})
