import type { common } from "@essence-lang/interfaces"

import type { CodeActionEntry } from "./index"

// Opens rename on the placeholder name an extraction wrote. No edit moves a
// cursor, so the action carries the client command `essence.renameAt`.
// Without the document's URI there is no offer to rename.
export function renameCommand(
	documentUri: string | undefined,
	cursor: common.Cursor,
): CodeActionEntry["command"] {
	if (documentUri === undefined) {
		return undefined
	}

	return {
		title: "Rename",
		command: "essence.renameAt",
		// The protocol's zero-based Position, since the editor reads it.
		arguments: [
			documentUri,
			{ line: cursor.line - 1, character: cursor.column - 1 },
		],
	}
}
