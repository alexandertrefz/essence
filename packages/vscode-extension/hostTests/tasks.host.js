// The Run button and the tasks, over the CLI the extension ships.
const assert = require("node:assert/strict")

const vscode = require("vscode")

const { activated, eventually, open, workspaceFile } = require("./host.js")

// Runs the task of a command and answers its exit code.
async function runTask(command) {
	let tasks = await vscode.tasks.fetchTasks({ type: "essence" })
	let task = tasks.find(({ definition }) => definition.command === command)
	let subscription
	let ended = new Promise((resolve) => {
		subscription = vscode.tasks.onDidEndTaskProcess((event) => {
			if (event.execution.task.definition.command === command) {
				resolve(event.exitCode)
			}
		})
	})

	try {
		await vscode.tasks.executeTask(task)

		return await ended
	} finally {
		subscription.dispose()
	}
}

describe("Running without a terminal", () => {
	before(activated)

	it("runs the open file from the Run button", async () => {
		let output = []
		let exited = new Promise((resolve) => {
			let registration = vscode.debug.registerDebugAdapterTrackerFactory(
				"essence",
				{
					createDebugAdapterTracker: () => ({
						onDidSendMessage: ({ event, body }) => {
							if (
								event === "output" &&
								body.category === "stdout"
							) {
								output.push(body.output)
							}

							if (event === "exited") {
								registration.dispose()
								resolve(body.exitCode)
							}
						},
					}),
				},
			)
		})

		await open("Greeting.es")
		await vscode.commands.executeCommand("essence.run")

		assert.equal(await exited, 0)
		assert.equal(output.join(""), "Hello, Ada!\n")
	})

	it("lists a check, a build and a test run", async () => {
		let tasks = await vscode.tasks.fetchTasks({ type: "essence" })

		assert.deepEqual(tasks.map(({ name }) => name).sort(), [
			"build",
			"check",
			"test",
		])
	})

	it("checks the workspace", async () => {
		assert.equal(await runTask("check"), 0)
	})

	it("puts what a task reports into Problems", async () => {
		// The matcher leaves an open file to the Language Server.
		await vscode.commands.executeCommand("workbench.action.closeAllEditors")

		assert.equal(await runTask("test"), 1)

		let uri = vscode.Uri.file(workspaceFile("Greeting.tests.es"))
		// The Server reports the failure too, with a longer message.
		let problem = await eventually(
			vscode.languages.onDidChangeDiagnostics,
			() =>
				vscode.languages
					.getDiagnostics(uri)
					.find(
						({ message }) =>
							message === "'greet › says goodbye' failed",
					),
		)

		assert.equal(problem.code, "test-failed")
		assert.equal(problem.severity, vscode.DiagnosticSeverity.Error)
		assert.equal(problem.range.start.line, 14)
	})
})
