import {
	approximateE,
	approximateGoldenRatio,
	approximatePi,
	approximateTau,
} from "./approximations"
import type { BigRational } from "./bigRational"
import type { IntegerType } from "./Integer"
import type { OrderingType } from "./Ordering"
import { equal, greater, less } from "./Ordering"
import type { RationalType } from "./Rational"
import { createRational } from "./Rational"
import { typeKeySymbol } from "./type"

// Every other Method of `Number` is written in Essence in `Number.es`.

export type NumberType = IntegerType | RationalType

// #region Constants

// Each answers on a decimal grid. See "Approximate roots and constants" in
// DEVELOPMENT.md.

function rationalOf(value: BigRational): RationalType {
	return createRational(value.numerator, value.denominator)
}

export function pi(places: IntegerType): RationalType {
	return rationalOf(approximatePi(BigInt(places.value)))
}

export function tau(places: IntegerType): RationalType {
	return rationalOf(approximateTau(BigInt(places.value)))
}

export function e(places: IntegerType): RationalType {
	return rationalOf(approximateE(BigInt(places.value)))
}

export function goldenRatio(places: IntegerType): RationalType {
	return rationalOf(approximateGoldenRatio(BigInt(places.value)))
}

// #endregion

// #region Ordering

// The parts `compare` cross-multiplies. Every denominator is positive, so the
// products order as the values do.
function numeratorOf(number: NumberType): bigint {
	if (number[typeKeySymbol] === "Integer") {
		return BigInt(number.value)
	} else {
		return number.numerator
	}
}

function denominatorOf(number: NumberType): bigint {
	if (number[typeKeySymbol] === "Integer") {
		return 1n
	} else {
		return number.denominator
	}
}

// Compares by value across the members, so the Integer `1` and the Rational
// `1/1` are one Number.
export function compare(number: NumberType, other: NumberType): OrderingType {
	let lhs = numeratorOf(number) * denominatorOf(other)
	let rhs = numeratorOf(other) * denominatorOf(number)

	if (lhs < rhs) {
		return less
	} else if (lhs === rhs) {
		return equal
	} else {
		return greater
	}
}

// #endregion
