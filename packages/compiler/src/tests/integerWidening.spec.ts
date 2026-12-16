import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { common } from "@essence-lang/interfaces"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"
import { analysedDiagnosticsFor } from "./followedHelps"

// An Integer fits wherever a Rational is declared, converted where it is
// admitted. See "Integers where a Rational is declared" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

function codesFor(body: string): Array<string> {
	return analysedDiagnosticsFor(`implementation {\n${body}\n}`)
		.filter((diagnostic) => diagnostic.severity === "error")
		.map((diagnostic) => diagnostic.code)
}

// Runs the emitted Program and captures what `Terminal.inspect` prints. A
// converted value prints as `3/1`, and one left an Integer prints as `3`.
async function run(body: string): Promise<Array<string>> {
	let parsed = parseWithDiagnostics(`implementation {\n${body}\n}`)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(enriched.diagnostics).toEqual([])
	expect(validate(enriched.program)).toEqual([])

	let javascript = rewrite(optimise(simplify(enriched.program)))
	let directory = mkdtempSync(join(tmpdir(), "essence-widening-"))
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

function typeOfConstant(body: string, name: string): common.Type | undefined {
	let { program } = enrich(
		parseWithDiagnostics(`implementation {\n${body}\n}`).program,
	)

	for (let node of program.implementation.nodes) {
		if (
			node.nodeType === "ConstantDeclarationStatement" &&
			node.name.content === name
		) {
			return node.value.type
		}
	}

	return undefined
}

// The Type under every refinement, as `PositiveInteger` is an Integer.
function baseOf(type: common.Type | undefined): common.Type | undefined {
	let base = type

	while (base?.type === "Refinement") {
		base = base.base
	}

	return base
}

describe("An Integer where a Rational is declared", () => {
	describe("every place a value is admitted", () => {
		it("converts a declaration, an assignment and a returned value", async () => {
			expect(
				await run(`
					constant count = 3

					function back() -> Rational {
						<- count
					}

					constant written: Rational = 4
					constant read: Rational = count
					variable running: Rational = 1/2

					running = count

					Terminal.inspect(written)
					Terminal.inspect(read)
					Terminal.inspect(running)
					Terminal.inspect(back())`),
			).toEqual(["4/1", "3/1", "3/1", "3/1"])
		})

		it("converts an Argument, a Parameter's default and a Namespace's static", async () => {
			expect(
				await run(`
					namespace Rates {
						static whole: Rational = 1
					}

					function half(of value: Rational = 6) -> Rational {
						<- value::divide(by 2)
					}

					Terminal.inspect(half(of 5))
					Terminal.inspect(half())
					Terminal.inspect(Rates.whole)`),
			).toEqual(["5/2", "3/1", "1/1"])
		})

		it("converts a List item, a Record member and a Dictionary entry", async () => {
			expect(
				await run(`
					type Price = { amount: Rational, label: String }

					constant count = 2
					constant rates: List<Rational> = [count, 1/2]
					constant price: Price = { amount = 3, label = "pen" }
					constant table: Dictionary<String, Rational> = ["a" = 7]

					Terminal.inspect(rates)
					Terminal.inspect(price)
					Terminal.inspect(table)`),
			).toEqual([
				"[ 2/1, 1/2 ]",
				'{ amount = 3/1, label = "pen" }',
				'[ "a" = 7/1 ]',
			])
		})

		it("converts the value a Pattern with a written Type takes apart", async () => {
			expect(
				await run(`
					type Price = { amount: Rational, label: String }

					constant { amount }: Price = { amount = 3, label = "pen" }

					Terminal.inspect(amount::add(1/2))`),
			).toEqual(["7/2"])
		})

		it("converts what an update writes", async () => {
			expect(
				await run(`
					type Price = { amount: Rational, label: String }

					constant price: Price = { amount = 1/2, label = "pen" }
					constant table: Dictionary<String, Rational> = ["a" = 1/2]

					Terminal.inspect({ price with amount = 3 })
					Terminal.inspect([table with "b" = 8])`),
			).toEqual([
				'{ amount = 3/1, label = "pen" }',
				'[ "a" = 1/2, "b" = 8/1 ]',
			])
		})

		it("converts a payload and a payload default", async () => {
			expect(
				await run(`
					choice Shape {
						Circle { radius: Rational },
						Square { side: Rational } = { side = 12 },
					}

					constant maybe: Optional<Rational> = #Value(5)

					Terminal.inspect(Shape#Circle({ radius = 6 }))
					Terminal.inspect(Shape#Square({}))
					Terminal.inspect(maybe)`),
			).toEqual([
				"Shape#Circle(6/1)",
				"Shape#Square(12/1)",
				"Optional#Value(5/1)",
			])
		})

		it("converts the arms of a define, and a match's arms at the match's Type", async () => {
			expect(
				await run(`
					constant count = 4
					constant chosen: Rational = define {
						as 9 if count::isGreaterThan(2)
						as 1/2 otherwise
					}
					constant matched: Rational = match count -> Rational {
						case 4 { <- 10 }
						case _ { <- 1/3 }
					}

					function kept(_ n: Integer) -> Rational {
						<- match n -> Integer {
							case 1 { <- 5 }
							case _ { <- 6 }
						}::toRational()
					}

					Terminal.inspect(chosen)
					Terminal.inspect(matched)
					Terminal.inspect(kept(1))`),
			).toEqual(["9/1", "10/1", "5/1"])
		})

		it("converts where a receiver bound the Namespace's Type Parameter", async () => {
			expect(
				await run(`
					constant maybe: Optional<Rational> = #Empty

					Terminal.inspect(maybe::value(defaultingTo 3))
					Terminal.inspect([1/2]::append(3))`),
			).toEqual(["3/1", "[ 1/2, 3/1 ]"])
		})

		it("admits a written Integer into a refinement of Rational that it answers", async () => {
			expect(
				await run(`
					constant fee: NonNegativeRational = 5

					Terminal.inspect(fee)`),
			).toEqual(["5/1"])
			expect(codesFor("constant fee: NonNegativeRational = -5")).toEqual([
				"assignment-type-mismatch",
			])
		})
	})

	describe("where the Integer already fits", () => {
		it("keeps an Integer in a Union that takes one", async () => {
			expect(
				await run(`
					constant amount: Integer | Rational = 5

					Terminal.inspect(amount)`),
			).toEqual(["5"])
		})

		it("keeps the Integer entry of an Overload set over the Rational one", () => {
			// `3` proves itself positive, so the product is a PositiveInteger.
			expect(
				baseOf(
					typeOfConstant(
						"constant product = 3::multiply(with 2)",
						"product",
					),
				),
			).toEqual({ type: "Integer" })
		})

		it("keeps a Namespace that takes the Argument as written over a more specific one", async () => {
			expect(await run("Terminal.inspect(1/2::add(1))")).toEqual(["3/2"])
			expect(typeOfConstant("constant sum = 1/2::add(1)", "sum")).toEqual(
				{ type: "Rational" },
			)
		})

		it("binds a Type Parameter to Integer rather than widening it", () => {
			expect(
				codesFor(`
					function same<Item>(_ value: Item) -> Item {
						<- value
					}

					constant kept: Integer = same(3)`),
			).toEqual([])
		})
	})

	describe("what is not widened", () => {
		it("refuses a whole List of Integers where a List of Rationals is declared", () => {
			expect(
				codesFor(`
					constant counts = [1, 2]
					constant rates: List<Rational> = counts`),
			).toEqual(["assignment-type-mismatch"])
		})

		it("refuses a written List of Integers in a call on a Union's members", () => {
			expect(
				codesFor(`
					namespace Fractions for Rational {
						/// Sums the rates onto the Rational.
						///
						/// @param with — the rates
						/// @returns — the sum.
						summed(with rates: List<Rational>) -> Rational {
							<- @
						}
					}

					namespace Texts for String {
						/// Names the rates.
						///
						/// @param with — the rates
						/// @returns — the text.
						summed(with rates: List<Rational>) -> String {
							<- @
						}
					}

					constant value: Rational | String = 1/2
					constant summed = value::summed(with [1, 2])`),
			).toEqual(["no-matching-overload"])
		})
	})

	describe("a call on a Union's members", () => {
		const scaling = `
			namespace Whole for Integer {
				/// Shows the factor.
				///
				/// @param by — the factor
				/// @returns — nothing.
				shown(by factor: Rational) -> {} {
					Terminal.inspect(factor)

					<- {}
				}
			}

			namespace Texts for String {
				/// Shows the factor.
				///
				/// @param by — the factor
				/// @returns — nothing.
				shown(by factor: Integer) -> {} {
					Terminal.inspect(factor)

					<- {}
				}
			}`

		it("converts an Argument every branch widens where it is written", async () => {
			expect(
				await run(`
					function divided(_ value: Number) -> Number {
						<- value::divide(by 0, defaultingTo 7)
					}

					Terminal.inspect(divided(3))
					Terminal.inspect(divided(3/2))`),
			).toEqual(["7/1", "7/1"])
		})

		it("converts an Argument in the branch that widens it alone", async () => {
			expect(
				await run(`${scaling}

					function shown(_ value: Integer | String, by factor: Integer) -> {} {
						<- value::shown(by factor)
					}

					shown(1, by 3)
					shown("one", by 3)`),
			).toEqual(["3/1", "3"])
		})

		it("converts a lazy Argument as the branch reads it", async () => {
			expect(
				await run(`
					namespace Whole for Integer {
						/// Shows the factor.
						///
						/// @param by — the factor
						/// @returns — nothing.
						shown(by factor: lazy Rational) -> {} {
							Terminal.inspect(factor)

							<- {}
						}
					}

					namespace Texts for String {
						/// Leaves the factor unread.
						///
						/// @param by — the factor
						/// @returns — nothing.
						shown(by factor: lazy Integer) -> {} {
							<- {}
						}
					}

					function shown(_ value: Integer | String, by factor: Integer) -> {} {
						<- value::shown(by factor::add(1))
					}

					shown(1, by 3)
					shown("one", by 3)`),
			).toEqual(["4/1"])
		})

		it("converts the Integer member of a split Argument", async () => {
			expect(
				await run(`
					namespace Flags for Boolean {
						/// Shows the value.
						///
						/// @param value — the value
						/// @returns — nothing.
						overload shown {
							(_ value: Rational) -> {} {
								Terminal.inspect(value)

								<- {}
							}

							(_ value: String) -> {} {
								Terminal.inspect(value)

								<- {}
							}
						}
					}

					function shown(_ value: Integer | String) -> {} {
						<- true::shown(value)
					}

					shown(5)
					shown("five")`),
			).toEqual(["5/1", '"five"'])
		})

		it("keeps a branch's Namespace that takes the Argument as written", async () => {
			expect(
				await run(`
					namespace Exact for Rational {
						/// Names the entry.
						///
						/// @param _ — the count
						/// @returns — the name.
						picked(_ count: Integer) -> String {
							<- "exact"
						}
					}

					namespace Positive for PositiveRational {
						/// Names the entry.
						///
						/// @param _ — the count
						/// @returns — the name.
						picked(_ count: Rational) -> String {
							<- "widened"
						}
					}

					namespace Texts for String {
						/// Names the entry.
						///
						/// @param _ — the count
						/// @returns — the name.
						picked(_ count: Integer) -> String {
							<- "text"
						}
					}

					function picked(_ value: PositiveRational | String) -> String {
						<- value::picked(1)
					}

					constant half: PositiveRational = 1/2

					Terminal.inspect(picked(half))
					Terminal.inspect(picked("half"))`),
			).toEqual([`"exact"`, `"text"`])
		})
	})

	describe("what a call bound", () => {
		it("converts an Argument at a Type Parameter another Argument bound", async () => {
			expect(
				await run(`
					type Box<T> = { value: T }

					choice Chain<T> {
						Link { item: T, rest: Chain<T> },
						End,
					}

					function put<T>(_ items: List<T>, _ item: T) -> List<T> {
						<- items::append(item)
					}

					function both<T>(_ box: Box<T>, with value: T) -> List<T> {
						<- [box.value, value]
					}

					function first<T>(_ chain: Chain<T>, or fallback: T) -> T {
						<- match chain {
							case #Link({ item }) { <- item }
							case #End { <- fallback }
						}
					}

					function same<T is Equatable>(_ left: T, _ right: T) -> Boolean {
						<- left::is(right)
					}

					constant halves: List<Rational> = [1/2]
					constant count: Integer = 3
					constant box: Box<Rational> = { value = 1/2 }
					constant none: Chain<Rational> = #End
					constant three: Rational = 3

					Terminal.inspect(put(halves, count))
					Terminal.inspect(both(box, with 4))
					Terminal.inspect(first(none, or 5))
					Terminal.inspect(same(three, count))`),
			).toEqual(["[ 1/2, 3/1 ]", "[ 1/2, 4/1 ]", "5/1", "true"])
		})

		it("converts an Argument a generic Function stored at a Function Type receives", async () => {
			expect(
				await run(`
					function kept<T>(_ value: T, _: Integer) -> T {
						<- value
					}

					constant keep: (_: Rational, _: Integer) -> Rational = kept

					Terminal.inspect(keep(2, 1))`),
			).toEqual(["2/1"])
		})

		it("converts a member of a returned Type that mentions a Type Parameter", async () => {
			expect(
				await run(`
					type Tagged<T> = { item: T, weight: Rational }

					function tagged<T>(_ item: T) -> Tagged<T> {
						<- { item, weight = 2 }
					}

					function weighed<T>(_ item: T) -> { item: T, weight: Rational } {
						constant weight: Integer = 4

						<- { item, weight }
					}

					Terminal.inspect(tagged("a").weight)
					Terminal.inspect(weighed("a").weight)`),
			).toEqual(["2/1", "4/1"])
		})

		it("converts an Argument a dispatched generic Method's Parameter takes", async () => {
			expect(
				await run(`
					namespace Whole for Integer {
						/// Adds the item.
						///
						/// @param _ — the items
						/// @param _ — the item
						/// @returns — the items.
						held<T>(_ items: List<T>, _ item: T) -> List<T> {
							<- items::append(item)
						}
					}

					namespace Texts for String {
						/// Adds the item.
						///
						/// @param _ — the items
						/// @param _ — the item
						/// @returns — the items.
						held<T>(_ items: List<T>, _ item: T) -> List<T> {
							<- items::append(item)
						}
					}

					function held(_ value: Integer | String) -> List<Rational> {
						constant halves: List<Rational> = [1/2]

						<- value::held(halves, 3)
					}

					Terminal.inspect(held(1))
					Terminal.inspect(held("one"))`),
			).toEqual(["[ 1/2, 3/1 ]", "[ 1/2, 3/1 ]"])
		})
	})
})
