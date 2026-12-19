import type { SplicedDocument } from "@essence-lang/compiler/fragments"
import type { common } from "@essence-lang/interfaces"

import {
	type CompletionEntry,
	type CompletionKind,
	findCompletions,
} from "./completion"
import { moduleViewsOf } from "./moduleLink"
import { probeSourcesFor } from "./probe"

// What can complete an expression typed into a debugger. It is completed as code
// of the file at the paused place, over the graph the debugger has linked.

// These write Statements, sections or an import, and a lone expression takes
// none of them.
const REFUSED_KINDS = new Set<CompletionKind>(["snippet", "module", "import"])

// The expression with its open brackets closed, which would otherwise take the
// rest of the file in.
export function closedExpression(text: string): string {
	return probeSourcesFor(text)[0]!
}

// `offset` counts from the start of the expression.
export function findExpressionCompletions(
	{ text, start, program, typed, linked, filePath, answer }: SplicedDocument,
	offset: number,
): Array<CompletionEntry> {
	let seen = new Set<string>()

	return findCompletions(text, cursorAt(text, start + offset), {
		filePath,
		analysis: {
			program,
			enrichedProgram: typed,
			index: null,
			module: moduleViewsOf(linked).get(filePath) ?? null,
		},
	}).filter((entry) => {
		// The Overloads of a Method complete to one text.
		let isNew = !seen.has(entry.label)

		seen.add(entry.label)

		return (
			isNew &&
			entry.label !== answer &&
			!REFUSED_KINDS.has(entry.kind) &&
			(entry.additionalEdits?.length ?? 0) === 0
		)
	})
}

function cursorAt(text: string, offset: number): common.Cursor {
	let lines = text.slice(0, offset).split("\n")

	return { line: lines.length, column: lines.at(-1)!.length + 1 }
}
