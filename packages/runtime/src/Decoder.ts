import { reduced } from "./bigRational"
import { type BooleanType, createBoolean } from "./Boolean"
import {
	boundaryEquatable,
	createDictionaryFrom,
	type DictionaryType,
	value__overload$1,
} from "./Dictionary"
import { createInteger, type IntegerType } from "./Integer"
import { type JsonType, jsonText, parse } from "./Json"
import {
	type JsonFailureType,
	mismatch,
	noneMatched,
	refused,
} from "./JsonFailure"
import { createList, type ListType, materialise } from "./List"
import type { NumberType } from "./Number"
import {
	createEmpty,
	createValue as createOptionalValue,
	type OptionalType,
} from "./Optional"
import { createRational, type RationalType } from "./Rational"
import type { RecordType } from "./Record"
import {
	createFailure,
	createValue,
	type FailureType,
	type ResultType,
} from "./Result"
import { createString, type StringType } from "./String"
import {
	type AnyType,
	distinctRecord,
	liveEntriesOf,
	typeKeySymbol,
} from "./type"

// The `Decoder` Namespace. A Decoder is a distinct Record holding `run`, from a
// tree and the path to it to a Result. Every entry is native, so the helpers
// they share stay out of the surface. See "JSON" in DEVELOPMENT.md.

type Refusal = RecordType & { failure: JsonFailureType; absent: BooleanType }

type Outcome<Value extends AnyType = AnyType> = ResultType<Value, Refusal>

export type DecoderType<Value extends AnyType = AnyType> = RecordType & {
	run: (json: JsonType, path: StringType) => Outcome<Value>
}

// The Decoder of a run that reads its path as text.
function decoder<Value extends AnyType>(
	run: (json: JsonType, path: string) => Outcome<Value>,
): DecoderType<Value> {
	return distinctRecord(["Decoder"], {
		[typeKeySymbol]: "Record",
		run: ((json: JsonType, path: StringType) =>
			run(json, path.value)) as unknown as AnyType,
	}) as DecoderType<Value>
}

function runOn<Value extends AnyType>(
	decoding: DecoderType<Value>,
	json: JsonType,
	path: string,
): Outcome<Value> {
	return decoding.run(json, createString(path))
}

function refusal(failure: JsonFailureType, absent: boolean): Outcome<never> {
	return createFailure({
		[typeKeySymbol]: "Record",
		failure,
		absent: createBoolean(absent),
	} as Refusal)
}

function isAbsent(outcome: Outcome<AnyType>): boolean {
	return (
		outcome[typeKeySymbol] === "Result#Failure" &&
		outcome.reason.absent.value
	)
}

// A value of the wrong shape. It is absent where it is `null`.
function wrongShape(
	json: JsonType,
	path: string,
	expected: string,
): Outcome<never> {
	return refusal(
		mismatch(path, expected, found(json)),
		json[typeKeySymbol] === "Json#Null",
	)
}

// Nothing at a member or an item.
function nothingAt(path: string): Outcome<never> {
	return refusal(mismatch(path, "a value", "nothing"), true)
}

// A short scalar is shown as written. A string or a container is named by
// its kind, so a failure never carries a whole document.
function found(json: JsonType): string {
	switch (json[typeKeySymbol]) {
		case "Json#Text":
			return "a string"
		case "Json#Array":
			return "an array"
		case "Json#Object":
			return "an object"
		default: {
			let text = jsonText(json)

			return text.length <= 24 ? text : "a number"
		}
	}
}

function memberPath(path: string, key: string): string {
	return path === "" ? key : `${path}.${key}`
}

function itemPath(path: string, index: number): string {
	return `${path}[${index}]`
}

function numberOf(json: JsonType): NumberType | null {
	return json[typeKeySymbol] === "Json#Number" ? json.value : null
}

// #region The leaves

export const Text: DecoderType<StringType> = /* @__PURE__ */ decoder(
	(json, path) =>
		json[typeKeySymbol] === "Json#Text"
			? createValue(json.value)
			: wrongShape(json, path, "a string"),
)

export const Integer: DecoderType<IntegerType> = /* @__PURE__ */ decoder(
	(json, path) => {
		let whole = wholeNumberOf(json)

		return whole === null
			? wrongShape(json, path, "an integer")
			: createValue(whole)
	},
)

// The scanner reads a whole number as an Integer, but a tree a Program built
// can hold `3/1`.
function wholeNumberOf(json: JsonType): IntegerType | null {
	let number = numberOf(json)

	if (number === null || number[typeKeySymbol] === "Integer") {
		return number
	}

	let parts = reduced(number.numerator, number.denominator)

	return parts.denominator === 1n ? createInteger(parts.numerator) : null
}

export const Rational: DecoderType<RationalType> = /* @__PURE__ */ decoder(
	(json, path) => {
		let number = numberOf(json)

		if (number === null) {
			return wrongShape(json, path, "a number")
		}

		return createValue(
			number[typeKeySymbol] === "Integer"
				? createRational(BigInt(number.value), 1n)
				: number,
		)
	},
)

export const Number: DecoderType<NumberType> = /* @__PURE__ */ decoder(
	(json, path) => {
		let number = numberOf(json)

		return number === null
			? wrongShape(json, path, "a number")
			: createValue(number)
	},
)

export const Boolean: DecoderType<BooleanType> = /* @__PURE__ */ decoder(
	(json, path) =>
		json[typeKeySymbol] === "Json#Boolean"
			? createValue(json.value)
			: wrongShape(json, path, "a boolean"),
)

const UNIT: RecordType = { [typeKeySymbol]: "Record" }

export const Null: DecoderType<RecordType> = /* @__PURE__ */ decoder(
	(json, path) =>
		json[typeKeySymbol] === "Json#Null"
			? createValue(UNIT)
			: refusal(mismatch(path, "null", found(json)), false),
)

export const Raw: DecoderType<JsonType> = /* @__PURE__ */ decoder((json) =>
	createValue(json),
)

// #endregion

// #region Structure

// A container's refusal is never absent: the container was there.
function present(outcome: Outcome<never>): Outcome<never> {
	return isAbsent(outcome)
		? refusal((outcome as FailureType<Refusal>).reason.failure, false)
		: outcome
}

export function list<Value extends AnyType>(
	item: DecoderType<Value>,
): DecoderType<ListType<Value>> {
	return decoder((json, path) => {
		if (json[typeKeySymbol] !== "Json#Array") {
			return wrongShape(json, path, "an array")
		}

		let items = materialise(json.items)
		let read: Array<Value> = []

		for (let index = 0; index < items.length; index++) {
			let outcome = runOn(item, items[index]!, itemPath(path, index))

			if (outcome[typeKeySymbol] === "Result#Failure") {
				return present(outcome)
			}

			read.push(outcome.item)
		}

		return createValue(createList(read))
	})
}

export function dictionary<Value extends AnyType>(
	value: DecoderType<Value>,
): DecoderType<DictionaryType<StringType, Value>> {
	return decoder((json, path) => {
		if (json[typeKeySymbol] !== "Json#Object") {
			return wrongShape(json, path, "an object")
		}

		let read: Array<[AnyType, AnyType]> = []

		for (let [key, member] of liveEntriesOf(json.members)) {
			let name = (key as StringType).value
			let outcome = runOn(
				value,
				member as JsonType,
				memberPath(path, name),
			)

			if (outcome[typeKeySymbol] === "Result#Failure") {
				return present(outcome)
			}

			read.push([key, outcome.item])
		}

		// The keys came from a Dictionary, so none is a duplicate.
		return createValue(
			createDictionaryFrom(read) as DictionaryType<StringType, Value>,
		)
	})
}

export function oneOf<Value extends AnyType>(
	candidates: ListType<DecoderType<Value>>,
): DecoderType<Value> {
	return decoder((json, path) => {
		let failures: Array<JsonFailureType> = []
		let absent = true

		for (let candidate of materialise(candidates)) {
			let outcome = runOn(candidate, json, path)

			if (outcome[typeKeySymbol] === "Result#Value") {
				return outcome
			}

			failures.push(outcome.reason.failure)
			absent = absent && outcome.reason.absent.value
		}

		return refusal(noneMatched(path, failures), absent)
	})
}

export function of<Value extends AnyType>(value: Value): DecoderType<Value> {
	let answer = createValue(value)

	return decoder(() => answer)
}

type Build<Value extends AnyType> = (...values: Array<AnyType>) => Value

// Each width is one call of this. The first refusal is the combined one,
// absence and all, since every Decoder read the same value.
function combined<Value extends AnyType>(
	decoders: Array<DecoderType>,
	build: Build<Value>,
): DecoderType<Value> {
	return decoder((json, path) => {
		let values: Array<AnyType> = []

		for (let decoding of decoders) {
			let outcome = runOn(decoding, json, path)

			if (outcome[typeKeySymbol] === "Result#Failure") {
				return outcome as Outcome<never>
			}

			values.push(outcome.item)
		}

		return createValue(build(...values))
	})
}

export function combine__overload$1<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	build: (first: First, second: Second) => Value,
): DecoderType<Value> {
	return combined([first, second], build as Build<Value>)
}

export function combine__overload$2<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	build: (first: First, second: Second, third: Third) => Value,
): DecoderType<Value> {
	return combined([first, second, third], build as Build<Value>)
}

export function combine__overload$3<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
	Fourth extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	fourth: DecoderType<Fourth>,
	build: (
		first: First,
		second: Second,
		third: Third,
		fourth: Fourth,
	) => Value,
): DecoderType<Value> {
	return combined([first, second, third, fourth], build as Build<Value>)
}

export function combine__overload$4<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
	Fourth extends AnyType,
	Fifth extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	fourth: DecoderType<Fourth>,
	fifth: DecoderType<Fifth>,
	build: (
		first: First,
		second: Second,
		third: Third,
		fourth: Fourth,
		fifth: Fifth,
	) => Value,
): DecoderType<Value> {
	return combined(
		[first, second, third, fourth, fifth],
		build as Build<Value>,
	)
}

export function combine__overload$5<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
	Fourth extends AnyType,
	Fifth extends AnyType,
	Sixth extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	fourth: DecoderType<Fourth>,
	fifth: DecoderType<Fifth>,
	sixth: DecoderType<Sixth>,
	build: (
		first: First,
		second: Second,
		third: Third,
		fourth: Fourth,
		fifth: Fifth,
		sixth: Sixth,
	) => Value,
): DecoderType<Value> {
	return combined(
		[first, second, third, fourth, fifth, sixth],
		build as Build<Value>,
	)
}

export function combine__overload$6<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
	Fourth extends AnyType,
	Fifth extends AnyType,
	Sixth extends AnyType,
	Seventh extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	fourth: DecoderType<Fourth>,
	fifth: DecoderType<Fifth>,
	sixth: DecoderType<Sixth>,
	seventh: DecoderType<Seventh>,
	build: (
		first: First,
		second: Second,
		third: Third,
		fourth: Fourth,
		fifth: Fifth,
		sixth: Sixth,
		seventh: Seventh,
	) => Value,
): DecoderType<Value> {
	return combined(
		[first, second, third, fourth, fifth, sixth, seventh],
		build as Build<Value>,
	)
}

export function combine__overload$7<
	Value extends AnyType,
	First extends AnyType,
	Second extends AnyType,
	Third extends AnyType,
	Fourth extends AnyType,
	Fifth extends AnyType,
	Sixth extends AnyType,
	Seventh extends AnyType,
	Eighth extends AnyType,
>(
	first: DecoderType<First>,
	second: DecoderType<Second>,
	third: DecoderType<Third>,
	fourth: DecoderType<Fourth>,
	fifth: DecoderType<Fifth>,
	sixth: DecoderType<Sixth>,
	seventh: DecoderType<Seventh>,
	eighth: DecoderType<Eighth>,
	build: (
		first: First,
		second: Second,
		third: Third,
		fourth: Fourth,
		fifth: Fifth,
		sixth: Sixth,
		seventh: Seventh,
		eighth: Eighth,
	) => Value,
): DecoderType<Value> {
	return combined(
		[first, second, third, fourth, fifth, sixth, seventh, eighth],
		build as Build<Value>,
	)
}

// #endregion

// #region Placing

export function member__overload$1<Value extends AnyType>(
	self: DecoderType<Value>,
	key: StringType,
): DecoderType<Value> {
	return atMember(self, key.value)
}

// The outermost name is the last one wrapped.
export function member__overload$2<Value extends AnyType>(
	self: DecoderType<Value>,
	path: ListType<StringType>,
): DecoderType<Value> {
	let names = materialise(path)
	let placed = self

	for (let index = names.length - 1; index >= 0; index--) {
		placed = atMember(placed, names[index]!.value)
	}

	return placed
}

function atMember<Value extends AnyType>(
	self: DecoderType<Value>,
	key: string,
): DecoderType<Value> {
	return decoder((json, path) => {
		if (json[typeKeySymbol] !== "Json#Object") {
			return wrongShape(json, path, "an object")
		}

		let here = memberPath(path, key)
		let member = memberOf(json.members, key)

		return member === undefined
			? nothingAt(here)
			: runOn(self, member, here)
	})
}

function memberOf(
	members: DictionaryType<StringType, JsonType>,
	key: string,
): JsonType | undefined {
	let held = value__overload$1(members, createString(key), boundaryEquatable)

	return held[typeKeySymbol] === "Optional#Value" ? held.item : undefined
}

export function item<Value extends AnyType>(
	self: DecoderType<Value>,
	index: IntegerType,
): DecoderType<Value> {
	let wanted = globalThis.Number(index.value)

	return decoder((json, path) => {
		if (json[typeKeySymbol] !== "Json#Array") {
			return wrongShape(json, path, "an array")
		}

		let items = materialise(json.items)
		let here = itemPath(path, wanted)

		return wanted >= 0 && wanted < items.length
			? runOn(self, items[wanted]!, here)
			: nothingAt(here)
	})
}

// #endregion

// #region Reshaping

export function map<Value extends AnyType, Other extends AnyType>(
	self: DecoderType<Value>,
	transform: (value: Value) => Other,
): DecoderType<Other> {
	return decoder((json, path) => {
		let outcome = runOn(self, json, path)

		return outcome[typeKeySymbol] === "Result#Value"
			? createValue(transform(outcome.item))
			: outcome
	})
}

export function attempt<Value extends AnyType, Other extends AnyType>(
	self: DecoderType<Value>,
	transform: (value: Value) => OptionalType<Other>,
	description: StringType,
): DecoderType<Other> {
	return decoder((json, path) => {
		let outcome = runOn(self, json, path)

		if (outcome[typeKeySymbol] === "Result#Failure") {
			return outcome
		}

		let answer = transform(outcome.item)

		return answer[typeKeySymbol] === "Optional#Value"
			? createValue(answer.item)
			: refusal(refused(path, description.value), false)
	})
}

export function keep<Value extends AnyType>(
	self: DecoderType<Value>,
	check: (value: Value) => BooleanType,
	description: StringType,
): DecoderType<Value> {
	return decoder((json, path) => {
		let outcome = runOn(self, json, path)

		if (outcome[typeKeySymbol] === "Result#Failure") {
			return outcome
		}

		return check(outcome.item).value
			? outcome
			: refusal(refused(path, description.value), false)
	})
}

export function andThen<Value extends AnyType, Other extends AnyType>(
	self: DecoderType<Value>,
	decide: (value: Value) => DecoderType<Other>,
): DecoderType<Other> {
	return decoder((json, path) => {
		let outcome = runOn(self, json, path)

		return outcome[typeKeySymbol] === "Result#Value"
			? runOn(decide(outcome.item), json, path)
			: outcome
	})
}

export function optional<Value extends AnyType>(
	self: DecoderType<Value>,
): DecoderType<OptionalType<Value>> {
	return decoder<OptionalType<Value>>((json, path) => {
		let outcome = runOn(self, json, path)

		if (outcome[typeKeySymbol] === "Result#Value") {
			return createValue(createOptionalValue(outcome.item))
		}

		return isAbsent(outcome) ? createValue(createEmpty()) : outcome
	})
}

export function or<Value extends AnyType>(
	self: DecoderType<Value>,
	fallback: Value,
): DecoderType<Value> {
	let answer = createValue(fallback)

	return decoder((json, path) => {
		let outcome = runOn(self, json, path)

		return isAbsent(outcome) ? answer : outcome
	})
}

// #endregion

// #region Running

export function decode__overload$1<Value extends AnyType>(
	self: DecoderType<Value>,
	text: StringType,
): ResultType<Value, JsonFailureType> {
	let tree = parse(text)

	return tree[typeKeySymbol] === "Result#Failure"
		? tree
		: decode__overload$2(self, tree.item)
}

export function decode__overload$2<Value extends AnyType>(
	self: DecoderType<Value>,
	json: JsonType,
): ResultType<Value, JsonFailureType> {
	let outcome = runOn(self, json, "")

	return outcome[typeKeySymbol] === "Result#Value"
		? outcome
		: createFailure(outcome.reason.failure)
}

// #endregion
