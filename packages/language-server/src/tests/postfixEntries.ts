import type { CompletionEntry } from "../completion"

// Whether an entry writes around the value before a `.`, as `light.match` does.
// It is the one kind of snippet that removes text.
export function isPostfix(entry: CompletionEntry): boolean {
	return (
		entry.kind === "snippet" &&
		entry.additionalEdits?.some((edit) => edit.newText === "") === true
	)
}
