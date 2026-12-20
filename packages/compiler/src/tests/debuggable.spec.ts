import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { compileToMemory } from "../embed/index"
import { unoptimisedOptions } from "../optimiser/index"
import { DEBUG_STORE, SCOPE_NAME } from "../rewriter/names"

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

type Store = {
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

	// Nothing has to listen while it starts.
	it("runs as any other", async () => {
		expect(Object.keys(await import(`${bundlePath}?alone`))).toEqual([])
	})

	it("keeps its runtime and every top-level name for a debugger", async () => {
		let key = Symbol.for(DEBUG_STORE)
		let globals = globalThis as Record<symbol, unknown>

		delete globals[key]
		await import(`${bundlePath}?debugged`)

		let store = globals[key] as Store

		delete globals[key]

		expect(Object.keys(store.modules.get("./Shop.es")!)).toEqual([
			"Fee",
			"base",
			SCOPE_NAME,
		])
		// An imported name is there as the importer calls it.
		expect(Object.keys(store.modules.get("./Main.es")!)).toEqual([
			"Fee",
			"price",
			"unread",
			"total",
			SCOPE_NAME,
		])
		// A Module reaches its own names through it, whichever copy it is.
		expect(store.modules.get("./Main.es")![SCOPE_NAME]).toBe(
			store.modules.get("./Main.es"),
		)
		expect(store.modules.get("./Main.es")!["total"]).toBe(
			store.modules.get("./Shop.es")!["base"],
		)
		expect(store.runtime["Integer"]).toHaveProperty("createInteger")
		expect(store.runtime["$type"]).toHaveProperty("typeKeySymbol")
	})
})
