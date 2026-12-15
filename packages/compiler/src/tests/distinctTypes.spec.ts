import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { common } from "@essence-lang/interfaces"

import { analyseSource } from "../analysis"
import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"

// `type UserId = distinct Integer` declares a new Type over a base, built only
// by its constructor. See "Distinct Types" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const declarations = `
	type UserId = distinct Integer
	type OrderId = distinct Integer
	type Meters = distinct { value: Rational }
	type Feet = distinct { value: Rational }
`

// A body that writes to the terminal names it in its import block.
function program(body: string): string {
	let imports = body.includes("terminal::")
		? "import {\n\tfrom host { terminal }\n}\n\n"
		: ""

	return `${imports}implementation {\n${declarations}\n${body}\n}\n`
}

function diagnosticsOf(body: string): Array<common.Diagnostic> {
	return analyseSource(program(body)).diagnostics.filter(
		(diagnostic) => diagnostic.severity === "error",
	)
}

function codesOf(body: string): Array<string> {
	return diagnosticsOf(body).map((diagnostic) => diagnostic.code)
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

// Writes the emitted module to a throwaway file and imports it, capturing what
// the Program prints.
async function run(body: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-distinct-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, generate(body))

	let written = ""
	let originalLog = console.log
	let originalOut = process.stdout.write

	console.log = (...args: Array<unknown>) => {
		written += `${args.map((argument) => String(argument)).join(" ")}\n`
	}

	process.stdout.write = ((chunk: unknown) => {
		written += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(file)
	} finally {
		console.log = originalLog
		process.stdout.write = originalOut
		rmSync(directory, { recursive: true, force: true })
	}

	return written === "" ? [] : written.replace(/\n$/, "").split("\n")
}

describe("Distinct Types", () => {
	describe("over a scalar", () => {
		it("passes as its base and keeps the base's Methods", async () => {
			expect(
				await run(`
	function plain(_ n: Integer) -> Integer {
		<- n::add(1)
	}

	constant user = UserId(42)

	terminal::print(plain(user))
	terminal::print(user::multiply(with 2))
	terminal::print(user)`),
			).toEqual(["43", "84", "42"])
		})

		it("erases to its base at run time", () => {
			let js = generate(`
	constant user = UserId(42)

	terminal::print(user)`)

			expect(js).not.toContain("distinctRecord")
		})

		it("is built by its constructor alone", () => {
			expect(codesOf("constant user: UserId = 42")).toEqual([
				"assignment-type-mismatch",
			])
			expect(
				codesOf(`
	function make(_ n: Integer) -> UserId {
		<- n
	}`),
			).toEqual(["return-type-mismatch"])
			expect(
				codesOf(`
	function lookUp(_ id: UserId) -> Integer {
		<- id
	}

	constant found = lookUp(OrderId(1))`),
			).toEqual(["argument-type-mismatch"])
		})

		it("offers its constructor where the value would build one", () => {
			let [diagnostic] = diagnosticsOf("constant user: UserId = 42")

			expect(diagnostic?.helps).toEqual([
				"Build one with its constructor — 'UserId(…)'.",
			])
			expect(diagnostic?.notes).toContain(
				"'UserId' is distinct, so only its constructor builds one. A literal or a value of its base is no 'UserId'.",
			)
		})

		it("builds from a value of another distinct Type of its base", () => {
			expect(
				codesOf(`
	constant user = UserId(OrderId(1))`),
			).toEqual([])
		})

		it("refuses an Argument its base does not take", () => {
			expect(codesOf(`constant user = UserId("1")`)).toEqual([
				"argument-type-mismatch",
			])
		})

		it("binds a Type Parameter as itself", () => {
			expect(
				codesOf(`
	function same<T>(_ value: T) -> T {
		<- value
	}

	function lookUp(_ id: UserId) -> Integer {
		<- id
	}

	constant found = lookUp(same(UserId(1)))`),
			).toEqual([])
			expect(
				codesOf(`
	function pair<T>(_ first: T, _ second: T) -> List<T> {
		<- [first, second]
	}

	constant both = pair(UserId(1), OrderId(2))`),
			).toEqual(["argument-type-mismatch"])
		})

		it("compares only with a value of its own Type", async () => {
			expect(
				codesOf(`
	constant user = UserId(1)
	constant first = user::is(OrderId(1))
	constant second = user::is(1)
	constant third = user::isNot(OrderId(1))
	constant fourth = user::isLessThan(OrderId(1))`),
			).toEqual([
				"distinct-self-mismatch",
				"distinct-self-mismatch",
				"distinct-self-mismatch",
				"distinct-self-mismatch",
			])
			expect(
				await run(`
	constant user = UserId(1)
	constant raw: Integer = user

	terminal::print(user::is(UserId(1)))
	terminal::print(user::isLessThan(UserId(2)))
	terminal::print(raw::is(OrderId(1)))`),
			).toEqual(["true", "true", "true"])
		})

		it("dispatches to a Namespace written for it before its base's", async () => {
			expect(
				await run(`
	namespace UserIds for UserId is Printable {
		toString() -> String {
			<- "user #{@::add(0)}"
		}

		describe() -> String {
			<- "the user {@}"
		}
	}

	constant user = UserId(7)

	terminal::print(user)
	terminal::print(user::describe())
	terminal::print(user::add(1))`),
			).toEqual(["user #7", "the user user #7", "8"])
		})

		it("composes with a 'where' clause", async () => {
			let port = `
	type Port = distinct Integer where @::isBetween(1, and 65535)
`

			expect(codesOf(`${port}\n\tconstant zero = Port(0)`)).toEqual([
				"argument-type-mismatch",
			])
			expect(
				codesOf(`${port}
	function portOf(_ n: Integer) -> Port {
		<- Port(n)
	}`),
			).toEqual(["argument-type-mismatch"])
			expect(
				await run(`${port}
	function portOf(_ n: Integer) -> Optional<Port> {
		if n::isBetween(1, and 65535) {
			<- #Value(Port(n))
		}

		<- #Empty
	}

	terminal::print(portOf(80))
	terminal::print(portOf(0))
	terminal::print(Port(8080)::add(1))`),
			).toEqual(["Value(80)", "Empty", "8081"])
		})

		// The clause is dropped and the Type stays distinct, so only its
		// constructor still builds one. The clause's mistake is reported.
		it("reports a 'where' clause it can not read and stays distinct", () => {
			let port = `
	type Port = distinct Integer where @::isAPort()
`

			expect(codesOf(port)).toEqual(["unknown-method"])
			expect(codesOf(`${port}\n\tconstant port: Port = 80`)).toEqual([
				"unknown-method",
				"assignment-type-mismatch",
			])
		})

		it("tells phantom Type Arguments apart", async () => {
			let ids = `
	type Id<Of> = distinct Integer
	type User = { name: String }
	type Order = { total: Rational }

	function named(_ id: Id<User>) -> Integer {
		<- id
	}
`

			expect(
				codesOf(`${ids}\n\tconstant found = named(Id<Order>(1))`),
			).toEqual(["argument-type-mismatch"])
			expect(
				await run(`${ids}
	constant typed: Id<User> = Id(2)

	terminal::print(named(typed))
	terminal::print(named(Id<User>(3)))`),
			).toEqual(["2", "3"])
		})

		it("is refused as a Matcher, since its values erase", () => {
			let [diagnostic] = diagnosticsOf(`
	function kind(_ id: UserId | OrderId) -> String {
		<- match id {
			case UserId { <- "user" }
			case _ { <- "order" }
		}
	}`)

			expect(diagnostic?.code).toBe("refinement-as-matcher")
			expect(diagnostic?.labels?.[0]?.message).toBe(
				"this is a distinct Type of 'Integer'",
			)
		})

		it("matches a distinct Union by its base's members", async () => {
			expect(
				await run(`
	type Status = distinct Integer | String
	type Held = distinct Optional<Integer>

	function describe(_ status: Status) -> String {
		<- match status {
			case Integer { <- "number {@}" }
			case String { <- "text {@}" }
		}
	}

	function unwrap(_ held: Held) -> Integer {
		<- match held {
			case #Value({ item }) { <- item }
			case #Empty { <- 0 }
		}
	}

	terminal::print(describe(Status(1)))
	terminal::print(describe(Status("a")))
	terminal::print(unwrap(Held(#Value(3))))`),
			).toEqual(["number 1", "text a", "3"])
		})
	})

	describe("over a Record", () => {
		it("reads its members and updates into itself", async () => {
			expect(
				await run(`
	function plain(_ thing: { value: Rational }) -> Rational {
		<- thing.value
	}

	function show(_ distance: Meters) -> Rational {
		<- distance.value
	}

	constant height = Meters({ value = 3/2 })
	constant taller = { height with value = 2 }
	constant { value } = height

	terminal::print(show(taller))
	terminal::print(plain(height))
	terminal::print(value)
	terminal::print(height)`),
			).toEqual(["2", "3/2", "3/2", "{ value = 3/2 }"])
		})

		it("is told apart from another Record of its shape at run time", async () => {
			expect(
				await run(`
	function unit(_ distance: Meters | Feet) -> String {
		<- match distance -> String {
			case Meters { <- "m" }
			case Feet { <- "ft" }
		}
	}

	constant keys = [Meters({ value = 1 }) = "m", Feet({ value = 1 }) = "ft"]

	terminal::print(unit(Meters({ value = 1 })))
	terminal::print(unit(Feet({ value = 1 })))
	terminal::print(unit({ Feet({ value = 1 }) with value = 2 }))
	terminal::print(keys::length())`),
			).toEqual(["m", "ft", "ft", "2"])
		})

		it("lets a Matcher for its base take a Type declared distinct from it", async () => {
			expect(
				await run(`
	type Track = distinct Meters

	function unit(_ distance: Meters | Feet) -> String {
		<- match distance -> String {
			case Meters { <- "m" }
			case Feet { <- "ft" }
		}
	}

	constant lap = Track(Meters({ value = 400 }))

	terminal::print(unit(lap))
	terminal::print(lap.value)`),
			).toEqual(["m", "400"])
		})

		it("is built by its constructor alone, from its whole shape", () => {
			expect(codesOf("constant height: Meters = { value = 1 }")).toEqual([
				"assignment-type-mismatch",
			])
			expect(
				codesOf("constant height = Meters({ value = 1, extra = 2 })"),
			).toEqual(["argument-type-mismatch"])
			expect(
				codesOf(
					`constant height = { Meters({ value = 1 }) with value = "x" }`,
				),
			).toEqual(["partial-type-mismatch"])
		})

		it("compares only with a value of its own Type", () => {
			let [diagnostic] = diagnosticsOf(
				"constant level = Meters({ value = 0 })::is({ value = 0 })",
			)

			expect(diagnostic?.code).toBe("distinct-self-mismatch")
			expect(diagnostic?.helps).toEqual([
				"Build one with its constructor, 'Meters(…)'.",
			])
		})

		it("is refused as a Matcher where a member erases", () => {
			expect(
				codesOf(`
	type Wrapped = distinct { id: UserId }

	function kind(_ value: Wrapped | { other: Integer }) -> String {
		<- match value {
			case Wrapped { <- "wrapped" }
			case _ { <- "other" }
		}
	}`),
			).toEqual(["refinement-as-matcher"])
		})
	})
})
