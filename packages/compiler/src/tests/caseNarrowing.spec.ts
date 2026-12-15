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

// A Case test narrows a Constant to the Cases it proved, and a guard that
// leaves narrows the rest of its block.
//
// See "Case tests" in packages/compiler/src/enricher/DEVELOPMENT.md.
// See "Narrowing after a guard" in packages/compiler/src/enricher/DEVELOPMENT.md.

const SHAPES = `
	choice Shape {
		Circle { radius: Integer },
		Square { side: Integer },
		Dot,
	}

	namespace Shapes for Shape {
		isCircle() -> Boolean {
			<- match @ -> Boolean {
				case #Circle { <- true }
				case #Square { <- false }
				case #Dot    { <- false }
			}
		}

		isRound() -> Boolean {
			<- match @ -> Boolean {
				case #Circle { <- true }
				case #Square { <- false }
				case #Dot    { <- true }
			}
		}

		isSquare() -> Boolean {
			<- @::isRound()::negate()
		}
	}
`

function errorsOf(body: string): Array<string> {
	return analyseSource(`implementation {\n${SHAPES}\n${body}\n}`)
		.diagnostics.filter((diagnostic) => diagnostic.severity === "error")
		.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
}

function generate(source: string): string {
	let parsed = parseWithDiagnostics(source)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(containsErrors(enriched.diagnostics)).toBe(false)
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(optimise(simplify(enriched.program)))
}

// Writes the emitted module to a throwaway file and imports it, capturing what
// the Program prints.
async function outputOf(body: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-cases-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, generate(`implementation {\n${SHAPES}\n${body}\n}`))

	let written = ""
	let originalLog = console.log
	let originalOut = process.stdout.write

	console.log = (...args: Array<unknown>) => {
		written += `${args.map((argument) => String(argument)).join(" ")}\n`
	}

	process.stdout.write = ((chunk: unknown) => {
		written += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(file)
	} finally {
		console.log = originalLog
		process.stdout.write = originalOut
		rmSync(directory, { recursive: true, force: true })
	}

	return written === "" ? [] : written.replace(/\n$/, "").split("\n")
}

describe("Case tests", () => {
	it("reads the payload of the Case a branch proved", async () => {
		expect(
			await outputOf(`
	function present(_ o: Optional<Integer>) -> Integer {
		if o::hasValue() {
			<- o.item
		}

		<- 0
	}

	function radius(_ s: Shape) -> Integer {
		if s::isCircle() {
			<- s.radius
		} else {
			<- 0
		}
	}

	constant full: Optional<Integer> = #Value(3)
	Terminal.inspect(present(full))
	Terminal.inspect(radius(#Circle(2)))
	Terminal.inspect(radius(#Dot))`),
		).toEqual(["3", "2", "0"])
	})

	it("follows an alias, so 'isEmpty' proves what 'hasValue' denies", async () => {
		expect(
			await outputOf(`
	function present(_ o: Optional<Integer>) -> Integer {
		if o::isEmpty() {
			<- 0
		} else {
			<- o.item
		}
	}

	function side(_ s: Shape) -> Integer {
		if s::isSquare() {
			<- s.side
		}

		<- 0
	}

	constant full: Optional<Integer> = #Value(4)
	Terminal.inspect(present(full))
	Terminal.inspect(side(#Square(5)))`),
		).toEqual(["4", "5"])
	})

	it("reads 'reason' off a Result that failed", async () => {
		expect(
			await outputOf(`
	function relay(_ r: Result<Integer, String>) -> Result<String, String> {
		if r::hasFailed() {
			<- #Failure(r.reason)
		}

		<- #Value(r.item::toString())
	}

	constant failed: Result<Integer, String> = #Failure("gone")
	constant parsed: Result<Integer, String> = #Value(7)
	Terminal.inspect(relay(failed))
	Terminal.inspect(relay(parsed))`),
		).toEqual(['Result#Failure("gone")', 'Result#Value("7")'])
	})

	it("narrows by every Case test of a conjunction, and past each guard", async () => {
		expect(
			await outputOf(`
	function size(_ s: Shape) -> Integer {
		if s::isCircle() {
			<- s.radius
		}

		if s::isRound() {
			<- 0
		}

		<- s.side
	}

	Terminal.inspect(size(#Circle(2)))
	Terminal.inspect(size(#Square(5)))
	Terminal.inspect(size(#Dot))`),
		).toEqual(["2", "5", "0"])
	})

	it("leaves a Union of the Cases left, which reads no payload", () => {
		expect(
			errorsOf(`
	function size(_ s: Shape) -> Integer {
		if s::isCircle() {
			<- 0
		}

		<- s.side
	}

	Terminal.inspect(size(#Dot))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	it("reads no body but the canonical one", () => {
		expect(
			errorsOf(`
	namespace Guesses for Shape {
		isRoundish() -> Boolean {
			<- match @ -> Boolean {
				case #Circle { <- true }
				case _       { <- false }
			}
		}
	}

	function radius(_ s: Shape) -> Integer {
		if s::isRoundish() {
			<- s.radius
		}

		<- 0
	}

	Terminal.inspect(radius(#Dot))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	it("reads a derived 'is' against a bare Case as a Case test", async () => {
		expect(
			await outputOf(`
	function radius(_ s: Shape) -> Integer {
		if s::is(#Dot)::negate() {
			<- match s -> Integer {
				case #Circle { <- @.radius }
				case #Square { <- @.side }
			}
		}

		<- 0
	}

	function corner(_ s: Shape) -> Integer {
		if s::is(#Circle({ radius = 1 })) {
			<- 1
		}

		<- 0
	}

	Terminal.inspect(radius(#Circle({ radius = 3 })))
	Terminal.inspect(radius(#Dot))
	Terminal.inspect(corner(#Dot))`),
		).toEqual(["3", "0", "0"])
	})

	it("leaves a Case with a payload unread, since its payload may differ", () => {
		expect(
			errorsOf(`
	function radius(_ s: Shape) -> Integer {
		if s::is(#Circle({ radius = 1 })) {
			<- s.radius
		}

		<- 0
	}

	Terminal.inspect(radius(#Dot))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	// An arm of alternatives names each of its Cases.
	it("reads an arm of Case alternatives as naming each", async () => {
		expect(
			await outputOf(`
	namespace Corners for Shape {
		hasCorners() -> Boolean {
			<- match @ -> Boolean {
				case #Square       { <- true }
				case #Circle | #Dot { <- false }
			}
		}
	}

	function side(_ s: Shape) -> Integer {
		if s::hasCorners() {
			<- s.side
		}

		<- 0
	}

	Terminal.inspect(side(#Square(5)))
	Terminal.inspect(side(#Dot))`),
		).toEqual(["5", "0"])
	})
})

describe("Narrowing after a guard", () => {
	it("ends with the block the guard stands in", () => {
		expect(
			errorsOf(`
	function f(_ o: Optional<Integer>, _ c: Boolean) -> Integer {
		if c {
			if o::isEmpty() {
				<- 0
			}

			Terminal.inspect(o.item)
		}

		<- o.item
	}

	Terminal.inspect(f(#Empty, true))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	it("narrows only past a branch that always leaves", () => {
		expect(
			errorsOf(`
	function f(_ o: Optional<Integer>) -> Integer {
		if o::isEmpty() {
			Terminal.inspect("empty")
		}

		<- o.item
	}

	function g(_ o: Optional<Integer>) -> Integer {
		if o::hasValue() {
			Terminal.inspect("full")
		} else {
			<- 0
		}

		<- o.item
	}

	Terminal.inspect(f(#Empty))
	Terminal.inspect(g(#Empty))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	it("never narrows a Variable", () => {
		expect(
			errorsOf(`
	function f(_ given: Optional<Integer>) -> Integer {
		variable o = given

		if o::isEmpty() {
			<- 0
		}

		<- o.item
	}

	Terminal.inspect(f(#Empty))`),
		).toEqual([
			"type-without-members: This value has no members to look up",
		])
	})

	it("reads '::negate()' as the condition's complement", async () => {
		expect(
			await outputOf(`
	function radius(_ s: Shape) -> Integer {
		if s::isCircle()::negate() {
			<- 0
		}

		<- s.radius
	}

	function share(of total: Integer, among count: Integer) -> Integer {
		if count::isZero()::negate() {
			<- total::quotient(dividingBy count)
		}

		<- 0
	}

	Terminal.inspect(radius(#Circle(2)))
	Terminal.inspect(radius(#Dot))
	Terminal.inspect(share(of 6, among 3))`),
		).toEqual(["2", "0", "2"])
	})

	it("narrows a refinement too", () => {
		expect(
			errorsOf(`
	function share(of total: Integer, among count: Integer) -> Integer {
		if count::is(0) {
			<- 0
		}

		<- total::quotient(dividingBy count)
	}

	Terminal.inspect(share(of 6, among 3))`),
		).toEqual([])
	})

	it("offers the Case test where a member needs a narrowed value", () => {
		let [diagnostic] = analyseSource(`implementation {
	function f(_ o: Optional<Integer>) -> Integer {
		<- o.item
	}

	Terminal.inspect(f(#Empty))
}`).diagnostics

		expect(diagnostic?.helps).toEqual([
			"Read '@.item' in a Match arm that narrows the value — 'case Optional#Value { … }'.",
			"Or ask '::hasValue()' first: inside 'if value::hasValue() { … }', a Constant reads '.item' directly.",
		])
	})
})
