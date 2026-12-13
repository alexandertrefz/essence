import type { AlgebraicType } from "./Algebraic"
import { compare as compareAlgebraicTo } from "./Algebraic"
import type { IntegerType } from "./Integer"
import type { OrderingType } from "./Ordering"
import { equal, greater, less } from "./Ordering"
import type { RationalType } from "./Rational"
import type { TranscendentalType } from "./Transcendental"
import { compareTranscendentals, signRelativeTo } from "./Transcendental"
import { typeKeySymbol } from "./type"

// The `Real` Namespace of `essence:irrational`: the ordering across every
// kind. `Irrational.es` writes the rest in Essence.

// #region Ordering across the kinds

type RealType = IntegerType | RationalType | AlgebraicType | TranscendentalType

type RationalKind = IntegerType | RationalType

// The parts `compare` cross-multiplies. Every denominator is positive, so the
// products order as the values do.
function numeratorOf(number: RationalKind): bigint {
	if (number[typeKeySymbol] === "Integer") {
		return BigInt(number.value)
	} else {
		return number.numerator
	}
}

function denominatorOf(number: RationalKind): bigint {
	if (number[typeKeySymbol] === "Integer") {
		return 1n
	} else {
		return number.denominator
	}
}

// Compares by value across the members, so the Integer `1` and the Rational
// `1/1` are one Number. Only a Transcendental over several bases can reach the
// precision cutoff. See "Deciding a Transcendental's sign" in DEVELOPMENT.md.
export function compare(number: RealType, other: RealType): OrderingType {
	const numberKind = number[typeKeySymbol]
	const otherKind = other[typeKeySymbol]

	if (numberKind === "Transcendental") {
		if (otherKind === "Transcendental") {
			return compareTranscendentals(
				number as TranscendentalType,
				other as TranscendentalType,
			)
		}

		return signRelativeTo(
			number as TranscendentalType,
			other as RationalKind | AlgebraicType,
		) < 0n
			? less
			: greater
	}

	if (otherKind === "Transcendental") {
		return signRelativeTo(
			other as TranscendentalType,
			number as RationalKind | AlgebraicType,
		) < 0n
			? greater
			: less
	}

	if (numberKind === "Algebraic") {
		return compareAlgebraicTo(
			number as AlgebraicType,
			other as RationalKind | AlgebraicType,
		)
	}

	if (otherKind === "Algebraic") {
		const inverted = compareAlgebraicTo(
			other as AlgebraicType,
			number as RationalKind,
		)

		if (inverted === less) {
			return greater
		} else if (inverted === greater) {
			return less
		}

		return equal
	}

	let lhs =
		numeratorOf(number as RationalKind) *
		denominatorOf(other as RationalKind)
	let rhs =
		numeratorOf(other as RationalKind) *
		denominatorOf(number as RationalKind)

	if (lhs < rhs) {
		return less
	} else if (lhs === rhs) {
		return equal
	} else {
		return greater
	}
}

// #endregion
