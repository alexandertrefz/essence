import { afterAll, afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { stageJSON } from "../dump"
import { run } from "../index"

let directory = mkdtempSync(path.join(tmpdir(), "essence-dump-"))

afterAll(() => {
	rmSync(directory, { recursive: true, force: true })
})

const originalStandardOut = process.stdout.write
const originalStandardError = process.stderr.write

afterEach(() => {
	process.stdout.write = originalStandardOut
	process.stderr.write = originalStandardError
})

async function dump(
	source: string,
	...flags: Array<string>
): Promise<{ code: number; out: string; err: string }> {
	let file = path.join(directory, `${crypto.randomUUID()}.es`)
	let out = ""
	let err = ""

	writeFileSync(file, source)
	process.stdout.write = ((chunk: string): boolean => {
		out += chunk

		return true
	}) as typeof process.stdout.write
	process.stderr.write = ((chunk: string): boolean => {
		err += chunk

		return true
	}) as typeof process.stderr.write

	try {
		return {
			code: await run(["dump", file, ...flags], "essence"),
			out,
			err,
		}
	} finally {
		process.stdout.write = originalStandardOut
		process.stderr.write = originalStandardError
	}
}

const doubling = `implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}

	constant answer = double(21)
}
`

describe("essence dump", () => {
	it("prints the entry's own JavaScript by default", async () => {
		let { code, out } = await dump(doubling)

		expect(code).toBe(0)
		expect(out).toContain("function double(")
		expect(out).toContain("const answer = ")
	})

	it("prints the typed tree with each Type spelled", async () => {
		let { code, out } = await dump(doubling, "--stage", "typed")
		let tree = JSON.parse(out)

		expect(code).toBe(0)
		expect(tree.nodeType).toBe("Program")
		expect(out).toContain('"type": "Integer"')
		expect(out).toContain('"position": "6:')
	})

	it("prints the tree before and after optimisation", async () => {
		let simplified = await dump(doubling, "--stage", "simplified")
		let optimised = await dump(doubling, "--stage", "optimised")

		expect(JSON.parse(simplified.out).nodeType).toBe("Program")
		expect(JSON.parse(optimised.out).nodeType).toBe("Program")
	})

	it("prints a Program with errors up to its typed tree", async () => {
		let broken = "implementation {\n\tconstant answer: String = 1\n}\n"
		let typed = await dump(broken, "--stage", "typed")
		let javascript = await dump(broken)

		expect(typed.code).toBe(0)
		expect(typed.err).toContain("type-mismatch")
		expect(JSON.parse(typed.out).nodeType).toBe("Program")
		expect(javascript.code).toBe(1)
		expect(javascript.out).toBe("")
		expect(javascript.err).toContain("needs a Program without errors")
	})

	it("refuses a stage it does not know", async () => {
		let { code, err } = await dump(doubling, "--stage", "lexed")

		expect(code).toBe(2)
		expect(err).toContain('There is no stage called "lexed"')
	})
})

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
