import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { compileToMemory } from "../embed/index"
import { unoptimisedOptions } from "../optimiser/index"
import { DEBUGGER_GLOBAL } from "../rewriter/names"

const shop = `implementation {
	namespace Fee {
		static unused() -> Integer {
			<- 1
		}
	}

	constant base = 3
}

export {
	Fee
	base
}
`
const main = `import {
	from "./Shop.es" { Fee base as price }
}

implementation {
	constant unread = 4
	variable total = price
}
`

type Handed = {
	runtime: Record<string, unknown>
	modules: Map<string, Record<string, unknown>>
}

describe("a debuggable bundle", () => {
	let directory = ""
	let bundlePath = ""

	beforeAll(async () => {
		directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-debuggable-")),
		)
		bundlePath = path.join(directory, "Main.mjs")
		writeFileSync(path.join(directory, "Shop.es"), shop)
		writeFileSync(path.join(directory, "Main.es"), main)

		let { code, diagnostics } = await compileToMemory(
			path.join(directory, "Main.es"),
			{ debuggable: true, optimisation: unoptimisedOptions },
		)

		expect(diagnostics.filter((each) => each.severity === "error")).toEqual(
			[],
		)
		writeFileSync(bundlePath, code)
	})

	afterAll(() => rmSync(directory, { recursive: true }))

	it("runs where no debugger listens", async () => {
		expect(Object.keys(await import(`${bundlePath}?alone`))).toEqual([])
	})

	it("hands over its runtime and every top-level name", async () => {
		let handed: Handed = { runtime: {}, modules: new Map() }
		let globals = globalThis as Record<string, unknown>

		globals[DEBUGGER_GLOBAL] = {
			adopt: (runtime: Handed["runtime"]) => {
				handed.runtime = runtime
			},
			expose: (module: string, scope: Record<string, unknown>) =>
				handed.modules.set(module, scope),
		}

		try {
			await import(`${bundlePath}?debugged`)
		} finally {
			delete globals[DEBUGGER_GLOBAL]
		}

		expect(Object.keys(handed.modules.get("./Shop.es")!)).toEqual([
			"Fee",
			"base",
		])
		// An imported name is there as the importer calls it.
		expect(Object.keys(handed.modules.get("./Main.es")!)).toEqual([
			"Fee",
			"price",
			"unread",
			"total",
		])
		expect(handed.modules.get("./Main.es")!["total"]).toBe(
			handed.modules.get("./Shop.es")!["base"],
		)
		expect(handed.runtime["Integer"]).toHaveProperty("createInteger")
		expect(handed.runtime["$type"]).toHaveProperty("typeKeySymbol")
	})
})
