import { describe, expect, test } from "bun:test"

import {
	approximateE,
	approximateGoldenRatio,
	approximatePi,
	approximateSquareRoot,
	approximateTau,
	integerSquareRoot,
} from "../approximations"
import type { BigRational } from "../bigRational"

// Sixty places of each value, from published tables.
const references = {
	pi: "3.141592653589793238462643383279502884197169399375105820974944",
	tau: "6.283185307179586476925286766559005768394338798750211641949889",
	e: "2.718281828459045235360287471352662497757247093699959574966967",
	goldenRatio:
		"1.618033988749894848204586834365638117720309179805762862135448",
	rootTwo: "1.414213562373095048801688724209698078569671875376948073176679",
}

// A reference rounded half up to `places`. None of the values is rational,
// so none sits on a half step.
function roundedReference(reference: string, places: number): string {
	let [whole, fraction] = reference.split(".") as [string, string]
	let kept = BigInt(whole + fraction.slice(0, places))

	if (Number(fraction[places]) >= 5) {
		kept += 1n
	}

	return written(kept, places)
}

function written(scaled: bigint, places: number): string {
	let text = scaled.toString().padStart(places + 1, "0")

	if (places === 0) {
		return text
	}

	return `${text.slice(0, -places)}.${text.slice(-places)}`
}

// A grid value written with exactly `places` decimals.
function decimals(value: BigRational, places: number): string {
	let scale = 10n ** BigInt(places)

	expect((value.numerator * scale) % value.denominator).toBe(0n)

	return written((value.numerator * scale) / value.denominator, places)
}

const rootTwo = (places: bigint) =>
	approximateSquareRoot({ numerator: 2n, denominator: 1n }, places)

describe("the approximate constants and roots", () => {
	let cases: Array<
		[keyof typeof references, (places: bigint) => BigRational]
	> = [
		["pi", approximatePi],
		["tau", approximateTau],
		["e", approximateE],
		["goldenRatio", approximateGoldenRatio],
		["rootTwo", rootTwo],
	]

	for (let [name, approximate] of cases) {
		test(`${name} is the nearest grid step at every count of places`, () => {
			for (let places = 0; places <= 55; places += 1) {
				expect(decimals(approximate(BigInt(places)), places)).toBe(
					roundedReference(references[name], places),
				)
			}
		})
	}

	test("a thousand places of π end where the table does", () => {
		let digits = decimals(approximatePi(1000n), 1000)

		expect(digits.slice(0, 22)).toBe("3.14159265358979323846")
		// Places 991 to 1000 of π are 2164201989, and place 1001 is 3.
		expect(digits.slice(-10)).toBe("2164201989")
	})
})

describe("approximateSquareRoot", () => {
	test("a ratio of two perfect squares answers its exact root", () => {
		expect(
			approximateSquareRoot({ numerator: 9n, denominator: 1n }, 0n),
		).toEqual({ numerator: 3n, denominator: 1n })
		expect(
			approximateSquareRoot({ numerator: 9n, denominator: 4n }, 0n),
		).toEqual({ numerator: 3n, denominator: 2n })
		expect(
			approximateSquareRoot({ numerator: 18n, denominator: 8n }, 3n),
		).toEqual({ numerator: 3n, denominator: 2n })
		expect(
			approximateSquareRoot({ numerator: 0n, denominator: 1n }, 5n),
		).toEqual({ numerator: 0n, denominator: 1n })
	})

	test("any other root rounds to the nearest step", () => {
		// √3 is 1.732…, √(1/3) is 0.57735…, √(10^40 + 1) is 10^20 + 5·10^-21.
		expect(
			decimals(
				approximateSquareRoot({ numerator: 3n, denominator: 1n }, 0n),
				0,
			),
		).toBe("2")
		expect(
			decimals(
				approximateSquareRoot({ numerator: 1n, denominator: 3n }, 4n),
				4,
			),
		).toBe("0.5774")
		expect(
			approximateSquareRoot(
				{ numerator: 10n ** 40n + 1n, denominator: 1n },
				20n,
			),
		).toEqual({ numerator: 10n ** 20n, denominator: 1n })
	})
})

describe("integerSquareRoot", () => {
	test("is the floor of the root", () => {
		for (let value = 0n; value <= 2000n; value += 1n) {
			let root = integerSquareRoot(value)

			expect(root * root <= value).toBe(true)
			expect((root + 1n) * (root + 1n) > value).toBe(true)
		}

		let big = 12345678901234567890123n

		expect(integerSquareRoot(big * big)).toBe(big)
		expect(integerSquareRoot(big * big - 1n)).toBe(big - 1n)
	})
})
