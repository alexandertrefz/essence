import { describe, expect, it } from "bun:test"

import { analyseSource } from "../analysis"

// A body holds one Statement per line. See "Layout errors" in
// packages/compiler/src/parser/DEVELOPMENT.md.

function codesOf(body: string): Array<string> {
	return analyseSource(`implementation {\n${body}\n}`, undefined, {
		tests: true,
	}).diagnostics.map((diagnostic) => diagnostic.code)
}

describe("Layout errors", () => {
	it("refuses a second Statement on a Statement's line", () => {
		expect(
			codesOf(`
				constant total = 3
				constant doubled = total::multiply(with 2) Terminal.inspect(doubled)`),
		).toEqual(["statements-on-one-line"])
	})

	it("holds a block's body and a test's body to it", () => {
		expect(
			codesOf(`
				function twice(_ n: Integer) -> Integer {
					constant doubled = n::multiply(with 2) <- doubled
				}

				Terminal.inspect(twice(2))`),
		).toEqual(["statements-on-one-line"])
		expect(
			analyseSource(
				'implementation {}\n\ntests {\n\ttest "sums" {\n\t\tconstant a = 1 expect a::is(1)\n\t}\n}',
				undefined,
				{ tests: true },
			).diagnostics.map((diagnostic) => diagnostic.code),
		).toEqual(["statements-on-one-line"])
	})

	it("leaves a block written on one line with one Statement in it alone", () => {
		expect(
			codesOf(`
				choice Status {
					Open,
					Finished,
				}

				constant status: Status = #Open
				constant label = match status -> String {
					case #Open     { <- "open" }
					case #Finished { <- "done" }
				}

				Terminal.inspect(label)`),
		).toEqual([])
	})

	it("refuses a '[' that opens the line after a Statement", () => {
		expect(
			codesOf(`
				constant primes = [2, 3, 5]
				constant first = primes
				[0]`),
		).toEqual(["index-on-new-line"])
	})

	it("says nothing where the line was already refused", () => {
		expect(
			codesOf(`
				constant greeting = new String("hi")
				Terminal.inspect(greeting)`),
		).not.toContain("statements-on-one-line")
	})
})
