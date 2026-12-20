import { describe, expect, it } from "bun:test"

import { stageJSON } from "../embed/stages"

describe("stageJSON", () => {
	it("spells a Position on one line", () => {
		let position = {
			start: { line: 2, column: 3 },
			end: { line: 2, column: 9 },
		}

		expect(JSON.parse(stageJSON({ position }))).toEqual({
			position: "2:3-2:9",
		})
	})

	it("spells a Type as it is written", () => {
		let type = { kind: "List", itemType: { kind: "Integer" } }

		expect(JSON.parse(stageJSON({ type }))).toEqual({
			type: "List<Integer>",
		})
	})

	it("cuts a cycle where it closes", () => {
		let node: Record<string, unknown> = { nodeType: "Loop" }

		node["self"] = node

		expect(JSON.parse(stageJSON(node))).toEqual({
			nodeType: "Loop",
			self: "[cycle]",
		})
	})
})
