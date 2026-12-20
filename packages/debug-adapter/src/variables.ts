import { demangleName } from "@essence-lang/compiler/rewriter/names"

import type { Bundle } from "./bundle"
import { isCompilerBinding } from "./names"

// The pure half of the Variables view: which bindings a scope shows and under
// what names. The session does the CDP traffic.

// Null hides the binding: a compiler name, or a placeholder parameter such as
// `_0` for an unnamed one. The emitted receiver `_self` reads as `self`.
export function presentScopeVariableName(name: string): string | null {
	if (isCompilerBinding(name)) {
		return null
	}

	if (/^_\d+$/.test(name)) {
		return null
	}

	if (name === "_self") {
		return "self"
	}

	return demangleName(name)
}

const scopeTitles: Record<string, string> = {
	local: "Local",
	closure: "Closure",
	block: "Block",
	catch: "Catch",
}

// What a paused frame's scope is called, or null for one that gets no row. The
// scope around the whole bundle holds the top level of every Module, the
// runtime's included. Only a Bundle can tell which of its rows to show.
export function scopeTitle(
	{
		type,
		startLocation,
	}: {
		type: string
		startLocation?: { lineNumber: number; columnNumber?: number }
	},
	bundle: Pick<Bundle, "isTopScope"> | null,
): string | null {
	let isWhole =
		type === "module" ||
		(startLocation !== undefined &&
			bundle?.isTopScope({
				line: startLocation.lineNumber,
				column: startLocation.columnNumber ?? 0,
			}) === true)

	if (isWhole && bundle !== null) {
		return "Module"
	}

	return scopeTitles[type] ?? null
}

export type RemoteObject = {
	type: string
	subtype?: string
	className?: string
	objectId?: string
	value?: unknown
	unserializableValue?: string
	description?: string
}

// A live value as a `callFunctionOn` argument: by reference for an object, by
// its unserializable spelling for a bigint, by value otherwise.
export function toCallArgument(value: RemoteObject): object {
	if (value.objectId !== undefined) {
		return { objectId: value.objectId }
	}

	if (value.unserializableValue !== undefined) {
		return { unserializableValue: value.unserializableValue }
	}

	return { value: value.value }
}

// What a value that is not an Essence value shows: CDP's own description.
export function fallbackDisplay(value: RemoteObject): string {
	return value.description ?? String(value.value)
}
