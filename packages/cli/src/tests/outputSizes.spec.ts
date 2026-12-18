import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

import { KEPT_SIZES, recordOutputSize } from "../outputSizes"
import { compileFile, type CompileRequest } from "../pipeline"

let root: string
let previousCache: string | undefined

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "essence-sizes-"))
	previousCache = process.env.ESSENCE_CLI_CACHE
	process.env.ESSENCE_CLI_CACHE = path.join(root, "cache")
})

afterEach(() => {
	if (previousCache === undefined) {
		delete process.env.ESSENCE_CLI_CACHE
	} else {
		process.env.ESSENCE_CLI_CACHE = previousCache
	}

	rmSync(root, { recursive: true, force: true })
})

function request(overrides: Partial<CompileRequest> = {}): CompileRequest {
	return {
		inputFileName: path.join(root, "Main.es"),
		outputFileName: path.join(root, "Main.js"),
		minify: false,
		sourcemap: false,
		...overrides,
	}
}

function sizes(): string {
	return path.join(root, "cache", "sizes")
}

describe("the size of an output", () => {
	it("is compared with the last build's", async () => {
		expect(await recordOutputSize(request(), 89_600)).toBe(null)
		expect(await recordOutputSize(request(), 90_800)).toBe(1200)
		expect(await recordOutputSize(request(), 90_800)).toBe(null)
	})

	it("is reported only past 1 kB and 1% of change", async () => {
		for (let [last, next, change] of [
			[10_000, 10_999, null],
			[10_000, 11_000, 1000],
			[500_000, 504_999, null],
			[500_000, 505_000, 5000],
			[10_000, 9001, null],
			[10_000, 9000, -1000],
			[500_000, 495_001, null],
			[500_000, 495_000, -5000],
		] as const) {
			let each = request({
				outputFileName: path.join(root, `${last}-${next}.js`),
			})

			await recordOutputSize(each, last)

			expect(await recordOutputSize(each, next)).toBe(change)
		}
	})

	it("adds small changes up until they are worth reporting", async () => {
		for (let [first, second, third, change] of [
			[10_000, 10_600, 11_200, 1200],
			[10_000, 9400, 8800, -1200],
		] as const) {
			let each = request({
				outputFileName: path.join(root, `${third}.js`),
			})

			await recordOutputSize(each, first)

			expect(await recordOutputSize(each, second)).toBe(null)
			expect(await recordOutputSize(each, third)).toBe(change)
			expect(await recordOutputSize(each, third)).toBe(null)
		}
	})

	it("says nothing of a size that goes up and down by small steps", async () => {
		for (let bytes of [10_000, 10_900, 10_000, 9100, 10_000, 10_900]) {
			expect(await recordOutputSize(request(), bytes)).toBe(null)
		}
	})

	it("reports changes that sum to the real one, whatever the steps", async () => {
		let first = 50_000
		let bytes = first
		let reported = 0

		await recordOutputSize(request(), first)

		for (let step of [700, -300, 900, 4000, -900, -600, 200, -8000, 999]) {
			bytes += step
			reported += (await recordOutputSize(request(), bytes)) ?? 0

			expect(Math.abs(bytes - first - reported)).toBeLessThan(1000)
		}

		expect(reported).not.toBe(0)
	})

	it("is kept for each output, and for each way of building it", async () => {
		await recordOutputSize(request({ minify: true }), 1000)

		expect(await recordOutputSize(request(), 9000)).toBe(null)
		expect(
			await recordOutputSize(
				request({ outputFileName: path.join(root, "Other.js") }),
				20_000,
			),
		).toBe(null)
		expect(await recordOutputSize(request({ minify: true }), 3000)).toBe(
			2000,
		)
	})

	it("is not kept for scratch work, a mutant or a cache turned off", async () => {
		await recordOutputSize(request({ outputFileName: null }), 1000)
		await recordOutputSize(
			request({ mutation: { module: "Main.es", site: 0 } }),
			1000,
		)

		process.env.ESSENCE_CLI_CACHE = "off"

		expect(await recordOutputSize(request(), 1000)).toBe(null)
		expect(readdirSync(root)).toEqual([])
	})

	it("is forgotten with the cache, and a damaged file is no size", async () => {
		await recordOutputSize(request(), 1000)
		rmSync(path.join(root, "cache"), { recursive: true })

		expect(await recordOutputSize(request(), 9000)).toBe(null)

		for (let damaged of ["", "{", "null", '{ "bytes": "9" }']) {
			let [name] = readdirSync(sizes())

			writeFileSync(path.join(sizes(), name), damaged)

			expect(await recordOutputSize(request(), 20_000)).toBe(null)
		}
	})

	// A file where the directory belongs fails every read and every write.
	it("never fails a build, nor does a cache that can not be written", async () => {
		writeFileSync(path.join(root, "cache"), "")
		writeFileSync(
			path.join(root, "Main.es"),
			"implementation {\n\tconstant x = 1\n}\n",
		)

		expect(await recordOutputSize(request(), 1000)).toBe(null)

		let built = await compileFile(request())

		expect(built.diagnostics).toEqual([])
		expect(built.ok).toBe(true)
		expect(existsSync(path.join(root, "Main.js"))).toBe(true)
	})

	it("stays whole when many builds write it at once", async () => {
		await Promise.all(
			Array.from({ length: 40 }, (_, index) =>
				recordOutputSize(request(), 1000 + index),
			),
		)

		let names = readdirSync(sizes())

		expect(names).toHaveLength(1)
		expect(
			JSON.parse(readFileSync(path.join(sizes(), names[0]), "utf8")),
		).toEqual({
			output: path.join(root, "Main.js"),
			bytes: expect.any(Number),
		})
	})

	it("is forgotten first for the outputs built longest ago", async () => {
		await recordOutputSize(request(), 1000)

		let [oldest] = readdirSync(sizes())

		utimesSync(path.join(sizes(), oldest), 1, 1)

		for (let index = 1; index < KEPT_SIZES; index += 1) {
			writeFileSync(path.join(sizes(), `${index}.json`), "{}")
		}

		await recordOutputSize(
			request({ outputFileName: path.join(root, "New.js") }),
			1000,
		)

		let left = readdirSync(sizes())

		expect(left).toHaveLength(KEPT_SIZES)
		expect(left).not.toContain(oldest)
	})

	it("is recorded by a build, also one that reuses its bundle", async () => {
		let write = (count: number) => {
			writeFileSync(
				path.join(root, "Main.es"),
				[
					"import {",
					"\tfrom host { terminal }",
					"}",
					"",
					"implementation {",
					...Array.from(
						{ length: count },
						(_, index) =>
							`\tterminal::print("${String(index).repeat(200)}")`,
					),
					"}",
					"",
				].join("\n"),
			)
		}
		let build = () => compileFile(request())

		write(1)

		let first = await build()

		expect(first.sizeChange).toBe(null)

		write(20)

		let second = await build()

		expect(second.sizeChange).toBe(second.bytes! - first.bytes!)

		write(1)

		expect((await build()).sizeChange).toBe(-second.sizeChange!)

		write(20)

		let third = await build()

		expect(third.cached).toBe(true)
		expect(third.sizeChange).toBe(second.sizeChange!)
	})
})
