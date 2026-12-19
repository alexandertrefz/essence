import { afterEach, describe, expect, it } from "bun:test"

import { SourceMapGenerator } from "source-map"

import { Bundle } from "../bundle"
import { rewriteNames } from "../expressions"
import { BundleMap } from "../maps"
import { type DebuggedProgram, debugProgram } from "./debugProgram"

// A bundle by its text. `‹name›` after an identifier is the name the map gives
// it. Each line comes from a file, or from the runtime where none is given.
function bundleOf(lines: Array<[text: string, source?: string]>) {
	let generator = new SourceMapGenerator({ file: "App.js" })
	let text = lines
		.map(([marked, source], index) => {
			let plain = ""
			let rest = marked

			while (rest !== "") {
				let [, word, name] =
					/^([\w$]+)‹([^›]+)›/.exec(rest) ??
					/^([\w$]+)/.exec(rest) ??
					[]

				if (word !== undefined && source !== undefined) {
					generator.addMapping({
						generated: { line: index + 1, column: plain.length },
						original: { line: index + 1, column: plain.length },
						source,
						name,
					})
				}

				plain += word ?? rest[0]
				rest = rest.slice(
					word === undefined
						? 1
						: word.length +
								(name === undefined ? 0 : name.length + 2),
				)
			}

			return plain
		})
		.join("\n")
	let bundle = Bundle.parse(
		text,
		new BundleMap(JSON.parse(generator.toString())),
	)

	return {
		bundle,
		at: (needle: string) => {
			let before = text.slice(0, text.indexOf(needle)).split("\n")

			return {
				line: before.length - 1,
				column: before.at(-1)!.length,
			}
		},
	}
}

describe("Bundle", () => {
	const { bundle, at } = bundleOf([
		["function toString(value) { return value }"],
		["var count = 10;", "Other.es"],
		["var count2‹count› = 3;", "Main.es"],
		["function shadow(names2‹names›) {", "Main.es"],
		["  const before = 1;", "Main.es"],
		["  const count3‹count› = names2‹names›.length;", "Main.es"],
		["  { const count4‹count› = 4; inside(); }", "Main.es"],
		["  return count3‹count›;", "Main.es"],
		["}", "Main.es"],
		["function read() { return count‹total›; }", "Main.es"],
	])

	it("finds the binding a name means at a place", () => {
		expect(bundle.generatedName("count", at("inside"))).toBe("count4")
		expect(bundle.generatedName("count", at("return count3"))).toBe(
			"count3",
		)
		expect(bundle.generatedName("names", at("inside"))).toBe("names2")
		expect(bundle.generatedName("nothing", at("inside"))).toBeNull()
	})

	it("means the outer binding until the inner one is declared", () => {
		expect(bundle.generatedName("count", at("const before"))).toBe("count2")
	})

	it("reads the top level as the file at the place sees it", () => {
		// `Main.es` imports the `count` of `Other.es` as `total`.
		expect(bundle.generatedName("total", at("read"))).toBe("count")
		expect(bundle.generatedName("count", at("read"))).toBe("count2")
		expect(bundle.generatedName("count", at("var count ="))).toBe("count")
	})

	it("calls a binding what the author called it", () => {
		expect(bundle.compiledNameAt("count4", at("inside"))).toBe("count")
		expect(bundle.compiledNameAt("count2", at("inside"))).toBe("count")
		expect(bundle.compiledNameAt("count", at("inside"))).toBe("total")
		// The runtime's, which no file can name.
		expect(bundle.compiledNameAt("toString", at("inside"))).toBeNull()
	})

	it("names the function around a place", () => {
		expect(bundle.functionNameAt(at("inside"))).toBe("shadow")
		expect(bundle.functionNameAt(at("var count2"))).toBeNull()
	})
})

describe("rewriteNames", () => {
	let renamed = (text: string) =>
		rewriteNames(text, (name) => (name === "count" ? "count3" : null))

	it("renames what is read, and nothing else", () => {
		expect(renamed("count + 1")).toBe("count3 + 1")
		expect(renamed("a.count + b['count'] + count.count")).toBe(
			"a.count + b['count'] + count3.count",
		)
		expect(renamed("{ count, count: count }")).toBe(
			"{ count: count3, count: count3 }",
		)
		expect(renamed("'count' + `count ${count}`")).toBe(
			"'count' + `count ${count3}`",
		)
	})

	it("leaves a name alone that the expression binds itself", () => {
		expect(renamed("names.map((count) => count + 1)")).toBe(
			"names.map((count) => count + 1)",
		)
	})

	it("refuses what is no expression", () => {
		expect(renamed("count +")).toBeNull()
		expect(renamed("count::add(1)")).toBeNull()
		expect(renamed("count) + (1")).toBeNull()
		expect(renamed("")).toBeNull()
	})
})

// The bundler renames every binding whose name another one in reach has.
describe("names two bindings share", () => {
	let program: DebuggedProgram | null = null

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	it("shows and evaluates the binding a name means where it is paused", async () => {
		program = await debugProgram({
			"Other.es": [
				"implementation {",
				"\tconstant count = 10",
				"\tfunction describe(_ count: Integer) -> Integer {",
				"\t\t<- count::add(1)",
				"\t}",
				"\tfunction total() -> Integer {",
				"\t\t<- count",
				"\t}",
				"}",
				"",
				"export {",
				"\tdescribe",
				"\ttotal",
				"}",
			].join("\n"),
			"Main.es": [
				"import {",
				'\tfrom "./Other.es" {',
				"\t\tdescribe as tell",
				"\t\ttotal",
				"\t}",
				"}",
				"",
				"implementation {",
				'\tconstant names = ["Ada", "Grace"]',
				"\tfunction describe(_ names: List<String>) -> Integer {",
				"\t\tconstant count = names::length()",
				"\t\tTerminal.inspect(tell(total()))",
				"\t\t<- count // paused",
				"\t}",
				"\tTerminal.inspect(describe(names))",
				"}",
			].join("\n"),
		})

		await program.breakpoints([{ line: program.lineOf("// paused") }])
		await program.breakpoints(
			[{ line: program.lineOf("count::add", "Other.es") }],
			"Other.es",
		)

		expect(await program.run()).toBe("breakpoint")
		// Both files declare a `describe` and a `count`.
		expect((await program.frames()).map(({ name }) => name)).toEqual([
			"describe",
			"describe",
			"Main.es",
		])
		expect((await program.scopes())["Local"]).toEqual(["count = 10"])

		expect(await program.resume()).toBe("breakpoint")
		expect((await program.scopes())["Local"]).toEqual([
			'names = [ "Ada", "Grace" ]',
			"count = 2",
		])
		expect(await program.evaluate("count")).toBe("2")
		expect(await program.evaluate("count.value + 1")).toBe("3")
		expect(await program.evaluate("names")).toBe('[ "Ada", "Grace" ]')
		expect(await program.evaluate("Math.max(1, 2)")).toBe("2")
	}, 60_000)
})
