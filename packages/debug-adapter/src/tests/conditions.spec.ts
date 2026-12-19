import { afterEach, describe, expect, it } from "bun:test"

import { breakpointExpression, logParts } from "../conditions"
import { DEBUGGER_GLOBAL } from "../door"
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
	let asked = (rules: object, type = "Boolean") =>
		breakpointExpression("key", rules, async (text) =>
			text === "name"
				? { name: "name3" }
				: {
						make: "make",
						arguments: ["count3"],
						isBoolean: type === "Boolean",
						type,
					},
		)

	it("asks nothing of a plain breakpoint", async () => {
		expect(await asked({ condition: "", hitCondition: " " })).toEqual({
			expression: null,
			definitions: [],
		})
	})

	it("sends each expression to the program once", async () => {
		expect(
			await asked({ condition: "a", logMessage: "{b} is {name}" }),
		).toEqual({
			definitions: [
				["key 0", "make"],
				["key 1", "make"],
			],
			expression: `${DEBUGGER_GLOBAL}.check("key", null, () => (${DEBUGGER_GLOBAL}.defined("key 0")(count3)), () => ([[${DEBUGGER_GLOBAL}.defined("key 1")(count3)], " is ", [name3]]))`,
		})
	})

	it("says what it can not decide by", async () => {
		expect(await asked({ condition: "count" }, "Integer")).toEqual({
			problem:
				"A condition is a Boolean, and 'count' is of Type 'Integer'.",
		})
		expect(await asked({ hitCondition: "often" })).toEqual({
			problem: expect.stringContaining("'often' is no hit count"),
		})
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
		expect(await stopsOf({ condition: "count::isGreaterThan(4)" })).toEqual(
			["5", "6"],
		)
	}, 60_000)

	it("takes any Boolean, also a name alone", async () => {
		expect(await stopsOf({ condition: "odd?" })).toEqual(["1", "3", "5"])
		await program!.stop()
		expect(
			await stopsOf({
				condition: 'name::is("no. 2")::or(name::contains("3"))',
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
			await stopsOf({
				condition: "count::isGreaterThan(2)",
				hitCondition: ">= 3",
			}),
		).toEqual(["5", "6"])
	}, 60_000)

	it("logs without stopping, as Essence spells a value", async () => {
		expect(
			await stopsOf({
				condition: "count::isLessThan(3)",
				logMessage:
					"{name}: {half}, {count::multiply(with 2)}, {odd?} \\{}",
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

	it("says once that a value can not be read, and goes on", async () => {
		program = await debugProgram({
			"Main.es": [
				"implementation {",
				"\tfunction count(_ unread: Integer) -> Integer {",
				"\t\t<- [1, 2]::map((each) {",
				"\t\t\t<- each // inner",
				"\t\t})::length()",
				"\t}",
				"\tTerminal.inspect(count(3))",
				"}",
			].join("\n"),
		})
		await program.breakpoints([
			{
				line: program.lineOf("// inner"),
				logMessage: "{each}: {unread::add(1)}",
			},
		])

		expect(await program.run()).toBe("ended")
		expect(
			program
				.output("stderr")
				.match(/'unread' can not be read here, since/g),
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

		let line = program.lineOf("// here")
		let messageOf = async (rules: object) => {
			let [breakpoint] = await program!.breakpoints([{ line, ...rules }])

			expect(breakpoint!.verified).toBe(false)

			return breakpoint!.message
		}

		expect(await messageOf({ condition: "cuont::is(3)" })).toContain(
			"'cuont' is not declared",
		)
		expect(await messageOf({ condition: "count" })).toContain(
			"'count' is of Type 'Integer'",
		)
		expect(await messageOf({ logMessage: "{count::ad(1)}" })).toContain(
			"'ad'",
		)
	}, 60_000)
})
