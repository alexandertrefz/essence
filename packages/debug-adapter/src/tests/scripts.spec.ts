import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { emitToMemory } from "@essence-lang/compiler/embed"
import { moduleSpelling } from "@essence-lang/compiler/rewriter/emitTarget"
import { moduleSpecifier } from "@essence-lang/compiler/rewriter/moduleSources"

import { planBreakpoint } from "../breakpoints"
import { BundleMap } from "../maps"
import { type Script, Scripts } from "../scripts"
import { type DebuggedProgram, debugProgram } from "./debugProgram"

const shop = (price: number) =>
	[
		"implementation {",
		`\tconstant price = ${price}`,
		"\tnamespace Fee for { amount: Integer } {",
		"\t\tdoubled() -> Integer {",
		"\t\t\t<- @.amount::multiply(with 2) // doubled",
		"\t\t}",
		"\t}",
		"\tfunction priced(_ count: Integer) -> Integer {",
		"\t\tconstant total = price::multiply(with count)",
		"\t\t<- total // priced",
		"\t}",
		"}",
		"",
		"export {",
		"\tFee",
		"\tprice",
		"\tpriced",
		"}",
	].join("\n")

const main = [
	"import {",
	'\tfrom "./Shop.es" { price priced }',
	"}",
	"",
	"implementation {",
	"\tconstant rate = price::add(1)",
	"\tfunction order(_ count: Integer) -> Integer {",
	"\t\t<- priced(count)::add(rate) // order",
	"\t}",
	"}",
	"",
	"export {",
	"\torder",
	"}",
].join("\n")

const shopPath = "/app/src/Shop.es"
const mainPath = "/app/src/Main.es"

// Each Module's JavaScript as a dev server is handed it.
async function served(files: Record<string, string>, root = "/app") {
	let { sources, diagnostics } = await emitToMemory(mainPath, {
		host: { readFile: (filePath) => files[filePath] },
		debuggable: true,
		emit: { mode: "host", root },
	})

	expect(diagnostics).toEqual([])

	return (filePath: string) => {
		let text = sources.sources.get(
			moduleSpecifier(moduleSpelling(root, filePath)),
		)!
		let marker = "//# sourceMappingURL="
		let cut = text.lastIndexOf(marker)

		return {
			text: text.slice(0, cut),
			map: BundleMap.inline(text.slice(cut + marker.length).trim())!,
		}
	}
}

async function app(root?: string) {
	let moduleOf = await served({ [mainPath]: main, [shopPath]: shop(5) }, root)
	let scripts = new Scripts()
	let add = (id: string, filePath: string, from = moduleOf) => {
		let { text, map } = from(filePath)

		return scripts.addServed(
			{ id, hash: Bun.hash(text).toString() },
			text,
			map,
		)
	}

	return {
		scripts,
		add,
		shop: add("1", shopPath),
		main: add("2", mainPath),
	}
}

function placeIn({ map }: Script, source: string, text: string) {
	let line = map!
		.sourceText(source)!
		.split("\n")
		.findIndex((each) => each.includes(text))
	let plan = planBreakpoint(map!, source, line + 1)

	if ("problem" in plan) {
		throw new Error(plan.problem)
	}

	return plan.generated
}

describe("The scripts of a dev server", () => {
	it("are found by the file each was made from", async () => {
		let { scripts, shop, main } = await app()

		expect(scripts.madeFrom(shopPath).map(({ script }) => script)).toEqual([
			shop,
		])
		expect(scripts.withId("2")).toBe(main)
		expect(scripts.madeFrom("/app/src/Other.es")).toEqual([])
	})

	it("keep an old copy beside the new one, which comes first", async () => {
		let { scripts, add, shop: old } = await app()
		let edited = await served({ [mainPath]: main, [shopPath]: shop(70) })
		let fresh = add("3", shopPath, edited)

		expect(scripts.madeFrom(shopPath).map(({ script }) => script)).toEqual([
			fresh,
			old,
		])
		expect(old.map!.sourceText(shopPath)).toContain("price = 5")
		expect(fresh.map!.sourceText(shopPath)).toContain("price = 70")
	})

	it("read a name of the function, and the rest off their Module", async () => {
		let { shop } = await app()
		let evaluated = await shop.evaluator!.evaluation(
			"total::add(price)",
			placeIn(shop, shopPath, "// priced"),
		)

		expect(evaluated).toMatchObject({
			arguments: [
				"total",
				'$essenceDebugger.read($scope, "price", "price")',
			],
			type: "Integer",
		})
	})

	it("know what a Module imports from another", async () => {
		let { main } = await app()
		let place = placeIn(main, mainPath, "// order")

		expect(
			await main.evaluator!.evaluation("priced(price)", place),
		).toMatchObject({ type: "Integer" })
		expect(main.bundle!.generatedName("price", place)).toBe("price")
		expect(main.bundle!.compiledNameAt("priced", place)).toBe("priced")
	})

	it("hide what the compiler named", async () => {
		let { main } = await app()
		let place = placeIn(main, mainPath, "// order")

		for (let name of ["$scope", "$debug", "Integer"]) {
			expect(main.bundle!.compiledNameAt(name, place)).toBeNull()
		}
	})

	// A Choice is tagged with how its Module is spelled, so the spelling counts.
	it("spell a Module as the app does, also outside its directory", async () => {
		for (let root of ["/app", "/app/src", "/app/other/deep"]) {
			let { shop } = await app(root)
			let evaluated = await shop.evaluator!.evaluation(
				"price",
				placeIn(shop, shopPath, "// priced"),
			)

			expect(evaluated).toMatchObject({
				arguments: ['$essenceDebugger.read($scope, "price", "price")'],
			})
		}
	})

	it("offer a call of an imported function to step into", async () => {
		let { main } = await app()

		expect(
			main
				.bundle!.callTargets(placeIn(main, mainPath, "// order"))
				.map(({ call, value }) => [call.name, value]),
		).toEqual([["priced", "priced"]])
	})

	// Vite runs a module on the server inside a function, where an import is a
	// member of another object.
	it("are read inside the function a server wraps them in", async () => {
		let moduleOf = await served({ [mainPath]: main, [shopPath]: shop(5) })
		let { text, map } = moduleOf(shopPath)
		let body = text.replace(/^import .*$/gm, "").replace(/^export /gm, "")
		let scripts = new Scripts()
		let script = scripts.addServed(
			{ id: "1", hash: "wrapped" },
			// On one line, so each place stays in its line.
			`async (__vite_ssr_exports__) => { const __vite_ssr_import_0__ = 1; ${body}\n}`,
			map,
		)
		let place = placeIn(script, shopPath, "// priced")
		let { bundle, evaluator } = script

		expect(bundle!.generatedName("total", place)).toBe("total")
		expect(bundle!.localName("price", place)).toBeNull()
		expect(bundle!.compiledNameAt("price", place)).toBe("price")
		expect(
			bundle!.compiledNameAt("__vite_ssr_import_0__", place),
		).toBeNull()
		expect(bundle!.compiledNameAt("__vite_ssr_exports__", place)).toBeNull()
		expect(
			await evaluator!.evaluation("total::add(price)", place),
		).toMatchObject({
			arguments: [
				"total",
				'$essenceDebugger.read($scope, "price", "price")',
			],
		})
	})
})

describe("The map a script carries", () => {
	let urlOf = (map: object) =>
		`data:application/json;charset=utf-8;base64,${Buffer.from(
			JSON.stringify({ version: 3, names: [], mappings: "", ...map }),
		).toString("base64")}`

	it("counts where it names Essence", () => {
		expect(BundleMap.inline(urlOf({ sources: [mainPath] }))).not.toBeNull()
		expect(BundleMap.inline(urlOf({ sources: ["/app/a.ts"] }))).toBeNull()
	})

	it("is none in a file beside it, or a broken one", () => {
		expect(BundleMap.inline("")).toBeNull()
		expect(BundleMap.inline("Main.js.map")).toBeNull()
		expect(
			BundleMap.inline("data:application/json;base64,bm90IGpzb24="),
		).toBeNull()
	})
})

describe("A breakpoint that no script takes", () => {
	let program: DebuggedProgram | null = null
	let directory: string | null = null

	afterEach(async () => {
		await program?.stop()
		program = null

		if (directory !== null) {
			rmSync(directory, { recursive: true, force: true })
			directory = null
		}
	})

	let source = 'implementation {\n\tTerminal.inspect("here")\n}\n'

	it("says that its file is not part of the program", async () => {
		program = await debugProgram({ "Main.es": source, "Other.es": source })

		expect(
			await program.breakpoints([{ line: 2 }], "Other.es"),
		).toMatchObject([
			{
				verified: false,
				line: 2,
				message: "this file is not part of the launched program",
			},
		])
	}, 60_000)

	it("says that the program has no source map", async () => {
		directory = mkdtempSync(path.join(tmpdir(), "essence-dap-artifact-"))

		let artifact = path.join(directory, "bare.js")

		writeFileSync(artifact, 'console.log("here")\n')
		program = await debugProgram(
			{ "Main.es": source },
			{ program: undefined, artifact },
		)

		expect(await program.breakpoints([{ line: 2 }])).toMatchObject([
			{
				verified: false,
				line: 2,
				message: "the compiled bundle carries no source map",
			},
		])
	}, 60_000)
})
