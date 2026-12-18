import { describe, expect, it } from "bun:test"

import type { CompileOutcome } from "../pipeline"
import { createUntestedCounts } from "../untestedFiles"

// What a watch session keeps of the files that no test reaches, without a compile.

const observer = () => ({
	start: () => {},
	stage: () => {},
	finish: () => {},
	stop: () => {},
})

// A file whose graph holds these others.
function outcomeOf(
	fileName: string,
	imports: Array<string> = [],
): CompileOutcome {
	return {
		inputFileName: fileName,
		outputFileName: null,
		ok: true,
		sourceText: "",
		modules: [...imports, fileName].map((name) => ({
			fileName: name,
			sourceText: "",
			diagnostics: [],
		})),
		diagnostics: [],
		timings: [],
		duration: 0,
		bytes: null,
		gzipBytes: null,
		failedStage: null,
		cached: false,
	}
}

const graphs: Record<string, Array<string>> = {
	"/A.es": ["/Shared.es"],
	"/B.es": [],
}

describe("the counts of untested files in a watch session", () => {
	it("count a file once, until something in its graph is saved", async () => {
		let asked: Array<Array<string>> = []
		let counts = createUntestedCounts(async (files) => {
			asked.push(files)

			return files.map((file) => outcomeOf(file, graphs[file]))
		})
		let count = () => counts.count(["/A.es", "/B.es"], observer)

		await count()
		await count()
		counts.saved(["/Shared.es"])
		expect(counts.files()).toEqual(["/B.es"])

		let { all, fresh } = await count()

		expect(asked).toEqual([["/A.es", "/B.es"], [], ["/A.es"]])
		expect(all).toHaveLength(2)
		expect(fresh).toHaveLength(1)
	})

	it("forget a file that a test reaches now or that is gone", async () => {
		let counts = createUntestedCounts(async (files) =>
			files.map((file) => outcomeOf(file)),
		)

		await counts.count(["/A.es", "/B.es"], observer)

		let { all, gone } = await counts.count(["/B.es"], observer)

		expect(gone).toEqual(["/A.es"])
		expect(all.map(({ inputFileName }) => inputFileName)).toEqual(["/B.es"])
	})

	// The workers leave the thread free, so a save can come in between.
	it("count a file again that was saved while it was counted", async () => {
		let finish = (_: Array<CompileOutcome>): void => {}
		let counts = createUntestedCounts(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		let running = counts.count(["/A.es", "/B.es"], observer)

		counts.saved(["/Shared.es"])
		finish([outcomeOf("/A.es", graphs["/A.es"]), outcomeOf("/B.es")])

		// This report still has it, and the next one counts it anew.
		expect((await running).all).toHaveLength(2)
		expect(counts.files()).toEqual(["/B.es"])
	})
})
