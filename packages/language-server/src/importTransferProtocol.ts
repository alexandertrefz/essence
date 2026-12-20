import type { Range, TextEdit } from "vscode-languageserver/node"

// How imports travel with text an Editor copies, and with a file it drops. The
// Editor holds what the copy answered until the paste hands it back. See
// "Imports on paste and on drop" in DEVELOPMENT.md.

export const COPIED_IMPORTS_REQUEST = "essence/copiedImports"
export const PASTED_IMPORTS_REQUEST = "essence/pastedImports"
export const DROPPED_FILES_REQUEST = "essence/droppedFiles"

// A name the copied text reads and does not declare.
export type CopiedImport = {
	// The name the text writes.
	local: string
	// Where it comes from: a capability of the host, or the name a Module
	// publishes it under. A library Module is named as a program writes it, and
	// any other by its path.
	from:
		| { kind: "host" }
		| { kind: "library"; specifier: string; name: string }
		| { kind: "module"; filePath: string; name: string }
}

export type CopiedImportsParams = { uri: string; ranges: Array<Range> }
export type PastedImportsParams = {
	uri: string
	imports: Array<CopiedImport>
}
export type DroppedFilesParams = { uri: string; files: Array<string> }

export type ImportEdits = Array<TextEdit>
