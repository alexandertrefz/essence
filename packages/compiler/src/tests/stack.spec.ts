import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { type EssenceFrame, stackReader } from "../bundler"
import { compileToMemory } from "../embed"

// `spin` calls itself until the engine stops it, through a `match` and, in the
// second test, through a function literal.
const source = `implementation {
	choice Way {
		Deep { count: Integer },
		Flat,
	}

	function spin(_ count: Integer) -> Integer {
		<- 1::add(spin(count::add(1)))
	}

	function enter(_ way: Way) -> Integer {
		<- match way -> Integer {
			case #Deep(count) { <- spin(count) }
			case #Flat { <- 0 }
		}
	}
}

tests {
	test "overflows" {
		expect enter(#Deep(1))::is(2)
	}

	test "in a literal" {
		expect [1, 2]::map((n) { <- enter(#Deep(n)) })::is([1])
	}
}
`

describe("A stack out of a bundle", () => {
	let directory: string
	let file: string
	let code: string
	// What each test threw, with the whole stack.
	let errors: Array<string> = []
	let limit = Error.stackTraceLimit

	beforeAll(async () => {
		directory = realpathSync(mkdtempSync(path.join(tmpdir(), "stack-")))
		file = path.join(directory, "Frames.tests.es")
		writeFileSync(file, source)
		code = (await compileToMemory(file, { tests: true })).code

		let bundle = path.join(directory, "tests.mjs")

		writeFileSync(bundle, code)
		// The calls at the bottom are the ones under test.
		Error.stackTraceLimit = Infinity

		let { $tests } = (await import(bundle)) as {
			$tests: {
				registry: () => unknown
				run: (registry: unknown, options: object) => Promise<unknown>
			}
		}

		await $tests.run($tests.registry(), {
			filters: {},
			sink: (event: { kind: string; error?: string }) => {
				if (event.kind === "test-fail") {
					errors.push(event.error!)
				}
			},
		})
	}, 60_000)

	afterAll(() => {
		Error.stackTraceLimit = limit
		rmSync(directory, { recursive: true, force: true })
	})

	let placed = (frames: Array<EssenceFrame>) =>
		frames.map(({ name, line }) => [name, line])

	it("names the Essence calls once each, and nothing of the runtime", async () => {
		let read = await stackReader(code, "tests.mjs")

		// Bun leaves out the call of `enter`, whose `spin` is its last word.
		expect(
			placed(read(errors[0]!)).filter(([name]) => name !== "enter"),
		).toEqual([
			["spin", 8],
			[null, 21],
		])
		expect(read(errors[0]!).every((frame) => frame.file === file)).toBe(
			true,
		)
		expect(placed(read(errors[1]!)).at(-1)).toEqual([null, 25])
	})

	// The extension runs the bundle on Node, which writes places as URLs.
	it("reads a place Node wrote", async () => {
		let read = await stackReader(code, "tests.mjs")
		let generated = code.split("\n")
		let line = generated.findIndex((each) =>
			each.startsWith("function spin("),
		)
		let column = generated[line + 1]!.indexOf("spin(") + 1
		let place = `file://${directory}/tests.mjs:${line + 2}:${column}`

		expect(
			placed(
				read(
					[
						"RangeError: Maximum call stack size exceeded",
						// Where Node runs out of stack: the head, not a call.
						`    at spin (file://${directory}/tests.mjs:${line + 1}:14)`,
						`    at spin (${place})`,
						`    at Object.spin [as run] (${place})`,
						`    at ${place}`,
						"    at native",
						"    at other (file:///elsewhere.mjs:1:1)",
					].join("\n"),
				),
			),
		).toEqual([
			["spin", 8],
			[null, 8],
		])
	})

	it("reads nothing out of a bundle without a map", async () => {
		expect((await stackReader("", "tests.mjs"))(errors[0]!)).toEqual([])
	})
})
