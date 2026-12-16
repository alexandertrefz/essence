import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { canonicalPath } from "@essence-lang/compiler/documents"

import { javascriptFilesOf } from "../javascriptFiles"
import { createWorkspace } from "../workspace"

// The files a `from javascript` group may name, read off a real directory,
// since what the walk skips is the question.
let directories: Array<string> = []

function makeWorkspace(
	files: Record<string, string>,
	openDocument?: (
		filePath: string,
	) => { text: string; version: number } | undefined,
) {
	let root = canonicalPath(mkdtempSync(path.join(tmpdir(), "essence-js-")))

	directories.push(root)

	for (let [name, contents] of Object.entries(files)) {
		let filePath = path.join(root, name)

		mkdirSync(path.dirname(filePath), { recursive: true })
		writeFileSync(filePath, contents)
	}

	let workspace = createWorkspace(openDocument ? { openDocument } : {})

	workspace.setFolders([root])

	return { workspace, pathOf: (name: string) => path.join(root, name) }
}

afterEach(() => {
	for (let directory of directories) {
		rmSync(directory, { recursive: true, force: true })
	}

	directories = []
})

describe("The JavaScript files of a workspace", () => {
	it("lists each file as a path from the Module, skipping what discovery skips", () => {
		let { workspace, pathOf } = makeWorkspace({
			"essence.json": JSON.stringify({ exclude: ["generated"] }),
			"app/Main.es": "implementation {}\n",
			"app/slug.js": "export function slug(text) { return text }\n",
			"lib/dates.ts": "export const today = () => 1\n",
			"lib/view.tsx": "export function View() { return null }\n",
			"lib/types.d.ts": "export type Day = number\n",
			"generated/out.js": "export const x = 1\n",
			"node_modules/pkg/index.js": "export const y = 1\n",
			"dist/bundle.js": "export const z = 1\n",
			"notes.md": "# Notes\n",
		})

		expect(
			javascriptFilesOf(workspace, pathOf("app/Main.es")).specifiers(),
		).toEqual(["../lib/dates.ts", "../lib/view.tsx", "./slug.js"])
	})

	it("reads the names a file exports, leaving out a default export", () => {
		let { workspace, pathOf } = makeWorkspace({
			"Main.es": "implementation {}\n",
			"slug.js": [
				"export function slug(text) { return text }",
				"export const later = async (n) => n",
				"function words(text) { return [text] }",
				"export { words as split }",
				"export default slug",
			].join("\n"),
			"dates.ts": "export function today(): number { return 1 }\n",
		})
		let files = javascriptFilesOf(workspace, pathOf("Main.es"))

		expect(files.exportsOf("./slug.js").sort()).toEqual([
			"later",
			"slug",
			"split",
		])
		expect(files.exportsOf("./dates.ts")).toEqual(["today"])
	})

	it("reads no export of a file missing or not JavaScript", () => {
		let { workspace, pathOf } = makeWorkspace({
			"Main.es": "implementation {}\n",
			"broken.js": "export function (\n",
		})
		let files = javascriptFilesOf(workspace, pathOf("Main.es"))

		expect(files.exportsOf("./missing.js")).toEqual([])
		expect(files.exportsOf("./broken.js")).toEqual([])
	})

	it("reads a file open in the Editor rather than the one on disk", () => {
		let { workspace, pathOf } = makeWorkspace(
			{
				"Main.es": "implementation {}\n",
				"slug.js": "export function slug(text) { return text }\n",
			},
			(filePath) =>
				filePath.endsWith("slug.js")
					? { text: "export function shout(text) {}\n", version: 2 }
					: undefined,
		)

		expect(
			javascriptFilesOf(workspace, pathOf("Main.es")).exportsOf(
				"./slug.js",
			),
		).toEqual(["shout"])
	})
})
