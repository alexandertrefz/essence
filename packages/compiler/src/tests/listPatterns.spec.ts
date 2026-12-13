import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { common, parser } from "@essence-lang/interfaces"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { isRefutablePattern } from "../helpers/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"

// The full pipeline minus bundling, since every stage has a part in a List
// Pattern.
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
	let directory = mkdtempSync(join(tmpdir(), "essence-list-pattern-"))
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

const shapes = `
	choice Shape { Circle { radius: Integer }, Square { side: Integer } }
`

describe("List Patterns", () => {
	describe("in a Matcher", () => {
		it("takes a List apart by its count, from the front and from the back", async () => {
			let output = await run(`implementation {
				function describe(_ items: List<Integer>) -> String {
					<- match items {
						case []                      { <- "empty" }
						case [only]                  { <- "one: {only}" }
						case [first, ...middle, last] {
							<- "{first} to {last}, {middle::length()} between"
						}
					}
				}

				function ends(_ items: List<Integer>) -> String {
					<- match items {
						case [...init, 0] { <- "{init::length()} then zero" }
						case [0, ...]     { <- "starts at zero" }
						case [_, _]       { <- "two" }
						case _            { <- "other" }
					}
				}

				Terminal.inspect(describe([]))
				Terminal.inspect(describe([7]))
				Terminal.inspect(describe([1, 2, 3, 4]))
				Terminal.inspect(ends([1, 2, 0]))
				Terminal.inspect(ends([0, 5]))
				Terminal.inspect(ends([5, 6]))
				Terminal.inspect(ends([5]))
			}`)

			expect(output).toEqual([
				'"empty"',
				'"one: 7"',
				'"1 to 4, 2 between"',
				'"2 then zero"',
				'"starts at zero"',
				'"two"',
				'"other"',
			])
		})

		it("checks an item by its Case, by alternatives and by a Guard", async () => {
			let output = await run(`implementation {
				${shapes}

				function first(_ shapes: List<Shape>) -> String {
					<- match shapes {
						case [#Circle({ radius }), ...] { <- "a circle of {radius}" }
						case [#Square(side)]            { <- "only a square of {side}" }
						case [_, #Circle | #Square(1), ...rest] {
							<- "then {rest::length()} more"
						}
						case _ { <- "something else" }
					}
				}

				function big(_ items: List<Integer>) -> String {
					<- match items {
						case [n, ...] where n::isGreaterThan(10) { <- "big {n}" }
						case [n, ...]                            { <- "small {n}" }
						case []                                  { <- "none" }
					}
				}

				Terminal.inspect(first([#Circle({ radius = 2 })]))
				Terminal.inspect(first([#Square(4)]))
				Terminal.inspect(first([#Square(4), #Square(1), #Square(5)]))
				Terminal.inspect(first([#Square(4), #Square(2)]))
				Terminal.inspect(big([20]))
				Terminal.inspect(big([2]))
			}`)

			expect(output).toEqual([
				'"a circle of 2"',
				'"only a square of 4"',
				'"then 1 more"',
				'"something else"',
				'"big 20"',
				'"small 2"',
			])
		})

		it("takes apart a List inside a Case, a Record and another List", async () => {
			let output = await run(`implementation {
				type Order = { id: Integer, lines: List<String> }

				function head(_ value: Optional<List<Integer>>) -> String {
					<- match value {
						case #Value([first, ...]) { <- "starts with {first}" }
						case #Value([])           { <- "empty" }
						case #Empty               { <- "nothing" }
					}
				}

				function summary(_ order: Order) -> String {
					<- match order {
						case { id, lines as [] }         { <- "order {id} is empty" }
						case { lines as [first, ...others] } {
							<- "{first} and {others::length()} more"
						}
					}
				}

				function pairs(_ grid: List<List<Integer>>) -> String {
					<- match grid {
						case [[a, b], ...]      { <- "a pair {a}, {b}" }
						case [[] | [_], ...]    { <- "short" }
						case _                  { <- "other" }
					}
				}

				Terminal.inspect(head(#Value([3, 4])))
				Terminal.inspect(head(#Value([])))
				Terminal.inspect(head(#Empty))
				Terminal.inspect(summary({ id = 1, lines = [] }))
				Terminal.inspect(summary({ id = 2, lines = ["tea", "jam"] }))
				Terminal.inspect(pairs([[1, 2], [3]]))
				Terminal.inspect(pairs([[1], [3]]))
				Terminal.inspect(pairs([[1, 2, 3]]))
			}`)

			expect(output).toEqual([
				'"starts with 3"',
				'"empty"',
				'"nothing"',
				'"order 1 is empty"',
				'"tea and 1 more"',
				'"a pair 1, 2"',
				'"short"',
				'"other"',
			])
		})

		// The count guards every read below it, so no item is read past the
		// end of a List.
		it("asks for the count before it reads an item", () => {
			let js = generate(`implementation {
				function first(_ items: List<Integer>) -> Integer {
					<- match items {
						case [0, ...rest] { <- rest::length() }
						case _            { <- 0 }
					}
				}
			}`)

			expect(js).toContain(
				"$helpers.listCount(_self) >= 1 && $helpers.anyIs($helpers.listItem(_self, 0), $pool_0)",
			)
			expect(js).toContain("$helpers.listRest(_self, 1, 0)")
		})
	})

	describe("in a Parameter and a Declaration", () => {
		it("binds the whole List with a lone rest", async () => {
			let output = await run(`implementation {
				type Basket = { owner: String, items: List<String> }

				function total(of [...prices]: List<Integer>) -> Integer {
					<- prices::length()
				}

				function owner({ owner, items as [...all] }: Basket) -> String {
					<- "{owner} has {all::length()}"
				}

				constant counts = [[1, 2], [3]]::map(([...row]) { <- row::length() })
				constant [...everything] = [1, 2, 3]

				Terminal.inspect(total(of [1, 2, 3]))
				Terminal.inspect(owner({ owner = "Ada", items = ["pear"] }))
				Terminal.inspect(counts)
				Terminal.inspect(everything)
			}`)

			expect(output).toEqual([
				"3",
				'"Ada has 1"',
				"[ 2, 1 ]",
				"[ 1, 2, 3 ]",
			])
		})
	})

	describe("coverage", () => {
		it("takes an empty List and one with a first item as every List", () => {
			expect(
				codesOf(`implementation {
					function first(_ items: List<Integer>) -> Integer {
						<- match items {
							case []              { <- 0 }
							case [first, ...rest] { <- first }
						}
					}
				}`),
			).toEqual([])
		})

		it("names the count no Case takes", () => {
			expect(
				diagnosticsOf(`implementation {
					function first(_ items: List<Integer>) -> Integer {
						<- match items {
							case [first, ...] { <- first }
						}
					}

					function short(_ items: List<Integer>) -> Integer {
						<- match items {
							case []    { <- 0 }
							case [one] { <- one }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.helps),
			).toEqual([
				"Add 'case []', or a 'case _' that covers the rest.",
				"Add 'case [_, _, ...]', or a 'case _' that covers the rest.",
			])
		})

		it("names a List inside a Case", () => {
			expect(
				diagnosticsOf(`implementation {
					function head(_ value: Optional<List<Integer>>) -> Integer {
						<- match value {
							case #Value([first, ...]) { <- first }
							case #Empty               { <- 0 }
						}
					}
				}`).flatMap((diagnostic) => diagnostic.notes),
			).toEqual(["Unhandled: 'Optional#Value([])'."])
		})

		it("reports a Case the earlier counts already take", () => {
			let diagnostics = diagnosticsOf(`implementation {
				function first(_ items: List<Integer>) -> Integer {
					<- match items {
						case [...all] { <- 0 }
						case []       { <- 1 }
					}
				}
			}`)

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.position?.start.line,
				]),
			).toEqual([["unreachable-case", 5]])
		})

		// A lone rest asks nothing, as a Pattern that only binds asks nothing.
		it("refuses a Match whose only Case takes every List", () => {
			expect(
				codesOf(`implementation {
					function all(_ items: List<Integer>) -> Integer {
						<- match items {
							case [...rest] { <- 0 }
						}
					}
				}`),
			).toEqual(["match-on-non-union"])
		})
	})

	describe("refusals", () => {
		it("refuses a second rest", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				function both(_ items: List<Integer>) -> Integer {
					<- match items {
						case [first, ...middle, ...last] { <- first }
						case _                           { <- 0 }
					}
				}
			}`)

			expect([
				diagnostic?.code,
				diagnostic?.message,
				diagnostic?.labels.map((label) => label.message),
			]).toEqual([
				"second-list-rest",
				"A List Pattern can hold only one rest",
				["a second rest", "the first rest"],
			])
		})

		it("refuses a List Pattern against a value that is no List, once", () => {
			let diagnostics = diagnosticsOf(`implementation {
				function one(_ value: Integer) -> String {
					<- match value {
						case [first] { <- "one" }
						case _       { <- "other" }
					}
				}
			}`)

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.message,
				]),
			).toEqual([
				[
					"list-pattern-on-non-list",
					"A List Pattern takes apart a List, but this value is 'Integer'",
				],
			])
		})

		it("refuses a List Pattern in a Declaration over a value that may be no List", () => {
			let [diagnostic] = diagnosticsOf(`implementation {
				function spread(_ value: List<Integer> | String) -> Integer {
					constant [...items] = value

					<- items::length()
				}
			}`)

			expect([diagnostic?.code, diagnostic?.message]).toEqual([
				"list-pattern-on-non-list",
				"A List Pattern takes apart a List, but this value may be 'String'",
			])
		})

		it("refuses a List Pattern that asks for items where nothing can decline", () => {
			expect(
				codesOf(`implementation {
					constant [a, b] = [1, 2]

					function first([head, ...tail]: List<Integer>) -> Integer {
						<- head
					}
				}`),
			).toEqual(["refutable-pattern", "refutable-pattern"])
		})

		it("reads a rest written with fewer than three dots as no rest", () => {
			let parsed = parseWithDiagnostics(`implementation {
				function first(_ items: List<Integer>) -> Integer {
					<- match items {
						case [first, ..rest] { <- first }
						case _               { <- 0 }
					}
				}
			}`)

			expect(
				parsed.diagnostics.map((diagnostic) => diagnostic.message),
			).toEqual(["Expected '...' for the rest."])
		})
	})

	// A3 asks this of any Pattern before it lets one stand where nothing can
	// decline.
	describe("isRefutablePattern", () => {
		function declared(
			name: string,
		): parser.PatternNode | parser.ListPatternNode {
			let { program } = parseWithDiagnostics(
				`implementation { constant ${name} = value }`,
			)
			let [node] = program.implementation.nodes

			if (
				node?.nodeType !== "ConstantDeclarationStatement" ||
				node.name.nodeType === "Identifier"
			) {
				throw new Error(`'${name}' declared no Pattern`)
			}

			return node.name
		}

		it("answers false for a Pattern that only binds", () => {
			expect(isRefutablePattern(declared("[...items]"))).toBe(false)
			expect(isRefutablePattern(declared("{ a, b as { c } }"))).toBe(
				false,
			)
		})

		it("answers true for a Pattern that asks for a count or a value", () => {
			expect(isRefutablePattern(declared("[]"))).toBe(true)
			expect(isRefutablePattern(declared("[first, ...rest]"))).toBe(true)
			expect(isRefutablePattern(declared("{ a = 1 }"))).toBe(true)
			expect(isRefutablePattern(declared("{ a as [b] }"))).toBe(true)
		})
	})
})
