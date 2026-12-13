import { describe, expect, it } from "bun:test"

import { analyseSource } from "../analysis"

// A declared name nothing reads is a warning. See "Unused names" in
// packages/compiler/src/validator/DEVELOPMENT.md.

function unusedOf(source: string, tests = true) {
	return analyseSource(source, undefined, { tests })
		.diagnostics.filter(
			(diagnostic) =>
				diagnostic.code === "unused-name" ||
				diagnostic.severity === "error",
		)
		.map((diagnostic) => ({
			code: diagnostic.code,
			message: diagnostic.message,
			helps: diagnostic.helps,
		}))
}

function messagesOf(source: string, tests = true): Array<string> {
	return unusedOf(source, tests).map(({ message }) => message)
}

// One Function holding the body, read by the Program.
function inBody(body: string): string {
	return `implementation {
	function run() -> Integer {
${body}
	}

	Terminal.inspect(run())
}`
}

describe("Unused names", () => {
	it("reports a Constant, a Variable and a binding nothing reads", () => {
		expect(
			unusedOf(
				inBody(`
		constant rate = 3
		variable count = 0
		count = 1
		constant { width, height } = { width = 2, height = 4 }
		<- width`),
			),
		).toEqual([
			{
				code: "unused-name",
				message: "'rate' is never used",
				helps: [
					"Remove it, or start its name with '_' where it is unused on purpose.",
				],
			},
			{
				code: "unused-name",
				message: "'count' is never used",
				helps: [
					"Remove it, or start its name with '_' where it is unused on purpose.",
				],
			},
			{
				code: "unused-name",
				message: "'height' is never used",
				helps: ["Leave it out of the Pattern."],
			},
		])
	})

	it("leaves a name that starts with '_' alone", () => {
		expect(
			messagesOf(
				inBody(`
		constant _rate = 3
		constant { width, height as _height } = { width = 2, height = 4 }
		<- width`),
			),
		).toEqual([])
	})

	it("keeps what a call writes in a Parameter's Help", () => {
		expect(
			unusedOf(`implementation {
	function total(of prices: Integer, times count: Integer, _ tax: Integer, rounded: Boolean) -> Integer {
		<- 0
	}

	Terminal.inspect(total(of 1, times 2, 3, rounded true))
}`).map(({ helps }) => helps),
		).toEqual([
			[
				"Where it is unused on purpose, start its name with '_': 'of _prices: …'.",
			],
			[
				"Where it is unused on purpose, start its name with '_': 'times _count: …'.",
			],
			["Where it is unused on purpose, leave the name out: '_: …'."],
			[
				"Where it is unused on purpose, name it apart from its label, as in 'rounded _rounded: …', so that every call keeps the label.",
			],
		])
	})

	it("counts a Function that only calls itself as unused", () => {
		expect(
			messagesOf(
				inBody(`
		function countdown(_ n: Integer) -> Integer {
			if n::isLessThan(1) {
				<- 0
			}

			<- countdown(n::subtract(1))
		}

		<- 1`),
			),
		).toEqual(["'countdown' is never used"])
	})

	it("leaves a Method's Parameters and a Function Argument's alone", () => {
		expect(
			messagesOf(`implementation {
	type Box = { size: Integer }

	namespace Boxes for Box {
		measure(by factor: Integer) -> Integer {
			<- @.size
		}
	}

	Terminal.inspect({ size = 2 }::measure(by 3))
	Terminal.inspect([1, 2]::map((item) { <- 0 }))
}`),
		).toEqual([])
	})

	it("judges the top level only where the tests compile with it", () => {
		let source = `implementation {
	constant rate = 3
	constant shown = 4
	constant answer = 42
	constant asked = 5
}

export { shown }

tests {
	test "reads the answer" {
		expect answer::is(42)
	}

	asked //? 5
}`

		expect(messagesOf(source)).toEqual(["'rate' is never used"])
		expect(messagesOf(source, false)).toEqual([])
	})

	it("waits until the Program has no Error", () => {
		expect(
			unusedOf(
				inBody(`
		constant rate = 3
		<- missing`),
			).map(({ code }) => code),
		).toEqual(["unknown-name"])
	})
})
