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

// The full pipeline minus bundling, since every stage has a part in the
// Statement.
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
	let directory = mkdtempSync(join(tmpdir(), "essence-refutable-constant-"))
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

describe("Refutable constants", () => {
	describe("binding", () => {
		it("binds a Case's payload, and leaves through 'else' where it declines", async () => {
			let output = await run(`implementation {
				function bump(_ r: Result<Integer, String>) -> Result<Integer, String> {
					constant #Value(value) = r else {
						<- r
					}

					<- #Value(value::add(1))
				}

				Terminal.inspect(bump(#Value(1)))
				Terminal.inspect(bump(#Failure("no")))
			}`)

			expect(output).toEqual(["Result#Value(2)", 'Result#Failure("no")'])
		})

		it("takes a List apart by position", async () => {
			let output = await run(`implementation {
				function pair(_ items: List<String>) -> String {
					constant [first, second] = items else {
						<- "not a pair"
					}

					<- "{first} & {second}"
				}

				function head(_ items: List<Integer>) -> Integer {
					constant [first, ...] = items else {
						<- 0
					}

					<- first
				}

				Terminal.inspect(pair(["x", "y"]))
				Terminal.inspect(pair(["x"]))
				Terminal.inspect(head([3, 4]))
				Terminal.inspect(head([]))
			}`)

			expect(output).toEqual(['"x & y"', '"not a pair"', "3", "0"])
		})

		it("checks a Record's member by value and binds the rest", async () => {
			let output = await run(`implementation {
				function height(of shape: { width: Integer, height: Integer }) -> Integer {
					constant { width = 0, height } = shape else {
						<- 0
					}

					<- height
				}

				Terminal.inspect(height(of { width = 0, height = 4 }))
				Terminal.inspect(height(of { width = 2, height = 4 }))
			}`)

			expect(output).toEqual(["4", "0"])
		})
	})

	describe("narrowing", () => {
		it("narrows the subject to the declined members in 'else', and to the Matcher's after", async () => {
			let output = await run(`implementation {
				function describe(_ r: Result<Integer, String>) -> String {
					constant #Value(value) = r else {
						<- "failed: {r.reason}"
					}

					<- "got {r.item} = {value}"
				}

				Terminal.inspect(describe(#Value(1)))
				Terminal.inspect(describe(#Failure("x")))
			}`)

			expect(output).toEqual(['"got 1 = 1"', '"failed: x"'])
		})

		it("keeps the names it binds out of 'else'", () => {
			expect(
				codesOf(`implementation {
					function first(_ r: Result<Integer, String>) -> Integer {
						constant #Value(value) = r else {
							<- value
						}

						<- value
					}
				}`),
			).toEqual(["unknown-name"])
		})
	})

	describe("refusals", () => {
		// The left of a Constant's `=` is a name or a Pattern, so no spelling
		// decides whether a word is read as a Type.
		it("refuses a Type left of '=', with a 'match' arm in its place", () => {
			let diagnostics = diagnosticsOf(`implementation {
				function bump(_ v: Integer | String) -> Integer {
					constant Integer = v else {
						<- 0
					}

					<- 1
				}
			}`)

			expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
				"type-test-in-constant",
			])
			expect(diagnostics[0]?.helps).toEqual([
				"Test the Type with a 'match' arm: 'case Integer { … }'.",
			])
		})

		it("refuses a Type among a Matcher's alternatives", () => {
			expect(
				codesOf(`implementation {
					function bump(_ v: Optional<Integer> | String) -> Integer {
						constant #Empty | String = v else {
							<- 0
						}

						<- 1
					}
				}`),
			).toEqual(["type-test-in-constant"])
		})

		it("refuses a Type in a test's body, testing it with 'require'", () => {
			let diagnostics = diagnosticsOf(`implementation {
				constant rows: List<Integer> | String = [1]
			}

			tests {
				test "reads rows" {
					constant List<Integer> = rows

					expect true
				}
			}`)

			expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
				"type-test-in-constant",
			])
			expect(diagnostics[0]?.helps).toEqual([
				"Test the Type instead: 'require rows: List<Integer>'.",
			])
		})

		// The same words declare a Constant inside a test as outside one.
		it("reads a capitalised name in a test's body as the Constant's name", () => {
			expect(
				codesOf(`tests {
					test "declares" {
						constant PI = 314/100

						expect PI::is(314/100)
					}
				}`),
			).toEqual([])
		})

		it("refuses an 'else' that can reach its end", () => {
			let diagnostics = diagnosticsOf(`import {
	from host { terminal }
}

implementation {
				function first(_ r: Result<Integer, String>) -> Integer {
					constant #Value(value) = r else {
						terminal::print("declined")
					}

					<- value
				}
			}`)

			expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
				"else-must-leave",
			])
			expect(diagnostics[0]?.message).toBe(
				"The 'else' of a refutable Constant must leave",
			)
		})

		it("accepts an 'else' that leaves on every path", () => {
			expect(
				codesOf(`implementation {
					function first(_ r: Result<Integer, String>, _ fallback: Boolean) -> Integer {
						constant #Value(value) = r else {
							if fallback {
								<- 0
							} else {
								<- 1
							}
						}

						<- value
					}
				}`),
			).toEqual([])
		})

		it("refuses a Case with no 'else' as a refutable Pattern", () => {
			let diagnostics = diagnosticsOf(`implementation {
				function first(_ r: Result<Integer, String>) -> Integer {
					constant #Value(value) = r

					<- value
				}
			}`)

			expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
				"refutable-pattern",
			])
			expect(diagnostics[0]?.helps).toEqual([
				"Add 'else { <- … }' after the value, a block that leaves where the Matcher declines.",
			])
		})

		it("offers 'else' for a Constant's refutable Pattern, and not for a Variable's", () => {
			let constant = diagnosticsOf(`implementation {
				constant shape = { width = 0, height = 4 }
				constant { width = 0, height } = shape
			}`)
			let variable = diagnosticsOf(`implementation {
				constant shape = { width = 0, height = 4 }
				variable { width = 0, height } = shape
			}`)

			expect(constant[0]?.code).toBe("refutable-pattern")
			expect(constant[0]?.helps?.length).toBe(2)
			expect(variable[0]?.code).toBe("refutable-pattern")
			expect(variable[0]?.helps?.length).toBe(1)
		})
	})

	describe("code", () => {
		it("tests a List's tag and count, without walking its items", () => {
			let js = generate(`import {
	from host { terminal }
}

implementation {
				function pair(_ items: List<String>) -> String {
					constant [first, second] = items else {
						<- "not a pair"
					}

					<- "{first} & {second}"
				}

				terminal::print(pair(["x", "y"]))
			}`)

			expect(js).toContain("listCount(_self) === 2")
			expect(js).not.toContain("isValueOfType")
		})
	})

	describe("reading", () => {
		it("leaves a plain Constant, a capitalised one included, a Declaration", () => {
			expect(
				codesOf(`import {
	from host { terminal }
}

implementation {
					constant PI = 314/100
					constant { width, height } = { width = 1, height = 2 }

					terminal::print(PI)
					terminal::print(width::add(height))
				}`),
			).toEqual([])
		})
	})
})
