import { reduced } from "./bigRational"
import { type BooleanType, createBoolean } from "./Boolean"
import { createDictionaryFrom, type DictionaryType } from "./Dictionary"
import { createInteger } from "./Integer"
import { type JsonFailureType, malformed } from "./JsonFailure"
import { createList, type ListType, materialise } from "./List"
import type { NumberType } from "./Number"
import { createRational, formatAsDecimal } from "./Rational"
import { createFailure, createValue, type ResultType } from "./Result"
import { createString, type StringType } from "./String"
import { createCase, liveEntriesOf, typeKeySymbol } from "./type"

// The `Json` Namespace: an exact scanner from text to the tree, and the
// compact text back. Neither recurses, so no depth of nesting overflows the
// stack. See "JSON" in DEVELOPMENT.md.

export type JsonNullType = { [typeKeySymbol]: "Json#Null" }

export type JsonBooleanType = {
	[typeKeySymbol]: "Json#Boolean"
	value: BooleanType
}

export type JsonNumberType = {
	[typeKeySymbol]: "Json#Number"
	value: NumberType
}

export type JsonTextType = { [typeKeySymbol]: "Json#Text"; value: StringType }

export type JsonArrayType = {
	[typeKeySymbol]: "Json#Array"
	items: ListType<JsonType>
}

export type JsonObjectType = {
	[typeKeySymbol]: "Json#Object"
	members: DictionaryType<StringType, JsonType>
}

export type JsonType =
	| JsonNullType
	| JsonBooleanType
	| JsonNumberType
	| JsonTextType
	| JsonArrayType
	| JsonObjectType

// The shared unit Case, as an Essence body builds it.
export const jsonNull = createCase("Json#Null") as JsonNullType

// A chosen bound on a number's exponent. `1e1000000` would otherwise build
// an Integer of a million digits from seven characters of text.
const EXPONENT_LIMIT = 10_000

const NUMBER_PATTERN = /-?(?:0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?/y

// A container the scanner is inside, waiting for its next item. An object
// keeps the key its next value belongs to. A Map keeps a key at its first
// place and its last value.
type Frame =
	| { kind: "array"; items: Array<JsonType> }
	| { kind: "object"; members: Map<string, JsonType>; key: string }

class Malformed extends Error {
	constructor(
		readonly at: number,
		message: string,
	) {
		super(message)
	}
}

export function parse(text: StringType): ResultType<JsonType, JsonFailureType> {
	let source = text.value

	try {
		return createValue(scan(source))
	} catch (error) {
		if (!(error instanceof Malformed)) {
			throw error
		}

		let [line, column] = lineAndColumn(source, error.at)

		return createFailure(malformed(line, column, error.message))
	}
}

function scan(source: string): JsonType {
	let at = 0
	let stack: Array<Frame> = []

	let skipWhitespace = () => {
		while (at < source.length) {
			let code = source.charCodeAt(at)

			if (code !== 32 && code !== 9 && code !== 10 && code !== 13) {
				return
			}

			at++
		}
	}

	let expect = (character: string, message: string) => {
		skipWhitespace()

		if (source[at] !== character) {
			throw new Malformed(at, message)
		}

		at++
	}

	let readKey = (): string => {
		skipWhitespace()

		if (source[at] !== '"') {
			throw new Malformed(at, "expected a member name in double quotes")
		}

		let [key, end] = readString(source, at)

		at = end
		expect(":", "expected ':' after the member name")

		return key
	}

	for (;;) {
		skipWhitespace()

		let value: JsonType

		switch (source[at]) {
			case "[": {
				at++
				skipWhitespace()

				if (source[at] === "]") {
					at++
					value = array([])
					break
				}

				stack.push({ kind: "array", items: [] })
				continue
			}
			case "{": {
				at++
				skipWhitespace()

				if (source[at] === "}") {
					at++
					value = object(new Map())
					break
				}

				stack.push({
					kind: "object",
					members: new Map(),
					key: readKey(),
				})
				continue
			}
			case '"': {
				let [content, end] = readString(source, at)

				at = end
				value = {
					[typeKeySymbol]: "Json#Text",
					value: createString(content),
				}
				break
			}
			default: {
				let [read, end] = readLiteral(source, at)

				at = end
				value = read
			}
		}

		// The value ends every container it completes.
		for (;;) {
			let frame = stack.at(-1)

			if (frame === undefined) {
				skipWhitespace()

				if (at < source.length) {
					throw new Malformed(at, "expected the end of the text")
				}

				return value
			}

			if (frame.kind === "array") {
				frame.items.push(value)
			} else {
				frame.members.set(frame.key, value)
			}

			skipWhitespace()

			let closing = frame.kind === "array" ? "]" : "}"

			if (source[at] === ",") {
				at++

				if (frame.kind === "object") {
					frame.key = readKey()
				}

				break
			}

			if (source[at] !== closing) {
				throw new Malformed(at, `expected ',' or '${closing}'`)
			}

			at++
			stack.pop()
			value =
				frame.kind === "array"
					? array(frame.items)
					: object(frame.members)
		}
	}
}

function array(items: Array<JsonType>): JsonArrayType {
	return { [typeKeySymbol]: "Json#Array", items: createList(items) }
}

function object(members: Map<string, JsonType>): JsonObjectType {
	let entries = [...members].map(([key, value]): [StringType, JsonType] => [
		createString(key),
		value,
	])

	// The keys are distinct, so no index of a duplicate comes back.
	let dictionary = createDictionaryFrom(entries) as DictionaryType<
		StringType,
		JsonType
	>

	return { [typeKeySymbol]: "Json#Object", members: dictionary }
}

// A `true`, `false`, `null` or number at `at`, and where it ends.
function readLiteral(source: string, at: number): [JsonType, number] {
	for (let [word, value] of literals) {
		if (source.startsWith(word, at)) {
			return [value, at + word.length]
		}
	}

	NUMBER_PATTERN.lastIndex = at

	let match = NUMBER_PATTERN.exec(source)

	if (match === null) {
		throw new Malformed(
			at,
			at < source.length ? "expected a value" : "the text ended early",
		)
	}

	return [
		{ [typeKeySymbol]: "Json#Number", value: numberOf(match, at) },
		at + match[0].length,
	]
}

const literals: Array<[string, JsonType]> = [
	["true", { [typeKeySymbol]: "Json#Boolean", value: createBoolean(true) }],
	["false", { [typeKeySymbol]: "Json#Boolean", value: createBoolean(false) }],
	["null", jsonNull],
]

// The exact value of a number text: an Integer where it is whole.
function numberOf(match: RegExpExecArray, at: number): NumberType {
	let text = match[0]
	let fraction = match[1] ?? ""
	let exponent = match[2] === undefined ? 0 : Number(match[2])
	let mantissaEnd = text.search(/[eE]/)
	let mantissa = BigInt(
		(mantissaEnd === -1 ? text : text.slice(0, mantissaEnd)).replace(
			".",
			"",
		),
	)

	if (mantissa === 0n) {
		return createInteger(0)
	}

	let scale = exponent - fraction.length

	if (Math.abs(scale) > EXPONENT_LIMIT) {
		throw new Malformed(at, "the number's exponent is too large to read")
	}

	if (scale >= 0) {
		return createInteger(mantissa * 10n ** BigInt(scale))
	}

	let parts = reduced(mantissa, 10n ** BigInt(-scale))

	return parts.denominator === 1n
		? createInteger(parts.numerator)
		: createRational(parts.numerator, parts.denominator)
}

// The content of the string whose opening quote is at `at`, and the index
// after its closing quote.
function readString(source: string, at: number): [string, number] {
	let index = at + 1
	let content = ""
	let runStart = index

	for (;;) {
		if (index >= source.length) {
			throw new Malformed(index, "the text ended inside a string")
		}

		let code = source.charCodeAt(index)

		if (code === 34) {
			return [content + source.slice(runStart, index), index + 1]
		}

		if (code < 32) {
			throw new Malformed(
				index,
				"a control character in a string is escaped",
			)
		}

		if (code !== 92) {
			index++
			continue
		}

		content += source.slice(runStart, index)

		let escape = source[index + 1]
		let simple = escape === undefined ? undefined : simpleEscapes[escape]

		if (simple !== undefined) {
			content += simple
			index += 2
		} else if (
			escape === "u" &&
			/^[0-9a-fA-F]{4}$/.test(source.slice(index + 2, index + 6))
		) {
			content += String.fromCharCode(
				Number.parseInt(source.slice(index + 2, index + 6), 16),
			)
			index += 6
		} else {
			throw new Malformed(
				index,
				"expected an escape such as \\n or \\u00e9",
			)
		}

		runStart = index
	}
}

const simpleEscapes: Record<string, string> = {
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
}

// The line and the column of an index, both counted from 1.
function lineAndColumn(source: string, at: number): [number, number] {
	let line = 1
	let lineStart = 0

	for (let index = 0; index < at; index++) {
		if (source.charCodeAt(index) === 10) {
			line++
			lineStart = index + 1
		}
	}

	return [line, at - lineStart + 1]
}

export function toString(json: JsonType): StringType {
	return createString(jsonText(json))
}

// Compact JSON text, built from a stack of pending pieces rather than by
// recursion. A piece is either text or a value still to write.
export function jsonText(root: JsonType): string {
	let written: Array<string> = []
	let pending: Array<JsonType | string> = [root]

	while (pending.length > 0) {
		let next = pending.pop()!

		if (typeof next === "string") {
			written.push(next)
			continue
		}

		switch (next[typeKeySymbol]) {
			case "Json#Null":
				written.push("null")
				break
			case "Json#Boolean":
				written.push(next.value.value ? "true" : "false")
				break
			case "Json#Number":
				written.push(numberText(next.value))
				break
			case "Json#Text":
				written.push(JSON.stringify(next.value.value))
				break
			case "Json#Array": {
				let items = materialise(next.items)

				pending.push("]")

				for (let index = items.length - 1; index >= 0; index--) {
					pending.push(items[index]!)

					if (index > 0) {
						pending.push(",")
					}
				}

				pending.push("[")
				break
			}
			case "Json#Object": {
				let entries = liveEntriesOf(next.members)

				pending.push("}")

				for (let index = entries.length - 1; index >= 0; index--) {
					let [key, value] = entries[index]!

					pending.push(value as JsonType)
					pending.push(
						`${JSON.stringify((key as StringType).value)}:`,
					)

					if (index > 0) {
						pending.push(",")
					}
				}

				pending.push("{")
				break
			}
		}
	}

	return written.join("")
}

// A Rational whose denominator has no prime but 2 and 5 is written exactly.
// Any other has no finite expansion and is rounded.
function numberText(number: NumberType): string {
	if (number[typeKeySymbol] === "Integer") {
		return `${number.value}`
	}

	let parts = reduced(number.numerator, number.denominator)
	let rest = parts.denominator
	let twos = 0
	let fives = 0

	while (rest % 2n === 0n) {
		rest /= 2n
		twos++
	}

	while (rest % 5n === 0n) {
		rest /= 5n
		fives++
	}

	if (rest !== 1n) {
		return formatAsDecimal(number)
	}

	let places = Math.max(twos, fives)
	let scaled = (parts.numerator * 10n ** BigInt(places)) / parts.denominator
	let magnitude = (scaled < 0n ? -scaled : scaled)
		.toString()
		.padStart(places + 1, "0")
	let sign = scaled < 0n ? "-" : ""

	return `${sign}${magnitude.slice(0, -places)}.${magnitude.slice(-places)}`
}
