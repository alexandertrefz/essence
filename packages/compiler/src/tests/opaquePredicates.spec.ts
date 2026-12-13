import { describe, expect, it } from "bun:test"

import { analyseSource } from "../analysis"

// A refinement's leaf whose Method is written in no canonical form is related
// to no other question.
//
// See "Opaque predicates" in packages/compiler/src/enricher/DEVELOPMENT.md.

function opaqueLeaves(declarations: string): Array<string> {
	return analyseSource(`implementation {\n${declarations}\n}`)
		.diagnostics.filter(
			(diagnostic) => diagnostic.code === "opaque-predicate",
		)
		.map((diagnostic) => diagnostic.message)
}

describe("Opaque predicates", () => {
	it("notes a leaf whose Method computes its answer", () => {
		expect(
			opaqueLeaves(`
	namespace Words for String {
		isShort() -> Boolean {
			<- @::length()::isLessThan(5)
		}
	}

	type Short = String where @::isShort()`),
		).toEqual(["'isShort' is related to no other question"])
	})

	it("notes an 'if' that spells a call, which is no canonical form", () => {
		expect(
			opaqueLeaves(`
	namespace Counts for Integer {
		isSmall() -> Boolean {
			if @::isLessThan(10) {
				<- true
			} else {
				<- false
			}
		}
	}

	type Small = Integer where @::isSmall()`),
		).toEqual(["'isSmall' is related to no other question"])
	})

	it("relates a canonical alias, an alias of an opaque Method included", () => {
		expect(
			opaqueLeaves(`
	namespace Words for String {
		isShort() -> Boolean {
			<- @::length()::isLessThan(5)
		}

		isTiny() -> Boolean {
			<- @::isShort()
		}

		isFilled() -> Boolean {
			<- @::isEmpty()::negate()
		}
	}

	type Tiny = String where @::isTiny()
	type Filled = String where @::isFilled()`),
		).toEqual([])
	})

	it("relates the standard library's own questions and the base's ordering", () => {
		expect(
			opaqueLeaves(`
	type Letter = String where @::isOneCharacter()
	type Small = Integer where @::isLessThan(5/2)
	type Even = Integer where @::isEven()`),
		).toEqual([])
	})
})
