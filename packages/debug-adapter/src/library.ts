import * as path from "node:path"

import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import { realPath } from "./clientPaths"

const directory = realPath(STDLIB_DIRECTORY) + path.sep

// Whether a source of the map is the standard library's rather than the
// author's. The compiler maps both for a session that steps into the library.
export function isLibrarySource(source: string): boolean {
	return realPath(source).startsWith(directory)
}
