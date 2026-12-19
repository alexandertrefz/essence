import { describe, expect, it } from "bun:test"

import { enrichDocument, parseDocument } from "../documents"
import { listTests, mayContain, type NamePiece } from "../testing/manifest"

// What a test's name is read as without running it. `testList.spec.ts` in the CLI holds
// the same names to those of a run.

function piecesIn(tests: string, implementation = ""): Array<unknown> {
	let source = `implementation {\n${implementation}\n}\n\ntests {\n${tests}\n}\n`
	let parsed = parseDocument(source, "/Names.es")
	let enriched = enrichDocument(parsed.program, "/Names.es", {
		tests: true,
		source,
	})

	expect([...parsed.diagnostics, ...enriched.diagnostics]).toEqual([])

	return listTests(enriched.program).tests.map(({ name, pieces }) =>
		pieces === null
			? name
			: pieces.every((piece) => typeof piece === "string")
				? pieces.join("")
				: pieces,
	)
}

const body = "{ expect true }"

describe("The names that a source decides", () => {
	it("fills in every literal as its own `toString` writes it", () => {
		expect(
			piecesIn(
				`	test "{n} {r} {t} {b} {c}" across [
		{ n = 1_000, r = 4/2, t = "a{"b"}", b = true, c = #Red },
		{ n = 0, r = -0.75, t = "c", b = false, c = #Blue },
	] ({ n, r, t, b, c }: { n: Integer, r: Rational, t: String, b: Boolean, c: Colour }) ${body}`,
				`	choice Colour { Red, Blue }

	namespace Colour for Colour is Printable {}`,
			),
		).toEqual([
			["1000 2 ", { hole: "text" }, " true Red"],
			"0 -3/4 c false Blue",
		])
	})

	it("reads Constants, and forgets one that is shadowed", () => {
		expect(
			piecesIn(
				`	test "a {limit}" ${body}

	constant deep = { one = { two = limit } }

	test "b {deep.one.two}" ${body}

	suite "inner" {
		constant limit = "near"

		test "c {limit}" ${body}

		suite "innermost" {
			variable limit = 3

			test "d {limit}" ${body}
		}
	}

	test "e {limit}" ${body}

	test "f {limit}" across ["row"] (limit: String) ${body}`,
				"	constant limit = 12",
			),
		).toEqual([
			"a 12",
			"b 12",
			"c near",
			["d ", { hole: "number" }],
			"e 12",
			"f row",
		])
	})

	it("leaves what only the program knows", () => {
		expect(
			piecesIn(
				`	test "a {row}" across [#Yes] (row: Loud) ${body}

	test "b {row::add(1)}" across [1] (row: Integer) ${body}

	test "c {[1, 2]}" ${body}

	test "plain {\\{}" ${body}`.replace("{\\{}", "\\{x}"),
				`	choice Loud { Yes, No }

	namespace Loud for Loud is Printable {
		toString() -> String {
			<- "loud!"
		}
	}`,
			),
		).toEqual([
			["a ", { hole: "text" }],
			["b ", { hole: "number" }],
			["c ", { hole: "text" }],
			"plain {x}",
		])
	})
})

describe("Whether a name with a hole may contain a text", () => {
	let number: NamePiece = { hole: "number" }
	let text: NamePiece = { hole: "text" }

	for (let [pieces, filter, may] of [
		[["sum ", number], "sum", true],
		[["sum ", number], "sum 42", true],
		[["sum ", number], "m -3/4", true],
		[["sum ", number], "sum x", false],
		[["sum ", number], "42 is", false],
		[["sum ", number, " is"], "42 is", true],
		[["sum ", number, " is"], "sum  is", true],
		[["sum ", number, " is"], "is 4", false],
		[[number, number], "12", true],
		[["a", text, "b"], "anything at all", true],
		[["a", text, "b"], "", true],
		[["plain"], "lai", true],
		[["plain"], "plains", false],
		[["👍 ", number], "👍 1", true],
	] as Array<[Array<NamePiece>, string, boolean]>) {
		it(`says ${may} for ${JSON.stringify(filter)} in ${JSON.stringify(pieces)}`, () => {
			expect(mayContain(pieces, filter)).toBe(may)
		})
	}
})
