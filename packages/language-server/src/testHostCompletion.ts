import {
	capabilityNames,
	capabilityTypeName,
} from "@essence-lang/compiler/enricher"
import type { common } from "@essence-lang/interfaces"

import type { CompletionEntry } from "./completion"

// Completion where a test's `with { … }` names a capability, read off the text
// since a clause being typed does not parse.

// How far up a clause's opening brace is looked for. The Formatter writes a
// clause on its test's line, or one binding to a line below it.
const LOOKBACK_LINES = 8

const testHeadPattern = /^\s*(?:test|suite)\s+"/

export type TestHostCursor = {
	// The capabilities the clause binds already, around the cursor.
	written: Set<string>
	replaces: common.Position
}

// The cursor where a binding's name goes: just inside the clause's `{`, or
// after a `,` in it. Null anywhere else, a binding's value included.
export function testHostCursor(
	lines: Array<string>,
	cursor: common.Cursor,
): TestHostCursor | null {
	let first = Math.max(1, cursor.line - LOOKBACK_LINES)
	let text = lines.slice(first - 1, cursor.line).join("\n")
	let offset = text.length - (lines[cursor.line - 1] ?? "").length
	let before = text.slice(0, offset + cursor.column - 1)
	let open = unmatchedBrace(before)

	if (open === -1 || !/\bwith\s*$/.test(before.slice(0, open))) {
		return null
	}

	let headLine = before.slice(0, open).split("\n").at(-1) ?? ""

	if (!testHeadPattern.test(headLine)) {
		return null
	}

	let inside = before.slice(open + 1)
	let binding = inside.slice(inside.lastIndexOf(",") + 1)
	let typed = /^\s*([A-Za-z_]*)$/.exec(binding)

	if (typed === null) {
		return null
	}

	let after = (lines[cursor.line - 1] ?? "").slice(cursor.column - 1)
	let clause = inside + after.slice(0, Math.max(0, after.indexOf("}")))

	return {
		written: new Set(
			[...clause.matchAll(/([A-Za-z_]\w*)\s*=(?!=)/g)].map(
				(match) => match[1]!,
			),
		),
		replaces: {
			start: {
				line: cursor.line,
				column: cursor.column - typed[1]!.length,
			},
			end: cursor,
		},
	}
}

// The index of the `{` left open before the end of `text`, or -1. A String
// on the way is stepped over, since a test's name may hold a brace.
function unmatchedBrace(text: string): number {
	let depth = 0

	for (let index = text.length - 1; index >= 0; index--) {
		let character = text[index]

		if (character === '"') {
			let start = text.lastIndexOf('"', index - 1)

			if (start === -1) {
				return -1
			}

			index = start

			continue
		}

		if (character === "}") {
			depth++
		} else if (character === "{") {
			if (depth === 0) {
				return index
			}

			depth--
		}
	}

	return -1
}

// Each capability the clause does not bind yet, written as the start of its
// binding.
export function testHostCompletions(
	at: TestHostCursor,
): Array<CompletionEntry> {
	return capabilityNames
		.filter((name) => !at.written.has(name))
		.map((name) => ({
			label: name,
			kind: "constant",
			detail: capabilityTypeName(name),
			tier: 1,
			replaces: at.replaces,
			insertText: `${name} = $0`,
		}))
}
