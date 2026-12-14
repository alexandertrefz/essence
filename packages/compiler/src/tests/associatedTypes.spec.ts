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
				protocol Labelled {
					type Label

					describe() -> String
				}

				type Crate = { n: Integer }

				namespace Crates for Crate is Labelled {
					describe() -> String {
						<- "crate"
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

describe("An associated Type on an alias or a Choice", () => {
	const topped = `
		type Topped<C is Container> = { from: C, top: C.Item }

		choice Found<C is Container> {
			Some { item: C.Item },
			Nothing,
		}

		function toppedOf<C is Container>(_ container: C, _ top: C.Item) -> Topped<C> {
			<- { from = container, top }
		}
	`

	it("should read it off the Type Argument's conformance", async () => {
		expect(
			await run(`
				${topped}

				constant boxTop: Topped<Box> = { from = box, top = 3 }
				constant found: Found<Bag<String>> = #Some("a")

				Terminal.inspect(boxTop.top::add(1))
				Terminal.inspect(toppedOf(bag, "b").top)
				Terminal.inspect(found)
			`),
		).toEqual(["4", '"b"', 'Found#Some("a")'])
	})

	it("should refuse a value the conformance does not fix", () => {
		expect(
			codesOf(`
				${topped}

				constant boxTop: Topped<Box> = { from = box, top = "x" }
			`),
		).toEqual(["assignment-type-mismatch"])
	})

	it("should refuse a Type Argument that does not conform once", () => {
		expect(
			codesOf(`
				${topped}

				constant wrong: Topped<Integer> = { from = 1, top = 2 }
			`),
		).toEqual(["unsatisfied-bound"])
	})

	it("should ask for the bare name inside a Protocol", () => {
		expect(
			codesOf(`
				protocol Stack {
					type Item

					top() -> Self.Item
				}
			`),
		).toEqual(["unknown-associated-type"])
	})
})

const sumFirst = `
	function sumFirst<C is Container<Item = Integer>>(_ container: C) -> Integer {
		<- container::first()::value(defaultingTo 0)::add(1)
	}
`

describe("A bound that fixes an associated Type", () => {
	it("should read the member as the fixed Type in the body", async () => {
		expect(
			await run(`
				${sumFirst}

				function echo<C is Container<Item = Integer>>(_ container: C, _ item: C.Item) -> Integer {
					<- item::add(sumFirst(container))
				}

				constant numbers: Bag<Integer> = { things = [7] }

				Terminal.inspect(sumFirst(box))
				Terminal.inspect(echo(box, 10))
				Terminal.inspect(sumFirst(numbers))
			`),
		).toEqual(["4", "14", "8"])
	})

	it("should pass its Type Parameter on to an unfixed bound", async () => {
		expect(
			await run(`
				function viaFixed<C is Container<Item = Integer>>(_ container: C) -> Optional<Integer> {
					<- firstOf(container)
				}

				Terminal.inspect(viaFixed(box)::value(defaultingTo 0))
			`),
		).toEqual(["3"])
	})

	it("should refuse a conformance that fixes another Type", () => {
		expect(
			codesOf(`
				${sumFirst}

				Terminal.inspect(sumFirst(bag))
			`),
		).toEqual(["mismatched-associated-type"])
	})

	it("should refuse an unfixed bound where a fixed one is asked for", () => {
		expect(
			codesOf(`
				${sumFirst}

				function forward<D is Container>(_ container: D) -> Integer {
					<- sumFirst(container)
				}
			`),
		).toEqual(["unsatisfied-bound"])
	})

	it("should refuse a member the Protocol does not declare", () => {
		expect(
			codesOf(`
				function wrong<C is Container<Thing = Integer>>(_ container: C) -> Boolean {
					<- true
				}
			`),
		).toEqual(["unknown-associated-type"])
	})

	it("should refuse an Argument of another Type", () => {
		expect(
			codesOf(`
				function echo<C is Container<Item = Integer>>(_ container: C, _ item: C.Item) -> Integer {
					<- item
				}

				Terminal.inspect(echo(box, "x"))
			`),
		).toEqual(["argument-type-mismatch"])
	})
})

describe("A report on an associated Type", () => {
	function textOf(body: string): Array<string> {
		return analyseSource(program(body)).diagnostics.flatMap(
			(diagnostic) => [
				...(diagnostic.notes ?? []),
				...diagnostic.labels.map((label) => label.message),
			],
		)
	}

	it("should name a bounded call by its Type Parameter", () => {
		let text = textOf(`
			function wrong<C is Container>(_ container: C) -> Boolean {
				<- container::holds("x")
			}
		`)

		expect(text).toContain("'C::holds' takes a C.Item as Parameter 1")
		expect(text.join("\n")).not.toContain("__conformance")
	})

	it("should read the fixed Type where a narrower binding fails", () => {
		let text = textOf(`
			protocol Tagged {
				type Label

				tag(_ label: Label) -> Self
			}

			choice Colour { Red, Green }

			namespace Colours for Colour is Tagged {
				type Label = Integer

				tag(_ label: Integer) -> Colour {
					<- #Red
				}
			}

			function retag<T is Tagged>(_ value: T, _ label: T.Label) -> T {
				<- value::tag(label)
			}

			Terminal.inspect(retag(Colour#Green, 3))
		`)

		expect(text).toContain(
			"'tag' in 'Colours' answers a Colour at Colour#Green, where 'Tagged' answers a Colour#Green.",
		)
		expect(text.join("\n")).not.toContain("Self.")
	})
})

const ranked = `
	protocol Ranked {
		type Rank is Printable, is Comparable

		top() -> Optional<Rank>
		bottom() -> Optional<Rank>

		isSorted() -> Boolean {
			<- @::top()::map((top) {
				<- @::bottom()::map((bottom) { <- top::isLessThanOrEqualTo(bottom) })::value(defaultingTo true)
			})::value(defaultingTo true)
		}
	}

	protocol Titled is Ranked {
		title() -> String

		heading() -> String {
			<- @::top()::map((top) { <- "{@::title()}: {top}" })::value(defaultingTo @::title())
		}
	}

	type Tally = { counts: List<Integer> }

	namespace Tallies for Tally is Titled {
		type Rank = Integer

		top() -> Optional<Integer> {
			<- @.counts::firstItem()
		}

		bottom() -> Optional<Integer> {
			<- @.counts::lastItem()
		}

		title() -> String {
			<- "tally"
		}
	}

	type Ladder<Rung> = { rungs: List<Rung> }

	namespace Ladders<Rung> for Ladder<Rung> is Ranked where Rung is Printable, Rung is Comparable {
		type Rank = Rung

		top() -> Optional<Rung> {
			<- @.rungs::firstItem()
		}

		bottom() -> Optional<Rung> {
			<- @.rungs::lastItem()
		}
	}

	function shown<T is Printable>(_ value: T) -> String {
		<- "<{value}>"
	}

	function topOf<R is Ranked>(_ ranked: R) -> String {
		<- ranked::top()::map((top) { <- shown(top) })::value(defaultingTo "none")
	}

	function forwarded<R is Ranked>(_ ranked: R) -> String {
		<- topOf(ranked)
	}

	function sortedOf<R is Ranked>(_ ranked: R) -> Boolean {
		<- ranked::isSorted()
	}

	constant tally: Tally = { counts = [1, 5] }
	constant words: Ladder<String> = { rungs = ["b", "a"] }
`

describe("A bounded associated Type", () => {
	it("should answer its bound's Methods in a bounded body", async () => {
		expect(
			await run(`
				${ranked}
				Terminal.inspect(topOf(tally))
				Terminal.inspect(topOf(words))
				Terminal.inspect(forwarded(tally))
			`),
		).toEqual(['"<1>"', '"<b>"', '"<1>"'])
	})

	it("should answer its bound's Methods in a provided body", async () => {
		expect(
			await run(`
				${ranked}
				Terminal.inspect(tally::isSorted())
				Terminal.inspect(sortedOf(words))
				Terminal.inspect(tally::heading())
			`),
		).toEqual(["true", "false", '"tally: 1"'])
	})

	it("should refuse a fixed Type that does not conform", () => {
		expect(
			codesOf(`
				protocol Shown {
					type Shape is Comparable
				}

				type Point = { x: Integer }
				type Canvas = { points: List<Point> }

				namespace Canvases for Canvas is Shown {
					type Shape = Point
				}
			`),
		).toEqual(["unsatisfied-bound"])
	})

	it("should ask a Type Parameter's conformance to add the condition", () => {
		let diagnostics = analyseSource(
			program(`
				protocol Shown {
					type Shape is Printable
				}

				type Frame<Part> = { parts: List<Part> }

				namespace Frames<Part> for Frame<Part> is Shown {
					type Shape = Part
				}
			`),
		).diagnostics

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"unsatisfied-bound",
		])
		expect(diagnostics[0]!.helps).toEqual([
			"Add 'Part is Printable' to the 'where' of 'is Shown'.",
		])
	})

	it("should refuse a Method its bound does not declare", () => {
		expect(
			codesOf(`
				protocol Shown {
					type Shape is Printable

					shape() -> Shape
				}

				function compared<S is Shown>(_ shown: S) -> Boolean {
					<- shown::shape()::isLessThan(shown::shape())
				}
			`),
		).toEqual(["method-not-on-protocol"])
	})
})

describe("An associated Type read off the Methods", () => {
	const shelf = `
		protocol Shelved {
			type Book is Printable

			firstBook() -> Optional<Book>
			holds(_ book: Book) -> Boolean
		}

		type Shelf = { books: List<String> }
		type Pile<Thing> = { things: List<Thing> }

		namespace Shelves for Shelf is Shelved {
			firstBook() -> Optional<String> {
				<- @.books::firstItem()
			}

			holds(_ book: String) -> Boolean {
				<- @.books::contains(book)
			}
		}

		namespace Piles<Thing> for Pile<Thing> is Shelved where Thing is Printable {
			firstBook() -> Optional<Thing> {
				<- @.things::firstItem()
			}

			holds(_ book: Thing) -> Boolean {
				<- false
			}
		}

		function firstShown<S is Shelved>(_ shelved: S) -> String {
			<- shelved::firstBook()::map((book) { <- book::toString() })::value(defaultingTo "none")
		}
	`

	it("should fix it as the Type the Methods use", async () => {
		expect(
			await run(`
				${shelf}
				constant shelf: Shelf = { books = ["Dune"] }
				constant pile: Pile<Integer> = { things = [7] }

				Terminal.inspect(firstShown(shelf))
				Terminal.inspect(firstShown(pile))
				Terminal.inspect(firstOf(box)::value(defaultingTo 0))
			`),
		).toEqual(['"Dune"', '"7"', "3"])
	})

	it("should name the Methods that disagree", () => {
		let diagnostics = analyseSource(
			program(`
				protocol Shelved {
					type Book

					firstBook() -> Optional<Book>
					holds(_ book: Book) -> Boolean
				}

				type Shelf = { books: List<String> }

				namespace Shelves for Shelf is Shelved {
					firstBook() -> Optional<String> {
						<- @.books::firstItem()
					}

					holds(_ book: Integer) -> Boolean {
						<- false
					}
				}
			`),
		).diagnostics

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"missing-associated-type",
		])
		expect(diagnostics[0]!.notes).toContain(
			"Its Methods disagree: 'firstBook' fixes it as String, 'holds' fixes it as Integer.",
		)
	})

	it("should hold the Type the Methods fix to the bound", () => {
		expect(
			codesOf(`
				protocol Ranked {
					type Rank is Comparable

					top() -> Rank
				}

				type Point = { x: Integer }
				type Cloud = { points: List<Point> }

				namespace Clouds for Cloud is Ranked {
					top() -> Point {
						<- { x = 1 }
					}
				}
			`),
		).toEqual(["unsatisfied-bound"])
	})
})
