import { describe, expect, it } from "bun:test"

import { keysIn } from "../keyInput"
import { cellsOf } from "../layout"
import { LinePrompt } from "../linePrompt"
import { createReadingTime } from "../readingTime"
import type { ReportContext } from "../report"
import { createTerminal } from "../terminal"
import { renderFilters, renderRunReason, renderTestKeys } from "../testStatus"
import { createPalette, createTheme } from "../theme"

const theme = createTheme(false, true)
const plain = createTheme(false, false)

function contextOf(width = 80, drawn = theme): ReportContext {
	return {
		terminal: { ...createTerminal(), width },
		theme: drawn,
		palette: createPalette(drawn),
		hyperlinks: false,
		locationTarget: () => null,
		verbose: false,
		quiet: false,
		diagnostics: "full",
	}
}

describe("the keys in what a terminal sends", () => {
	it("are the text and the keys around it", () => {
		expect(keysIn("a draw\r")).toEqual([
			{ name: "text", text: "a draw" },
			{ name: "enter" },
		])
		expect(keysIn("漢👍\x7f\x17\x15")).toEqual([
			{ name: "text", text: "漢👍" },
			{ name: "erase", what: "character" },
			{ name: "erase", what: "word" },
			{ name: "erase", what: "line" },
		])
		expect(keysIn("\x03\x1a")).toEqual([
			{ name: "interrupt" },
			{ name: "suspend" },
		])
	})

	it("leave out the keys that are a sequence, and keep Escape", () => {
		// The arrows, Delete, F1, Alt+b, and a pasted text as some terminals mark it.
		expect(keysIn("\x1b[A\x1b[3~\x1bOP\x1bb")).toEqual([])
		// The text on either side was not typed as one.
		expect(keysIn("a\x1b[Ab")).toEqual([
			{ name: "text", text: "a" },
			{ name: "text", text: "b" },
		])
		expect(keysIn("\x1b[200~a b\x1b[201~")).toEqual([
			{ name: "text", text: "a b" },
		])
		expect(keysIn("\x1b")).toEqual([{ name: "escape" }])
		expect(keysIn("\x1b\x1b")).toEqual([
			{ name: "escape" },
			{ name: "escape" },
		])
		expect(keysIn("a\tb\x00")).toEqual([
			{ name: "text", text: "a" },
			{ name: "text", text: "b" },
		])
	})
})

describe("the time to read a report", () => {
	// Turns that the spec lets pass by hand.
	function startReading() {
		let turns: Array<() => void> = []
		let reading = createReadingTime((then) => {
			turns.push(then)

			return () => {
				turns = turns.filter((each) => each !== then)
			}
		})

		return {
			reading,
			pass: (count: number) => {
				for (let turn = 0; turn < count; turn += 1) {
					turns.shift()?.()
				}
			},
			waiting: () => turns.length,
		}
	}

	it("has not passed before the first report, nor right after one", () => {
		let { pass, reading, waiting } = startReading()

		expect(reading.hasPassed).toBe(false)
		reading.restart()
		pass(24)
		expect(reading.hasPassed).toBe(false)
		pass(1)
		expect(reading.hasPassed).toBe(true)
		// Nothing goes on counting in a session that waits.
		expect(waiting()).toBe(0)
	})

	it("starts again with each report, and each time a key asks", () => {
		let { pass, reading, waiting } = startReading()

		reading.restart()
		pass(24)
		reading.restart()
		expect(waiting()).toBe(1)
		pass(24)
		expect(reading.hasPassed).toBe(false)
		pass(1)
		expect(reading.hasPassed).toBe(true)
		reading.restart()
		expect(reading.hasPassed).toBe(false)
		reading.stop()
		expect(waiting()).toBe(0)
	})

	it("does not pass while the thread is busy", async () => {
		let reading = createReadingTime()
		let until = performance.now() + 600

		reading.restart()

		while (performance.now() < until) {}

		// One turn, in which the keys that waited are handed over.
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(reading.hasPassed).toBe(false)
		reading.stop()
	})
})

describe("a line that is typed", () => {
	const typed = (start: string, ...input: Array<string>): LinePrompt => {
		let line = new LinePrompt("test name contains", start)

		for (let key of input.flatMap(keysIn)) {
			expect(line.take(key)).toBeUndefined()
		}

		return line
	}
	const shown = (line: LinePrompt, width = 80, drawn = theme): string =>
		line.render(drawn, createPalette(drawn), width, "esc cancel")

	it("takes back whole characters, words and everything", () => {
		for (let [input, left] of [
			["e\u0301\x7f", ""],
			["a👩‍🚀\x7f", "a"],
			["a draw  \x17", "a "],
			["a draw\x15b", "b"],
			["\x7f", ""],
		]) {
			expect(typed("", input!).take({ name: "enter" })).toBe(left!)
		}
	})

	it("starts with the text that holds, and can be given up", () => {
		expect(shown(typed("a draw"))).toBe(
			"  test name contains: a draw_  esc cancel",
		)
		expect(typed("a draw").take({ name: "escape" })).toBeNull()
	})

	it("never takes more than a row", () => {
		let texts = [
			"",
			"short",
			"漢字".repeat(30),
			"👩‍🚀".repeat(12),
			"a b ".repeat(40),
		]

		for (let text of texts) {
			for (let width = 24; width < 90; width += 1) {
				expect(cellsOf(shown(typed(text), width))).toBeLessThanOrEqual(
					width,
				)
			}
		}

		expect(shown(typed("a name of some length"), 32)).toBe(
			"  test name contains: …e length_",
		)
		expect(shown(typed("a name of some length"), 32, plain)).toBe(
			"  test name contains: <e length_",
		)
	})
})

describe("what stands under the report", () => {
	it("says why a run was", () => {
		let reasonOf = (
			reason: Parameters<typeof renderRunReason>[0],
			ran = 2,
			total = 4,
		) => renderRunReason(reason, { ran, total }, contextOf())

		expect(reasonOf({ kind: "start" })).toBe("ran 4 files")
		expect(reasonOf({ kind: "again" }, 1, 1)).toBe("re-ran 1 file")
		expect(reasonOf({ kind: "filter" }, 0, 0)).toBe("the filter changed")
		expect(reasonOf({ kind: "changed", changed: ["Standings.es"] })).toBe(
			"re-ran 2 of 4: Standings.es changed",
		)
		expect(
			reasonOf({ kind: "changed", changed: ["A.es", "B.es", "C.es"] }, 0),
		).toBe("A.es and 2 more changed")
		expect(reasonOf({ kind: "removed", removed: ["A.es", "B.es"] })).toBe(
			"A.es and B.es are gone",
		)
		expect(reasonOf({ kind: "failures", tests: 1 })).toBe(
			"re-ran 1 failed test",
		)
		expect(
			reasonOf({ kind: "recorded", snapshots: 2, files: ["Table.es"] }),
		).toBe("recorded 2 snapshots of Table.es")
		expect(reasonOf({ kind: "recorded", snapshots: 0, files: [] })).toBe(
			"no snapshot was recorded",
		)
	})

	it("drops whole keys where a window is narrow, and quitting last", () => {
		let keys = (width: number) =>
			renderTestKeys({ failed: 1, differing: 1 }, contextOf(width))

		expect(keys(80)).toBe(
			"  f failed · u update · t test · p file · r re-run · c clear · q quit",
		)
		expect(keys(60)).toBe(
			"  f failed · u update · t test · p file · r re-run · q quit",
		)
		expect(keys(40)).toBe("  f failed · u update · t test · q quit")
		expect(keys(20)).toBe("  f failed · q quit")
		expect(
			renderTestKeys({ failed: 0, differing: 0 }, contextOf(60, plain)),
		).toBe("  t test * p file * r re-run * c clear * q quit")
	})

	it("spells what a filter holds that acts on a terminal", () => {
		expect(
			renderFilters(
				{ file: null, test: "a\u001B[2Kb" },
				contextOf(),
				true,
			),
		).toBe('  only tests "a\\u{1B}[2Kb"  esc show all')
		expect(
			renderFilters({ file: "lib", test: null }, contextOf(), false),
		).toBe('  only files "lib"')
	})
})
