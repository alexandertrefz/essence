import fs from "node:fs"
import path from "node:path"

import * as vscode from "vscode"

// What the buttons of the Getting Started walkthrough do. The walkthrough is the
// active editor while its buttons are pressed, so each one opens the sample
// program before it acts on it.

const sampleName = "hello.es"

// The folder the walkthrough works in, or nothing after asking for one. Opening a
// folder reloads the window, so the step is pressed again there.
async function folderOrAsk() {
	let [folder] = vscode.workspace.workspaceFolders ?? []

	if (folder !== undefined) {
		return folder
	}

	let choice = await vscode.window.showInformationMessage(
		"Essence: open a folder for your first project.",
		"Open Folder",
	)

	if (choice === "Open Folder") {
		await vscode.commands.executeCommand("vscode.openFolder")
	}

	return undefined
}

// `runCli` runs a CLI command in a folder to its end, `runTests` the tests of a
// file, and `startFile` the file in the active editor.
export function createWalkthrough({
	extensionPath,
	runCli,
	runTests,
	startFile,
}) {
	// Shows the sample, which is written where none is. One that is there is the
	// reader's by now, and stays as it is.
	async function openSample() {
		let folder = await folderOrAsk()

		if (folder === undefined) {
			return undefined
		}

		let filePath = path.join(folder.uri.fsPath, sampleName)

		if (!fs.existsSync(filePath)) {
			fs.copyFileSync(
				path.join(extensionPath, "walkthrough", sampleName),
				filePath,
				fs.constants.COPYFILE_EXCL,
			)
		}

		await vscode.window.showTextDocument(vscode.Uri.file(filePath), {
			preview: false,
		})

		return filePath
	}

	return {
		// Writes the project file through `essence init`, or shows the one there.
		async project() {
			let folder = await folderOrAsk()

			if (folder === undefined) {
				return
			}

			let filePath = path.join(folder.uri.fsPath, "essence.json")

			if (!fs.existsSync(filePath)) {
				await runCli(folder, "init")
			}

			if (fs.existsSync(filePath)) {
				await vscode.window.showTextDocument(
					vscode.Uri.file(filePath),
					{
						preview: false,
					},
				)
			}
		},

		program: openSample,

		async run() {
			if ((await openSample()) !== undefined) {
				await startFile(true)
			}
		},

		async test() {
			let filePath = await openSample()

			if (filePath !== undefined) {
				await vscode.commands.executeCommand(
					"workbench.view.testing.focus",
				)
				await runTests(filePath)
			}
		},

		// Stops on the first constant, unless the reader has a breakpoint already.
		async debug() {
			let filePath = await openSample()

			if (filePath === undefined) {
				return
			}

			let uri = vscode.Uri.file(filePath)
			let isInSample = (breakpoint) =>
				breakpoint instanceof vscode.SourceBreakpoint &&
				breakpoint.location.uri.toString() === uri.toString()
			let line = vscode.window.activeTextEditor.document
				.getText()
				.split("\n")
				.findIndex((text) => text.trimStart().startsWith("constant "))

			if (!vscode.debug.breakpoints.some(isInSample) && line !== -1) {
				vscode.debug.addBreakpoints([
					new vscode.SourceBreakpoint(
						new vscode.Location(uri, new vscode.Position(line, 0)),
					),
				])
			}

			await startFile(false)
		},
	}
}
