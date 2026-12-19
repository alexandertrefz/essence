import { afterEach, describe, expect, it } from "bun:test"

import { breakpointExpression, logParts } from "../conditions"
import { type DebuggedProgram, debugProgram } from "./debugProgram"

describe("logParts", () => {
	it("takes a message apart at its braces", () => {
		expect(logParts("a {b} c {d.e}")).toEqual([
			"a ",
			{ expression: "b" },
			" c ",
			{ expression: "d.e" },
		])
		expect(logParts('{ { a: "}" }.a }')).toEqual([
			{ expression: '{ a: "}" }.a' },
		])
	})

	it("keeps a brace that holds no expression as text", () => {
		expect(logParts("a \\{b\\} {} {c")).toEqual(["a {b} {} {c"])
	})
})

describe("breakpointExpression", () => {
	let problemOf = (rules: object) => {
		let result = breakpointExpression("key", rules, () => null)

		return "problem" in result ? result.problem : null
	}

	it("asks nothing of a plain breakpoint", () => {
		expect(
			breakpointExpression(
				"key",
				{ condition: "", hitCondition: " " },
				() => null,
			),
		).toEqual({ expression: null })
	})

	it("says what it can not read", () => {
		expect(problemOf({ condition: "count::is(3)" })).toContain(
			"'count::is(3)' is no JavaScript expression",
		)
		expect(problemOf({ logMessage: "at {count +}" })).toContain("'count +'")
		expect(problemOf({ hitCondition: "often" })).toContain(
			"'often' is no hit count",
		)
	})
})

describe("a breakpoint that decides", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	const main = [
		"implementation {",
		"\tconstant count = 100",
		"\tfunction visit(_ count: Integer, as name: String) -> Integer {",
		"\t\tconstant odd? = count::remainder(dividingBy 2)::is(1)",
		"\t\tconstant half = count::divide(by 2)",
		"\t\t<- count // here",
		"\t}",
		"\tconstant visited = [1, 2, 3, 4, 5, 6]::map((each) {",
		'\t\t<- visit(each, as "no. {each}")',
		"\t})",
		"\tTerminal.inspect(visited::length()::add(count))",
		"}",
	].join("\n")

	// What `count` is at each stop of a breakpoint on the marked line.
	async function stopsOf(rules: object): Promise<Array<string>> {
		program = await debugProgram({ "Main.es": main })

		let [breakpoint] = await program.breakpoints([
			{ line: program.lineOf("// here"), ...rules },
		])

		expect(breakpoint).toMatchObject({ verified: true })

		let stops: Array<string> = []

		for (
			let reason = await program.run();
			reason !== "ended";
			reason = await program.resume()
		) {
			expect(reason).toBe("breakpoint")
			stops.push(await program.evaluate("count"))
		}

		return stops
	}

	it("stops where a condition holds, over the names of the source", async () => {
		expect(await stopsOf({ condition: "count > 4" })).toEqual(["5", "6"])
	}, 60_000)

	it("reads a Boolean and a String as JavaScript does", async () => {
		expect(await stopsOf({ condition: "odd?" })).toEqual(["1", "3", "5"])
		await program!.stop()
		expect(
			await stopsOf({
				condition: 'name === "no. 2" || name.value.endsWith("3")',
			}),
		).toEqual(["2", "3"])
	}, 60_000)

	it("stops by how often it was reached", async () => {
		expect(await stopsOf({ hitCondition: "3" })).toEqual(["3"])
		await program!.stop()
		expect(await stopsOf({ hitCondition: "% 2" })).toEqual(["2", "4", "6"])
		await program!.stop()
		// Only the hits that meet the condition count.
		expect(
			await stopsOf({ condition: "count > 2", hitCondition: ">= 3" }),
		).toEqual(["5", "6"])
	}, 60_000)

	it("logs without stopping, as Essence spells a value", async () => {
		expect(
			await stopsOf({
				condition: "count < 3",
				logMessage: "{name}: {half}, {count * 2}, {odd?} \\{}",
			}),
		).toEqual([])
		expect(program!.output("console")).toBe(
			"no. 1: 1/2, 2, true {}\nno. 2: 1/1, 4, false {}\n",
		)
		expect(
			program!.outputs.find(({ category }) => category === "console"),
		).toMatchObject({
			line: program!.lineOf("// here"),
			source: { path: program!.pathOf("Main.es") },
		})
	}, 60_000)

	it("says once that a condition fails, and goes on", async () => {
		expect(await stopsOf({ condition: "cuont > 2" })).toEqual([])
		expect(
			program!.output("stderr").match(/cuont is not defined/g),
		).toHaveLength(1)
	}, 60_000)

	it("goes on counting when the client sends its breakpoints again", async () => {
		program = await debugProgram({ "Main.es": main })

		let breakpoint = {
			line: program.lineOf("// here"),
			hitCondition: "% 2",
		}

		await program.breakpoints([breakpoint])
		await program.run()
		expect(await program.evaluate("count")).toBe("2")

		await program.breakpoints([
			breakpoint,
			{ line: program.lineOf("constant visited") },
		])
		await program.resume()
		expect(await program.evaluate("count")).toBe("4")
	}, 60_000)

	// A step that passes a breakpoint which does not stop is not broken off.
	it("lets a step pass over it", async () => {
		program = await debugProgram({ "Main.es": main })
		await program.breakpoints([
			{ line: program.lineOf("constant visited") },
			{ line: program.lineOf("// here"), logMessage: "{count}" },
		])
		await program.run()

		expect(
			await program.next(() =>
				program!.client.nextRequest({ threadId: 1 }),
			),
		).toBe("step")
		expect(await program.place()).toBe(
			`Main.es:${program.lineOf("Terminal.inspect")}`,
		)
		expect(program.output("console")).toBe("1\n2\n3\n4\n5\n6\n")
	}, 60_000)

	it("leaves a breakpoint it can not read unbound, with the reason", async () => {
		program = await debugProgram({ "Main.es": main })

		let [breakpoint] = await program.breakpoints([
			{ line: program.lineOf("// here"), condition: "count::is(3)" },
		])

		expect(breakpoint!.verified).toBe(false)
		expect(breakpoint!.message).toContain("is no JavaScript expression")
	}, 60_000)
})
