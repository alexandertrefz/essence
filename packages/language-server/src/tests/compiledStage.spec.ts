import { describe, expect, it } from "bun:test"

import { compileStages } from "@essence-lang/compiler/embed/stages"

import { compiledStageOf } from "../compiledStage"

// The files of a workspace as an Editor holds them, none of them on disk.
function stageOf(stage: string, files: Record<string, string>) {
	return compiledStageOf("/workspace/Main.es", stage, {
		readFile: (filePath) => files[filePath.replace("/workspace/", "")],
	})
}

const main = [
	"import {",
	'\tfrom "./Fees.es" { fee }',
	"}",
	"",
	"implementation {",
	"\tconstant total = fee::add(1)",
	"}",
	"",
	"export { total }",
	"",
	"tests {",
	'\ttest "adds" { expect total::is(3) }',
	"}",
].join("\n")
const fees = "implementation {\n\tconstant fee = 2\n}\n\nexport { fee }\n"

describe("Compiled stages", () => {
	it("should answer every stage, through the files it imports", async () => {
		for (let stage of compileStages) {
			let answer = await stageOf(stage, {
				"Main.es": main,
				"Fees.es": fees,
			})

			expect([stage, answer]).toEqual([
				stage,
				{ text: expect.stringContaining("total") },
			])
		}
	})

	// A build drops the tests, and so do the stages past the parse.
	it("should leave the tests out, as a build does", async () => {
		let answer = await stageOf("javascript", {
			"Main.es": main,
			"Fees.es": fees,
		})

		expect(answer).toEqual({ text: expect.not.stringContaining("adds") })
	})

	it("should answer the trees of a Program with errors, and say why it has no JavaScript", async () => {
		let files = {
			"Main.es": main,
			"Fees.es": fees.replace("= 2", '= "2"'),
		}

		expect(await stageOf("parsed", files)).toHaveProperty("text")
		expect(await stageOf("typed", files)).toHaveProperty("text")
		expect(await stageOf("simplified", files)).toEqual({
			problem: "errors",
		})
		expect(await stageOf("javascript", files)).toEqual({
			problem: "errors",
		})
	})

	it("should refuse a stage it does not have", async () => {
		expect(await stageOf("linked", { "Main.es": main })).toEqual({
			problem: "unknown",
		})
	})
})
