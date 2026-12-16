import { describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { bundle } from "../bundler/index"
import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { loadModuleGraph } from "../modules/graph"
import { diskModuleHost } from "../modules/host"
import { linkModuleGraph } from "../modules/link"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { rewriteModules } from "../rewriter/index"
import { simplify } from "../simplifier/index"
import { stdlibPrelude } from "../stdlib/prelude"
import { validate } from "../validator/index"

// A conformance travels with its Type to every Module that reaches the one
// declaring it, with no import. Only the Type's Module or the Protocol's may
// declare it, so there is one per Type and Protocol. See "Travelling
// conformances" in packages/compiler/src/modules/DEVELOPMENT.md.

// Writes a Module graph into a directory of its own, and removes it whatever
// the spec asks of it.
async function withModules<T>(
	files: Record<string, string>,
	ask: (directory: string) => Promise<T> | T,
): Promise<T> {
	let directory = mkdtempSync(path.join(tmpdir(), "essence-travel-"))

	try {
		for (let [name, source] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(directory, name)), {
				recursive: true,
			})
			writeFileSync(path.join(directory, name), source)
		}

		return await ask(realpathSync.native(directory))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

function linked(directory: string, entry: string) {
	return linkModuleGraph(
		loadModuleGraph(path.join(directory, entry), diskModuleHost),
	)
}

// Each Module's Diagnostics, by file name, with the validator's where the
// enricher reported no error.
function reportsOf(
	directory: string,
	entry: string,
): Record<string, Array<common.Diagnostic>> {
	let reports: Record<string, Array<common.Diagnostic>> = {}

	for (let module of linked(directory, entry).modules.values()) {
		let diagnostics = [...module.diagnostics]

		if (!containsErrors(diagnostics)) {
			diagnostics.push(...validate(module.program))
		}

		reports[path.basename(module.module.filePath)] = diagnostics
	}

	return reports
}

function codesIn(
	directory: string,
	entry: string,
): Record<string, Array<string>> {
	return Object.fromEntries(
		Object.entries(reportsOf(directory, entry)).map(
			([name, diagnostics]) => [
				name,
				diagnostics.map((diagnostic) => diagnostic.code),
			],
		),
	)
}

function emitted(directory: string, entry: string) {
	let graph = linked(directory, entry)

	expect(
		[...graph.modules.values()].flatMap((module) => module.diagnostics),
	).toEqual([])

	return rewriteModules(
		[...graph.modules.values()].map((module) => ({
			filePath: module.module.filePath,
			program: optimise(simplify(module.program)),
		})),
		graph.entryPath,
		{ prelude: stdlibPrelude() },
	)
}

// The JavaScript one Module of the graph is rewritten to.
function emittedFor(directory: string, entry: string, file: string): string {
	let { sources } = emitted(directory, entry)
	let found = [...sources].find(([specifier]) =>
		specifier.endsWith(`/${file}`),
	)

	expect(found).toBeDefined()

	return found![1]
}

// What the bundled graph writes to the terminal.
async function printedBy(directory: string, entry: string): Promise<string> {
	let file = path.join(directory, "bundle.mjs")
	let result = await bundle(emitted(directory, entry), {
		sourceFileName: entry,
		outputFileName: file,
	})

	writeFileSync(file, result.outputs[0]!.contents)

	let printed = ""
	let originalWrite = process.stdout.write

	process.stdout.write = ((chunk: unknown) => {
		printed += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(file)
	} finally {
		process.stdout.write = originalWrite
	}

	return printed
}

// A Program of one file, which is one Module.
function diagnosticsOf(source: string): Array<common.Diagnostic> {
	let parsed = parseWithDiagnostics(source)

	if (containsErrors(parsed.diagnostics)) {
		return parsed.diagnostics
	}

	let enriched = enrich(parsed.program)

	return containsErrors(enriched.diagnostics)
		? enriched.diagnostics
		: [...enriched.diagnostics, ...validate(enriched.program)]
}

function codesOf(source: string): Array<string> {
	return diagnosticsOf(source).map((diagnostic) => diagnostic.code)
}

const point = `implementation {
	type Point = { x: Integer, y: Integer }

	choice Colour { Red, Green }

	namespace Points for Point is Printable {
		toString() -> String {
			<- "({@.x}, {@.y})"
		}

		shifted() -> Point {
			<- { x = @.x::add(1), y = @.y }
		}
	}

	namespace Colours for Colour is Printable {}

	function make() -> Point {
		<- { x = 1, y = 2 }
	}

	function paint() -> Colour {
		<- #Red
	}
}

export {
	Colour
	Point
	Points
	make
	paint
}
`

// `Badge` is exported opaque, so only `Badge.es` sees the String it holds.
const badge = `implementation {
	type Badge = distinct String

	protocol Renewable {
		renewed() -> Self
	}

	namespace Badges for Badge is Printable, is Renewable {
		toString() -> String {
			<- "badge {@::holder()}"
		}

		renewed() -> Badge {
			<- Badge("{@::holder()}!")
		}

		holder() -> String {
			<- @
		}
	}

	function issued(to name: String) -> Badge {
		<- Badge(name)
	}
}

export {
	opaque Badge
	Renewable
	issued
}
`

describe("Travelling conformances", () => {
	it("prints and compares a value whose conformances the file never imported", async () => {
		await withModules(
			{
				"Point.es": point,
				"Main.es": `import {
	from host { terminal }
	from "./Point.es" {
		make
		paint
	}
}

implementation {
	terminal::print(make()::toString())
	terminal::print(make())
	terminal::print(paint()::is(paint()))
	terminal::print(paint())
}
`,
			},
			async (directory) => {
				expect(codesIn(directory, "Main.es")).toEqual({
					"Main.es": [],
					"Point.es": [],
				})
				expect(await printedBy(directory, "Main.es")).toBe(
					"(1, 2)\n(1, 2)\ntrue\nRed\n",
				)
			},
		)
	})

	// A library Choice's identity names no Module, so its declaration is
	// read off the library Module that holds it.
	it("compares a library Choice's value the file never imported", async () => {
		await withModules(
			{
				"Main.es": `import {
	from host { terminal }
	from "essence:files" { Files }
}

implementation {
	constant files = Files.holding(["a.txt" = "one"])
	constant missing = complete files::readText(at "b.txt")

	terminal::print(missing::is(missing))
	terminal::print(missing)
}
`,
			},
			async (directory) => {
				expect(codesIn(directory, "Main.es")).toEqual({ "Main.es": [] })
				expect(await printedBy(directory, "Main.es")).toBe(
					'true\nFailure(NotFound("b.txt"))\n',
				)
			},
		)
	})

	// `shifted` is no requirement of `Printable`, so it stays behind with the
	// import it needs.
	it("leaves a plain Method of a conforming Namespace import-scoped", async () => {
		let main = (entries: string) => `import {
	from host { terminal }
	from "./Point.es" {
${entries}
	}
}

implementation {
	terminal::print(make()::shifted())
}
`

		await withModules(
			{ "Point.es": point, "Main.es": main("\t\tmake") },
			(directory) => {
				expect(codesIn(directory, "Main.es")["Main.es"]).toEqual([
					"unknown-method",
				])
			},
		)
		await withModules(
			{ "Point.es": point, "Main.es": main("\t\tPoints\n\t\tmake") },
			async (directory) => {
				expect(codesIn(directory, "Main.es")["Main.es"]).toEqual([])
				expect(await printedBy(directory, "Main.es")).toBe("(2, 2)\n")
			},
		)
	})

	it("carries a conformance its Module keeps private", async () => {
		await withModules(
			{
				"Coins.es": `implementation {
	type Purse = { coins: Integer }

	namespace Purses for Purse is Printable {
		toString() -> String {
			<- "{@.coins} coins"
		}
	}

	function purse() -> Purse {
		<- { coins = 2 }
	}
}

export {
	purse
}
`,
				"Main.es": `import {
	from host { terminal }
	from "./Coins.es" { purse }
}

implementation {
	terminal::print(purse())
}
`,
			},
			async (directory) => {
				expect(await printedBy(directory, "Main.es")).toBe("2 coins\n")
			},
		)
	})

	// `Mid.es` hands on a value of `Point.es`, which `Main.es` never names.
	it("carries a conformance through a Module that only hands the value on", async () => {
		await withModules(
			{
				"Point.es": point,
				"Mid.es": `import {
	from "./Point.es" {
		Point
		make
	}
}

implementation {
	function origin() -> Point {
		<- make()
	}
}

export {
	origin
}
`,
				"Main.es": `import {
	from host { terminal }
	from "./Mid.es" { origin }
}

implementation {
	terminal::print(origin())
}
`,
			},
			async (directory) => {
				expect(await printedBy(directory, "Main.es")).toBe("(1, 2)\n")
			},
		)
	})

	// Both Modules call their conformance `Shown`, and each reaches `Main.es`
	// under an emitted name of its own.
	it("keeps two Modules' conformances of one name apart", async () => {
		let shown = (name: string) => `implementation {
	type ${name} = { ${name.toLowerCase()}: Integer }

	namespace Shown for ${name} is Printable {
		toString() -> String {
			<- "${name}"
		}
	}

	function ${name.toLowerCase()}Of() -> ${name} {
		<- { ${name.toLowerCase()} = 1 }
	}
}

export {
	${name.toLowerCase()}Of
}
`

		await withModules(
			{
				"Apple.es": shown("Apple"),
				"Pear.es": shown("Pear"),
				"Main.es": `import {
	from host { terminal }
	from "./Apple.es" { appleOf }
	from "./Pear.es" { pearOf }
}

implementation {
	terminal::print(appleOf())
	terminal::print(pearOf())
}
`,
			},
			async (directory) => {
				let main = emittedFor(directory, "Main.es", "Main.es")

				expect(main).toContain("$conformance_Shown")
				expect(main).toContain("$conformance_Shown_2")
				expect(await printedBy(directory, "Main.es")).toBe(
					"Apple\nPear\n",
				)
			},
		)
	})

	it("exports a conformance under a name no source can spell", async () => {
		await withModules(
			{
				"Point.es": point,
				"Main.es": `import {
	from host { terminal }
	from "./Point.es" { make }
}

implementation {
	terminal::print(make())
}
`,
			},
			(directory) => {
				expect(emittedFor(directory, "Main.es", "Point.es")).toContain(
					"Points as $conformance_Points",
				)
			},
		)
	})

	// `Badges` is written for the distinct Type, so its conformances travel.
	// `renewed` answers `Self`, which reaches `Main.es` as the opaque view.
	it("carries an opaque Type's conformance, answering its opaque view", async () => {
		await withModules(
			{
				"Badge.es": badge,
				"Main.es": `import {
	from host { terminal }
	from "./Badge.es" { issued }
}

implementation {
	constant again = issued(to "ada")::renewed()

	terminal::print(again)
	terminal::print(again::renewed()::toString())
}
`,
			},
			async (directory) => {
				expect(codesIn(directory, "Main.es")).toEqual({
					"Badge.es": [],
					"Main.es": [],
				})
				expect(await printedBy(directory, "Main.es")).toBe(
					"badge ada!\nbadge ada!!\n",
				)
			},
		)
	})

	// The view a travelling conformance answers has no base Methods, does not
	// pass as its base, and leaves the Namespace's plain Method behind.
	it("leaks neither an opaque Type's base nor its plain Methods", async () => {
		let main = (body: string) => `import {
	from host { terminal }
	from "./Badge.es" { issued }
}

implementation {
	constant again = issued(to "ada")::renewed()
${body}
}
`

		await withModules(
			{
				"Badge.es": badge,
				"Spelled.es": main(
					"\tconstant spelled: String = again\n\tterminal::print(spelled)",
				),
				"Called.es": main(
					"\tTerminal.inspect(again::length())\n\tTerminal.inspect(again::holder())",
				),
			},
			(directory) => {
				expect(codesIn(directory, "Spelled.es")["Spelled.es"]).toEqual([
					"assignment-type-mismatch",
				])
				expect(codesIn(directory, "Called.es")["Called.es"]).toEqual([
					"unknown-method",
					"unknown-method",
				])
			},
		)
	})
})

const shapes = `implementation {
	protocol Shape {
		area() -> Integer
	}

	namespace ShapeBoxes for any Shape is Printable {
		toString() -> String {
			<- "a shape of area {@::area()}"
		}
	}
}

export {
	Shape
}
`

describe("A box's conformance", () => {
	it("travels from the Module that declares its Protocol", async () => {
		await withModules(
			{
				"Shapes.es": shapes,
				"Main.es": `import {
	from host { terminal }
	from "./Shapes.es" { Shape }
}

implementation {
	type Square = { side: Integer }

	namespace Squares for Square is Shape {
		area() -> Integer {
			<- @.side::multiply(with @.side)
		}
	}

	constant shape: any Shape = { side = 3 }

	terminal::print(shape)
}
`,
			},
			async (directory) => {
				expect(await printedBy(directory, "Main.es")).toBe(
					"a shape of area 9\n",
				)
			},
		)
	})

	it("is refused in a Module that declares neither the box's Protocol nor its own", async () => {
		await withModules(
			{
				"Shapes.es": shapes,
				"Main.es": `import {
	from "./Shapes.es" { Shape }
}

implementation {
	namespace Loud for any Shape is Equatable {
		is(_ other: any Shape) -> Boolean {
			<- @::area()::is(other::area())
		}
	}
}
`,
			},
			(directory) => {
				let [orphan] = reportsOf(directory, "Main.es")["Main.es"]!

				expect(orphan?.code).toBe("orphan-conformance")
				expect(orphan?.labels.map((label) => label.message)).toEqual([
					"neither any Shape nor 'Equatable' is declared in this Module",
					"any Shape is declared in ./Shapes.es",
				])
				expect(orphan?.helps[1]).toBe(
					"Or wrap any Shape in a Record or Choice of this Module, or drop 'is Equatable' and keep its Methods as plain Methods.",
				)
			},
		)
	})
})

describe("The orphan rule", () => {
	it("refuses a conformance for another Module's Type to a Protocol it does not declare", async () => {
		await withModules(
			{
				"Point.es": point,
				"Labels.es": `import {
	from "./Point.es" { Point }
}

implementation {
	namespace Loud for Point is Printable {
		toString() -> String {
			<- "a point"
		}
	}
}
`,
			},
			(directory) => {
				let [orphan] = reportsOf(directory, "Labels.es")["Labels.es"]!

				expect(orphan?.code).toBe("orphan-conformance")
				expect(orphan?.message).toBe(
					"A conformance may only be declared beside its Type or its Protocol",
				)
				expect(orphan?.labels.map((label) => label.message)).toEqual([
					"neither Point nor 'Printable' is declared in this Module",
					"Point is declared in ./Point.es",
				])
				expect(orphan?.helps).toEqual([
					"Declare it in ./Point.es, which declares Point, or in the standard library, which declares 'Printable'.",
					"Or wrap Point in a Record or Choice of this Module, or drop 'is Printable' and keep its Methods as plain Methods.",
				])
				expect(orphan?.notes).toEqual([
					"A conformance travels with its Type to every Module that uses it, so a Type has at most one for each Protocol.",
				])
			},
		)
	})

	it("lets a Module conform another Module's Type to a Protocol of its own", async () => {
		await withModules(
			{
				"Point.es": point,
				"Sizes.es": `import {
	from host { terminal }
	from "./Point.es" {
		Point
		make
	}
}

implementation {
	protocol Sized {
		size() -> Integer
	}

	namespace PointSizes for Point is Sized {
		size() -> Integer {
			<- 2
		}
	}

	function measure<Item is Sized>(_ item: Item) -> Integer {
		<- item::size()
	}

	terminal::print(measure(make()))
}
`,
			},
			async (directory) => {
				expect(codesIn(directory, "Sizes.es")["Sizes.es"]).toEqual([])
				expect(await printedBy(directory, "Sizes.es")).toBe("2\n")
			},
		)
	})

	it("names the head's Module for an application of another Module's Type", async () => {
		await withModules(
			{
				"Box.es": `implementation {
	choice Box<Item> { Full { item: Item }, Empty }
}

export {
	Box
}
`,
				"Main.es": `import {
	from "./Box.es" { Box }
}

implementation {
	type Point = { x: Integer }

	namespace Boxes for Box<Point> is Printable {
		toString() -> String {
			<- "a box"
		}
	}
}
`,
			},
			(directory) => {
				let [orphan] = reportsOf(directory, "Main.es")["Main.es"]!

				expect(orphan?.code).toBe("orphan-conformance")
				expect(orphan?.labels[1]?.message).toBe(
					"Box is declared in ./Box.es",
				)
			},
		)
	})

	it("refuses a standard library Type for a standard library Protocol in a Program of one file", () => {
		let diagnostics = diagnosticsOf(`implementation {
	namespace Shouting for String is Printable {
		toString() -> String {
			<- @::uppercase()
		}
	}
}`)

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"orphan-conformance",
		])
		expect(diagnostics[0]?.helps).toEqual([
			"Wrap String in a Record or Choice of this Module, or drop 'is Printable' and keep its Methods as plain Methods.",
		])
		expect(diagnostics[0]?.notes).toEqual([
			"A conformance travels with its Type to every Module that uses it, so a Type has at most one for each Protocol.",
			"Only the standard library may make String conform to 'Printable', since it declares both.",
		])
	})

	it("lets a Program conform the Types it declares, a Record alias and a refinement included", () => {
		expect(
			codesOf(`implementation {
	type Point = { x: Integer }

	type Name = String where @::hasCharacters()

	choice Colour { Red, Green }

	namespace Points for Point is Comparable {
		compare(to other: Point) -> Ordering {
			<- @.x::compare(to other.x)
		}
	}

	namespace Names for Name is Equatable {
		is(_ other: Name) -> Boolean {
			<- true
		}
	}

	namespace Colours for Colour is Printable {}
}`),
		).toEqual([])
	})

	it("asks for an alias of a Record shape written in the 'for' clause", () => {
		let diagnostics = diagnosticsOf(`implementation {
	namespace Points for { x: Integer } is Printable {
		toString() -> String {
			<- "a point"
		}
	}
}`)

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"orphan-conformance",
		])
		expect(diagnostics[0]?.helps).toEqual([
			"Write 'type … = { x: Integer }' in this Module, and make the alias conform.",
		])
	})

	// An alias of the Union is no more this Module's than the Union, so the
	// remedy is a wrapper.
	it("refuses a Union that holds a member this Module does not declare", () => {
		let diagnostics = diagnosticsOf(`implementation {
	type Tag = { tag: String }

	type Either = Tag | Integer

	namespace Eithers for Either is Printable {
		toString() -> String {
			<- "either"
		}
	}
}`)

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"orphan-conformance",
		])
		expect(diagnostics[0]?.helps).toEqual([
			"Wrap Either in a Record or Choice of this Module, or drop 'is Printable' and keep its Methods as plain Methods.",
		])
		expect(diagnostics[0]?.notes[1]).toBe(
			"Only the standard library may make Either conform to 'Printable', since it declares the Protocol and Either holds a member this Module does not declare.",
		)
	})

	it("refuses a blanket conformance unless the Protocol is this Module's", () => {
		expect(
			codesOf(`implementation {
	namespace Anything<T> for T is Printable {
		toString() -> String {
			<- "anything"
		}
	}
}`),
		).toEqual(["orphan-conformance"])
		expect(
			codesOf(`implementation {
	protocol Named {
		name() -> String
	}

	namespace Anything<T> for T is Named {
		name() -> String {
			<- "anything"
		}
	}
}`),
		).toEqual([])
	})

	// `Shown` extends `Printable`, so the clause would give `Integer` a second
	// `Printable`. It is refused, and grants nothing, so no use of an Integer
	// meets two conformances.
	it("refuses a Protocol of this Module that extends a foreign one, and grants nothing", () => {
		let diagnostics = diagnosticsOf(`import {
	from host { terminal }
}

implementation {
	protocol Shown is Printable {
		shown() -> String
	}

	namespace Loud for Integer is Shown {
		toString() -> String {
			<- "loud"
		}

		shown() -> String {
			<- "loud"
		}
	}

	terminal::print(3)
}`)

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"orphan-conformance",
		])
		expect(diagnostics[0]?.notes[0]).toBe(
			"'Shown' extends 'Printable', so a conformance to it is one to 'Printable' as well.",
		)
		expect(diagnostics[0]?.helps).toEqual([
			"Wrap Integer in a Record or Choice of this Module, or drop 'is Shown' and keep its Methods as plain Methods.",
		])
	})

	// A Function Type belongs to no Module, so the Help names the alias the
	// Program declares for it already.
	it("names the alias a Program declares for a Function Type a bound asks about", () => {
		let diagnostics = diagnosticsOf(`implementation {
	type Run = (_ x: Integer) -> Integer

	function same<T is Equatable>(_ a: T, _ b: T) -> Boolean {
		<- a::is(b)
	}

	function double(_ x: Integer) -> Integer {
		<- x::multiply(with 2)
	}

	Terminal.inspect(same(double, double))
}`)

		expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			"unsatisfied-bound",
		])
		expect(diagnostics[0]?.helps).toEqual([
			"Declare a Namespace 'for Run is Equatable'.",
		])
	})
})
