import { describe, expect, it } from "bun:test"

import { stackOf } from "../errorText"

function withStack(error: Error, stack: string | undefined): Error {
	error.stack = stack

	return error
}

const FRAMES = "\n    at own (/a/own.js:1:2)"

describe("the stack of an Error as text", () => {
	it("gets back a name and a message that were left out", () => {
		expect(
			stackOf(withStack(new TypeError("mine"), `Error${FRAMES}`)),
		).toBe(`TypeError: mine${FRAMES}`)
		expect(stackOf(withStack(new Error("costs $& more"), "Error"))).toBe(
			"Error: costs $& more",
		)
	})

	it("stays as it is otherwise", () => {
		let whole = `Error: mine${FRAMES}`

		expect(stackOf(withStack(new Error("mine"), whole))).toBe(whole)
		expect(stackOf(withStack(new Error(""), `Error${FRAMES}`))).toBe(
			`Error${FRAMES}`,
		)
	})

	it("is the name and the message without a stack", () => {
		expect(stackOf(withStack(new RangeError("mine"), undefined))).toBe(
			"RangeError: mine",
		)
	})

	// Nothing holds the code that threw, so the collection has to write the text.
	it("has the message after a garbage collection", () => {
		let thrown = Array.from({ length: 50 }, (_, index) => {
			try {
				new Function(`throw new TypeError("mine") // ${index}`)()
			} catch (error) {
				return error as Error
			}

			throw new Error("The code did not throw")
		})

		Bun.gc(true)

		for (let error of thrown) {
			expect(stackOf(error)).toStartWith("TypeError: mine\n")
		}
	})
})
