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

// A Protocol's Type Parameters, as in `protocol Convertible<Target>`, which
// each conformance and each bound fills. See "Protocol parameters" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const temperatures = `
	protocol Convertible<Target> {
		convert() -> Target

		convertBoth() -> List<Target> {
			<- [@::convert(), @::convert()]
		}
	}

	protocol Lossless<Target> is Convertible<Target> {
		restore(_ target: Target) -> Self
	}

	type Celsius = { degrees: Rational }
	type Kelvin = { kelvins: Rational }
	type Fahrenheit = { fahrenheits: Rational }

	namespace ToKelvin for Celsius is Lossless<Kelvin> {
		convert() -> Kelvin {
			<- { kelvins = @.degrees::add(273) }
		}

		restore(_ target: Kelvin) -> Celsius {
			<- { degrees = target.kelvins::subtract(273) }
		}
	}

	namespace ToFahrenheit for Celsius is Convertible<Fahrenheit> {
		convert() -> Fahrenheit {
			<- { fahrenheits = @.degrees::multiply(with 2)::add(32) }
		}
	}

	function kelvinOf<C is Convertible<Kelvin>>(_ value: C) -> Kelvin {
		<- value::convert()
	}

	function fahrenheitOf<C is Convertible<Fahrenheit>>(_ value: C) -> Fahrenheit {
		<- value::convert()
	}

	constant warm: Celsius = { degrees = 20 }
`

// Two conformances to one Protocol, applied to two Function Types. Labels are
// not part of a Function Type, so either spelling names one.
const handlers = `
	protocol Handler<Callback> {
		callback() -> Callback
	}

	namespace Doubler for Integer is Handler<(_: Integer) -> Integer> {
		callback() -> (_: Integer) -> Integer {
			<- (_ value: Integer) -> Integer { <- value::multiply(with @) }
		}
	}

	namespace Shower for String is Handler<(_: Integer) -> String> {
		callback() -> (_: Integer) -> String {
			<- (_ value: Integer) -> String { <- @::append(value::toString()) }
		}
	}
`

function program(body: string): string {
	return `implementation {\n${temperatures}\n${body}\n}\n`
}

function errorsOf(body: string): Array<{ code: string; message: string }> {
	return analyseSource(program(body))
		.diagnostics.filter((diagnostic) => diagnostic.severity === "error")
		.map(({ code, message }) => ({ code: code!, message }))
}

function codesOf(body: string): Array<string> {
	return errorsOf(body).map(({ code }) => code)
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
	let directory = mkdtempSync(join(tmpdir(), "essence-protocol-parameters-"))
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

describe("A Protocol's Type Parameters", () => {
	it("should keep one conformance per Type Argument", async () => {
		expect(
			await run(`
				Terminal.inspect(kelvinOf(warm).kelvins)
				Terminal.inspect(fahrenheitOf(warm).fahrenheits)
			`),
		).toEqual(["293/1", "72/1"])
	})

	it("should fill a provided body and an extended Protocol", async () => {
		expect(
			await run(`
				function twice<C is Convertible<Kelvin>>(_ value: C) -> List<Kelvin> {
					<- value::convertBoth()
				}

				function roundTrip<C is Lossless<Kelvin>>(_ value: C) -> C {
					<- value::restore(value::convert())
				}

				Terminal.inspect(twice(warm)::length())
				Terminal.inspect(roundTrip(warm).degrees)
			`),
		).toEqual(["2", "20/1"])
	})

	it("should read a sibling Type Parameter in a bound", async () => {
		expect(
			await run(`
				function convertTo<Target, Source is Convertible<Target>>(_ value: Source) -> Target {
					<- value::convert()
				}

				constant kelvin: Kelvin = convertTo(warm)
				constant fahrenheit: Fahrenheit = convertTo(warm)

				Terminal.inspect(kelvin.kelvins)
				Terminal.inspect(fahrenheit.fahrenheits)
			`),
		).toEqual(["293/1", "72/1"])
	})

	it("should forward a bound through another bounded call", async () => {
		expect(
			await run(`
				function convertTo<Target, Source is Convertible<Target>>(_ value: Source) -> Target {
					<- value::convert()
				}

				function viaInner<Out, In is Convertible<Out>>(_ value: In) -> Out {
					<- convertTo(value)
				}

				function kelvinVia<C is Convertible<Kelvin>>(_ value: C) -> Kelvin {
					<- viaInner(value)
				}

				Terminal.inspect(kelvinVia(warm).kelvins)
			`),
		).toEqual(["293/1"])
	})

	it("should apply a generic Namespace's conformance to its Type Arguments", async () => {
		expect(
			await run(`
				protocol Wrapping<Inner> {
					unwrap() -> Inner
				}

				type Box<Item> = { item: Item }

				namespace Boxes<Item> for Box<Item> is Wrapping<Item> {
					unwrap() -> Item {
						<- @.item
					}
				}

				function inner<W is Wrapping<Integer>>(_ wrapped: W) -> Integer {
					<- wrapped::unwrap()
				}

				constant boxed: Box<Integer> = { item = 7 }

				Terminal.inspect(inner(boxed))
			`),
		).toEqual(["7"])
		expect(
			codesOf(`
				protocol Wrapping<Inner> {
					unwrap() -> Inner
				}

				type Box<Item> = { item: Item }

				namespace Boxes<Item> for Box<Item> is Wrapping<Item> {
					unwrap() -> Item {
						<- @.item
					}
				}

				function inner<W is Wrapping<Integer>>(_ wrapped: W) -> Integer {
					<- wrapped::unwrap()
				}

				constant boxed: Box<String> = { item = "seven" }

				Terminal.inspect(inner(boxed))
			`),
		).toEqual(["unsatisfied-bound"])
	})

	it("should let the expected Type pick between two conformances", async () => {
		expect(
			await run(`
				constant kelvin: Kelvin = warm::convert()
				constant fahrenheit: Fahrenheit = warm::convert()

				Terminal.inspect(kelvin.kelvins)
				Terminal.inspect(fahrenheit.fahrenheits)
			`),
		).toEqual(["293/1", "72/1"])
		expect(codesOf("Terminal.inspect(warm::convert())")).toEqual([
			"ambiguous-namespace",
		])
	})

	it("should name the other application where a Type does not conform", () => {
		let [error] = analyseSource(
			program(`
				type Rankine = { rankines: Rational }

				function rankineOf<C is Convertible<Rankine>>(_ value: C) -> Rankine {
					<- value::convert()
				}

				Terminal.inspect(rankineOf(warm))
			`),
		).diagnostics.filter((diagnostic) => diagnostic.severity === "error")

		expect(error?.code).toBe("unsatisfied-bound")
		expect(error?.message).toBe(
			"Celsius does not conform to 'Convertible<Rankine>'",
		)
		expect(error?.notes).toContain(
			"'ToFahrenheit' makes Celsius conform to 'Convertible<Fahrenheit>', which is another application of 'Convertible'.",
		)
	})

	it("should refuse the wrong number of Type Arguments", () => {
		expect(
			errorsOf(`
				protocol Plain {
					plain() -> Integer
				}

				namespace Bare for Kelvin is Convertible {
					convert() -> Integer {
						<- 1
					}
				}

				namespace Extra for Fahrenheit is Plain<Integer> {
					plain() -> Integer {
						<- 1
					}
				}
			`),
		).toEqual([
			{
				code: "wrong-protocol-argument-count",
				message:
					"'Convertible' was given the wrong number of Type Arguments",
			},
			{
				code: "wrong-protocol-argument-count",
				message:
					"'Plain<Integer>' was given the wrong number of Type Arguments",
			},
		])
	})

	it("should refuse a bound or a default on a Protocol's Type Parameter", () => {
		expect(
			codesOf(`
				protocol Bounded<Target is Printable, Other = Integer> {
					bounded() -> Target
				}
			`),
		).toEqual([
			"unsupported-protocol-parameter",
			"unsupported-protocol-parameter",
		])
	})

	it("should take a Function Type as a Type Argument", async () => {
		expect(
			await run(`
				${handlers}

				function doubled<H is Handler<(_: Integer) -> Integer>>(_ handler: H) -> Integer {
					constant call = handler::callback()

					<- call(21)
				}

				function shown<H is Handler<(count: Integer) -> String>>(_ handler: H) -> String {
					constant call = handler::callback()

					<- call(7)
				}

				Terminal.inspect(doubled(2))
				Terminal.inspect(shown("n="))
			`),
		).toEqual(["42", '"n=7"'])
	})

	it("should tell two Function Types apart as Type Arguments", () => {
		expect(
			errorsOf(`
				${handlers}

				function shown<H is Handler<(_: Integer) -> String>>(_ handler: H) -> String {
					<- "shown"
				}

				constant wrong = shown(2)
			`),
		).toEqual([
			{
				code: "unsatisfied-bound",
				message:
					"Integer does not conform to 'Handler<(_: Integer) -> String>'",
			},
		])
	})

	it("should refuse a bare container as a Type Argument", () => {
		expect(
			errorsOf(`
				function listed<C is Convertible<List>>(_ value: C) -> Integer {
					<- 1
				}
			`),
		).toEqual([
			{
				code: "wrong-type-argument-count",
				message:
					"Type 'List' was given the wrong number of Type Arguments",
			},
		])
	})

	it("should check a conformance against the applied signatures", () => {
		expect(
			codesOf(`
				namespace Wrong for Kelvin is Convertible<Celsius> {
					convert() -> Kelvin {
						<- @
					}
				}
			`),
		).toEqual(["nonconforming-namespace"])
	})

	it("should fix an associated Type next to its Type Arguments", async () => {
		let keyed = `
			protocol Keyed<Key> {
				type Item

				lookup(_ key: Key) -> Optional<Item>
			}

			type Table = { names: List<String> }

			namespace Tables for Table is Keyed<Integer> {
				type Item = String

				lookup(_ key: Integer) -> Optional<String> {
					<- @.names::firstItem()
				}
			}

			constant table: Table = { names = ["ada"] }
		`

		expect(
			await run(`
				${keyed}

				function shout<T is Keyed<Integer, Item = String>>(_ table: T) -> String {
					<- table::lookup(0)::value(defaultingTo "")::uppercase()
				}

				Terminal.inspect(shout(table))
			`),
		).toEqual(['"ADA"'])
		expect(
			codesOf(`
				${keyed}

				function wrongKey<T is Keyed<String, Item = String>>(_ table: T) -> String {
					<- ""
				}

				Terminal.inspect(wrongKey(table))
			`),
		).toEqual(["unsatisfied-bound"])
	})
})

describe("A where condition with Type Arguments", () => {
	let pairs = `
		type Pair<From, To> = { from: From, fallback: To }

		namespace Pairs<From, To> for Pair<From, To> is Convertible<To> where From is Convertible<To> {
			convert() -> To {
				<- @.from::convert()
			}
		}

		function convertTo<Out, In is Convertible<Out>>(_ value: In) -> Out {
			<- value::convert()
		}
	`

	it("should read the Namespace's Type Parameters at each use", async () => {
		expect(
			await run(`
				${pairs}

				constant pair: Pair<Celsius, Kelvin> = { from = warm, fallback = { kelvins = 0 } }
				constant kelvins: Kelvin = convertTo(pair)

				Terminal.inspect(kelvins.kelvins)
			`),
		).toEqual(["293/1"])
	})

	it("should refuse a binding the condition's application does not hold for", () => {
		expect(
			errorsOf(`
				${pairs}

				constant pair: Pair<Celsius, Celsius> = { from = warm, fallback = warm }
				constant celsius: Celsius = convertTo(pair)
			`).map((error) => error.code),
		).toEqual(["unsatisfied-conformance-condition"])
	})

	it("should compose two conditions on one Type Parameter", async () => {
		expect(
			await run(`
				type Box<Item> = { items: List<Item> }

				namespace Boxes<Item> for Box<Item> is Convertible<List<Kelvin>>
					where Item is Convertible<Kelvin>, Item is Equatable {
					convert() -> List<Kelvin> {
						<- @.items::map((item) {
							<- define {
								as item::convert() if item::is(item)
								as { kelvins = 0.5 } otherwise
							}
						})
					}
				}

				function convertTo<Out, In is Convertible<Out>>(_ value: In) -> Out {
					<- value::convert()
				}

				constant box: Box<Celsius> = { items = [warm] }
				constant kelvins: List<Kelvin> = convertTo(box)

				Terminal.inspect(kelvins::length())
			`),
		).toEqual(["1"])
	})

	it("should refuse two conditions whose Protocols share a Method name", () => {
		expect(
			codesOf(`
				type Box<Item> = { items: List<Item> }

				namespace Boxes<Item> for Box<Item> is Printable
					where Item is Convertible<Kelvin>, Item is Convertible<Fahrenheit> {
					toString() -> String {
						<- "box"
					}
				}
			`),
		).toEqual(["clashing-bounds"])
	})
})

describe("A Type Parameter read off a conformance", () => {
	const inference = `
		type Meters = { meters: Integer }
		type Feet = { feet: Integer }

		namespace ToFeet for Meters is Convertible<Feet> {
			convert() -> Feet {
				<- { feet = @.meters::multiply(with 3) }
			}
		}

		function convertTo<Target, Source is Convertible<Target>>(_ value: Source) -> Target {
			<- value::convert()
		}

		constant length: Meters = { meters = 2 }
	`

	it("should bind it from the one conformance that fits", async () => {
		expect(
			await run(`
				${inference}
				Terminal.inspect(convertTo(length).feet)
			`),
		).toEqual(["6"])
	})

	it("should bind it from a bound in a bounded body", async () => {
		expect(
			await run(`
				${inference}
				function viaInner<Out, In is Convertible<Out>>(_ value: In) -> List<Out> {
					constant converted = convertTo(value)

					<- [converted]
				}

				Terminal.inspect(viaInner(length)::firstItem()::value(defaultingTo { feet = 0 }).feet)
			`),
		).toEqual(["6"])
	})

	it("should name the conformances that tie", () => {
		let diagnostics = analyseSource(
			program(`
				${inference}
				Terminal.inspect(convertTo(warm))
			`),
		).diagnostics

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"uninferable-type-parameter",
		])
		expect(diagnostics[0]!.notes).toEqual([
			"Celsius conforms to 'Convertible<Kelvin>' and 'Convertible<Fahrenheit>'.",
		])
	})
})

describe("A call as an Argument", () => {
	const callees = `
		type Tenths = { tenths: Rational }

		namespace ToTenths for Celsius is Convertible<Tenths> {
			convert() -> Tenths {
				<- { tenths = @.degrees::multiply(with 10) }
			}
		}

		function kelvinsIn(_ value: Kelvin) -> Rational {
			<- value.kelvins
		}

		function tenthsIn(of value: Tenths, plus extra: Rational) -> Rational {
			<- value.tenths::add(extra)
		}
	`

	it("should pick by the Parameter it is passed to", async () => {
		expect(
			await run(`
				${callees}
				Terminal.inspect(kelvinsIn(warm::convert()))
				Terminal.inspect(tenthsIn(of warm::convert(), plus 1))
			`),
		).toEqual(["293/1", "201/1"])
	})

	it("should stay ambiguous under a generic Parameter", () => {
		expect(
			codesOf(`
				${callees}
				function shown<T is Printable>(_ value: T) -> String {
					<- value::toString()
				}

				Terminal.inspect(shown(warm::convert()))
			`),
		).toEqual(["ambiguous-namespace"])
	})

	// A refused call selects no position to pick by, so the ambiguity is the
	// refusal's to report.
	it("should leave a refused call's ambiguity to the refusal", () => {
		expect(
			codesOf(`
				${callees}
				namespace Scale for Integer {
					kelvins(_ value: Kelvin, _ extra: Rational) -> Rational {
						<- value.kelvins::add(extra)
					}
				}

				constant scaled = 1::kelvins(warm::convert(), "x")
				constant counted = kelvinsIn(warm::convert(), 2)
			`),
		).toEqual(["no-matching-overload", "argument-count-mismatch"])
	})

	it("should stay ambiguous among Overloads", () => {
		expect(
			codesOf(`
				${callees}
				namespace Show {
					overload static shown {
						(_ value: Kelvin) -> String {
							<- "kelvin"
						}

						(_ value: Tenths) -> String {
							<- "tenths"
						}
					}
				}

				Terminal.inspect(Show.shown(warm::convert()))
			`),
		).toEqual(["ambiguous-namespace"])
	})
})
