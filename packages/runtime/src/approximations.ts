import type { BigRational } from "./bigRational"
import { reduced } from "./bigRational"

// The Prelude's square roots and constants, as Rationals on a decimal grid.
// The exact forms live in `essence:irrational`. See "Approximate roots and
// constants" in DEVELOPMENT.md.

// The floor of the square root of a non-negative bigint, by Newton's method.
export function integerSquareRoot(value: bigint): bigint {
	if (value < 2n) {
		return value
	}

	// A power of two at or above the root, so the steps only go down.
	let guess = 1n << BigInt(Math.ceil(value.toString(2).length / 2))

	for (;;) {
		let next = (guess + value / guess) >> 1n

		if (next >= guess) {
			return guess
		}

		guess = next
	}
}

function exactRootOf(value: bigint): bigint | null {
	let root = integerSquareRoot(value)

	return root * root === value ? root : null
}

// The square root of a non-negative Rational. A ratio of two perfect squares
// answers its exact root. Any other answers the nearest step of the grid.
export function approximateSquareRoot(
	value: BigRational,
	places: bigint,
): BigRational {
	let { numerator, denominator } = reduced(value.numerator, value.denominator)
	let numeratorRoot = exactRootOf(numerator)
	let denominatorRoot = exactRootOf(denominator)

	if (numeratorRoot !== null && denominatorRoot !== null) {
		return reduced(numeratorRoot, denominatorRoot)
	}

	// √(n/d)·10^k is √(n·d·10^2k)/d. Its nearest whole number is the floor of
	// (2·√N + d) / 2d, and the floor of 2·√N may stand in for 2·√N there.
	let scale = 10n ** places
	let twiceRoot = integerSquareRoot(
		4n * numerator * denominator * scale * scale,
	)

	return reduced((twiceRoot + denominator) / (2n * denominator), scale)
}

// Digits kept past the grid, so the series' truncations never reach it.
const GUARD_DIGITS = 12n

// arctan(1/x) times `scale`, truncated, by its alternating series.
function arctangentOfReciprocal(x: bigint, scale: bigint): bigint {
	let square = x * x
	let power = scale / x
	let sum = power

	for (let term = 3n, sign = -1n; power !== 0n; term += 2n, sign = -sign) {
		power /= square
		sum += (sign * power) / term
	}

	return sum
}

// A value times `10^(places + GUARD_DIGITS)`, rounded to `places`.
function rounded(scaled: bigint, places: bigint): BigRational {
	let guard = 10n ** GUARD_DIGITS

	return reduced((scaled + guard / 2n) / guard, 10n ** places)
}

// π times the scale, by Machin's formula: π = 16·arctan(1/5) − 4·arctan(1/239).
function scaledPi(places: bigint): bigint {
	let scale = 10n ** (places + GUARD_DIGITS)

	return (
		16n * arctangentOfReciprocal(5n, scale) -
		4n * arctangentOfReciprocal(239n, scale)
	)
}

export function approximatePi(places: bigint): BigRational {
	return rounded(scaledPi(places), places)
}

export function approximateTau(places: bigint): BigRational {
	return rounded(2n * scaledPi(places), places)
}

// e times the scale, as the sum of 1/n!.
export function approximateE(places: bigint): BigRational {
	let scale = 10n ** (places + GUARD_DIGITS)
	let sum = 0n

	for (let term = scale, n = 1n; term !== 0n; n += 1n) {
		sum += term
		term /= n
	}

	return rounded(sum, places)
}

// (1 + √5) / 2. Times 10^k, its nearest whole number is the floor of
// (2·10^k + 2·√5·10^k + 2) / 4, and the floor of 2·√5·10^k may stand in.
export function approximateGoldenRatio(places: bigint): BigRational {
	let scale = 10n ** places
	let twiceRoot = integerSquareRoot(20n * scale * scale)

	return reduced((2n * scale + twiceRoot + 2n) / 4n, scale)
}
