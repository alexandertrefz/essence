import { describe, expect, it } from "bun:test"

import { enrich } from "@essence-lang/compiler/enricher"
import { parseWithDiagnostics } from "@essence-lang/compiler/parser"
import { InlayHintKind } from "vscode-languageserver/node"

import {
	findMeaningHints,
	inlayHintSettingsOf,
	type MeaningHintKind,
	meaningHintKinds,
} from "../meaningHints"
import { toLspInlayHint } from "../server"

const everything = new Set(meaningHintKinds)

function hintsOf(source: string, kinds: ReadonlySet<MeaningHintKind>) {
	let { program, diagnostics } = parseWithDiagnostics(source)
	let enriched = enrich(program, { tests: true })

	expect([...diagnostics, ...enriched.diagnostics]).toEqual([])

	return findMeaningHints(
		enriched.program,
		{
			start: { line: 1, column: 1 },
			end: { line: source.split("\n").length, column: 1 },
		},
		kinds,
	)
}

// The lines of an implementation as a reader sees them, each Hint in `⟨…⟩`.
function drawn(
	body: Array<string>,
	kinds: ReadonlySet<MeaningHintKind> = everything,
): Array<string> {
	let source = ["implementation {", ...body, "}"].join("\n")
	let lines = source.split("\n")

	// From the end of each line, so the columns before stay true.
	for (let { position, label } of hintsOf(source, kinds).sort(
		(a, b) => b.position.column - a.position.column,
	)) {
		let line = lines[position.line - 1]!

		lines[position.line - 1] =
			`${line.slice(0, position.column - 1)}⟨${label}⟩${line.slice(position.column - 1)}`
	}

	return lines.slice(1, -1)
}

describe("Hints for meaning", () => {
	describe("a lazy Argument", () => {
		it("should be marked where it computes something", () => {
			expect(
				drawn([
					'constant names = List.of(integersFrom 1, through 3)::map((n) { <- "{n}" })',
					'constant a = names::item(at 0)::value(defaultingTo "x"::append("y"))',
					'constant b = names::item(at 0)::value(defaultingTo "{a}!")',
					"constant c = true::and(1::isLessThan(2))",
				]).slice(1),
			).toEqual([
				'constant a = names::item(at 0)::value(defaultingTo ⟨lazy⟩"x"::append("y"))',
				'constant b = names::item(at 0)::value(defaultingTo ⟨lazy⟩"{a}!")',
				"constant c = true::and(⟨lazy⟩1::isLessThan(2))",
			])
		})

		it("should stay unmarked where nobody could tell", () => {
			let body = [
				"constant names = List.of(integersFrom 1, through 3)",
				"constant known = true",
				"constant a = names::item(at 0)::value(defaultingTo 0)",
				"constant b = names::item(at 0)::value(defaultingTo a)",
				"constant c = known::and(known)",
			]

			expect(drawn(body)).toEqual(body)
		})
	})

	describe("an Integer that becomes a Rational", () => {
		it("should be marked wherever one is declared", () => {
			expect(
				drawn([
					"function double(_ amount: Rational) -> Rational { <- amount::multiply(with 2) }",
					"constant count = 3",
					"constant price: Rational = 5",
					"constant prices: List<Rational> = [1, count, 2.5]",
					"constant total = double(count)",
				]).slice(2),
			).toEqual([
				"constant price: Rational = 5⟨→ Rational⟩",
				"constant prices: List<Rational> = [1⟨→ Rational⟩, count⟨→ Rational⟩, 2.5]",
				"constant total = double(count⟨→ Rational⟩)",
			])
		})

		it("should stay unmarked where the source wrote the Rational", () => {
			let body = [
				"constant half: Rational = 1/2",
				"constant whole: Rational = 5/1",
				"constant told: Rational = 5::toRational()",
				"constant either: Integer | Rational = 5",
			]

			expect(drawn(body)).toEqual(body)
		})
	})

	describe("a value put into an `any P`", () => {
		it("should be marked as an Argument and as an item", () => {
			expect(
				drawn([
					"protocol Shape { area() -> Integer }",
					"namespace Square for { side: Integer } is Shape { area() -> Integer { <- @.side } }",
					"function size(of shape: any Shape) -> Integer { <- shape::area() }",
					"constant small = size(of { side = 2 })",
					"constant shapes: List<any Shape> = [{ side = 1 }]",
				]).slice(3),
			).toEqual([
				"constant small = size(of { side = 2 }⟨→ any Shape⟩)",
				"constant shapes: List<any Shape> = [{ side = 1 }⟨→ any Shape⟩]",
			])
		})
	})

	describe("a name whose Type a condition narrowed", () => {
		it("should be marked at its first use in the branch", () => {
			expect(
				drawn([
					"function share(_ total: Integer, among people: Integer) -> Rational {",
					"if people::isNot(0) {",
					"constant each = total::divide(by people)",
					"<- each::add(total::divide(by people))",
					"}",
					"<- 0/1",
					"}",
				]),
			).toEqual([
				"function share(_ total: Integer, among people: Integer) -> Rational {",
				"if people::isNot(0) {",
				"constant each = total::divide(by people⟨: NonZeroInteger⟩)",
				"<- each::add(total::divide(by people))",
				"}",
				"<- 0/1",
				"}",
			])
		})

		it("should be marked after a guard that leaves", () => {
			expect(
				drawn([
					"function share(_ total: Integer, among people: Integer) -> Rational {",
					"if people::is(0) {",
					"<- 0/1",
					"}",
					"<- total::divide(by people)",
					"}",
				])[4],
			).toBe("<- total::divide(by people⟨: NonZeroInteger⟩)")
		})

		it("should be marked in a define and in a match", () => {
			expect(
				drawn([
					"function first(_ items: List<Integer>) -> Integer {",
					"<- define {",
					"as items::firstItem() if items::hasItems()",
					"as items::length() otherwise",
					"}",
					"}",
					"choice Light { Red, Amber { left: Integer } }",
					"function wait(_ light: Light) -> Rational {",
					"<- match light -> Rational {",
					"case #Amber({ left }) where left::isNot(0) { <- 1::divide(by left) }",
					"case _ { <- 0/1 }",
					"}",
					"}",
				]).filter((line) => line.includes("⟨")),
			).toEqual([
				"as items⟨: NonEmptyList<Integer>⟩::firstItem() if items::hasItems()",
				"case #Amber({ left }) where left::isNot(0) { <- 1::divide(by left⟨: NonZeroInteger⟩) }",
			])
		})

		it("should read a name of an inner body as its own", () => {
			let body = [
				"function outer(_ n: Integer) -> Integer {",
				"if n::isNot(0) {",
				'constant texts = ["a"]::map((n) { <- n::length() })',
				"<- texts::length()",
				"}",
				"<- n::length()",
				"}",
			]

			body[5] = "<- 1"
			expect(drawn(body)).toEqual(body)
		})

		it("should clip a long Type, and say all of it in the tooltip", () => {
			let cases = [
				"Monday",
				"Tuesday",
				"Wednesday",
				"Thursday",
				"Friday",
				"Saturday",
			]
			let [hint] = hintsOf(
				[
					"implementation {",
					`\tchoice Day { ${cases.join(", ")} }`,
					"\tfunction same(_ day: Day) -> Day { <- day }",
					"\tfunction next(_ day: Day) -> Day {",
					"\t\tif day::is(#Monday) { <- #Tuesday }",
					"\t\t<- same(day)",
					"\t}",
					"}",
				].join("\n"),
				new Set(["narrowedTypes"]),
			)

			expect(hint!.label).toEndWith("…")
			expect(hint!.label.length).toBeLessThanOrEqual(62)
			expect(hint!.tooltip).toContain("Day#Saturday")
			expect(hint!.tooltip).toEndWith("It is declared as Day.")
		})
	})

	it("should be made in a test's body, with the names around it", () => {
		let source = [
			"implementation {}",
			"",
			"tests {",
			"\tconstant held = 4",
			'\ttest "converts" {',
			"\t\tconstant price: Rational = held",
			"\t\texpect price::is(4/1)",
			"\t}",
			"}",
		].join("\n")

		expect(
			hintsOf(source, everything).map(({ position, label }) => [
				position.line,
				label,
			]),
		).toEqual([[6, "→ Rational"]])
	})

	it("should be left out by kind, and outside the lines asked for", () => {
		let body = [
			"constant price: Rational = 5",
			"constant sure = true::and(1::isLessThan(2))",
		]

		expect(drawn(body, new Set(["lazyArguments"]))).toEqual([
			body[0]!,
			"constant sure = true::and(⟨lazy⟩1::isLessThan(2))",
		])
		expect(drawn(body, new Set())).toEqual(body)

		let { program } = parseWithDiagnostics(
			["implementation {", ...body, "}"].join("\n"),
		)
		let line = { line: 3, column: 1 }

		expect(
			findMeaningHints(
				enrich(program).program,
				{ start: line, end: line },
				everything,
			).map(({ label }) => label),
		).toEqual(["lazy"])
	})

	it("should reach a client spaced, explained and with nothing to accept", () => {
		let [price, sure] = hintsOf(
			"implementation {\n\tconstant price: Rational = 5\n\tconstant sure = true::and(1::isLessThan(2))\n}",
			everything,
		).map((hint) =>
			toLspInlayHint(hint, { uri: "file:///a.es", version: 1 }),
		)

		expect(price).toEqual({
			position: { line: 1, character: 29 },
			label: "→ Rational",
			kind: InlayHintKind.Type,
			tooltip: "The Integer becomes a Rational here.",
			paddingLeft: true,
		})
		expect(sure).toEqual({
			position: { line: 2, character: 27 },
			label: "lazy",
			kind: InlayHintKind.Parameter,
			tooltip: "This argument runs only if the call needs it.",
			paddingRight: true,
		})
	})
})

describe("The settings of Inlay Hints", () => {
	it("should be on where a client has none", () => {
		for (let section of [null, undefined, {}]) {
			expect(inlayHintSettingsOf(section)).toEqual({
				enabled: true,
				meanings: everything,
			})
		}
	})

	it("should each turn off one kind", () => {
		expect(
			inlayHintSettingsOf({ enabled: false, lazyArguments: false }),
		).toEqual({
			enabled: false,
			meanings: new Set(
				meaningHintKinds.filter((kind) => kind !== "lazyArguments"),
			),
		})
	})
})
