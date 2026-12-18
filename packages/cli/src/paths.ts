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

// Each file by its name, with as many of its folders as no other of these paths
// ends in. A path that another one ends in stays whole.
export function shortestPaths(
	fileNames: Iterable<string>,
	{ sep }: Pick<typeof path, "sep"> = path,
): Map<string, string> {
	let split = new Map(
		[...fileNames].map((fileName) => [fileName, fileName.split(sep)]),
	)
	let ends = new Map<string, number>()

	for (let steps of split.values()) {
		for (let start = 0; start < steps.length; start += 1) {
			let end = steps.slice(start).join(sep)

			ends.set(end, (ends.get(end) ?? 0) + 1)
		}
	}

	return new Map(
		[...split].map(([fileName, steps]) => {
			let start = steps.length - 1

			while (start > 0 && ends.get(steps.slice(start).join(sep)) !== 1) {
				start -= 1
			}

			return [fileName, steps.slice(start).join(sep)]
		}),
	)
}
