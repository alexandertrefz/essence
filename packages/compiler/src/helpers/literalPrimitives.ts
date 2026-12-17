import type { BigRational } from "@essence-lang/runtime/bigRational"
import {
	addRationals,
	multiplyRationals,
	reduced,
	subtractRationals,
} from "@essence-lang/runtime/bigRational"

// The standard library's primitives, carried out on literals at compile time.
// Refinement admission and `fold-constants` both answer through here, and
// `primitiveEvaluation.spec.ts` holds it to the runtime. See "Primitives on
// literals" in DEVELOPMENT.md.

// A Rational holds the parts `Rational.createRational` stores. The sign is on
// the numerator and zero is `0/1`. Otherwise the parts stay as written, so
// `4/2` stays 4 over 2.
export type Literal =
	| { kind: "Integer"; value: bigint }
	| { kind: "Rational"; numerator: bigint; denominator: bigint }
	| { kind: "String"; value: string }
	| { kind: "Boolean"; value: boolean }

type RationalLiteral = Extract<Literal, { kind: "Rational" }>

// Plain digits only, as the rewriter emits them. Any other spelling is
// refused.
const decimalDigits = /^-?[0-9]+$/

export function integerLiteral(digits: string): Literal | null {
	return decimalDigits.test(digits)
		? { kind: "Integer", value: BigInt(digits) }
		: null
}

// A zero denominator is no Rational, and the Validator reports it.
export function rationalLiteral(
	numerator: string,
	denominator: string,
): RationalLiteral | null {
	if (!decimalDigits.test(numerator) || !decimalDigits.test(denominator)) {
		return null
	}

	let parts = storedRational(BigInt(numerator), BigInt(denominator))

	return parts.denominator === 0n ? null : { kind: "Rational", ...parts }
}

// What `Rational.createRational` makes of two bigints.
function storedRational(numerator: bigint, denominator: bigint): BigRational {
	if (denominator < 0n) {
		numerator = -numerator
		denominator = -denominator
	}

	if (numerator === 0n && denominator !== 0n) {
		denominator = 1n
	}

	return { numerator, denominator }
}

// The answer of `Namespace::method` applied to these operands, the receiver
// first, or null where it is not carried out here. A refinement's Method is
// asked under its base's Namespace.
export function evaluatePrimitive(
	namespaceName: string,
	methodName: string,
	operands: ReadonlyArray<Literal>,
): Literal | null {
	switch (namespaceName) {
		case "Integer":
		case "Rational":
		case "Number":
			return evaluateNumeric(methodName, operands)
		case "String":
			return evaluateString(methodName, operands)
		// `Boolean::toString` spells out its two answers.
		case "Boolean": {
			let [value] = operands

			return methodName === "toString" &&
				operands.length === 1 &&
				value?.kind === "Boolean"
				? { kind: "String", value: value.value ? "true" : "false" }
				: null
		}
		default:
			return null
	}
}

// Comparisons read either kind of number, since the standard library compares
// Integers and Rationals by value. Arithmetic keeps to one kind, as each
// Namespace's own Methods do.
function evaluateNumeric(
	methodName: string,
	operands: ReadonlyArray<Literal>,
): Literal | null {
	let comparison = COMPARISONS.get(methodName)

	if (comparison !== undefined) {
		let [value, other] = operands.map(exactOf)

		return operands.length === 2 && value != null && other != null
			? booleanLiteral(comparison(compareExact(value, other)))
			: null
	}

	if (operands.length === 1) {
		return evaluateUnary(methodName, operands[0]!)
	}

	if (methodName === "isBetween") {
		return evaluateIsBetween(operands)
	}

	let [left, right] = operands

	if (operands.length !== 2 || left === undefined || right === undefined) {
		return null
	}

	if (left.kind === "Integer" && right.kind === "Integer") {
		let answer = INTEGER_ARITHMETIC.get(methodName)?.(
			left.value,
			right.value,
		)

		return answer === undefined ? null : { kind: "Integer", value: answer }
	}

	if (left.kind === "Rational" && right.kind === "Rational") {
		let operation = RATIONAL_ARITHMETIC.get(methodName)

		return operation === undefined
			? null
			: rationalAnswer(operation(lowest(left), lowest(right)))
	}

	return null
}

// Maps, so a name such as `toString` finds no inherited entry.
const COMPARISONS = new Map<string, (ordering: number) => boolean>([
	["is", (ordering) => ordering === 0],
	["isNot", (ordering) => ordering !== 0],
	["isLessThan", (ordering) => ordering < 0],
	["isGreaterThan", (ordering) => ordering > 0],
	["isLessThanOrEqualTo", (ordering) => ordering <= 0],
	["isGreaterThanOrEqualTo", (ordering) => ordering >= 0],
])

const INTEGER_ARITHMETIC = new Map<
	string,
	(left: bigint, right: bigint) => bigint
>([
	["add", (left, right) => left + right],
	["subtract", (left, right) => left - right],
	["multiply", (left, right) => left * right],
])

// Through the functions the natives call, so there is one definition of
// Rational arithmetic.
const RATIONAL_ARITHMETIC = new Map<
	string,
	(left: BigRational, right: BigRational) => BigRational
>([
	["add", addRationals],
	["subtract", subtractRationals],
	["multiply", multiplyRationals],
])

function evaluateUnary(methodName: string, value: Literal): Literal | null {
	if (value.kind === "Integer") {
		switch (methodName) {
			case "negate":
				return { kind: "Integer", value: -value.value }
			case "absolute":
				return {
					kind: "Integer",
					value: value.value < 0n ? -value.value : value.value,
				}
			// `-3 % 2` is `-1` in JavaScript, so evenness asks for a zero
			// remainder, as Integer writes it.
			case "isEven":
				return booleanLiteral(value.value % 2n === 0n)
			// A bigint's own decimal spelling.
			case "toString":
				return { kind: "String", value: value.value.toString() }
			default:
				return null
		}
	}

	if (value.kind === "Rational") {
		switch (methodName) {
			// `Rational::negate` is an Essence body, followed exactly: it goes
			// through the lowest-terms parts.
			case "negate":
				return negated(value)
			// `absolute` answers a non-negative Rational itself, keeping `4/2`
			// as 4 over 2.
			case "absolute":
				return value.numerator >= 0n ? value : negated(value)
			// Rational's body reads the lowest-terms denominator, so `4/2` is
			// whole.
			case "isWholeNumber":
				return booleanLiteral(lowest(value).denominator === 1n)
			// Lowest terms, the numerator alone where the denominator is one,
			// so `4/2` renders `2`.
			case "toString": {
				let parts = lowest(value)

				return {
					kind: "String",
					value:
						parts.denominator === 1n
							? `${parts.numerator}`
							: `${parts.numerator}/${parts.denominator}`,
				}
			}
			default:
				return null
		}
	}

	return null
}

// Both bounds included, in either order, as the standard library's body
// reads.
function evaluateIsBetween(operands: ReadonlyArray<Literal>): Literal | null {
	let [value, first, second] = operands.map(exactOf)

	if (
		operands.length !== 3 ||
		value == null ||
		first == null ||
		second == null
	) {
		return null
	}

	let exchanged = compareExact(first, second) > 0
	let lower = exchanged ? second : first
	let upper = exchanged ? first : second

	return booleanLiteral(
		compareExact(value, lower) >= 0 && compareExact(value, upper) <= 0,
	)
}

// String equality compares NFC forms, as the runtime's `is` does. An `isNot`
// over raw code units would prove something false.
function evaluateString(
	methodName: string,
	operands: ReadonlyArray<Literal>,
): Literal | null {
	let texts = operands.map((operand) =>
		operand.kind === "String" ? operand.value : null,
	)

	if (texts.some((text) => text === null)) {
		return null
	}

	let [value, other] = texts as Array<string>

	if (operands.length === 1) {
		switch (methodName) {
			// No grapheme clusters means no code units, so the JavaScript
			// length decides emptiness.
			case "isEmpty":
				return booleanLiteral(value!.length === 0)
			// One grapheme cluster must be counted, as the runtime's
			// `clustersIn` does.
			case "isOneCharacter":
				return booleanLiteral(isOneGrapheme(value!))
			// `String::toString` answers the String itself.
			case "toString":
				return operands[0]!
			default:
				return null
		}
	}

	if (operands.length !== 2) {
		return null
	}

	switch (methodName) {
		case "is":
			return booleanLiteral(
				value!.normalize("NFC") === other!.normalize("NFC"),
			)
		case "isNot":
			return booleanLiteral(
				value!.normalize("NFC") !== other!.normalize("NFC"),
			)
		// JavaScript's `+` on what the values hold.
		case "append":
			return { kind: "String", value: value! + other! }
		case "prepend":
			return { kind: "String", value: other! + value! }
		default:
			return null
	}
}

// Whether the text is one grapheme cluster. The Segmenter is built on first use,
// since building one is slow.
let graphemeSegmenter: Intl.Segmenter | null = null

function isOneGrapheme(value: string): boolean {
	if (value.length === 0) {
		return false
	}

	if (graphemeSegmenter === null) {
		graphemeSegmenter = new Intl.Segmenter(undefined, {
			granularity: "grapheme",
		})
	}

	let segments = 0

	for (let _ of graphemeSegmenter.segment(value.normalize("NFC"))) {
		segments++

		if (segments > 1) {
			return false
		}
	}

	return segments === 1
}

function booleanLiteral(value: boolean): Literal {
	return { kind: "Boolean", value }
}

function rationalAnswer(value: BigRational): Literal {
	return {
		kind: "Rational",
		...storedRational(value.numerator, value.denominator),
	}
}

function negated(value: RationalLiteral): Literal {
	let parts = lowest(value)

	return rationalAnswer({
		numerator: -parts.numerator,
		denominator: parts.denominator,
	})
}

function lowest(value: RationalLiteral): BigRational {
	return reduced(value.numerator, value.denominator)
}

// An Integer read as `n/1`, so one comparison reads both kinds.
function exactOf(value: Literal): BigRational | null {
	switch (value.kind) {
		case "Integer":
			return { numerator: value.value, denominator: 1n }
		case "Rational":
			return value
		default:
			return null
	}
}

// A denominator is positive, so the cross-multiplication keeps the order and
// no division is taken anywhere.
function compareExact(value: BigRational, other: BigRational): number {
	let left = value.numerator * other.denominator
	let right = other.numerator * value.denominator

	return left < right ? -1 : left > right ? 1 : 0
}
