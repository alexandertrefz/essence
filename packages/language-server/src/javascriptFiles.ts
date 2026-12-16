import { readdirSync } from "node:fs"
import * as path from "node:path"

import { skippedDirectories } from "@essence-lang/compiler/configuration"

import { relativeSpecifier } from "./autoImport"
import type { Workspace } from "./workspace"

// What completion inside a `from javascript` group asks of the files beside
// the Module. Both are read when asked, since few completions need them.
export type JavaScriptFiles = {
	// Every JavaScript file of the workspace, as this Module would write it.
	specifiers(): Array<string>
	// The names the file at a specifier exports. Empty where it can not be read.
	exportsOf(specifier: string): Array<string>
}

// The files esbuild bundles as code. A declaration file exports nothing that
// runs, so it is left out.
const javascriptFilePattern = /\.(?:[cm]?[jt]s|[jt]sx)$/
const declarationFilePattern = /\.d\.[cm]?ts$/

function loaderFor(filePath: string): "js" | "jsx" | "ts" | "tsx" {
	if (filePath.endsWith(".tsx")) {
		return "tsx"
	}

	if (filePath.endsWith(".jsx")) {
		return "jsx"
	}

	return /\.[cm]?ts$/.test(filePath) ? "ts" : "js"
}

// The same walk as the discovery of Modules, with the same exclusions.
function collectJavaScriptFiles(
	directory: string,
	found: Array<string>,
	workspace: Workspace,
): void {
	let entries: Array<{ name: string; isDirectory: boolean }> = []

	try {
		entries = readdirSync(directory, { withFileTypes: true }).map(
			(entry) => ({
				name: entry.name,
				isDirectory: entry.isDirectory(),
			}),
		)
	} catch {
		return
	}

	for (let entry of entries) {
		let entryPath = path.join(directory, entry.name)

		if (workspace.isExcluded(entryPath)) {
			continue
		}

		if (entry.isDirectory) {
			if (!skippedDirectories.has(entry.name)) {
				collectJavaScriptFiles(entryPath, found, workspace)
			}
		} else if (
			javascriptFilePattern.test(entry.name) &&
			!declarationFilePattern.test(entry.name)
		) {
			found.push(entryPath)
		}
	}
}

// The exports of one file, read off a scan that runs none of it. A default
// export has no name an entry could spell.
function exportedNames(filePath: string, text: string): Array<string> {
	try {
		let { exports } = new Bun.Transpiler({
			loader: loaderFor(filePath),
		}).scan(text)

		return exports.filter((name) => name !== "default")
	} catch {
		return []
	}
}

// The JavaScript files a `from javascript` group of this file could name.
export function javascriptFilesOf(
	workspace: Workspace,
	filePath: string,
): JavaScriptFiles {
	return {
		specifiers() {
			let found: Array<string> = []

			for (let folder of workspace.folders()) {
				collectJavaScriptFiles(folder, found, workspace)
			}

			return [...new Set(found)]
				.map((candidate) => relativeSpecifier(filePath, candidate))
				.sort()
		},
		exportsOf(specifier) {
			let target = path.resolve(path.dirname(filePath), specifier)
			let text = workspace.host.readFile(target)

			return text === undefined ? [] : exportedNames(target, text)
		},
	}
}
