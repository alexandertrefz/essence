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

// A lazy Parameter is call-by-need: its Argument is evaluated at most once,
// and only where the body reads it. See "Lazy Parameters" in
// packages/compiler/src/parser/DEVELOPMENT.md.

// Prints its name as it answers, so the output shows each evaluation.
const loud = `
	/// Prints as it answers.
	///
	/// @param _ — what to print and answer
	/// @returns — the value.
	function loud(_ value: Integer) -> Integer {
		Terminal.inspect(value)

		<- value
	}
`

function program(body: string): string {
	return `implementation {\n${loud}\n${body}\n}\n`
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
	let directory = mkdtempSync(join(tmpdir(), "essence-lazy-"))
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

describe("Lazy Parameters", () => {
	describe("evaluation", () => {
		const pick = `
	/// Picks one.
	///
	/// @param _ — whether to take the first
	/// @param otherwise — the fallback
	/// @returns — 1, or the fallback.
	function pick(_ first: Boolean, otherwise fallback: lazy Integer) -> Integer {
		<- define {
			as 1 if first
			as fallback otherwise
		}
	}
`

		it("leaves an Argument the body never reads unevaluated", async () => {
			expect(
				await run(`${pick}
	Terminal.inspect(pick(true, otherwise loud(2)))`),
			).toEqual(["1"])
		})

		it("evaluates an Argument the body reads", async () => {
			expect(
				await run(`${pick}
	Terminal.inspect(pick(false, otherwise loud(2)))`),
			).toEqual(["2", "2"])
		})

		it("evaluates an Argument the body reads twice only once", async () => {
			expect(
				await run(`
	/// Doubles.
	///
	/// @param _ — the value
	/// @returns — twice the value.
	function twice(_ value: lazy Integer) -> Integer {
		<- value::add(value)
	}

	Terminal.inspect(twice(loud(3)))`),
			).toEqual(["3", "6"])
		})

		it("holds a default back as it holds an Argument", async () => {
			expect(
				await run(`
	/// Answers the fallback where asked.
	///
	/// @param _ — whether to read it
	/// @param otherwise — the fallback
	/// @returns — 0, or the fallback.
	function fallback(_ read: Boolean, otherwise value: lazy Integer = loud(9)) -> Integer {
		<- define {
			as value if read
			as 0 otherwise
		}
	}

	Terminal.inspect(fallback(false))
	Terminal.inspect(fallback(true))`),
			).toEqual(["0", "9", "9"])
		})

		it("holds back a Method's Argument and a static Method's", async () => {
			expect(
				await run(`
	/// Gates.
	namespace Gate for Boolean {
		/// Answers the value where open.
		///
		/// @param _ — the value
		/// @returns — the value, or 0.
		pass(_ value: lazy Integer) -> Integer {
			<- define {
				as value if @
				as 0 otherwise
			}
		}

		/// Answers the value where open.
		///
		/// @param _ — whether open
		/// @param _ — the value
		/// @returns — the value, or 0.
		static gate(_ open: Boolean, _ value: lazy Integer) -> Integer {
			<- open::pass(value)
		}
	}

	Terminal.inspect(false::pass(loud(4)))
	Terminal.inspect(Gate.gate(false, loud(5)))
	Terminal.inspect(Gate.gate(true, loud(6)))`),
			).toEqual(["0", "0", "6", "6"])
		})

		// The tail call is a loop, and each turn holds back an Argument that
		// reads the turn before's. Each must read its own.
		it("keeps a held-back Argument to its own turn of a self tail call", async () => {
			expect(
				await run(`
	/// Counts down, adding one per step.
	///
	/// @param _ — the steps left
	/// @param _ — the count so far
	/// @returns — the count.
	function count(_ steps: Integer, _ total: lazy Integer) -> Integer {
		<- define {
			as total if steps::is(0)
			as count(steps::subtract(1), total::add(1)) otherwise
		}
	}

	Terminal.inspect(count(3, loud(10)))`),
			).toEqual(["10", "13"])
		})

		it("short-circuits Boolean's and and or", async () => {
			expect(
				await run(`
	/// Prints as it answers.
	///
	/// @returns — true.
	function noisy() -> Boolean {
		Terminal.inspect("evaluated")

		<- true
	}

	Terminal.inspect(false::and(noisy()))
	Terminal.inspect(true::or(noisy()))
	Terminal.inspect(true::and(noisy()))`),
			).toEqual(["false", "true", '"evaluated"', "true"])
		})

		it("computes a tie-breaker only where the first ordering ties", async () => {
			expect(
				await run(`
	Terminal.inspect(Ordering#Less::then(loud(1)::compare(to 2)))
	Terminal.inspect(Ordering#Equal::then(loud(3)::compare(to 2)))`),
			).toEqual(["Ordering#Less", "3", "Ordering#Greater"])
		})

		it("reads an Optional's fallback only where it is empty", async () => {
			expect(
				await run(`
	constant found: Optional<Integer> = #Value(1)
	constant missing: Optional<Integer> = #Empty

	Terminal.inspect(found::value(defaultingTo loud(2)))
	Terminal.inspect(missing::value(defaultingTo loud(3)))`),
			).toEqual(["1", "3", "3"])
		})

		it("hands a lazy Parameter on to another lazy position as it is", async () => {
			let forwarding = `
	/// Doubles.
	///
	/// @param _ — the value
	/// @returns — twice the value.
	function twice(_ value: lazy Integer) -> Integer {
		<- value::add(value)
	}

	/// Passes on.
	///
	/// @param _ — the value
	/// @returns — twice the value.
	function passOn(_ value: lazy Integer) -> Integer {
		<- twice(value)::add(twice(value))
	}

	Terminal.inspect(passOn(loud(3)))`

			expect(generate(forwarding)).not.toMatch(
				/lazy\(\(\) => value\(\)\)/,
			)
			expect(await run(forwarding)).toEqual(["3", "12"])
		})

		it("holds back an Argument where every member of a Union dispatch does", async () => {
			expect(
				await run(`
	type Full = { a: Integer }
	type Empty = { b: Integer }

	/// Full's half.
	namespace Fulls for Full {
		/// Picks.
		///
		/// @param or — the fallback
		/// @returns — the value.
		pick(or fallback: lazy Integer) -> Integer {
			<- @.a
		}
	}

	/// Empty's half.
	namespace Empties for Empty {
		/// Picks.
		///
		/// @param or — the fallback
		/// @returns — the fallback, twice.
		pick(or fallback: lazy Integer) -> Integer {
			<- fallback::add(fallback)
		}
	}

	constant first: Full | Empty = { a = 1 }
	constant second: Full | Empty = { b = 2 }

	Terminal.inspect(first::pick(or loud(10)))
	Terminal.inspect(second::pick(or loud(20)))`),
			).toEqual(["1", "20", "40"])
		})
	})

	describe("the word", () => {
		it("stays a name everywhere a Type does not follow it", async () => {
			expect(
				await run(`
	/// Echoes.
	///
	/// @param lazy — the value
	/// @returns — the value.
	function echo(lazy: Integer) -> Integer {
		<- lazy
	}

	constant lazy = 2

	Terminal.inspect(echo(lazy lazy))`),
			).toEqual(["2"])
		})

		it("is refused on a Function literal's Parameter", () => {
			expect(
				codesOf(`
	constant f = (_ value: lazy Integer) -> Integer { <- value }`),
			).toContain("misplaced-lazy")
		})

		it("is refused in a Function Type", () => {
			expect(
				codesOf(`
	/// Applies.
	///
	/// @param _ — the Function
	/// @returns — its answer.
	function apply(_ f: (_: lazy Integer) -> Integer) -> Integer {
		<- f(1)
	}`),
			).toContain("misplaced-lazy")
		})

		it("is refused on a Pattern Parameter", () => {
			expect(
				codesOf(`
	/// Sums.
	///
	/// @param _ — the pair
	/// @returns — the sum.
	function sum(_ { a, b }: lazy { a: Integer, b: Integer }) -> Integer {
		<- a::add(b)
	}`),
			).toContain("misplaced-lazy")
		})

		it("is refused where a Record default is merged into the Argument", () => {
			expect(
				codesOf(`
	/// Counts.
	///
	/// @param options — the options
	/// @returns — the count.
	function counted(options: lazy { count: Integer } = { count = 1 }) -> Integer {
		<- options.count
	}`),
			).toEqual(["misplaced-lazy"])
		})

		it("is refused on a Function that suspends", () => {
			expect(
				codesOf(`
	/// Waits.
	///
	/// @param _ — the work
	/// @param _ — the value
	/// @returns — the value.
	function waits(_ work: Future<Integer>, _ value: lazy Integer) -> Future<Integer> {
		complete work

		<- value
	}`),
			).toEqual(["misplaced-lazy"])
		})
	})

	describe("refusals", () => {
		it("refuses a Function that captures a lazy Parameter", () => {
			expect(
				codesOf(`
	/// Captures.
	///
	/// @param _ — the value
	/// @returns — a Function.
	function capture(_ value: lazy Integer) -> () -> Integer {
		<- () { <- value }
	}`),
			).toEqual(["misplaced-lazy"])
		})

		it("refuses a lazy Function as a value", () => {
			expect(
				codesOf(`
	/// Echoes.
	///
	/// @param _ — the value
	/// @returns — the value.
	function echo(_ value: lazy Integer) -> Integer {
		<- value
	}

	constant stored = echo
	constant method = Boolean.and`),
			).toEqual(["lazy-function-value", "lazy-function-value"])
		})

		it("refuses a complete inside a held-back Argument", () => {
			expect(
				codesOf(`
	/// Echoes.
	///
	/// @param _ — the value
	/// @returns — the value.
	function echo(_ value: lazy Integer) -> Integer {
		<- value
	}

	/// Waits, then echoes.
	///
	/// @param _ — the work
	/// @returns — what it answers.
	function later(_ work: Future<Integer>) -> Future<Integer> {
		<- echo(complete work)
	}`),
			).toEqual(["complete-outside-future"])
		})

		it("refuses a dispatch over a Union to Methods that disagree", () => {
			expect(
				codesOf(`
	/// Integer's half.
	namespace OnInteger for Integer {
		/// Picks.
		///
		/// @param _ — the value
		/// @returns — the value.
		pick(_ value: lazy Integer) -> Integer {
			<- value
		}
	}

	/// Boolean's half.
	namespace OnBoolean for Boolean {
		/// Picks.
		///
		/// @param _ — the value
		/// @returns — the value.
		pick(_ value: Integer) -> Integer {
			<- value
		}
	}

	constant either: Integer | Boolean = 1

	Terminal.inspect(either::pick(2))`),
			).toEqual(["lazy-dispatch"])
		})

		it("holds a Protocol's fulfilment to the laziness it declares", () => {
			expect(
				codesOf(`
	/// Joins.
	protocol Joins {
		/// Joins two.
		///
		/// @param _ — the other
		/// @returns — the join.
		join(_ other: lazy Self) -> Self
	}

	/// An eager one.
	namespace Eager for Integer is Joins {
		/// Joins two.
		///
		/// @param _ — the other
		/// @returns — the join.
		join(_ other: Integer) -> Integer {
			<- other
		}
	}`),
			).toEqual(["nonconforming-namespace"])
		})
	})
})
