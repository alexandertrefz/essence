import type { AlgebraicType } from "./Algebraic"
import { dividedInto, squareRootOfRational } from "./Algebraic"
import { bigRationalOf } from "./bigRational"
import type { IntegerType } from "./Integer"
import { createInteger } from "./Integer"
import type { OptionalType } from "./Optional"
import { createValue } from "./Optional"
import type { RationalType } from "./Rational"
import { typeKeySymbol } from "./type"

// The `Exact` Namespace of `essence:irrational`: a Number kept exact against
// an irrational. `Irrational.es` writes the rest in Essence.

type NumberType = IntegerType | RationalType

export function exactSquareRoot__overload$1(
	number: NumberType,
): OptionalType<NumberType | AlgebraicType> {
	const root = squareRootOfRational(bigRationalOf(number))

	// A negative has no real root.
	if (root[typeKeySymbol] === "Optional#Empty") {
		return root
	}

	const value = root.item

	// A whole number's exact root, when it has one, is whole.
	if (
		number[typeKeySymbol] === "Integer" &&
		value[typeKeySymbol] === "Rational"
	) {
		return createValue(createInteger(value.numerator))
	}

	return createValue(value)
}

export function divide(
	number: NumberType,
	algebraic: AlgebraicType,
): AlgebraicType | RationalType {
	return dividedInto(algebraic, number)
}
