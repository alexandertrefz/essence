import fs from "node:fs"
import path from "node:path"

import * as vscode from "vscode"

// What the `{ }` area of the status bar says about an Essence file: the Language
// Server, the project file that applies, and the tests. Each is an entry of its
// own there, with one command. VS Code shows them for Essence files only.

const selector = { language: "essence" }

const projectFileName = "essence.json"

// The nearest project file in the directory of a file or above it, which is the
// one the compiler reads for it.
export function findProjectFile(filePath, exists) {
	let directory = path.dirname(filePath)

	while (true) {
		let candidate = path.join(directory, projectFileName)

		if (exists(candidate)) {
			return candidate
		}

		let parent = path.dirname(directory)

		if (parent === directory) {
			return undefined
		}

		directory = parent
	}
}

// The tests as a sentence. The worst count comes first, since a narrow popup
// cuts the end off.
export function describeTally({ passed, failed, skipped }) {
	let parts = [
		[failed, "failed"],
		[passed, "passed"],
		[skipped, "skipped"],
	].filter(([count]) => count > 0)

	return parts.length === 0
		? "No tests"
		: parts.map(([count, outcome]) => `${count} ${outcome}`).join(", ")
}

export function createStatus() {
	let create = (id, name) => {
		let item = vscode.languages.createLanguageStatusItem(id, selector)

		item.name = name

		return item
	}
	let server = create("essence.server", "Essence Language Server")
	let project = create("essence.project", "Essence Project File")
	let tests = create("essence.tests", "Essence Tests")

	server.command = {
		command: "essence.restartServer",
		title: "Restart",
	}

	// The states of the server. `detail` names the server in use.
	function setServer({ text, detail, busy = false, failed = false }) {
		server.text = text
		server.detail = detail
		server.busy = busy
		server.severity = failed
			? vscode.LanguageStatusSeverity.Error
			: vscode.LanguageStatusSeverity.Information
	}

	function setTests(tally) {
		tests.text = describeTally(tally)
		tests.detail = tally.failed > 0 ? "Failing tests" : "Tests"
		// A failing test marks the `{ }` itself, so it shows without a click.
		tests.severity =
			tally.failed > 0
				? vscode.LanguageStatusSeverity.Warning
				: vscode.LanguageStatusSeverity.Information
		tests.command =
			tally.failed > 0
				? { command: "essence.test.runFailed", title: "Re-run Failed" }
				: { command: "essence.test.showOutput", title: "Show Output" }
	}

	// Follows the active editor. Another language's keeps the last answer, since
	// the entry is hidden there.
	function refreshProject() {
		let document = vscode.window.activeTextEditor?.document

		if (document === undefined || document.languageId !== "essence") {
			return
		}

		let filePath =
			document.uri.scheme === "file"
				? findProjectFile(document.uri.fsPath, fs.existsSync)
				: undefined

		if (filePath === undefined) {
			project.text = `No ${projectFileName}`
			project.detail = "The default settings apply"
			project.command = undefined

			return
		}

		project.text = vscode.workspace.asRelativePath(filePath)
		project.detail = "Project file"
		project.command = {
			command: "vscode.open",
			title: "Open",
			arguments: [vscode.Uri.file(filePath)],
		}
	}

	let watcher = vscode.workspace.createFileSystemWatcher(
		`**/${projectFileName}`,
		false,
		// What the file says does not move which one applies.
		true,
		false,
	)
	let subscriptions = [
		watcher,
		watcher.onDidCreate(refreshProject),
		watcher.onDidDelete(refreshProject),
		vscode.window.onDidChangeActiveTextEditor(refreshProject),
	]

	setTests({ passed: 0, failed: 0, skipped: 0 })
	refreshProject()

	return {
		setServer,
		setTests,
		dispose: () => {
			for (let each of [server, project, tests, ...subscriptions]) {
				each.dispose()
			}
		},
	}
}
