import { afterEach, describe, expect, it } from "bun:test"

import { type DebuggedProgram, debugProgram } from "./debugProgram"

const main = [
	"import {",
	'\tfrom "./Other.es" { describe as tell }',
	"}",
	"",
	"implementation {",
	"\ttype Circle = { radius: Integer }",
	"\tnamespace Circle for Circle {",
	"\t\toverload scale {",
	"\t\t\t(by factor: Integer) -> Circle {",
	"\t\t\t\t<- { radius = @.radius::multiply(with factor) }",
	"\t\t\t}",
	"\t\t\t(to radius: Integer) -> Circle {",
	"\t\t\t\t<- { radius = radius }",
	"\t\t\t}",
	"\t\t}",
	"\t\tarea() -> Integer { <- @.radius::multiply(with @.radius) }",
	"\t}",
	"\ttype Square = { side: Integer }",
	"\tnamespace Square for Square {",
	"\t\tarea() -> Integer { <- @.side::multiply(with @.side) } // square",
	"\t}",
	"\tfunction describe(_ text: String) -> String {",
	"\t\tconstant told = tell(text)",
	'\t\t<- "<{told}>"',
	"\t}",
	"\tconstant circle: Circle = { radius = 1 }",
	"\tconstant square: Square = { side = 2 }",
	'\tTerminal.inspect(describe("a"))',
	"\tTerminal.inspect(circle::scale(by 2)::scale(to 3)::area())",
	"\tTerminal.inspect(square::area())",
	"}",
].join("\n")

const other = [
	"implementation {",
	"\tfunction describe(_ text: String) -> String {",
	'\t\t<- "{text}!"',
	"\t}",
	"}",
	"",
	"export {",
	"\tdescribe",
	"}",
].join("\n")

describe("a breakpoint on a function's name", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	let set = async (
		...breakpoints: Array<{ name: string; condition?: string }>
	) =>
		(
			await program!.client.setFunctionBreakpointsRequest({
				breakpoints,
			})
		).body.breakpoints

	// Every place the program stops at until it ends.
	async function places(): Promise<Array<string>> {
		let found: Array<string> = []

		for (
			let reason = await program!.run();
			reason !== "ended";
			reason = await program!.resume()
		) {
			expect(reason).toBe("function breakpoint")
			found.push(await program!.place())
		}

		return found
	}

	it("stops on the first line of a Method, each Overload's included", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })

		expect(await set({ name: "Circle.scale" })).toMatchObject([
			{
				verified: true,
				line: program.lineOf("multiply(with factor)"),
				source: expect.objectContaining({
					path: program.pathOf("Main.es"),
				}),
			},
		])
		expect(await places()).toEqual([
			`scale:${program.lineOf("multiply(with factor)")}`,
			`scale:${program.lineOf("{ radius = radius }")}`,
		])
	}, 60_000)

	it("means a Method of every Namespace by its name alone", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })
		await set({ name: "area" })

		expect(await places()).toEqual([
			`area:${program.lineOf("@.radius)")}`,
			`area:${program.lineOf("// square")}`,
		])
	}, 60_000)

	it("takes the name as a call is written, and a condition", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })
		await set(
			{ name: "Square::area()" },
			{ name: "Circle.area", condition: "self.radius.value > 5" },
		)

		expect(await places()).toEqual([`area:${program.lineOf("// square")}`])
	}, 60_000)

	// The bundler renames one of the two.
	it("stops in a function of that name in every file", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })
		await set({ name: "describe" })

		expect(await places()).toEqual([
			`describe:${program.lineOf("constant told")}`,
			`describe:${program.lineOf('"{text}!"', "Other.es")}`,
		])
	}, 60_000)

	it("says which name it does not know", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })

		expect(await set({ name: "nothing" })).toMatchObject([
			{
				verified: false,
				message: "no function the program uses is called 'nothing'",
			},
		])
	}, 60_000)

	// V8 takes one breakpoint for each place.
	it("shares a place with a breakpoint on the line", async () => {
		program = await debugProgram({ "Main.es": main, "Other.es": other })

		let line = { line: program.lineOf("constant told") }

		expect((await program.breakpoints([line]))[0]!.verified).toBe(true)
		expect(
			(await set({ name: "describe" })).map(({ verified }) => verified),
		).toEqual([true])

		// Clearing one leaves the other.
		await program.breakpoints([])
		await program.run()
		expect(await program.place()).toBe(`describe:${line.line}`)
		await set()
		expect(await program.resume()).toBe("ended")
	}, 60_000)
})
