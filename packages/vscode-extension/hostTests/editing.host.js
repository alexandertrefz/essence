// What the extension adds to the editor itself.
const assert = require("node:assert/strict")

const vscode = require("vscode")

const { activated } = require("./host.js")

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
})
