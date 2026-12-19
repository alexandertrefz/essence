import { afterEach, describe, expect, it } from "bun:test"

import { failureOf } from "../evaluation"
import { type DebuggedProgram, debugProgram } from "./debugProgram"

const shop = [
	"implementation {",
	"\ttype Fee = { amount: Integer }",
	"\tnamespace Fee for Fee {",
	"\t\tdoubled() -> Fee {",
	"\t\t\t<- { amount = @.amount::multiply(with 2) } // doubled",
	"\t\t}",
	"\t\tneverCalled() -> Integer {",
	"\t\t\t<- @.amount::add(100)",
	"\t\t}",
	"\t}",
	"\tchoice Size { Small, Large { by: Integer } }",
	"\tconstant base: Fee = { amount = 3 }",
	"}",
	"",
	"export {",
	"\tFee",
	"\tSize",
	"\tbase",
	"}",
].join("\n")

const main = [
	"import {",
	'\tfrom "./Shop.es" { Fee Size base }',
	"}",
	"",
	"implementation {",
	'\tconstant names = ["Ada", "Grace"]',
	"\tconstant rate = 3/4",
	"\tfunction priced(_ fee: Fee, at size: Size) -> Integer {",
	"\t\tconstant count = match size -> Integer {",
	"\t\t\tcase #Small { <- 0 }",
	"\t\t\tcase #Large(by) { <- by }",
	"\t\t}",
	"\t\t<- fee.amount::add(count) // priced",
	"\t}",
	"\tfunction largest<Item is Comparable>(_ left: Item, _ right: Item) -> Item {",
	"\t\t<- define { as left if left::isGreaterThan(right) as right otherwise } // largest",
	"\t}",
	"\tconstant total = priced(base::doubled(), at Size#Large({ by = 2 }))",
	"\tconstant most = largest(total, 5)",
	"\tconstant kept = [1, 2]::hasOnlyItems(where (each) { <- each::isLessThan(total) })",
	'\tTerminal.inspect("{total} {most} {kept}")',
	"}",
].join("\n")

describe("Essence in the debug console", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	async function pausedAt(text: string, file = "Main.es", launch = {}) {
		program = await debugProgram(
			{ "Main.es": main, "Shop.es": shop },
			launch,
		)
		await program.breakpoints([{ line: program.lineOf(text, file) }], file)
		await program.run()
	}

	let answers = async (expected: Record<string, string>) => {
		let found: Record<string, string> = {}

		for (let text of Object.keys(expected)) {
			found[text] = await program!.evaluate(text)
		}

		expect(found).toEqual(expected)
	}

	it("reads the names of the paused function and calls Methods on them", async () => {
		await pausedAt("// priced")
		await answers({
			"fee.amount::isGreaterThan(1)": "true",
			"count::add(fee.amount)": "8",
			"size::is(#Small)": "false",
			"{ count, twice = count::multiply(with 2) }":
				"{ count = 2, twice = 4 }",
			'"{count} of {names::length()}"': '"2 of 2"',
			"// nothing but a comment before it\ncount::add(1)": "3",
		})
	}, 60_000)

	it("calls what the program itself never does", async () => {
		await pausedAt("// priced")
		await answers({
			// Neither Method is in the bundle of a plain build.
			"base::neverCalled()": "103",
			'names::map((name) { <- name::uppercase() })::contains("ADA")':
				"true",
			"rate::add(1/4)": "1/1",
			"priced(base, at #Large({ by = 4 }))": "7",
			"largest(2, 9)": "9",
		})
	}, 60_000)

	it("reads '@' in a Method, and a generic's Type Parameter", async () => {
		await pausedAt("// doubled", "Shop.es")
		await answers({ "@.amount": "3", "@::neverCalled()": "103" })
		await program!.stop()

		await pausedAt("// largest")
		await answers({ "left::isGreaterThan(right)": "true" })
	}, 60_000)

	it("reads the frame that is selected", async () => {
		await pausedAt("// priced")

		let frames = await program!.frames()
		let answer = await program!.client.evaluateRequest({
			expression: "names::length()",
			frameId: frames.at(-1)!.id,
		})

		expect(answer.body.result).toBe("2")
	}, 60_000)

	it("evaluates in a source of the standard library", async () => {
		await pausedAt("constant kept")
		await program!.next(() =>
			program!.client.stepInRequest({ threadId: 1 }),
		)
		expect((await program!.frames())[0]!.source!.name).toBe("List.es")
		await answers({ "@::length()::add(1)": "3" })
	}, 60_000)

	it("outlives a program that goes on while it compiles", async () => {
		await pausedAt("// priced")

		let frameId = (await program!.frames())[0]!.id
		let answer = program!.client
			.evaluateRequest({ expression: "count::add(1)", frameId })
			.then(
				({ body }) => body.result,
				(error: Error) => error.message,
			)

		expect(await program!.resume()).toBe("ended")
		expect(await answer).toBe(
			"The program went on before this was evaluated.",
		)
	}, 60_000)

	it("evaluates in a test", async () => {
		let source = [
			"implementation {",
			"\tfunction double(_ value: Integer) -> Integer {",
			"\t\t<- value::multiply(with 2)",
			"\t}",
			"}",
			"",
			"tests {",
			'\ttest "doubles" {',
			"\t\tconstant four = double(2)",
			"\t\texpect four::is(4)",
			"\t}",
			"}",
		].join("\n")

		program = await debugProgram({ "Main.es": source }, { tests: [] })
		await program.breakpoints([{ line: program.lineOf("expect four") }])
		await program.run()
		await answers({ "double(four)::add(1)": "9" })
	}, 60_000)

	it("completes an expression as the editor does", async () => {
		await pausedAt("// priced")

		let completed = async (text: string, line = 1) => {
			let { targets } = (
				await program!.client.customRequest("completions", {
					frameId: (await program!.frames())[0]!.id,
					text,
					line,
					column: text.split("\n")[line - 1]!.length + 1,
				})
			).body as {
				targets: Array<{ label: string; start: number; length: number }>
			}

			return targets
		}
		let labels = async (text: string, line?: number) =>
			(await completed(text, line)).map(({ label }) => label)

		expect(await labels("")).toEqual(
			expect.arrayContaining(["fee", "size", "count", "names", "priced"]),
		)
		// Nothing of another function, nor the name the compiler added.
		expect(await labels("")).not.toContain("left")
		expect((await labels("")).join()).not.toContain("essenceFragment")
		expect(await labels("fee.")).toContain("amount")
		expect(await labels("base::")).toEqual(
			expect.arrayContaining(["doubled", "neverCalled"]),
		)
		expect(await labels("priced(base, at #")).toEqual(["Small", "Large"])
		expect(await labels("count::add(\n\tfee.", 2)).toContain("amount")

		// What is typed already is replaced, and each Overload is one entry.
		let matching = (await completed("count::isGr")).filter(
			({ label }) => label === "isGreaterThan",
		)

		expect(matching).toEqual([
			expect.objectContaining({ start: 8, length: 4 }),
		])
	}, 60_000)

	it("says in the compiler's words what is wrong", async () => {
		await pausedAt("// priced")

		let problemOf = (text: string) =>
			program!.evaluate(text).then(
				(answer) => `answered ${answer}`,
				(error: Error) => error.message,
			)

		expect(await problemOf("cuont::add(1)")).toContain(
			"'cuont' is not declared",
		)
		expect(await problemOf("count + 1")).toContain("a::add(b)")
		expect(await problemOf("1 } constant x = { 2")).toContain(
			"is not one expression",
		)
		expect(await problemOf('count::add("1")')).toContain("add")
		// A name of JavaScript means nothing here.
		expect(await problemOf("Math")).toContain(
			"'Math' names nothing in Essence",
		)
	}, 60_000)
})

describe("failureOf", () => {
	it("says why V8 does not know a name", () => {
		expect(
			failureOf("ReferenceError: $user_warm_3f_ is not defined\n at x"),
		).toContain("'warm?' can not be read here")
	})

	it("leaves out JavaScript's kind of error", () => {
		expect(failureOf("ReferenceError: 'total' has no value yet.")).toBe(
			"'total' has no value yet.",
		)
	})
})
