import { describe, expect, it } from "bun:test"

import { bundleKey } from "../cache"
import type { CompileRequest } from "../pipeline"

function keyOf(request: Partial<CompileRequest>): string {
	return bundleKey(
		{
			inputFileName: "/project/Main.es",
			outputFileName: "/project/Main.js",
			minify: false,
			sourcemap: true,
			...request,
		} as CompileRequest,
		"/project/Main.es",
		new Map([["/project/Main.es", { sourceText: "implementation {}" }]]),
	)
}

describe("the key of a kept bundle", () => {
	// A debug session maps the library too, and `run --sourcemap` does not.
	it("separates a map that reaches into the library", () => {
		expect(keyOf({ mapsLibrary: true })).not.toBe(keyOf({}))
	})

	it("separates a bundle that a debugger can reach into", () => {
		expect(keyOf({ debuggable: true })).not.toBe(keyOf({}))
	})

	it("is the same without a map, which is all the library changes", () => {
		expect(keyOf({ sourcemap: false, mapsLibrary: true })).toBe(
			keyOf({ sourcemap: false }),
		)
	})
})
