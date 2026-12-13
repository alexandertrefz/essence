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

// The full pipeline minus bundling, since every stage has a part in an
// alternative.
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
	let directory = mkdtempSync(join(tmpdir(), "essence-or-pattern-"))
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

const lights = `
	choice Light { Red, Yellow, Green }
`

// Two Cases that carry an Integer under different names.
const shapes = `
	choice Shape { Circle { radius: Integer }, Square { side: Integer }, Point }
`

// A Choice whose Case carries another Choice.
const outcomes = `
	choice Reason { Cycle { at: Integer }, Missing { at: Integer }, Other }
	choice Outcome { Success { value: Integer }, Failure { reason: Reason } }
`

describe("Alternatives", () => {
	describe("a Matcher of alternatives", () => {
		it("takes any of several Cases or values in one arm", async () => {
			let output = await run(`implementation {
				${lights}

				function canGo(_ light: Light) -> Boolean {
					<- match light {
						case #Red | #Yellow { <- false }
						case #Green         { <- true }
					}
				}

				function describe(_ n: Integer) -> String {
					<- match n {
						case 0 | 1     { <- "small" }
						case 2 | 3 | 4 { <- "medium" }
						case _         { <- "large" }
					}
				}

				Terminal.inspect(canGo(#Red))
				Terminal.inspect(canGo(#Yellow))
				Terminal.inspect(canGo(#Green))
				Terminal.inspect(describe(1))
				Terminal.inspect(describe(3))
				Terminal.inspect(describe(9))
			}`)

			expect(output).toEqual([
				"false",
				"false",
				"true",
				'"small"',
				'"medium"',
				'"large"',
			])
		})

		it("binds a name every alternative binds, each from its own place", async () => {
			let output = await run(`implementation {
				${shapes}

				function size(_ shape: Shape) -> String {
					<- match shape {
						case #Circle(n) | #Square(n) where n::isGreaterThan(5) { <- "big {n}" }
						case #Circle(n) | #Square(n)                           { <- "small {n}" }
						case #Point                                            { <- "point" }
					}
				}

				Terminal.inspect(size(#Circle({ radius = 9 })))
				Terminal.inspect(size(#Square({ side = 9 })))
				Terminal.inspect(size(#Square({ side = 2 })))
				Terminal.inspect(size(#Point))
			}`)

			expect(output).toEqual([
				'"big 9"',
				'"big 9"',
				'"small 2"',
				'"point"',
			])
		})

		it("takes alternatives inside a Record Pattern", async () => {
			let output = await run(`implementation {
				${lights}
				${shapes}

				function both(_ light: Light, _ shape: Shape) -> String {
					<- match { light, shape } {
						case { light = #Red | #Yellow, shape = #Point }    { <- "stop at a point" }
						case { light = #Green, shape = #Circle | #Square } { <- "go with a shape" }
						case _                                             { <- "other" }
					}
				}

				Terminal.inspect(both(#Yellow, #Point))
				Terminal.inspect(both(#Green, #Square({ side = 2 })))
				Terminal.inspect(both(#Green, #Point))
			}`)

			expect(output).toEqual([
				'"stop at a point"',
				'"go with a shape"',
				'"other"',
			])
		})

		it("takes alternatives inside a Case's parentheses", async () => {
			let output = await run(`implementation {
				${outcomes}

				function where(_ outcome: Outcome) -> String {
					<- match outcome {
						case #Failure(#Cycle({ at }) | #Missing({ at })) { <- "at {at}" }
						case #Failure(#Other)                            { <- "other" }
						case #Success(0 | 1)                             { <- "tiny" }
						case #Success(n)                                 { <- "{n}" }
					}
				}

				Terminal.inspect(where(#Failure({ reason = #Cycle({ at = 3 }) })))
				Terminal.inspect(where(#Failure({ reason = #Missing({ at = 4 }) })))
				Terminal.inspect(where(#Failure({ reason = #Other })))
				Terminal.inspect(where(#Success({ value = 1 })))
				Terminal.inspect(where(#Success({ value = 7 })))
			}`)

			expect(output).toEqual([
				'"at 3"',
				'"at 4"',
				'"other"',
				'"tiny"',
				'"7"',
			])
		})

		it("takes Pattern alternatives after 'as'", async () => {
			let output = await run(`implementation {
				function place(_ point: { x: Integer, y: Integer }) -> String {
					<- match { point } {
						case { point as { x = 0 } | { y = 0 } } { <- "on an axis" }
						case _                                  { <- "elsewhere" }
					}
				}

				Terminal.inspect(place({ x = 0, y = 4 }))
				Terminal.inspect(place({ x = 3, y = 0 }))
				Terminal.inspect(place({ x = 3, y = 4 }))
			}`)

			expect(output).toEqual([
				'"on an axis"',
				'"on an axis"',
				'"elsewhere"',
			])
		})

		it("mixes a value and a Type in one Matcher", async () => {
			let output = await run(`implementation {
				function show(_ value: Integer | String) -> String {
					<- match value {
						case 0 | String { <- "zero or text" }
						case Integer    { <- "number" }
					}
				}

				Terminal.inspect(show(0))
				Terminal.inspect(show("a"))
				Terminal.inspect(show(5))
			}`)

			expect(output).toEqual([
				'"zero or text"',
				'"zero or text"',
				'"number"',
			])
		})

		// Adjacent Types still read as one Union, which a Matcher has always
		// taken.
		it("reads Types side by side as one Union Type", () => {
			let parsed = parseWithDiagnostics(`implementation {
				function show(_ value: Integer | String | Boolean) -> String {
					<- match value {
						case Integer | String { <- "some" }
						case Boolean          { <- "flag" }
					}
				}
			}`)
			let [statement] = parsed.program.implementation.nodes
			let handler =
				statement?.nodeType === "FunctionStatement" &&
				statement.value.body[0]?.nodeType === "ReturnStatement" &&
				statement.value.body[0].expression.nodeType === "Match"
					? statement.value.body[0].expression.handlers[0]
					: null

			expect(handler?.matcher.nodeType).toBe("UnionTypeDeclaration")
		})
	})

	describe("coverage", () => {
		it("counts each alternative toward the Cases a Match answers for", () => {
			expect(
				codesOf(`implementation {
					${lights}

					function canGo(_ light: Light) -> Boolean {
						<- match light {
							case #Red | #Yellow { <- false }
							case #Green         { <- true }
						}
					}
				}`),
			).toEqual([])
		})

		it("names a Case the alternatives leave", () => {
			expect(
				diagnosticsOf(`implementation {
					${lights}

					function canGo(_ light: Light) -> Boolean {
						<- match light {
							case #Red | #Yellow { <- false }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.helps),
			).toEqual([
				"Add 'case Light#Green', or a 'case _' that covers the rest.",
			])
		})

		it("names each combination nested alternatives leave", () => {
			expect(
				diagnosticsOf(`implementation {
					${lights}
					${shapes}

					function both(_ light: Light, _ shape: Shape) -> String {
						<- match { light, shape } {
							case { light = #Red | #Yellow, shape = #Point }    { <- "stop" }
							case { light = #Green, shape = #Circle | #Square } { <- "go" }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.notes),
			).toEqual([
				"Unhandled: '{ light = #Red, shape = #Circle }', '{ light = #Red, shape = #Square }', '{ light = #Yellow, shape = #Circle }', '{ light = #Yellow, shape = #Square }', '{ light = #Green, shape = #Point }'.",
			])
		})

		it("reports a Case whose every alternative the earlier ones take", () => {
			let diagnostics = diagnosticsOf(`implementation {
				${lights}

				function canGo(_ light: Light) -> Boolean {
					<- match light {
						case #Red | #Yellow { <- false }
						case #Yellow | #Red { <- false }
						case #Green         { <- true }
					}
				}
			}`)

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.position?.start.line,
				]),
			).toEqual([["unreachable-case", 9]])
		})

		// Per-alternative reports are a follow-up; the whole arm is what is
		// judged.
		it("leaves a Case reachable while one of its alternatives is new", () => {
			expect(
				codesOf(`implementation {
					${shapes}

					function show(_ shape: Shape, _ flag: Boolean) -> String {
						<- match { shape, flag } {
							case { shape = #Point }                       { <- "point" }
							case { shape = #Point | #Circle, flag = true } { <- "round" }
							case _                                        { <- "other" }
						}
					}
				}`),
			).toEqual([])
		})
	})

	describe("refusals", () => {
		it("refuses an alternative that leaves out a name another binds", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				${shapes}

				function size(_ shape: Shape) -> Integer {
					<- match shape {
						case #Circle(n) | #Point { <- n }
						case #Square(side)       { <- side }
					}
				}
			}`)

			expect([
				diagnostic?.code,
				diagnostic?.message,
				diagnostic?.labels.map((label) => label.message),
			]).toEqual([
				"alternative-binding-mismatch",
				"This alternative does not bind 'n'",
				["this binds no 'n'", "'n' is bound here"],
			])
		})

		it("refuses a name two alternatives bind at different Types", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				choice Shown { Count { value: Integer }, Label { value: String } }

				function show(_ shown: Shown) -> String {
					<- match shown {
						case #Count(v) | #Label(v) { <- "?" }
					}
				}
			}`)

			expect([diagnostic?.code, diagnostic?.message]).toEqual([
				"alternative-binding-mismatch",
				"'v' has another Type in this alternative",
			])
		})

		it("refuses a 'require' whose alternatives read a name from different places", () => {
			let parsed = parseWithDiagnostics(`implementation {
				${shapes}
			}

			tests {
				test "size" {
					constant shape: Shape = #Circle({ radius = 1 })

					constant #Circle(size) | #Square(size) = shape

					expect size::is(1)
				}
			}`)
			let [diagnostic] = enrich(parsed.program, {
				tests: true,
			}).diagnostics

			expect([
				diagnostic?.code,
				diagnostic?.message,
				diagnostic?.labels.map((label) => label.message),
			]).toEqual([
				"alternative-binding-mismatch",
				"'size' stands elsewhere in this alternative",
				["this reads 'side'", "this reads 'radius'"],
			])
		})

		it("refuses a Matcher whose alternatives multiply past the limit", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				type Digits = { a: Integer, b: Integer, c: Integer, d: Integer }

				function show(_ digits: Digits) -> String {
					<- match digits {
						case { a = 1 | 2 | 3, b = 1 | 2 | 3, c = 1 | 2 | 3, d = 1 | 2 | 3 } { <- "low" }
						case _ { <- "other" }
					}
				}
			}`)

			expect([diagnostic?.code, diagnostic?.message]).toEqual([
				"too-many-alternatives",
				"This Matcher stands for too many alternatives",
			])
		})

		it("refuses alternatives where a Pattern has nowhere to fall through to", () => {
			expect(
				codesOf(`implementation {
					${lights}

					constant { light = #Red | #Green } = { light = Light#Red }

					function takes({ light = #Red | #Yellow }: { light: Light }) -> Integer {
						<- 1
					}
				}`),
			).toEqual(["refutable-pattern", "refutable-pattern"])
		})

		it("refuses a value alternative of another Type than the Match's", () => {
			expect(
				codesOf(`implementation {
					function show(_ n: Integer) -> String {
						<- match n {
							case 0 | "one" { <- "small" }
							case _         { <- "other" }
						}
					}
				}`),
			).toEqual(["literal-match-shape"])
		})
	})
})
