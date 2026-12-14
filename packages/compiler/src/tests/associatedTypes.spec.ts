import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { analyseSource } from "../analysis"
import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"

// A Protocol's `type Item`, fixed by each conformance and read as `C.Item`
// through a bound. See "Associated Types" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const container = `
	protocol Container {
		type Item

		first() -> Optional<Item>
		holds(_ item: Item) -> Boolean

		firstOr(_ fallback: Item) -> Item {
			<- @::first()::value(defaultingTo fallback)
		}
	}

	type Box = { items: List<Integer> }

	namespace Boxes for Box is Container {
		type Item = Integer

		first() -> Optional<Item> {
			<- @.items::firstItem()
		}

		holds(_ item: Integer) -> Boolean {
			<- @.items::contains(item)
		}
	}

	type Bag<Thing> = { things: List<Thing> }

	namespace Bags<Thing> for Bag<Thing> is Container {
		type Item = Thing

		first() -> Optional<Thing> {
			<- @.things::firstItem()
		}

		holds(_ item: Thing) -> Boolean {
			<- false
		}
	}

	function firstOf<C is Container>(_ container: C) -> Optional<C.Item> {
		<- container::first()
	}

	constant box: Box = { items = [3, 4] }
	constant empty: Box = { items = [] }
	constant bag: Bag<String> = { things = ["a"] }
`

function program(body: string): string {
	return `implementation {\n${container}\n${body}\n}\n`
}

function codesOf(body: string): Array<string> {
	return analyseSource(program(body))
		.diagnostics.filter((diagnostic) => diagnostic.severity === "error")
		.map((diagnostic) => diagnostic.code)
}

function generate(body: string): string {
	let parsed = parseWithDiagnostics(program(body))

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(
		enriched.diagnostics.map((diagnostic) => diagnostic.message),
	).toEqual([])
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(optimise(simplify(enriched.program)))
}

async function run(body: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-associated-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, generate(body))

	let written: Array<string> = []
	let originalLog = console.log

	console.log = (...args: Array<unknown>) => {
		written.push(args.map((argument) => String(argument)).join(" "))
	}

	try {
		await import(file)
	} finally {
		console.log = originalLog
		rmSync(directory, { recursive: true, force: true })
	}

	return written
}

describe("An associated Type", () => {
	it("should read as what each conformance fixes at a call", async () => {
		expect(
			await run(`
				Terminal.inspect(firstOf(box)::value(defaultingTo 0)::add(1))
				Terminal.inspect(firstOf(bag)::value(defaultingTo "")::uppercase())
			`),
		).toEqual(["4", '"A"'])
	})

	it("should type a call by the fixed Type, not as an Error", () => {
		expect(
			codesOf(`
				constant wrong: String = firstOf(box)::value(defaultingTo 0)
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	it("should take an Argument of the associated Type", async () => {
		expect(
			await run(`
				function hasOne<C is Container>(_ container: C, _ item: C.Item) -> Boolean {
					<- container::holds(item)
				}

				Terminal.inspect(hasOne(box, 4))
				Terminal.inspect(hasOne(box, 5))
			`),
		).toEqual(["true", "false"])
	})

	it("should pass a bounded Type Parameter's own on to another call", async () => {
		expect(
			await run(`
				function viaOther<D is Container>(_ container: D) -> Optional<D.Item> {
					<- firstOf(container)
				}

				Terminal.inspect(viaOther(box))
			`),
		).toEqual(["Optional#Value(3)"])
	})

	it("should bind a provided Method's on a conforming Type", async () => {
		expect(
			await run(`
				Terminal.inspect(box::firstOr(9)::add(1))
				Terminal.inspect(empty::firstOr(9))
			`),
		).toEqual(["4", "9"])
	})

	it("should be inherited, and reach through several bounds", async () => {
		expect(
			await run(`
				protocol Sequence is Container {
					rest() -> List<Item>
				}

				type Line = { values: List<Integer> }

				namespace Lines for Line is Sequence {
					type Item = Integer

					first() -> Optional<Integer> {
						<- @.values::firstItem()
					}

					holds(_ item: Integer) -> Boolean {
						<- false
					}

					rest() -> List<Integer> {
						<- @.values
					}
				}

				function restOf<S is Sequence, is Printable>(_ sequence: S) -> List<S.Item> {
					<- sequence::rest()
				}

				constant line: Line = { values = [1, 2] }

				Terminal.inspect(restOf(line)::firstItem())
			`),
		).toEqual(["Optional#Value(1)"])
	})

	it("should reach a Method's own bound", async () => {
		expect(
			await run(`
				namespace Takers for { n: Integer } {
					take<C is Container>(_ container: C) -> Optional<C.Item> {
						<- container::first()
					}
				}

				Terminal.inspect({ n = 1 }::take(box))
			`),
		).toEqual(["Optional#Value(3)"])
	})
})

describe("A refused associated Type", () => {
	it("should refuse a conformance that does not fix one", () => {
		expect(
			codesOf(`
				type Crate = { n: Integer }

				namespace Crates for Crate is Container {
					first() -> Optional<Integer> {
						<- #Empty
					}

					holds(_ item: Integer) -> Boolean {
						<- false
					}
				}
			`),
		).toEqual(["missing-associated-type"])
	})

	it("should refuse an entry no conformance asks for", () => {
		expect(
			codesOf(`
				type Crate = { n: Integer }

				namespace Crates for Crate {
					type Item = Integer
				}
			`),
		).toEqual(["unknown-associated-type"])
	})

	it("should refuse a member Type the bound does not declare", () => {
		expect(
			codesOf(`
				function wrong<C is Container, X>(_ a: C.Thing, _ b: X.Item) -> Boolean {
					<- true
				}
			`),
		).toEqual(["unknown-associated-type", "unknown-associated-type"])
	})

	it("should refuse an Argument the conformance does not fix", () => {
		expect(
			codesOf(`
				function hasOne<C is Container>(_ container: C, _ item: C.Item) -> Boolean {
					<- container::holds(item)
				}

				Terminal.inspect(hasOne(box, "x"))
			`),
		).toEqual(["mismatched-associated-type"])
	})
})
