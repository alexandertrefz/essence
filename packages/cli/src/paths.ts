import os from "node:os"
import path from "node:path"

import { displayPath } from "@essence-lang/compiler/diagnostics/render"

// Writes the home directory as `~`, which a Unix shell reads back as typed. A
// path on Windows stays whole, since `cmd.exe` does not know `~`.
export function abbreviateHome(
	fileName: string,
	home: string = os.homedir(),
	platform: string = process.platform,
): string {
	let directory = home.replace(/\/+$/, "")

	// A container may have `/` as its home, or none at all.
	if (platform === "win32" || directory === "") {
		return fileName
	}

	if (fileName === directory) {
		return "~"
	}

	return fileName.startsWith(`${directory}/`)
		? `~${fileName.slice(directory.length)}`
		: fileName
}

// How a report names a file to a person. JSON takes `displayPath` instead, since
// a program that reads a path does not expand `~`.
export function shownPath(fileName: string): string {
	return abbreviateHome(displayPath(fileName))
}

// A path as its folder, with the separator, and the name at its end.
export function splitPath(
	fileName: string,
	{ basename }: Pick<typeof path, "basename"> = path,
): { folder: string; name: string } {
	let start = fileName.lastIndexOf(basename(fileName))

	return { folder: fileName.slice(0, start), name: fileName.slice(start) }
}
