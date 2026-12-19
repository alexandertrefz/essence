const path = require("node:path")

const vscode = require("vscode")

// What both walkthroughs need of VS Code.

const extensionId = "essence.essence-language"

function workspaceFile(name) {
	let [folder] = vscode.workspace.workspaceFolders ?? []

	return path.join(folder.uri.fsPath, name)
}

async function activated() {
	let extension = vscode.extensions.getExtension(extensionId)

	if (extension === undefined) {
		throw new Error(`VS Code did not load '${extensionId}'.`)
	}

	await extension.activate()
}

async function open(name) {
	await vscode.window.showTextDocument(vscode.Uri.file(workspaceFile(name)))
}

// The first answer `read` gives that is not undefined, asked again at every
// `event`. Waits on the event rather than on a clock; a test that never sees it
// ends on its own timeout.
function eventually(event, read) {
	return new Promise((resolve, reject) => {
		let subscription
		let ask = () => {
			try {
				let answer = read()

				if (answer !== undefined) {
					subscription?.dispose()
					resolve(answer)

					return true
				}
			} catch (error) {
				subscription?.dispose()
				reject(error)

				return true
			}

			return false
		}

		subscription = event(ask)
		ask()
	})
}

module.exports = { activated, eventually, open, workspaceFile }
