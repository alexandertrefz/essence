// What the extension adds to the editor itself.
const assert = require("node:assert/strict")
const { execFileSync } = require("node:child_process")
const path = require("node:path")

const vscode = require("vscode")

const { activated, eventually, open, workspaceFile } = require("./host.js")

describe("The editor", () => {
	before(activated)

	it("opens a new module with its sections in place", async () => {
		await vscode.commands.executeCommand("essence.newModule")

		let { document, selection } = vscode.window.activeTextEditor

		assert.equal(document.languageId, "essence")
		assert.equal(document.isUntitled, true)
		assert.deepEqual(
			document
				.getText()
				.split(/\r?\n/)
				.map((line) => line.trimEnd()),
			[
				"implementation {",
				"",
				"}",
				"",
				"export {",
				"",
				"}",
				"",
				"tests {",
				"",
				"}",
			],
		)
		// Typing starts inside the implementation.
		assert.equal(selection.active.line, 1)
		assert.equal(selection.active.character, 1)

		await vscode.commands.executeCommand(
			"workbench.action.revertAndCloseActiveEditor",
		)
	})

	it("marks a capability and what is called on it", async () => {
		let uri = vscode.Uri.file(workspaceFile("Greeting.es"))
		let document = await vscode.workspace.openTextDocument(uri)
		let legend = await vscode.commands.executeCommand(
			"vscode.provideDocumentSemanticTokensLegend",
			uri,
		)
		let { data } = await vscode.commands.executeCommand(
			"vscode.provideDocumentSemanticTokens",
			uri,
		)
		let bit = 1 << legend.tokenModifiers.indexOf("capability")
		let marked = []
		let line = 0
		let character = 0

		for (let at = 0; at < data.length; at += 5) {
			character = data[at] === 0 ? character + data[at + 1] : data[at + 1]
			line += data[at]

			if ((data[at + 4] & bit) !== 0) {
				marked.push(
					document.getText(
						new vscode.Range(
							line,
							character,
							line,
							character + data[at + 2],
						),
					),
				)
			}
		}

		assert.deepEqual(marked, ["terminal", "terminal", "print"])
	})

	it("formats the selected lines alone", async () => {
		let document = await untidy()
		let before = document.getText().split("\n")

		// The edits are asked for and applied here, since the command of the menu
		// does nothing while the window is in the background.
		let edits = await vscode.commands.executeCommand(
			"vscode.executeFormatRangeProvider",
			document.uri,
			new vscode.Range(1, 0, 1, before[1].length),
			{ tabSize: 4, insertSpaces: false },
		)
		let change = new vscode.WorkspaceEdit()

		change.set(document.uri, edits)
		assert.equal(await vscode.workspace.applyEdit(change), true)

		assert.deepEqual(document.getText().split("\n"), [
			before[0],
			"\tconstant one = 1",
			...before.slice(2),
		])
		await vscode.commands.executeCommand(
			"workbench.action.revertAndCloseActiveEditor",
		)
	})

	it("formats only what changed on a save that asks for it", async () => {
		let folder = path.dirname(workspaceFile("Greeting.es"))
		let file = vscode.Uri.file(workspaceFile("Untidy.es"))
		let git = (...args) =>
			execFileSync(
				"git",
				[
					"-c",
					"user.name=Host",
					"-c",
					"user.email=host@example.com",
					"-c",
					"commit.gpgsign=false",
					...args,
				],
				{ cwd: folder },
			)
		let settings = vscode.workspace.getConfiguration("editor")

		await vscode.workspace.fs.writeFile(
			file,
			new TextEncoder().encode(untidyText),
		)
		git("init", "--quiet")
		git("add", "--all")
		git("commit", "--quiet", "--message", "Start")

		// The Git extension says which lines changed.
		let { exports } = vscode.extensions.getExtension("vscode.git")
		let repositories = exports.getAPI(1)

		await repositories.openRepository(vscode.Uri.file(folder))
		await eventually(repositories.onDidOpenRepository, () =>
			repositories.getRepository(file) === null ? undefined : true,
		)
		await settings.update("formatOnSave", true)
		await settings.update("formatOnSaveMode", "modifications")

		try {
			await open("Untidy.es")

			let { document } = vscode.window.activeTextEditor

			await vscode.window.activeTextEditor.edit((edit) =>
				edit.insert(
					new vscode.Position(2, 0),
					"    constant   new = 3\n",
				),
			)
			await document.save()

			assert.deepEqual(document.getText().split("\n"), [
				...untidyText.split("\n").slice(0, 2),
				"\tconstant new = 3",
				...untidyText.split("\n").slice(2),
			])
		} finally {
			await settings.update("formatOnSave", undefined)
			await settings.update("formatOnSaveMode", undefined)
			await vscode.commands.executeCommand(
				"workbench.action.closeActiveEditor",
			)
			await vscode.workspace.fs.delete(file)
		}
	})
})

const untidyText = [
	"implementation {",
	"    constant   one = 1",
	"    constant   two = 2",
	"}",
	"",
].join("\n")

async function untidy() {
	let document = await vscode.workspace.openTextDocument({
		language: "essence",
		content: untidyText,
	})

	await vscode.window.showTextDocument(document)

	return document
}
