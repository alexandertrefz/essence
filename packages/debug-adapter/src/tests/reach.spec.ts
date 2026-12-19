import { afterEach, describe, expect, it } from "bun:test"

import { type DebuggedProgram, debugProgram } from "./debugProgram"

const main = [
	"import {",
	'\tfrom "./Rates.es" { base }',
	"}",
	"",
	"implementation {",
	"\tfunction double(_ value: Integer) -> Integer {",
	"\t\t<- value::multiply(with 2) // double",
	"\t}",
	"\tconstant unread = 4",
	"\tconstant late = double(3)",
	'\tTerminal.inspect("{late}")',
	"}",
].join("\n")
const rates = [
	"implementation {",
	"\tconstant base = 7",
	"}",
	"",
	"export {",
	"\tbase",
	"}",
].join("\n")

describe("the names at the top of a file", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	// V8 keeps only what some function reads, and the bundler only what the
	// program does.
	it("can be read in a function that reads none of them", async () => {
		program = await debugProgram({ "Main.es": main, "Rates.es": rates })
		await program.breakpoints([{ line: program.lineOf("// double") }])
		await program.run()

		expect(await program.evaluate("unread")).toBe("4")
		expect(await program.evaluate("base")).toBe("7")
	}, 60_000)
})
