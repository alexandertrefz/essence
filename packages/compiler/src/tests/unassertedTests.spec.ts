import { describe, expect, it } from "bun:test"

import { analyseSource } from "../analysis"

// A test that asserts nothing is refused. See "Tests that assert nothing" in
// packages/compiler/src/validator/DEVELOPMENT.md.

function codesOf(tests: string): Array<string> {
	return analyseSource(
		`implementation {\n\tconstant answer = 42\n}\n\ntests {\n${tests}\n}`,
		undefined,
		{ tests: true },
	).diagnostics.map((diagnostic) => diagnostic.code)
}

describe("Tests that assert nothing", () => {
	it("refuses a test without an 'expect' or a 'require'", () => {
		expect(
			codesOf(`
	test "reads the answer" {
		constant read = answer
	}`),
		).toEqual(["test-without-assertion"])
	})

	it("refuses one inside a suite, and a table test", () => {
		expect(
			codesOf(`
	suite "answers" {
		test "reads it" {
			constant _ = answer
		}

		test "reads {n}" across [1, 2] (n: Integer) {
			constant _ = n
		}
	}`),
		).toEqual(["test-without-assertion", "test-without-assertion"])
	})

	it("takes an assertion anywhere in the body", () => {
		expect(
			codesOf(`
	test "checks the answer where it is even" {
		if answer::isEven() {
			expect answer::is(42)
		}
	}

	test "takes the answer apart" {
		require answer::is(42)
	}`),
		).toEqual([])
	})

	it("leaves a benchmark and a skipped test alone", () => {
		expect(
			codesOf(`
	benchmark "reads the answer" {
		constant _ = answer
	}

	test "proves the answer" skipped "not written yet" {
	}`),
		).toEqual([])
	})
})
