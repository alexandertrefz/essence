import type { common } from "@essence-lang/interfaces"

import { matchesType } from "./algebra"

// An Integer fits wherever a Rational is declared, and the compiler converts
// it where it is admitted. See "Integers where a Rational is declared" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// Off while an Overload set is probed for a candidate that takes the Arguments
// as they stand, so a widening never beats an exact entry. A dispatch over a
// Union's members widens an Argument only as a whole, each branch on its own.
type WideningMode = "all" | "whole" | "none"

let wideningMode: WideningMode = "all"

export function wideningOn(): boolean {
	return wideningMode !== "none"
}

// What the admission cache keys a widening's answer by.
export function currentWideningMode(): WideningMode {
	return wideningMode
}

export function withoutWidening<Result>(work: () => Result): Result {
	return withWideningMode("none", work)
}

// Widens an Argument as a whole and nothing written inside one. A dispatch
// converts a whole Argument per branch, but it has no per-branch copy of a
// written List's items.
export function withWholeWidening<Result>(work: () => Result): Result {
	return withWideningMode(wideningMode === "none" ? "none" : "whole", work)
}

function withWideningMode<Result>(
	mode: WideningMode,
	work: () => Result,
): Result {
	let outer = wideningMode

	wideningMode = mode

	try {
		return work()
	} finally {
		wideningMode = outer
	}
}

// The Rational a whole Argument is admitted at in a dispatch, where
// `widenedIntegerType` answers nothing.
export function wholeWidenedIntegerType(
	expected: common.Type,
	actual: common.Type,
): common.RationalType | null {
	return wideningMode === "whole" ? integerWidenedTo(expected, actual) : null
}

// Whether a value of this Type is an Integer, a refinement of one included.
export function isIntegerKind(type: common.Type): boolean {
	let base = type

	while (base.kind === "Refinement") {
		base = base.base
	}

	return base.kind === "Integer"
}

// The Rational a value of `actual` is admitted at where `expected` is
// declared, or null where it fits as it stands or not at all. A Union widens
// only where no member takes the Integer as it is, so `Integer | Rational`
// keeps it an Integer.
export function widenedIntegerType(
	expected: common.Type,
	actual: common.Type,
): common.RationalType | null {
	return wideningMode === "all" ? integerWidenedTo(expected, actual) : null
}

function integerWidenedTo(
	expected: common.Type,
	actual: common.Type,
): common.RationalType | null {
	if (!isIntegerKind(actual)) {
		return null
	}

	if (expected.kind === "Rational") {
		return expected
	}

	if (
		expected.kind !== "Union" ||
		expected.types.some((member) => matchesType(member, actual))
	) {
		return null
	}

	let rational = expected.types.find((member) => member.kind === "Rational")

	return rational?.kind === "Rational" ? rational : null
}

// Whether a position could widen a part of what is written into it. That is
// a Rational, a Union holding one, or a List, Dictionary or Record with one
// inside.
export function wideningInside(type: common.Type): boolean {
	switch (type.kind) {
		case "Rational":
			return true
		case "Union":
			return type.types.some((member) => member.kind === "Rational")
		case "List":
			return wideningInside(type.itemType)
		case "Dictionary":
			return (
				wideningInside(type.keyType) || wideningInside(type.valueType)
			)
		case "Record":
			return Object.values(type.members).some(wideningInside)
		default:
			return false
	}
}
