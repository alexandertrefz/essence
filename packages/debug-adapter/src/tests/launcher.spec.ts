import { describe, expect, it } from "bun:test"

import { isInspectorNoise } from "../launcher"

describe("the program's error output", () => {
	it("leaves out every line Node's inspector writes", () => {
		for (let line of [
			"Debugger listening on ws://127.0.0.1:33631/ed90848b",
			"For help, see: https://nodejs.org/en/docs/inspector",
			"Debugger attached.",
			"Waiting for the debugger to disconnect...",
			"Debugger ending on ws://127.0.0.1:33631/ed90848b",
		]) {
			expect(isInspectorNoise(line)).toBe(true)
		}
	})

	it("keeps what the program says about a debugger", () => {
		expect(isInspectorNoise("Debugger ending soon")).toBe(false)
		expect(isInspectorNoise("the Debugger attached.")).toBe(false)
	})
})
