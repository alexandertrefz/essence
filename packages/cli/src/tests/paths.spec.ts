import { describe, expect, it } from "bun:test"
import os from "node:os"
import path from "node:path"

import { emptyOptions } from "../args"
import { createContext } from "../context"
import { toJSONReport } from "../json"
import { abbreviateHome, shortestPaths, shownPath, splitPath } from "../paths"
import type { CompileOutcome } from "../pipeline"
import { renderBatchReport, renderSingleReport } from "../report"
import { renderNoTests } from "../testReport"
import { createPalette, createTheme } from "../theme"

const palette = createPalette(createTheme(true, true))

// Files that are never read, so nothing is written into the real home.
const input = path.join(os.homedir(), "essence-nowhere", "src", "Main.es")
const output = path.join(os.homedir(), "essence-nowhere", "dist", "Main.js")

const outcome: CompileOutcome = {
	inputFileName: input,
	outputFileName: output,
	ok: true,
	sourceText: "",
	modules: [
		{
			fileName: input,
			sourceText: "constant a = 1\n",
			diagnostics: [
				{
					severity: "warning",
					code: "shadowed-binding",
					message: "a warning",
					labels: [],
					notes: [],
					helps: [],
				},
			],
		},
	] as unknown as CompileOutcome["modules"],
	diagnostics: [],
	timings: [],
	duration: 12,
	bytes: 2048,
	gzipBytes: 512,
	failedStage: null,
	cached: false,
}

describe("paths", () => {
	describe("the home directory", () => {
		let home = (fileName: string, directory = "/Users/ada") =>
			abbreviateHome(fileName, directory, "darwin")

		it("is written as ~", () => {
			expect(home("/Users/ada/shop/Main.es")).toBe("~/shop/Main.es")
			expect(home("/Users/ada")).toBe("~")
			expect(home("/Users/ada/a.es", "/Users/ada/")).toBe("~/a.es")
		})

		it("is matched as whole segments, from the start", () => {
			for (let fileName of [
				"/Users/adam/Main.es",
				"/Users/ada.es",
				"/backup/Users/ada/Main.es",
				"src/Main.es",
				"../ada/Main.es",
			]) {
				expect(home(fileName)).toBe(fileName)
			}
		})

		it("stays whole where the home is the root or unknown", () => {
			expect(home("/app/Main.es", "/")).toBe("/app/Main.es")
			expect(home("/app/Main.es", "")).toBe("/app/Main.es")
		})

		it("stays whole on Windows", () => {
			expect(
				abbreviateHome(
					"C:\\Users\\ada\\Main.es",
					"C:\\Users\\ada",
					"win32",
				),
			).toBe("C:\\Users\\ada\\Main.es")
		})

		it("gives way to a path from the working directory", () => {
			expect(shownPath(path.resolve("src", "Main.es"))).toBe(
				path.join("src", "Main.es"),
			)
		})
	})

	describe("the shortest name", () => {
		let shortest = (...fileNames: Array<string>) => [
			...shortestPaths(fileNames, path.posix).values(),
		]

		it("is the file's own where no other file has it", () => {
			expect(shortest("src/Parse.es", "src/Format.es")).toEqual([
				"Parse.es",
				"Format.es",
			])
		})

		it("gains the folders that tell two files apart", () => {
			expect(
				shortest("a/lib/Parse.es", "b/lib/Parse.es", "c/Parse.es"),
			).toEqual(["a/lib/Parse.es", "b/lib/Parse.es", "c/Parse.es"])
			expect(shortest("~/x/a/Parse.es", "~/x/b/Parse.es")).toEqual([
				"a/Parse.es",
				"b/Parse.es",
			])
		})

		it("is the whole path where another path ends in it", () => {
			expect(shortest("Parse.es", "lib/Parse.es")).toEqual([
				"Parse.es",
				"lib/Parse.es",
			])
			expect(shortest("/Parse.es", "/lib/Parse.es")).toEqual([
				"/Parse.es",
				"lib/Parse.es",
			])
		})

		it("does not split a folder's name", () => {
			expect(shortest("my-lib/Parse.es", "lib/Parse.es")).toEqual([
				"my-lib/Parse.es",
				"lib/Parse.es",
			])
		})

		it("reads the separator of Windows", () => {
			expect([
				...shortestPaths(
					["a\\Parse.es", "b\\Parse.es"],
					path.win32,
				).values(),
			]).toEqual(["a\\Parse.es", "b\\Parse.es"])
		})
	})

	describe("the folder", () => {
		it("ends at the last separator", () => {
			expect(splitPath("dist/main.js")).toEqual({
				folder: "dist/",
				name: "main.js",
			})
			expect(splitPath("main.js")).toEqual({
				folder: "",
				name: "main.js",
			})
			expect(splitPath("a/a/a")).toEqual({ folder: "a/a/", name: "a" })
			expect(splitPath("src/tests/")).toEqual({
				folder: "src/",
				name: "tests/",
			})
			expect(splitPath("/")).toEqual({ folder: "/", name: "" })
		})

		it("reads either separator on Windows", () => {
			expect(splitPath("dist\\js/main.js", path.win32)).toEqual({
				folder: "dist\\js/",
				name: "main.js",
			})
		})

		it("is dim, and the file name plain", () => {
			expect(palette.path("dist/main.js")).toBe(
				"\x1b[2mdist/\x1b[22mmain.js",
			)
			expect(palette.path("main.js")).toBe("main.js")
			expect(
				createPalette(createTheme(false, true)).path("dist/main.js"),
			).toBe("dist/main.js")
		})
	})

	describe("reports", () => {
		let reportIn = (color: "always" | "never") =>
			createContext({ ...emptyOptions, color }, "essence").report

		it("name a built file without colouring it", () => {
			expect(renderSingleReport(outcome, reportIn("always"))).toStartWith(
				"  \x1b[32m✔\x1b[39m \x1b[2m~/essence-nowhere/src/\x1b[22mMain.es " +
					"\x1b[2m→\x1b[22m \x1b[2m~/essence-nowhere/dist/\x1b[22mMain.js ",
			)
		})

		it("keep the columns of a batch in line", () => {
			let { rows } = renderBatchReport(
				[outcome, { ...outcome, inputFileName: "a.es" }],
				reportIn("never"),
				{ workers: 1, duration: 5 },
			)
			let arrows = rows
				.filter((line) => line.includes("→"))
				.map((line) => line.indexOf("→"))

			expect(arrows).toHaveLength(2)
			expect(arrows[0]).toBe(arrows[1]!)
		})

		it("leave the real path in JSON", () => {
			let report = toJSONReport([outcome], {
				version: "0.0.0",
				command: "build",
				duration: 5,
			})

			expect(report.files[0]).toMatchObject({ input, output })
			expect(JSON.stringify(report)).not.toContain("~")
		})

		// The words before a path are dim too. Nested, the end of the folder would
		// end them.
		it("sets a searched path beside the dim words", () => {
			expect(renderNoTests(["src/a.es"], reportIn("always"))).toEndWith(
				"\x1b[2mno tests in\x1b[22m \x1b[2msrc/\x1b[22ma.es",
			)
		})
	})
})
