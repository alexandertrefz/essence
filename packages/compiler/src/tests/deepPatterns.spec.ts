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

// The full pipeline minus bundling, since every stage has a part in a Pattern.
function generate(source: string): string {
	let parsed = parseWithDiagnostics(source)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(enriched.diagnostics).toEqual([])
	expect(validate(enriched.program)).toEqual([])

	return rewrite(optimise(simplify(enriched.program)))
}

function diagnosticsOf(source: string): Array<common.Diagnostic> {
	let parsed = parseWithDiagnostics(source)

	if (containsErrors(parsed.diagnostics)) {
		return parsed.diagnostics
	}

	let enriched = enrich(parsed.program)

	if (containsErrors(enriched.diagnostics)) {
		return enriched.diagnostics
	}

	return validate(enriched.program)
}

function codesOf(source: string): Array<string> {
	return diagnosticsOf(source).map((diagnostic) => diagnostic.code)
}

async function run(source: string): Promise<Array<string>> {
	let js = generate(source)
	let directory = mkdtempSync(join(tmpdir(), "essence-deep-pattern-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, js)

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

// Two Choices whose Cases a two-value Match takes apart together.
const lights = `
	choice Light { Red, Yellow, Green }
	choice Event { Tick, Reset }
`

// A Choice whose Case carries another Choice.
const outcomes = `
	choice Reason { Cycle { at: Integer }, Missing }
	choice Outcome { Success { value: Integer }, Failure { reason: Reason } }
`

describe("Deep patterns", () => {
	describe("a Case nested in a Matcher", () => {
		it("takes two values apart together, inside a Record Pattern", async () => {
			let output = await run(`implementation {
				${lights}

				function next(_ light: Light, on event: Event) -> Light {
					<- match { light, event } {
						case { light = #Red, event = #Tick }    { <- #Green }
						case { light = #Green, event = #Tick }  { <- #Yellow }
						case { light = #Yellow, event = #Tick } { <- #Red }
						case { event = #Reset }                 { <- #Red }
					}
				}

				Terminal.inspect(next(#Red, on #Tick))
				Terminal.inspect(next(#Yellow, on #Tick))
				Terminal.inspect(next(#Green, on #Reset))
			}`)

			expect(output).toEqual(["Light#Green", "Light#Red", "Light#Red"])
		})

		it("matches a Case and a value in a Case's parentheses, binding through them", async () => {
			let output = await run(`implementation {
				${outcomes}

				function describe(_ outcome: Outcome) -> String {
					<- match outcome {
						case #Success(0)              { <- "zero" }
						case #Success(n)              { <- "some {n}" }
						case #Failure(#Cycle({ at })) { <- "cycle at {at}" }
						case #Failure(#Missing)       { <- "missing" }
					}
				}

				Terminal.inspect(describe(#Success({ value = 0 })))
				Terminal.inspect(describe(#Success({ value = 3 })))
				Terminal.inspect(describe(#Failure({ reason = #Cycle({ at = 4 }) })))
				Terminal.inspect(describe(#Failure({ reason = #Missing })))
			}`)

			expect(output).toEqual([
				'"zero"',
				'"some 3"',
				'"cycle at 4"',
				'"missing"',
			])
		})

		it("declines on a value below a nested Case", async () => {
			let output = await run(`implementation {
				${outcomes}

				function describe(_ outcome: Outcome) -> String {
					<- match outcome {
						case #Failure({ reason = #Cycle({ at = 1 }) }) { <- "first" }
						case #Failure(#Cycle)                           { <- "later" }
						case _                                          { <- "other" }
					}
				}

				Terminal.inspect(describe(#Failure({ reason = #Cycle({ at = 1 }) })))
				Terminal.inspect(describe(#Failure({ reason = #Cycle({ at = 2 }) })))
				Terminal.inspect(describe(#Success({ value = 1 })))
			}`)

			expect(output).toEqual(['"first"', '"later"', '"other"'])
		})

		it("names a Case inside a nested Record Pattern", async () => {
			let output = await run(`implementation {
				${lights}

				type State = { signal: { light: Light }, waiting: Integer }

				function show(_ state: State) -> String {
					<- match state {
						case { signal as { light = #Red } } { <- "stopped" }
						case { waiting = 0 }               { <- "clear" }
						case _                             { <- "moving" }
					}
				}

				Terminal.inspect(show({ signal = { light = #Red }, waiting = 3 }))
				Terminal.inspect(show({ signal = { light = #Green }, waiting = 0 }))
				Terminal.inspect(show({ signal = { light = #Green }, waiting = 2 }))
			}`)

			expect(output).toEqual(['"stopped"', '"clear"', '"moving"'])
		})

		it("takes its Choice from a Case prefix where its place holds two", async () => {
			let output = await run(`implementation {
				choice Light { Red, Green }
				choice Flag { Red, Blue }

				function show(_ held: { colour: Light | Flag }) -> String {
					<- match held {
						case { colour = Light#Red } { <- "light" }
						case { colour = Flag#Red }  { <- "flag" }
						case _                      { <- "other" }
					}
				}

				Terminal.inspect(show({ colour = Flag#Red }))
				Terminal.inspect(show({ colour = Light#Red }))
				Terminal.inspect(show({ colour = Light#Green }))
			}`)

			expect(output).toEqual(['"flag"', '"light"', '"other"'])
		})
	})

	describe("coverage", () => {
		it("names each missing combination, leaving out a member any value fills", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				${lights}

				function next(_ light: Light, on event: Event) -> Light {
					<- match { light, event } {
						case { light = #Red, event = #Tick }   { <- #Green }
						case { light = #Green, event = #Tick } { <- #Yellow }
						case { light = #Red }                  { <- #Red }
					}
				}
			}`)

			expect(diagnostic?.code).toBe("missing-case")
			expect(diagnostic?.helps).toEqual([
				"Add 'case { light = #Yellow }', 'case { light = #Green, event = #Reset }', or a 'case _' that covers the rest.",
			])
			expect(diagnostic?.notes).toEqual([
				"Unhandled: '{ light = #Yellow }', '{ light = #Green, event = #Reset }'.",
			])
			expect(diagnostic?.data).toEqual({
				kind: "missing-case",
				unhandled: [
					"{ light = #Yellow }",
					"{ light = #Green, event = #Reset }",
				],
			})
		})

		it("discharges a Case the nested Matchers cover between them", () => {
			expect(
				codesOf(`implementation {
					${outcomes}

					function describe(_ outcome: Outcome) -> String {
						<- match outcome {
							case #Success                 { <- "success" }
							case #Failure(#Cycle)         { <- "cycle" }
							case #Failure(#Missing)       { <- "missing" }
						}
					}
				}`),
			).toEqual([])
		})

		it("names a Case below another, and the rest of a value a written one leaves", () => {
			expect(
				diagnosticsOf(`implementation {
					${outcomes}

					function describe(_ outcome: Outcome) -> String {
						<- match outcome {
							case #Success(0)                  { <- "zero" }
							case #Failure(#Cycle({ at = 1 })) { <- "cycle" }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.helps),
			).toEqual([
				"Add 'case Outcome#Success', 'case Outcome#Failure(#Cycle)', 'case Outcome#Failure(#Missing)', or a 'case _' that covers the rest.",
			])
		})

		it("splits a Boolean into its two values", () => {
			expect(
				diagnosticsOf(`implementation {
					${lights}

					function show(_ on: Boolean, _ light: Light) -> String {
						<- match { on, light } {
							case { on = true, light = #Red } { <- "stop" }
							case { on = false }              { <- "off" }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.notes),
			).toEqual([
				"Unhandled: '{ on = true, light = #Yellow }', '{ on = true, light = #Green }'.",
			])
		})

		// The Guard may decline, so the arm takes nothing for certain.
		it("counts nothing a guarded Case takes", () => {
			expect(
				diagnosticsOf(`implementation {
					${lights}

					function show(_ light: Light, _ event: Event, _ ready: Boolean) -> String {
						<- match { light, event } {
							case { light = #Red } where ready            { <- "go" }
							case { event = #Tick }                     { <- "tick" }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.notes),
			).toEqual(["Unhandled: '{ event = #Reset }'."])
		})

		it("offers a 'case _' for the combinations past the ones it lists", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				choice Digit { D0, D1, D2, D3, D4, D5, D6, D7, D8, D9 }

				function show(_ a: Digit, _ b: Digit) -> String {
					<- match { a, b } {
						case { a = #D0, b = #D0 } { <- "zeros" }
					}
				}
			}`)

			expect(diagnostic?.helps[0]).toEndWith(
				", and a 'case _' for the rest.",
			)
			expect(diagnostic?.notes[0]).toEndWith(", and more.")
			expect(diagnostic?.data).toMatchObject({
				unhandled: expect.arrayContaining(["_"]),
			})
		})

		it("spells a Case with its Choice where another Choice there shares its name", () => {
			expect(
				diagnosticsOf(`implementation {
					choice Light { Red, Green }
					choice Flag { Red, Blue }

					function show(_ held: { colour: Light | Flag }) -> String {
						<- match held {
							case { colour = Light#Red }   { <- "light" }
							case { colour = Light#Green } { <- "green" }
							case { colour = #Blue }       { <- "blue" }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.notes),
			).toEqual(["Unhandled: '{ colour = Flag#Red }'."])
		})

		it("judges a large exhaustive Match without listing anything", () => {
			let arms = ["Red", "Yellow", "Green"].flatMap((a) =>
				["Red", "Yellow", "Green"].map(
					(b) => `case { a = #${a}, b = #${b}, c = #Red } { <- 1 }`,
				),
			)

			expect(
				codesOf(`implementation {
					${lights}

					function count(_ a: Light, _ b: Light, _ c: Light, _ d: Light) -> Integer {
						<- match { a, b, c, d } {
							${arms.join("\n")}
							case { c = #Yellow } { <- 2 }
							case { c = #Green }  { <- 3 }
						}
					}
				}`),
			).toEqual([])
		})
	})

	describe("reachability", () => {
		it("reports a Case the earlier ones take between them, and a needless 'case _'", () => {
			let diagnostics = diagnosticsOf(`implementation {
				${lights}

				function next(_ light: Light, on event: Event) -> Light {
					<- match { light, event } {
						case { event = #Reset }               { <- #Red }
						case { light = #Red, event = #Reset } { <- #Green }
						case { light = #Red }                 { <- #Green }
						case { light = #Yellow }              { <- #Green }
						case { light = #Green }               { <- #Green }
						case _                                { <- #Green }
					}
				}
			}`)

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.position?.start.line,
					diagnostic.labels[0]?.message,
				]),
			).toEqual([
				[
					"unreachable-case",
					10,
					"earlier Cases already answer for every value this one matches",
				],
				[
					"unreachable-case",
					14,
					"earlier Cases already answer for every value this one matches",
				],
			])
		})

		// A Union's members are still claimed one by one, and that report wins.
		it("reports a nested Case below a claimed member once", () => {
			expect(
				codesOf(`implementation {
					${outcomes}

					function describe(_ outcome: Outcome) -> String {
						<- match outcome {
							case #Success         { <- "success" }
							case #Failure         { <- "failure" }
							case #Failure(#Cycle) { <- "cycle" }
						}
					}
				}`),
			).toEqual(["unreachable-case"])
		})

		it("leaves an arm after a guarded one of the same Pattern reachable", () => {
			expect(
				codesOf(`implementation {
					${lights}

					function show(_ light: Light, _ event: Event, _ ready: Boolean) -> String {
						<- match { light, event } {
							case { light = #Red } where ready            { <- "go" }
							case { light = #Red }                      { <- "red" }
							case _                                     { <- "other" }
						}
					}
				}`),
			).toEqual([])
		})
	})

	describe("refusals", () => {
		it("refuses a nested Case where a Pattern has nowhere to fall through to", () => {
			expect(
				codesOf(`implementation {
					${lights}

					constant { light = #Red } = { light = Light#Red }

					function takes({ light = #Red }: { light: Light }) -> Integer {
						<- 1
					}
				}`),
			).toEqual(["refutable-pattern", "refutable-pattern"])
		})

		it("refuses parentheses checking a Case that carries no single value", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				${outcomes}

				function describe(_ reason: Reason) -> String {
					<- match reason {
						case #Missing(1) { <- "never" }
						case _           { <- "other" }
					}
				}
			}`)

			expect([
				diagnostic?.code,
				diagnostic?.message,
				diagnostic?.helps,
			]).toEqual([
				"unbindable-case-payload",
				"'Reason#Missing' has no single value to match",
				["Drop the parentheses — the Case alone is the test."],
			])
		})

		// The misspelt Case is the one mistake; the Match gets no verdict.
		it("reports a misspelt nested Case once", () => {
			expect(
				codesOf(`implementation {
					${lights}

					function show(_ light: Light, _ event: Event) -> String {
						<- match { light, event } {
							case { light = #Rad } { <- "red" }
							case { light = #Green } { <- "green" }
						}
					}
				}`),
			).toEqual(["unknown-case"])
		})

		// Without a value below the top, a Record subject has one shape.
		it("still refuses a Match over a Record whose Matchers check no value", () => {
			expect(
				codesOf(`implementation {
					constant point = { x = 1, y = 2 }

					Terminal.inspect(match point -> Integer {
						case { x } { <- x }
						case _     { <- 0 }
					})
				}`),
			).toEqual(["match-on-non-union"])
		})

		// A distinct Record is told apart by its tag, so a nested Matcher for
		// one never covers another of the same shape.
		it("tells distinct Records of one shape apart below the top", async () => {
			let source = (arms: string) => `implementation {
					type Meters = distinct { value: Rational }
					type Feet = distinct { value: Rational }

					function unit(_ held: Optional<Meters | Feet>) -> String {
						<- match held -> String {
							${arms}
						}
					}

					Terminal.inspect(unit(#Value(Feet({ value = 1 }))))
				}`

			expect(
				codesOf(
					source(`case #Value({ item: Meters }) { <- "m" }
							case #Empty { <- "none" }`),
				),
			).toEqual(["missing-case"])
			expect(
				await run(
					source(`case #Value({ item: Meters }) { <- "m" }
							case #Value({ item: Feet }) { <- "ft" }
							case #Empty { <- "none" }`),
				),
			).toEqual([`"ft"`])
		})
	})
})
