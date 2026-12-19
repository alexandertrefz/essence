import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { compileInProcess } from "../compile"
import { BundleMap } from "../maps"

let directory: string

beforeEach(() => {
	directory = realpathSync(
		mkdtempSync(path.join(tmpdir(), "essence-dap-compile-")),
	)
})

afterEach(() => {
	rmSync(directory, { recursive: true, force: true })
})

function written(name: string, lines: Array<string>): string {
	let filePath = path.join(directory, name)

	writeFileSync(filePath, `${lines.join("\n")}\n`)

	return filePath
}

describe("compileInProcess", () => {
	it("writes the bundle with a map beside it that names the source", async () => {
		let program = written("Sum.es", [
			"implementation {",
			"\tconstant unread = 1::add(2)",
			"}",
		])
		let outputFile = path.join(directory, "out", "Sum.js")
		let compiled = await compileInProcess(program, outputFile)

		expect(compiled).toEqual({
			ok: true,
			bundlePath: outputFile,
			diagnostics: [],
		})
		// The optimiser would drop a Constant nothing reads.
		expect(readFileSync(outputFile, "utf8")).toContain("unread")
		expect(BundleMap.load(outputFile)?.sources).toEqual([program])
	})

	it("keeps the tests only for a launch that debugs them", async () => {
		let program = written("Sum.tests.es", [
			"tests {",
			'\ttest "adds up" {',
			"\t\texpect 1::add(2)::is(3)",
			"\t}",
			"}",
		])
		let emitted = async (tests: boolean) => {
			let outputFile = path.join(directory, `${tests}.mjs`)

			await compileInProcess(program, outputFile, { tests })

			return readFileSync(outputFile, "utf8")
		}

		expect(await emitted(true)).toContain("adds up")
		expect(await emitted(false)).not.toContain("adds up")
	})

	it("reports a mistake in an imported file under that file", async () => {
		let broken = written("Broken.es", [
			"implementation {",
			'\tconstant answer: Integer = "text"',
			"}",
			"",
			"export {",
			"\tanswer",
			"}",
		])
		let program = written("Main.es", [
			"import {",
			'\tfrom "./Broken.es" { answer }',
			"}",
			"",
			"implementation {",
			"\tconstant copy = answer",
			"}",
		])
		let outputFile = path.join(directory, "Main.js")
		let compiled = await compileInProcess(program, outputFile)

		expect(compiled.ok).toBe(false)
		expect(compiled.bundlePath).toBeNull()
		expect(compiled.diagnostics).toContainEqual(
			expect.objectContaining({
				file: broken,
				severity: "error",
				code: "assignment-type-mismatch",
				line: 2,
			}),
		)
		expect(existsSync(outputFile)).toBe(false)
	})

	it("reports a program that is not there", async () => {
		let compiled = await compileInProcess(
			path.join(directory, "Missing.es"),
			path.join(directory, "Missing.js"),
		)

		expect(compiled.ok).toBe(false)
		expect(compiled.diagnostics).toHaveLength(1)
	})

	// A compile that throws, here for want of a directory to write into, fails
	// the launch and not the adapter.
	it("answers a failure to write as a Diagnostic", async () => {
		let program = written("Sum.es", [
			"implementation {",
			"\tconstant total = 1::add(2)",
			"}",
		])
		let compiled = await compileInProcess(
			program,
			path.join(program, "Sum.js"),
		)

		expect(compiled.ok).toBe(false)
		expect(compiled.diagnostics).toHaveLength(1)
	})
})
