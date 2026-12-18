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
import { matchesType } from "../types/algebra"
import { validate } from "../validator/index"

// `any P`, a value of any Type that conforms to `P`, held in a box with its
// witness. See "Existentials" in packages/compiler/src/enricher/DEVELOPMENT.md.

const declarations = `
	protocol Shape {
		area() -> Integer

		described() -> String {
			<- "area {@::area()}"
		}
	}

	protocol Grower {
		grown() -> Self
		size() -> Integer
	}

	protocol Labelled is Grower {
		label() -> String
	}

	protocol Container {
		type Item

		first() -> Item
	}

	type Square = { side: Integer }
	type Circle = { radius: Integer }
	type Plant = { height: Integer }
	type Crate = { items: List<Integer> }

	namespace Squares for Square is Shape {
		area() -> Integer {
			<- @.side::multiply(with @.side)
		}
	}

	namespace Circles for Circle is Shape {
		area() -> Integer {
			<- @.radius::multiply(with @.radius)::multiply(with 3)
		}
	}

	namespace Plants for Plant is Labelled {
		grown() -> Plant {
			<- { height = @.height::add(1) }
		}

		size() -> Integer {
			<- @.height
		}

		label() -> String {
			<- "plant"
		}
	}

	namespace Crates for Crate is Container {
		type Item = Integer

		first() -> Integer {
			<- @.items::firstItem()::value(defaultingTo 0)
		}
	}

	function areaOf<T is Shape>(_ shape: T) -> Integer {
		<- shape::area()
	}

	function sizeOf(_ grower: any Grower) -> Integer {
		<- grower::size()
	}
`

// A body that writes to the terminal names it in its import block.
function program(body: string): string {
	let imports = body.includes("terminal::")
		? "import {\n\tfrom host { terminal }\n}\n\n"
		: ""

	return `${imports}implementation {\n${declarations}\n${body}\n}\n`
}

function errorsOf(body: string): Array<{ code: string; message: string }> {
	return analyseSource(program(body))
		.diagnostics.filter((diagnostic) => diagnostic.severity === "error")
		.map(({ code, message }) => ({ code: code ?? "", message }))
}

function codesOf(body: string): Array<string> {
	return errorsOf(body).map((error) => error.code)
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
	let directory = mkdtempSync(join(tmpdir(), "essence-existentials-"))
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

describe("A value in an `any P` box", () => {
	it("should hold values of different Types in one List", async () => {
		expect(
			await run(`
				constant shapes: List<any Shape> = [{ side = 3 }, { radius = 2 }]

				terminal::print(shapes::map((shape) { <- shape::area() }))
				terminal::print(shapes::map((shape) { <- shape::described() }))
			`),
		).toEqual(["[9, 12]", '["area 9", "area 12"]'])
	})

	it("should box at a declaration, an Argument and a return", async () => {
		expect(
			await run(`
				function planted() -> any Grower {
					constant made: Plant = { height = 4 }
					<- made
				}

				constant square: any Shape = { side = 2 }
				constant plant: Plant = { height = 1 }

				terminal::print(square::area())
				terminal::print(sizeOf(plant))
				terminal::print(planted()::size())
			`),
		).toEqual(["4", "1", "4"])
	})

	it("should answer a box from a Method that answers Self", async () => {
		expect(
			await run(`
				variable current: any Grower = { height = 1 }
				current = current::grown()::grown()

				terminal::print(current::size())
			`),
		).toEqual(["3"])
	})

	it("should pass a box where a bounded Type Parameter is wanted", async () => {
		expect(
			await run(`
				function same<T>(_ value: T) -> T {
					<- value
				}

				constant square: any Shape = { side = 5 }

				terminal::print(areaOf(square))
				terminal::print(same(square)::area())
				terminal::print([square]::map(areaOf))
			`),
		).toEqual(["25", "25", "[25]"])
	})

	it("should pass a box of a sub-Protocol as the Protocol it extends", async () => {
		expect(
			await run(`
				constant labelled: any Labelled = { height = 2 }
				constant grower: any Grower = labelled

				terminal::print(labelled::label())
				terminal::print(sizeOf(labelled))
				terminal::print(grower::grown()::size())
			`),
		).toEqual(["plant", "2", "3"])
	})

	it("should box a Union member only where no other member takes the value", async () => {
		expect(
			await run(`
				constant plant: Plant = { height = 7 }
				constant either: Integer | any Grower = plant
				constant number: Integer | any Grower = 3

				terminal::print(match either -> String {
					case Integer { <- "integer" }
					case any Grower { <- "grower" }
				})
				terminal::print(match number -> String {
					case Integer { <- "integer" }
					case any Grower { <- "grower" }
				})
			`),
		).toEqual(["grower", "integer"])
	})

	it("should box a Protocol whose associated Type is fixed", async () => {
		expect(
			await run(`
				constant crate: Crate = { items = [4, 5] }
				constant held: any Container<Item = Integer> = crate

				terminal::print(held::first()::add(1))
			`),
		).toEqual(["5"])
	})

	it("should reach each Overload through a box and through a bound", async () => {
		expect(
			await run(`
				protocol Pair {
					overload joined {
						() -> Self
						(with other: Integer) -> Integer
					}
				}

				namespace IntegerPairs for Integer is Pair {
					overload joined {
						() -> Integer {
							<- @::multiply(with 2)
						}

						(with other: Integer) -> Integer {
							<- @::add(other)
						}
					}
				}

				function both<T is Pair>(_ value: T) -> Integer {
					<- value::joined()::joined(with 1)
				}

				constant pair: any Pair = 5

				terminal::print(pair::joined(with 4))
				terminal::print(both(pair))
			`),
		).toEqual(["9", "11"])
	})

	it("should print as the value it holds", async () => {
		expect(
			await run(`
				constant shown: List<any Printable> = [1, "two", true]
				constant one: any Printable = "one"

				terminal::print(shown)
				terminal::print("{one}!")
				Terminal.inspect(one)
			`),
		).toEqual(['[1, "two", true]', "one!", '"one"'])
	})
})

// `any Shape, is Named`: one box holding a value that conforms to both.
describe("A box the call decides", () => {
	it("should box an Argument at a Type Parameter another Argument bound", async () => {
		expect(
			await run(`
				type Pair<T> = { left: T, right: T }

				function put<T>(_ items: List<T>, _ item: T) -> List<T> {
					<- items::append(item)
				}

				function pair<T>(_ left: T, _ right: T) -> Pair<T> {
					<- { left, right }
				}

				function second<T is Shape>(_ first: T, _ other: T) -> Integer {
					<- first::area()::add(other::area())
				}

				constant shapes: List<any Shape> = [{ side = 1 }]
				constant box: any Shape = { side = 3 }
				constant square: Square = { side = 5 }
				constant paired: Pair<any Shape> = pair(box, { radius = 2 })

				terminal::print(put(shapes, square)::map((shape) { <- shape::area() }))
				terminal::print(paired.right::area())
				terminal::print(second(box, square))
			`),
		).toEqual(["[1, 25]", "12", "34"])
	})

	it("should box a member of a returned Type that mentions a Type Parameter", async () => {
		expect(
			await run(`
				function tagged<T>(_ item: T) -> { item: T, shape: any Shape } {
					<- { item, shape = { side = 4 } }
				}

				terminal::print(tagged("a").shape::area())
			`),
		).toEqual(["16"])
	})

	it("should box in a call on a Union's members, shared or per branch", async () => {
		expect(
			await run(`
				namespace Counts for Integer {
					measured(_ shape: any Shape) -> Integer {
						<- shape::area()
					}

					held<T>(_ items: List<T>, _ item: T) -> Integer {
						<- items::append(item)::length()
					}

					read(_ shape: lazy any Shape) -> Integer {
						<- shape::area()
					}
				}

				namespace Texts for String {
					measured(_ square: Square) -> Integer {
						<- square.side
					}

					held<T>(_ items: List<T>, _ item: T) -> Integer {
						<- items::length()
					}

					read(_ square: lazy Square) -> Integer {
						<- square.side
					}
				}

				function measured(_ value: Integer | String) -> List<Integer> {
					constant square: Square = { side = 3 }
					constant shapes: List<any Shape> = [{ radius = 1 }]

					<- [value::measured(square), value::held(shapes, square), value::read(square)]
				}

				terminal::print(measured(1))
				terminal::print(measured("one"))
			`),
		).toEqual(["[9, 2, 9]", "[3, 1, 3]"])
	})
})

describe("A composed box", () => {
	const named = `
		protocol Named {
			name() -> String
		}

		namespace NamedSquares for Square is Named {
			name() -> String {
				<- "square"
			}
		}

		namespace NamedCircles for Circle is Named {
			name() -> String {
				<- "circle"
			}
		}

		function describe<T is Named, is Shape>(_ thing: T) -> String {
			<- "{thing::name()} {thing::area()}"
		}

		function areaOfBox(_ shape: any Shape) -> Integer {
			<- shape::area()
		}
	`

	it("should call each Protocol's Methods and pass where either is wanted", async () => {
		expect(
			await run(`
				${named}

				constant things: List<any Shape, is Named> = [{ side = 2 }, { radius = 1 }]
				constant squares: List<Square> = [{ side = 3 }]
				constant more: List<any Named, is Shape> = squares

				terminal::print(things::map((thing) { <- "{thing::name()}: {thing::area()}" }))
				terminal::print(things::map(describe))
				terminal::print(more::map(describe))
				terminal::print(things::map(areaOfBox))
			`),
		).toEqual([
			'["square: 4", "circle: 3"]',
			'["square 4", "circle 3"]',
			'["square 9"]',
			"[4, 3]",
		])
	})

	it("should refuse a part that can not be boxed, or two that clash", () => {
		expect(
			codesOf(`
				protocol Sized {
					area() -> Integer
				}

				function same(_ shape: any Shape, is Equatable) -> Integer {
					<- 1
				}

				function clash(_ shape: any Shape, is Sized) -> Integer {
					<- 1
				}
			`),
		).toEqual(["unboxable-protocol", "clashing-bounds"])
	})

	// A label `is` is followed by a Parameter's name and a `:`.
	it("should read a Parameter labelled 'is' after a box", () => {
		expect(
			codesOf(`
				function labelled(_ shape: any Shape, is other: Integer) -> Integer {
					<- other
				}

				constant square: Square = { side = 1 }
				constant answer: Integer = labelled(square, is 2)
			`),
		).toEqual([])
	})
})

// `namespace … for any Shape`: Methods and conformances for every box of it.
describe("A Namespace for a box", () => {
	const boxes = `
		protocol Named {
			name() -> String
		}

		protocol Solid is Shape {
			depth() -> Integer
		}

		type Cube = { side: Integer, depth: Integer }

		namespace NamedSquares for Square is Named {
			name() -> String {
				<- "square"
			}
		}

		namespace Cubes for Cube is Solid {
			area() -> Integer {
				<- @.side::multiply(with @.side)
			}

			depth() -> Integer {
				<- @.depth
			}
		}

		namespace ShapeBoxes for any Shape is Printable {
			doubled() -> Integer {
				<- @::area()::multiply(with 2)
			}

			toString() -> String {
				<- "a shape of area {@::area()}"
			}
		}
	`

	it("should give each box its Methods and conformances", async () => {
		expect(
			await run(`
				${boxes}

				constant shape: any Shape = { side = 3 }
				constant shapes: List<any Shape> = [shape, { radius = 1 }]

				terminal::print(shape::doubled())
				terminal::print(shape)
				terminal::print("{shapes}")
			`),
		).toEqual([
			"18",
			"a shape of area 9",
			"[a shape of area 9, a shape of area 3]",
		])
	})

	// `ShapeBoxes` makes an `any Shape` box Printable, and its witness reads
	// the box. So that box goes inside another, with that witness.
	it("should box a box again where a Namespace for it conforms", async () => {
		expect(
			await run(`
				${boxes}

				function shown(_ value: any Printable) -> String {
					<- value::toString()
				}

				constant shape: any Shape = { side = 3 }
				constant shapes: List<any Shape> = [shape]
				constant printables: List<any Printable> = shapes

				terminal::print(shown(shape))
				terminal::print(printables)
			`),
		).toEqual(["a shape of area 9", "[a shape of area 9]"])
	})

	it("should reach a box of a Protocol that extends it, or of a composition", async () => {
		expect(
			await run(`
				${boxes}

				constant solid: any Solid = { side = 2, depth = 5 }
				constant both: any Shape, is Named = { side = 4 }

				terminal::print(solid::doubled())
				terminal::print(both::doubled())
				terminal::print(both)
			`),
		).toEqual(["8", "32", "a shape of area 16"])
	})

	it("should name the Protocol at the call where both declare a Method", () => {
		let [ambiguous] = errorsOf(`
			namespace Areas for any Shape {
				area() -> Integer {
					<- 0
				}
			}

			constant shape: any Shape = { side = 3 }
			constant area: Integer = shape::area()
		`)

		expect(ambiguous?.code).toBe("ambiguous-namespace")
		expect(
			analyseSource(
				program(`
					namespace Areas for any Shape {
						area() -> Integer {
							<- 0
						}
					}

					constant shape: any Shape = { side = 3 }
					constant area: Integer = shape::<Shape>area()
				`),
			).diagnostics,
		).toEqual([])
	})
})

// A List or Dictionary that is not written out is copied, each part in a box.
describe("A whole List or Dictionary admitted in boxes", () => {
	it("should box each item at a declaration, an Argument and a return", async () => {
		expect(
			await run(`
				function total(of shapes: List<any Shape>) -> Integer {
					<- shapes::map((shape) { <- shape::area() })::sum()
				}

				function boxed(_ squares: List<Square>) -> List<any Shape> {
					<- squares
				}

				constant squares: List<Square> = [{ side = 2 }, { side = 3 }]
				constant shapes: List<any Shape> = squares

				terminal::print(total(of shapes))
				terminal::print(total(of squares))
				terminal::print(total(of boxed(squares)))
			`),
		).toEqual(["13", "13", "13"])
	})

	it("should box a refined List as the List it is", async () => {
		expect(
			await run(`
				constant circles: NonEmptyList<Circle> = [{ radius = 1 }]
				constant shapes: List<any Shape> = circles

				terminal::print(shapes::map((shape) { <- shape::described() }))
			`),
		).toEqual(['["area 3"]'])
	})

	it("should box a Dictionary's values and keep its keys", async () => {
		expect(
			await run(`
				constant named: Dictionary<String, Square> = ["a" = { side = 4 }]
				constant shapes: Dictionary<String, any Shape> = named

				terminal::print(shapes::keys())
				terminal::print(shapes::values()::map((shape) { <- shape::area() }))
			`),
		).toEqual(['["a"]', "[16]"])
	})

	it("should box each item of a nested List", async () => {
		expect(
			await run(`
				constant squares: List<Square> = [{ side = 1 }, { side = 2 }]
				constant nested: List<List<Square>> = [squares, squares]
				constant shapes: List<List<any Shape>> = nested

				terminal::print(shapes::map((row) { <- row::map((shape) { <- shape::area() }) }))
			`),
		).toEqual(["[[1, 4], [1, 4]]"])
	})

	it("should box at an Overload and where the receiver binds the item Type", async () => {
		expect(
			await run(`
				namespace Counter {
					overload static count {
						(of shapes: List<any Shape>) -> Integer {
							<- shapes::length()
						}

						(of word: String) -> Integer {
							<- word::length()
						}
					}
				}

				constant squares: List<Square> = [{ side = 2 }, { side = 3 }]
				constant shapes: List<any Shape> = [{ radius = 1 }]

				terminal::print(Counter.count(of squares))
				terminal::print(shapes::append(contentsOf squares)::map((shape) { <- shape::area() }))
			`),
		).toEqual(["2", "[3, 4, 9]"])
	})

	it("should box at a later assignment", async () => {
		expect(
			await run(`
				constant plants: List<Plant> = [{ height = 2 }]
				variable growers: List<any Grower> = []
				growers = plants

				terminal::print(growers::map((grower) { <- grower::grown()::size() }))
			`),
		).toEqual(["[3]"])
	})
})

describe("A Protocol a box can not hold", () => {
	it("should refuse each reason with unboxable-protocol", () => {
		expect(
			errorsOf(`
				protocol Copier {
					copies() -> List<Self>
				}

				constant same: any Equatable = 1
				constant listed: any Enumerable = 1
				constant held: any Container = 1
				constant copied: any Copier = 1
			`),
		).toEqual([
			{
				code: "unboxable-protocol",
				message: "'Equatable' can not be boxed as 'any Equatable'",
			},
			{
				code: "unboxable-protocol",
				message: "'Enumerable' can not be boxed as 'any Enumerable'",
			},
			{
				code: "unboxable-protocol",
				message: "'Container' can not be boxed as 'any Container'",
			},
			{
				code: "unboxable-protocol",
				message: "'Copier' can not be boxed as 'any Copier'",
			},
		])
	})

	it("should label the Method that keeps it out", () => {
		let reported = analyseSource(
			program("constant same: any Equatable = 1"),
		).diagnostics.find(
			(diagnostic) => diagnostic.code === "unboxable-protocol",
		)

		expect(reported?.labels.map((label) => label.message)).toEqual([
			"'is' takes a 'Self'",
		])
		expect(reported?.helps).toEqual([
			"Take a Type Parameter bounded by 'Equatable' instead, as in '<T is Equatable>'.",
		])
	})
})

describe("What an `any P` takes", () => {
	it("should refuse a value whose Type does not conform", () => {
		expect(codesOf(`constant shape: any Shape = 1`)).toEqual([
			"assignment-type-mismatch",
		])
	})

	it("should refuse a List whose items do not conform", () => {
		expect(
			codesOf(`
				constant numbers: List<Integer> = [1]
				constant shapes: List<any Shape> = numbers
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	// A Union conforms only through a Namespace declared for it, so its
	// values are not boxed one by one either.
	it("should refuse a List of a Union no Namespace makes conform", () => {
		expect(
			codesOf(`
				constant mixed: List<Square | Circle> = [{ side = 1 }]
				constant shapes: List<any Shape> = mixed
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	it("should refuse a Dictionary whose keys do not fit", () => {
		expect(
			codesOf(`
				constant named: Dictionary<Integer, Square> = [1 = { side = 1 }]
				constant shapes: Dictionary<String, any Shape> = named
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	it("should refuse a box where a wider Protocol's box is the value", () => {
		expect(
			codesOf(`
				constant grower: any Grower = { height = 1 }
				constant labelled: any Labelled = grower
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	// A box lists what its own witness answers for, so the Type algebra needs
	// no Scope to tell which `any P` takes it.
	it("should take a box whose Protocol extends the one asked for, with no Scope", () => {
		let box = (constraint: string, ...extended: Array<string>) =>
			({
				kind: "Existential",
				constraint,
				grants: [constraint, ...extended],
			}) satisfies common.ExistentialType

		expect(matchesType(box("Shape"), box("Solid", "Shape"))).toBe(true)
		expect(matchesType(box("Shape"), box("Labelled"))).toBe(false)
	})

	it("should refuse an associated Type fixed to another Type", () => {
		expect(
			codesOf(`
				constant crate: Crate = { items = [4] }
				constant held: any Container<Item = String> = crate
			`),
		).toEqual(["assignment-type-mismatch"])
	})
})

describe("A Protocol written as a Type", () => {
	function helpsOf(body: string): Array<string> {
		return (
			analyseSource(program(body)).diagnostics.find(
				(diagnostic) => diagnostic.code === "protocol-as-type",
			)?.helps ?? []
		)
	}

	it("should offer `any P` first where the Protocol boxes", () => {
		expect(helpsOf("constant shape: Shape = { side = 1 }")).toEqual([
			"Write 'any Shape' for a value of any Type that is 'Shape'.",
			"Write a Type Parameter bounded by it — '<T is Shape>' — and name 'T' here.",
		])
		expect(helpsOf("constant held: Container = 1")[0]).toBe(
			"Write 'any Container<Item = …>' for a value of any Type that is 'Container', with the Type you mean in place of '…'.",
		)
	})

	it("should offer only the bound where it does not", () => {
		expect(helpsOf("constant same: Equatable = 1")).toEqual([
			"Write a Type Parameter bounded by it — '<T is Equatable>' — and name 'T' here.",
		])
	})
})
