import { afterEach, describe, expect, it } from "bun:test"

import { type DebuggedProgram, debugProgram } from "./debugProgram"

const main = [
	"implementation {",
	"\ttype Circle = { radius: Integer }",
	"\tnamespace Circle for Circle {",
	"\t\tscale(by factor: Integer) -> Circle {",
	"\t\t\t<- { radius = @.radius::multiply(with factor) }",
	"\t\t}",
	"\t\tarea() -> Integer {",
	"\t\t\t<- @.radius::multiply(with @.radius)",
	"\t\t}",
	"\t\tstatic unit() -> Circle {",
	"\t\t\t<- { radius = 1 }",
	"\t\t}",
	"\t}",
	"\tfunction double(_ value: Integer) -> Integer {",
	"\t\t<- value::multiply(with 2)",
	"\t}",
	"\tfunction apply(_ change: (_: Integer) -> Integer, to value: Integer) -> Integer {",
	"\t\t<- change(value)",
	"\t}",
	"\tfunction first(of list: List<Integer>, _ change: (_: Integer) -> Integer) -> Integer {",
	"\t\t<- change(list::length()) // first",
	"\t}",
	"\tfunction chosen(_ ok: Boolean) -> Integer {",
	"\t\t<- define { as double(1) if ok as 0 otherwise } // maybe",
	"\t}",
	"\tconstant chained = Circle.unit()::scale(by 2)::scale(by 3)::area()",
	"\tconstant nested = double(double(double(1)))",
	"\tconstant mapped = [1, 2]::map((each) { <- double(each) })",
	"\tconstant applied = apply(double, to 3)",
	"\tconstant sides = [3, 5]",
	"\tconstant handed = first(of sides, (each) { <- double(each) })",
	"\tconstant skipped = chosen(false)",
	'\tTerminal.inspect("{chained} {nested} {mapped::length()} {applied} {skipped} {handed}")',
	"}",
].join("\n")

describe("the calls of a line", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	async function targets() {
		let [top] = await program!.frames()

		return (
			(
				await program!.client.customRequest("stepInTargets", {
					frameId: top!.id,
				})
			).body as {
				targets: Array<{ id: number; label: string; column: number }>
			}
		).targets
	}

	async function pausedAt(text: string): Promise<DebuggedProgram> {
		program = await debugProgram({ "Main.es": main })
		await program.breakpoints([{ line: program.lineOf(text) }])
		await program.run()

		return program
	}

	// Enters the call at an index of the list and answers where the step ends.
	async function enter(index: number): Promise<string> {
		let { id } = (await targets())[index]!

		expect(
			await program!.next(() =>
				program!.client.stepInRequest({ threadId: 1, targetId: id }),
			),
		).toBe("step")

		return program!.place()
	}

	it("lists each in written order, where it is written", async () => {
		await pausedAt("constant chained")

		let line = main
			.split("\n")
			.find((each) => each.includes("constant chained"))!

		expect(
			(await targets()).map(({ label, column }) => [label, column]),
		).toEqual([
			["Circle.unit()", line.indexOf("unit") + 1],
			["::scale()", line.indexOf("scale") + 1],
			["::scale()", line.lastIndexOf("scale") + 1],
			["::area()", line.indexOf("area") + 1],
		])
	}, 60_000)

	it("enters the chosen one of a chain", async () => {
		let { lineOf } = await pausedAt("constant chained")

		expect(await enter(2)).toBe(`scale:${lineOf("with factor")}`)
		// The second `scale` takes a factor of 3.
		expect(await program!.evaluate("factor")).toBe("3")
		await program!.stop()

		await pausedAt("constant chained")
		expect(await enter(3)).toBe(`area:${lineOf("with @.radius")}`)
	}, 60_000)

	// V8 pauses at the first argument here, since nothing comes before it.
	it("lists a call that the program stands in the arguments of", async () => {
		let { lineOf } = await pausedAt("constant handed")

		expect((await targets()).map(({ label }) => label)).toContain("first()")
		expect(await enter(0)).toBe(`first:${lineOf("// first")}`)
	}, 60_000)

	// An editor reads inline values at a stop, also while a step begins.
	it("takes no question about the frame once the step has begun", async () => {
		let { client, next } = await pausedAt("constant nested")
		let frameId = (await program!.frames())[0]!.id
		let { id } = (await targets())[0]!
		let answers: Array<Promise<string>> = []
		let ask = () =>
			answers.push(
				client.evaluateRequest({ expression: "chained", frameId }).then(
					({ body }) => body.result,
					(error: Error) => error.message,
				),
			)

		expect(
			await next(() => {
				ask()

				let stepped = client.stepInRequest({
					threadId: 1,
					targetId: id,
				})

				ask()

				return stepped
			}),
		).toBe("step")
		expect(await program!.evaluate("value")).toBe("4")
		// The first may still be answered in time. The second came behind the step.
		expect((await Promise.all(answers))[1]).toBe(
			"evaluation needs a paused program.",
		)
	}, 60_000)

	it("passes the calls of one function that come before the chosen one", async () => {
		let { lineOf } = await pausedAt("constant nested")

		expect((await targets()).map(({ label }) => label)).toEqual([
			"double()",
			"double()",
			"double()",
		])
		// The outermost is written first and made last.
		expect(await enter(0)).toBe(`double:${lineOf("with 2")}`)
		expect(await program!.evaluate("value")).toBe("4")
		await program!.stop()

		await pausedAt("constant nested")
		await enter(1)
		expect(await program!.evaluate("value")).toBe("2")
		await program!.stop()

		await pausedAt("constant nested")
		await enter(2)
		expect(await program!.evaluate("value")).toBe("1")
	}, 60_000)

	it("enters the Function literal a library Method is handed", async () => {
		let { lineOf } = await pausedAt("constant mapped")

		expect((await targets()).map(({ label }) => label)).toEqual(["::map()"])
		await enter(0)
		expect((await program!.frames())[0]!.line).toBe(
			lineOf("constant mapped"),
		)
		expect(await program!.evaluate("each")).toBe("1")
	}, 60_000)

	it("enters a Function a name holds", async () => {
		let { lineOf } = await pausedAt("<- change(value)")

		expect((await targets()).map(({ label }) => label)).toEqual([
			"change()",
		])
		expect(await enter(0)).toBe(`double:${lineOf("with 2")}`)
	}, 60_000)

	it("ends on the next line where the call is never made", async () => {
		let { lineOf } = await pausedAt("// maybe")

		expect((await targets()).map(({ label }) => label)).toEqual([
			"double()",
		])

		let entered = await enter(0)

		await program!.stop()
		await pausedAt("// maybe")
		await program!.next(() => program!.client.nextRequest({ threadId: 1 }))
		// Where a step over the line ends.
		expect(entered).toBe(await program!.place())
		expect(entered).toBe(`Main.es:${lineOf("Terminal.inspect")}`)
	}, 60_000)

	it("goes on stepping and stopping as before", async () => {
		let { lineOf } = await pausedAt("constant nested")

		await enter(2)
		await program!.next(() =>
			program!.client.stepOutRequest({ threadId: 1 }),
		)
		expect(await program!.place()).toBe(
			`Main.es:${lineOf("constant nested")}`,
		)
		// No breakpoint of the step is left in `double`.
		expect(await program!.resume()).toBe("ended")
	}, 60_000)
})

describe("a breakpoint inside a line", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	it("can stand on the body of a Function literal", async () => {
		program = await debugProgram({ "Main.es": main })

		let line = program.lineOf("constant mapped")
		let { breakpoints } = (
			await program.client.customRequest("breakpointLocations", {
				source: { path: program.pathOf("Main.es") },
				line,
			})
		).body as { breakpoints: Array<{ line: number; column: number }> }
		let text = main.split("\n")[line - 1]!

		expect(breakpoints).toEqual([
			{ line, column: text.indexOf("constant") + 1 },
			{ line, column: text.indexOf("<-") + 1 },
		])

		expect(await program.breakpoints([breakpoints[1]!])).toEqual([
			expect.objectContaining({ verified: true, ...breakpoints[1] }),
		])

		let seen: Array<string> = []

		for (
			let reason = await program.run();
			reason !== "ended";
			reason = await program.resume()
		) {
			seen.push(await program.evaluate("each"))
		}

		expect(seen).toEqual(["1", "2"])
	}, 60_000)

	it("stands at the line's first statement without a column", async () => {
		program = await debugProgram({ "Main.es": main })

		let [breakpoint] = await program.breakpoints([
			{ line: program.lineOf("constant mapped") },
		])

		expect(breakpoint).not.toHaveProperty("column")
		await program.run()
		expect(await program.place()).toBe(`Main.es:${breakpoint!.line}`)
		expect(await program.resume()).toBe("ended")
	}, 60_000)
})
