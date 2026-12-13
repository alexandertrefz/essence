import { describe, expect, it } from "bun:test"

import type { common } from "@essence-lang/interfaces"

import { analysedDiagnosticsFor } from "./followedHelps"

// A Function reads the value a Variable had when the Function was made. See
// "Captured Variables" in packages/compiler/src/validator/DEVELOPMENT.md.
function errorsFor(source: string): Array<common.Diagnostic> {
	return analysedDiagnosticsFor(source, { tests: true }).filter(
		(diagnostic) => diagnostic.severity === "error",
	)
}

function codesFor(body: string): Array<string> {
	return errorsFor(`implementation {\n${body}\n}`).map(
		(diagnostic) => diagnostic.code,
	)
}

describe("Captured Variables", () => {
	describe("an assignment inside a Function", () => {
		it("refuses one in a Function literal", () => {
			expect(
				codesFor(`
					variable count = 0
					constant bump = () -> Integer {
						count = count::add(1)

						<- count
					}`),
			).toEqual(["captured-variable-assignment"])
		})

		it("refuses one in a callback, with nothing reading the Variable after", () => {
			expect(
				codesFor(`
					variable total = 0
					constant doubled = [1, 2]::map((item) {
						total = item

						<- item::multiply(with 2)
					})`),
			).toEqual(["captured-variable-assignment"])
		})

		it("refuses one in a declared Function and in a Method", () => {
			expect(
				codesFor(`
					variable count = 0

					function bump() -> Integer {
						count = 1

						<- 1
					}

					namespace Counter for Integer {
						/// Assigns what it captures.
						///
						/// @returns — the Integer.
						reset() -> Integer {
							count = 0

							<- @
						}
					}`),
			).toEqual([
				"captured-variable-assignment",
				"captured-variable-assignment",
			])
		})

		it("accepts a Variable the Function declares itself", () => {
			expect(
				codesFor(`
					constant counted = () -> Integer {
						variable count = 0

						count = count::add(1)

						<- count
					}`),
			).toEqual([])
		})
	})

	describe("an assignment after a capture", () => {
		it("refuses one after the literal that reads the Variable", () => {
			let [error] = errorsFor(`implementation {
				variable rate = 8
				constant withTax = (_ price: Integer) -> Integer {
					<- price::add(rate)
				}
				rate = 20
			}`)

			expect(error.code).toBe("captured-variable-reassigned")
			expect(error.message).toBe(
				"'rate' is reassigned after a Function captured it",
			)
			expect(error.labels.map((label) => label.message)).toEqual([
				"reassigned here",
				"read by a Function created before the assignment",
			])
		})

		it("accepts one before the literal is made", () => {
			expect(
				codesFor(`
					variable rate = 8
					rate = 20
					constant withTax = (_ price: Integer) -> Integer {
						<- price::add(rate)
					}`),
			).toEqual([])
		})

		it("refuses any assignment once a hoisted Function reads the Variable", () => {
			let [error] = errorsFor(`implementation {
				variable top = 1
				top = 2

				function readTop() -> Integer {
					<- top
				}
			}`)

			expect(error.code).toBe("captured-variable-reassigned")
			expect(error.labels[1]?.message).toBe(
				"read by a hoisted Function, which exists before any Statement runs",
			)
		})

		it("treats a Function declared in a body as made at its own line", () => {
			expect(
				codesFor(`
					function outer() -> Integer {
						variable count = 1

						count = 2

						function inner() -> Integer {
							<- count
						}

						<- inner()
					}`),
			).toEqual([])
			expect(
				codesFor(`
					function outer() -> Integer {
						variable count = 1

						function inner() -> Integer {
							<- count
						}

						count = 2

						<- inner()
					}`),
			).toEqual(["captured-variable-reassigned"])
		})

		it("counts a read in a nested literal as the outer literal's capture", () => {
			expect(
				codesFor(`
					variable rate = 8
					constant outer = () -> Integer {
						constant inner = () -> Integer { <- rate }

						<- inner()
					}
					rate = 9`),
			).toEqual(["captured-variable-reassigned"])
		})

		it("says nothing of a Parameter named like the Variable", () => {
			expect(
				codesFor(`
					variable rate = 8
					constant scaled = (_ rate: Integer) -> Integer { <- rate }
					rate = 9`),
			).toEqual([])
		})

		it("refuses a default that reads a Variable assigned later", () => {
			expect(
				codesFor(`
					variable counter = 0

					function stamp(at tick: Integer = counter) -> Integer {
						<- tick
					}

					counter = 1`),
			).toEqual(["captured-variable-reassigned"])
		})
	})

	it("lets a test body assign a Variable the tests section declares", () => {
		expect(
			errorsFor(`implementation {
				constant start = 0
			}

			tests {
				variable seen = start

				test "counts" {
					seen = 1

					expect seen::is(1)
				}
			}`).map((diagnostic) => diagnostic.code),
		).toEqual([])
	})
})
