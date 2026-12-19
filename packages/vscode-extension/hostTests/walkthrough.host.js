// Every button of the Getting Started walkthrough, pressed in order in a folder
// that holds no project yet.
const assert = require("node:assert/strict")
const fs = require("node:fs")

const vscode = require("vscode")

const { activated, eventually, workspaceFile } = require("./host.js")

const sample = workspaceFile("hello.es")

function press(step) {
	return vscode.commands.executeCommand(`essence.walkthrough.${step}`)
}

// The next event of a kind that the Debug Adapter sends, with its session.
function nextDebugEvent(name) {
	return new Promise((resolve) => {
		let registration = vscode.debug.registerDebugAdapterTrackerFactory(
			"essence",
			{
				createDebugAdapterTracker: (session) => ({
					onDidSendMessage: ({ event, body }) => {
						if (event === name) {
							registration.dispose()
							resolve({ session, body })
						}
					},
				}),
			},
		)
	})
}

describe("The walkthrough", () => {
	before(activated)

	after(async () => {
		await vscode.debug.stopDebugging()
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints)
	})

	it("creates a project file", async () => {
		let file = workspaceFile("essence.json")

		fs.rmSync(file)
		await press("project")

		assert.match(fs.readFileSync(file, "utf8"), /"skipTags"/)
		assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, file)
	})

	it("writes the sample once and leaves the reader's edits alone", async () => {
		await press("program")

		let written = fs.readFileSync(sample, "utf8")

		assert.match(written, /function greet/)

		fs.writeFileSync(sample, written.replace('"Ada"', '"Alan"'))
		await press("program")
		assert.match(fs.readFileSync(sample, "utf8"), /"Alan"/)
	})

	it("runs the sample while another tab is in front", async () => {
		await vscode.commands.executeCommand("workbench.action.closeAllEditors")

		let exited = nextDebugEvent("exited")

		await press("run")
		assert.equal((await exited).body.exitCode, 0)
	})

	it("runs its test", async () => {
		let known = vscode.tests.testResults.length

		await press("test")

		let { results } = await eventually(
			vscode.tests.onDidChangeTestResults,
			() =>
				vscode.tests.testResults.length > known
					? vscode.tests.testResults[0]
					: undefined,
		)

		assert.match(JSON.stringify(results.map(labels)), /greets by name/)
	})

	it("stops it on its first constant", async () => {
		let stopped = nextDebugEvent("stopped")

		await press("debug")

		let { session, body } = await stopped

		assert.equal(body.reason, "breakpoint")

		let { stackFrames } = await session.customRequest("stackTrace", {
			threadId: 1,
		})

		assert.equal(stackFrames[0].name, "greet")
		assert.equal(stackFrames[0].source.path, sample)
	})
})

function labels(result) {
	return [result.label, ...result.children.map(labels)]
}
