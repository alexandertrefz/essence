import { describe, expect, it } from "bun:test"

import {
	bar,
	columns,
	link,
	padEnd,
	padStart,
	spread,
	truncate,
	visibleLength,
	widest,
} from "../layout"
import { createPalette, createTheme, stripAnsi } from "../theme"

const palette = createPalette(createTheme(true, true))
const CLOSE = "\x1b]8;;\x1b\\"

// A link as a terminal that draws them receives it.
function linked(text: string): string {
	return link(
		{ hyperlinks: true },
		new URL("https://essence-lang.dev/docs"),
		text,
	)
}

describe("layout", () => {
	describe("measuring", () => {
		it("counts neither styles nor links", () => {
			expect(visibleLength("main.js")).toBe(7)
			expect(visibleLength(palette.failed("main.js"))).toBe(7)
			expect(visibleLength(linked("main.js"))).toBe(7)
			expect(visibleLength(palette.failed(linked("main.js")))).toBe(7)
			expect(visibleLength(linked(palette.failed("main.js")))).toBe(7)
		})

		// A terminal also takes a bell as the end of an OSC sequence.
		it("reads a link ended by a bell", () => {
			expect(
				visibleLength("\x1b]8;id=1;https://a.b\x07text\x1b]8;;\x07"),
			).toBe(4)
		})

		it("finds the widest text", () => {
			expect(widest([])).toBe(0)
			expect(widest(["a", linked("abc"), palette.failed("ab")])).toBe(3)
		})

		it("pads to a width, and never cuts", () => {
			expect(padEnd("ab", 4)).toBe("ab  ")
			expect(padStart("ab", 4)).toBe("  ab")
			expect(padEnd("abcdef", 4)).toBe("abcdef")
			expect(padStart("abcdef", 4)).toBe("abcdef")
			expect(padEnd(linked("ab"), 4)).toBe(`${linked("ab")}  `)
		})
	})

	describe("truncate", () => {
		it("leaves a text that fits alone", () => {
			expect(truncate("hello", 20)).toBe("hello")
			expect(truncate("hello", 5)).toBe("hello")
			expect(truncate(linked("hello"), 5)).toBe(linked("hello"))
		})

		it("ends a cut text in an ellipsis, within the width", () => {
			expect(truncate("abcdefghij", 5)).toBe("abcd…")
		})

		// A terminal with no known width reports zero columns, which must not
		// truncate every line.
		it("does not truncate when the width is unknown", () => {
			expect(truncate("hello", 0)).toBe("hello")
		})

		it("closes the style it cut", () => {
			expect(truncate(palette.failed("abcdefghij"), 5)).toBe(
				palette.failed("abcd…"),
			)
		})

		it("closes the link it cut, and keeps its address whole", () => {
			let cut = truncate(linked("abcdefghij"), 5)

			expect(cut).toBe(linked("abcd…"))
			expect(cut).toEndWith(CLOSE)
		})

		it("cuts between two pieces, and drops the words of the second", () => {
			let cut = truncate(`${linked("abcd")}${palette.failed("efgh")}`, 5)

			expect(stripAnsi(cut)).toBe("abcd…")
			expect(cut.startsWith(linked("abcd"))).toBe(true)
		})
	})

	describe("columns", () => {
		it("gives each column the width of its widest cell", () => {
			expect(
				columns([
					["read", "0.1 ms", "x"],
					["validate", "12 ms", "xx"],
				]),
			).toEqual(["read      0.1 ms  x", "validate  12 ms   xx"])
		})

		it("sets a column against its right edge", () => {
			expect(
				columns(
					[
						["a", "1 ms", "x"],
						["b", "100 ms", "y"],
					],
					{ alignEnd: [1] },
				),
			).toEqual(["a    1 ms  x", "b  100 ms  y"])
		})

		it("leaves no spaces at the end of a short row", () => {
			expect(
				columns([["long left"], ["a", "b"], ["a", ""]], { gap: 3 }),
			).toEqual(["long left", "a           b", "a"])
			expect(columns([])).toEqual([])
		})

		it("lines up styled and linked cells", () => {
			let lines = columns([
				[palette.typeable("a.es"), "1"],
				[linked("longer.es"), "2"],
			])

			expect(lines.map(stripAnsi)).toEqual([
				"a.es       1",
				"longer.es  2",
			])
		})
	})

	describe("spread", () => {
		it("sets the right part against the edge", () => {
			expect(spread("left", "right", 14)).toBe("left     right")
			expect(visibleLength(spread("left", linked("right"), 14))).toBe(14)
		})

		it("keeps both parts where they do not fit", () => {
			expect(spread("left", "right", 8)).toBe("left  right")
		})

		it("leaves a line without metadata alone", () => {
			expect(spread("left", "", 20)).toBe("left")
		})
	})

	describe("bar", () => {
		let unicode = createTheme(false, true)
		let ascii = createTheme(false, false)

		it("is exact to an eighth of a cell", () => {
			expect(bar(unicode, 1, 4)).toBe("████")
			expect(bar(unicode, 0.5, 4)).toBe("██")
			expect(bar(unicode, 1 / 32, 4)).toBe("▏")
			expect(bar(unicode, 7 / 32, 4)).toBe("▉")
			expect(bar(unicode, 13 / 32, 4)).toBe("█▋")
		})

		it("is exact to a cell in ASCII", () => {
			expect(bar(ascii, 1, 4)).toBe("####")
			expect(bar(ascii, 13 / 32, 4)).toBe("##")
			expect(bar(ascii, 1 / 32, 4)).toBe("")
		})

		it("stays between empty and full", () => {
			expect(bar(unicode, 2, 4)).toBe("████")
			expect(bar(unicode, -1, 4)).toBe("")
			expect(bar(unicode, 0 / 0, 4)).toBe("")
		})
	})

	describe("link", () => {
		let url = new URL("https://essence-lang.dev/a b")

		it("wraps the text in OSC 8 where the terminal draws links", () => {
			expect(link({ hyperlinks: true }, url, "docs")).toBe(
				`\x1b]8;;https://essence-lang.dev/a%20b\x1b\\docs${CLOSE}`,
			)
		})

		it("is the text alone anywhere else", () => {
			expect(link({ hyperlinks: false }, url, "docs")).toBe("docs")
			expect(link({ hyperlinks: true }, url, "")).toBe("")
		})
	})
})
