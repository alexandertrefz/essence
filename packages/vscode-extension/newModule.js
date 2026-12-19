import fs from "node:fs"
import path from "node:path"

import * as vscode from "vscode"

// Opens a new, unsaved module with its sections in place. The text is the
// `module` snippet that completion offers, read from the file the extension
// contributes.
export async function openNewModule(extensionPath) {
	let snippets = JSON.parse(
		fs.readFileSync(
			path.join(extensionPath, "snippets", "essence.code-snippets"),
			"utf8",
		),
	)
	let document = await vscode.workspace.openTextDocument({
		language: "essence",
	})
	let editor = await vscode.window.showTextDocument(document)

	await editor.insertSnippet(
		new vscode.SnippetString(snippets.module.body.join("\n")),
	)
}
