import { describe, expect, it } from "bun:test"

import { SourceMapGenerator } from "source-map"

import { planBreakpoint } from "../breakpoints"
import { BundleMap } from "../maps"

// A hand-built map for a compiled bundle: lines 3 and 5 of `/work/App.es`
// land on generated lines 10 and 12.
function testMap(): BundleMap {
	let generator = new SourceMapGenerator({ file: "App.js" })

	generator.addMapping({
		generated: { line: 10, column: 0 },
		original: { line: 3, column: 1 },
		source: "/work/App.es",
	})
	generator.addMapping({
		generated: { line: 12, column: 0 },
		original: { line: 5, column: 1 },
		source: "/work/App.es",
	})
	generator.setSourceContent("/work/App.es", "source text")

	return new BundleMap(JSON.parse(generator.toString()))
}

describe("planBreakpoint", () => {
	it("lands a mapped line on its generated position", () => {
		// 0-based, as CDP counts; the map's line 10 is 1-based.
		expect(planBreakpoint(testMap(), "/work/App.es", 3)).toEqual({
			line: 3,
			generated: { line: 9, column: 0 },
		})
	})

	it("slides an unmapped line to the next statement", () => {
		expect(planBreakpoint(testMap(), "/work/App.es", 4)).toEqual({
			line: 5,
			generated: { line: 11, column: 0 },
		})
	})

	it("says where a file has no statement", () => {
		expect(planBreakpoint(testMap(), "/work/Other.es", 3)).toEqual({
			problem: "no statement maps to this line",
		})
	})
})
