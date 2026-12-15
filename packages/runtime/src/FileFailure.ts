import { createString, quotedText, type StringType } from "./String"
import { typeKeySymbol } from "./type"

// A builtin Choice whose Cases each carry the path. The host's `files` and the
// store `Files.holding` keeps build them.
export type NotFoundType = {
	[typeKeySymbol]: "FileFailure#NotFound"
	path: StringType
}

export type NotPermittedType = {
	[typeKeySymbol]: "FileFailure#NotPermitted"
	path: StringType
}

export type FailedType = {
	[typeKeySymbol]: "FileFailure#Failed"
	path: StringType
	reason: StringType
}

export type FileFailureType = NotFoundType | NotPermittedType | FailedType

export function notFound(path: string): NotFoundType {
	return { [typeKeySymbol]: "FileFailure#NotFound", path: createString(path) }
}

export function notPermitted(path: string): NotPermittedType {
	return {
		[typeKeySymbol]: "FileFailure#NotPermitted",
		path: createString(path),
	}
}

export function failed(path: string, reason: string): FailedType {
	return {
		[typeKeySymbol]: "FileFailure#Failed",
		path: createString(path),
		reason: createString(reason),
	}
}

// Native so that a String payload is quoted. See "Builtin Choices" in
// DEVELOPMENT.md.
export function toString(failure: FileFailureType): StringType {
	let path = quotedText(failure.path.value)

	if (failure[typeKeySymbol] === "FileFailure#Failed") {
		return createString(
			`Failed({ path = ${path}, reason = ${quotedText(failure.reason.value)} })`,
		)
	}

	return createString(
		`${
			failure[typeKeySymbol] === "FileFailure#NotFound"
				? "NotFound"
				: "NotPermitted"
		}(${path})`,
	)
}
