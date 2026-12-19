import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import { type DebuggedProgram, debugProgram } from "./debugProgram"

const main = [
	"implementation {",
	"\tconstant scores = [3, 5]",
	"\tconstant all = scores::hasOnlyItems(where (score) {",
	"\t\t<- score::isGreaterThan(2) // closure",
	"\t})",
	"\tconstant within = 7::isBetween(10, and 1)",
	'\tTerminal.inspect("{all} {within}")',
	"}",
].join("\n")

// The Essence line of a library source that a frame names.
function textAt({
	source,
	line,
}: {
	source?: { path?: string }
	line: number
}): string {
	return readFileSync(source!.path!, "utf-8").split("\n")[line - 1]!.trim()
}

describe("stepping into the standard library", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	let stepIn = () =>
		program!.next(() => program!.client.stepInRequest({ threadId: 1 }))
	let stepOver = () =>
		program!.next(() => program!.client.nextRequest({ threadId: 1 }))

	async function pausedAt(text: string, launch: object = {}) {
		program = await debugProgram({ "Main.es": main }, launch)
		await program.breakpoints([{ line: program.lineOf(text) }])
		await program.run()

		return program
	}

	it("opens a Method's source at its first line", async () => {
		let { frames, scopes } = await pausedAt("constant within")

		expect(await stepIn()).toBe("step")

		let [top, below] = await frames()

		expect(top).toMatchObject({
			name: "Orderable.isBetween",
			presentationHint: "subtle",
			source: { path: path.join(STDLIB_DIRECTORY, "Orderable.es") },
		})
		expect(textAt(top!)).toBe("if lower::isGreaterThan(upper) {")
		expect(below!.name).toBe("Main.es")
		expect((await scopes())["Local"]).toEqual([
			"self = 7",
			"lower = 10",
			"upper = 1",
		])
	}, 60_000)

	it("steps on inside it, and back out to the caller", async () => {
		let { frames, place, lineOf } = await pausedAt("constant within")

		await stepIn()
		await stepOver()
		expect(textAt((await frames())[0]!)).toContain(
			"<- @::isGreaterThanOrEqualTo(upper)",
		)
		await program!.next(() =>
			program!.client.stepOutRequest({ threadId: 1 }),
		)
		// The call was all that was left of its line.
		expect(await place()).toBe(`Main.es:${lineOf("Terminal.inspect")}`)
	}, 60_000)

	it("is listed among the calls of a line", async () => {
		let { client, frames, next } = await pausedAt("constant all")
		let { targets } = (
			await client.customRequest("stepInTargets", {
				frameId: (await frames())[0]!.id,
			})
		).body as { targets: Array<{ id: number; label: string }> }

		expect(targets.map(({ label }) => label)).toEqual(["::hasOnlyItems()"])
		await next(() =>
			client.stepInRequest({ threadId: 1, targetId: targets[0]!.id }),
		)
		expect((await frames())[0]!.source!.name).toBe("List.es")
	}, 60_000)

	it("shows its frames between the author's", async () => {
		let { frames } = await pausedAt("// closure")

		expect(
			(await frames()).map(({ name, source }) => [name, source!.name]),
		).toEqual(
			expect.arrayContaining([
				["List.hasOnlyItems", "List.es"],
				["Main.es", "Main.es"],
			]),
		)
	}, 60_000)

	it("binds a breakpoint in a library source and on a Method's whole name", async () => {
		program = await debugProgram({ "Main.es": main })

		let [named, bare] = (
			await program.client.setFunctionBreakpointsRequest({
				breakpoints: [
					{ name: "Orderable.isBetween" },
					{ name: "isBetween" },
				],
			})
		).body.breakpoints

		expect(named!.verified).toBe(true)
		// A short name is the author's own, so `is` does not stop everywhere.
		expect(bare!.verified).toBe(false)
		expect(await program.run()).toBe("function breakpoint")
		expect((await program.frames())[0]!.name).toBe("Orderable.isBetween")
	}, 60_000)

	// The library's constants are made before the author's first statement.
	it("stops on entry in the author's source", async () => {
		let source = [
			"implementation {",
			"\tconstant pi = Number.pi(toPlaces 3)",
			"\tconstant within = 7::isBetween(10, and 1)",
			'\tTerminal.inspect("{pi} {within}")',
			"}",
		].join("\n")

		program = await debugProgram(
			{ "Main.es": source },
			{ stopOnEntry: true },
		)

		expect(await program.run()).toBe("entry")
		expect(await program.place()).toBe("Main.es:2")

		// And the library can be entered from there on.
		await program.breakpoints([{ line: 3 }])
		await program.resume()
		await stepIn()
		expect((await program.frames())[0]!.name).toBe("Orderable.isBetween")
	}, 60_000)

	it("steps over the library with 'justMyCode'", async () => {
		let { place, lineOf } = await pausedAt("constant within", {
			justMyCode: true,
		})

		await stepIn()
		expect(await place()).toBe(`Main.es:${lineOf("Terminal.inspect")}`)
	}, 60_000)
})
