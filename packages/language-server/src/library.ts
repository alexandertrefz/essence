import type { parser } from "@essence-lang/interfaces"
import { readStdlibFiles } from "@essence-lang/standard-library"

import { parseDocument } from "./compilation"

// The standard library's sources, parsed once, for a request that leads into
// them. The builtin tables hold the same declarations without a place.

export type LibraryFile = {
	filePath: string
	program: parser.Program
}

let parsed: Array<LibraryFile> | null = null

export function libraryFiles(): Array<LibraryFile> {
	parsed ??= readStdlibFiles().map(({ filePath, sourceText }) => ({
		filePath,
		program: parseDocument(sourceText, filePath).program,
	}))

	return parsed
}
