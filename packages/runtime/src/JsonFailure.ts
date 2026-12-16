import { createInteger, type IntegerType } from "./Integer"
import { createList, type ListType, materialise } from "./List"
import { createString, quotedText, type StringType } from "./String"
import { typeKeySymbol } from "./type"

// A builtin Choice. `Json.parse` builds `#Malformed`, and the Decoders in
// `Decoder.ts` build the Cases that name a path.

export type MalformedType = {
	[typeKeySymbol]: "JsonFailure#Malformed"
	line: IntegerType
	column: IntegerType
	message: StringType
}

export type MismatchType = {
	[typeKeySymbol]: "JsonFailure#Mismatch"
	path: StringType
	expected: StringType
	found: StringType
}

export type RefusedType = {
	[typeKeySymbol]: "JsonFailure#Refused"
	path: StringType
	expected: StringType
}

export type NoneMatchedType = {
	[typeKeySymbol]: "JsonFailure#NoneMatched"
	path: StringType
	failures: ListType<JsonFailureType>
}

export type JsonFailureType =
	| MalformedType
	| MismatchType
	| RefusedType
	| NoneMatchedType

export function malformed(
	line: number,
	column: number,
	message: string,
): MalformedType {
	return {
		[typeKeySymbol]: "JsonFailure#Malformed",
		line: createInteger(line),
		column: createInteger(column),
		message: createString(message),
	}
}

export function mismatch(
	path: string,
	expected: string,
	found: string,
): MismatchType {
	return {
		[typeKeySymbol]: "JsonFailure#Mismatch",
		path: createString(path),
		expected: createString(expected),
		found: createString(found),
	}
}

export function refused(path: string, expected: string): RefusedType {
	return {
		[typeKeySymbol]: "JsonFailure#Refused",
		path: createString(path),
		expected: createString(expected),
	}
}

export function noneMatched(
	path: string,
	failures: Array<JsonFailureType>,
): NoneMatchedType {
	return {
		[typeKeySymbol]: "JsonFailure#NoneMatched",
		path: createString(path),
		failures: createList(failures),
	}
}

// Native so that a String payload is quoted. See "Builtin Choices" in
// DEVELOPMENT.md.
export function toString(failure: JsonFailureType): StringType {
	return createString(failureText(failure))
}

function failureText(failure: JsonFailureType): string {
	switch (failure[typeKeySymbol]) {
		case "JsonFailure#Malformed":
			return `Malformed({ line = ${failure.line.value}, column = ${failure.column.value}, message = ${quotedText(failure.message.value)} })`
		case "JsonFailure#Mismatch":
			return `Mismatch({ path = ${quotedText(failure.path.value)}, expected = ${quotedText(failure.expected.value)}, found = ${quotedText(failure.found.value)} })`
		case "JsonFailure#Refused":
			return `Refused({ path = ${quotedText(failure.path.value)}, expected = ${quotedText(failure.expected.value)} })`
		case "JsonFailure#NoneMatched": {
			let failures = materialise(failure.failures).map(failureText)

			return `NoneMatched({ path = ${quotedText(failure.path.value)}, failures = [${failures.join(", ")}] })`
		}
	}
}
