import { describe, expect, it } from "bun:test"

import { findCompletions } from "../completion"
import { testHostCursor } from "../testHostCompletion"

// A test's `with { … }` names capabilities, which completion offers while
// the clause is being typed.

const workspace = { offers: [], namespaces: [], specifiers: [] }

function testOn(head: string): string {
	return [
		"implementation {",
		"\tconstant x = 1",
		"}",
		"",
		"tests {",
		`\t${head}`,
		"\t\trequire x == 1",
		"\t}",
		"}",
		"",
	].join("\n")
}

function offered(head: string, after: string) {
	let text = testOn(head)
	let column = head.indexOf(after) + after.length + 2

	return findCompletions(text, { line: 6, column }, undefined, workspace)
}

describe("Completion in a test's with clause", () => {
	it("offers each capability as a binding's start", () => {
		let entries = offered('test "a" with {  } {', "with { ")

		expect(entries.map((entry) => [entry.label, entry.detail])).toEqual([
			["clock", "Clock"],
			["files", "Files"],
			["http", "Http"],
			["random", "Randomness"],
			["terminal", "Terminal"],
			["timer", "Timer"],
		])
		expect(entries[0]?.insertText).toBe("clock = $0")
	})

	it("replaces the name being typed", () => {
		let entries = offered('test "a" with { ht } {', "with { ht")

		expect(entries[0]?.replaces).toEqual({
			start: { line: 6, column: 18 },
			end: { line: 6, column: 20 },
		})
	})

	it("leaves out a capability the clause binds already", () => {
		let entries = offered(
			'suite "a" with { timer = Timer.standard, ',
			"Timer.standard, ",
		)

		expect(entries.map((entry) => entry.label)).toEqual([
			"clock",
			"files",
			"http",
			"random",
			"terminal",
		])
	})

	it("offers a capability the Module defines, with the Type it writes", () => {
		let text = [
			"import {",
			"\tfrom host { storage: KeyValueStore }",
			"}",
			"",
			testOn('test "a" with {  } {'),
		].join("\n")
		let entries = findCompletions(
			text,
			{ line: 10, column: 19 },
			undefined,
			workspace,
		)

		expect(
			entries.map((entry) => [entry.label, entry.detail]),
		).toContainEqual(["storage", "KeyValueStore"])
	})

	it("answers nothing at a binding's value, or outside a test's head", () => {
		let lines = testOn('test "a" with { http = fa } {').split("\n")

		expect(testHostCursor(lines, { line: 6, column: 28 })).toBeNull()
		expect(
			testHostCursor(["constant r = with { "], { line: 1, column: 21 }),
		).toBeNull()
	})
})
