import { describe, expect, it } from "bun:test"

import {
	nameOfKey,
	relativeIdentityKey,
	relativeKeyOf,
	testIdentityKey,
} from "../testing/identity"
import { shellWord } from "../testing/shell"

describe("The keys a runner reads off an event", () => {
	for (let name of ["adds", "km/h", "ends in a \\", "a\\/b", ""]) {
		for (let row of [null, 10]) {
			it(`reads ${JSON.stringify(name)} back, row ${row}`, () => {
				let identity = {
					modulePath: "/my files/A.es",
					suitePath: ["outer/in", "\\"],
					name,
				}
				let key = relativeKeyOf(testIdentityKey(identity, row))

				expect(key).toBe(relativeIdentityKey(identity, row))
				expect(nameOfKey(key, row)).toBe(name)
			})
		}
	}
})

describe("A word of a command", () => {
	it("stands bare where no shell reads anything into it", () => {
		expect(shellWord("src/Season.tests.es")).toBe("src/Season.tests.es")
	})

	it("takes double quotes where they are enough", () => {
		expect(shellWord("a winner's row")).toBe('"a winner\'s row"')
		expect(shellWord("*")).toBe('"*"')
		expect(shellWord("~")).toBe('"~"')
		expect(shellWord("")).toBe('""')
	})

	it("takes single quotes where a shell reads inside double ones", () => {
		expect(shellWord("costs $5")).toBe("'costs $5'")
		expect(shellWord("it's great!")).toBe("'it'\\''s great!'")
		expect(shellWord("a \\ b")).toBe("'a \\ b'")
	})

	it("spells what a reader could not see", () => {
		expect(shellWord("a\nb")).toBe("$'a\\012b'")
		expect(shellWord("'\u202E\\")).toBe("$'\\'\\342\\200\\256\\\\'")
	})
})
