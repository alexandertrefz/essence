// The debugging walkthrough, over the debugger the extension bundles.
const assert = require("node:assert/strict")

const vscode = require("vscode")

const {
	breakAt,
	endSession,
	recordSession,
	topFrame,
} = require("./debugging.js")
const { activated, open, workspaceFile } = require("./host.js")

describe("The debugger", () => {
	let recorded

	before(activated)

	beforeEach(() => {
		recorded = recordSession()
	})

	afterEach(async function () {
		await endSession(recorded, this.currentTest)
	})

	it("runs the open file on F5 with no launch.json", async () => {
		await open("Greeting.es")
		await vscode.commands.executeCommand("workbench.action.debug.start")

		let { body } = await recorded.event("exited")

		assert.equal(body.exitCode, 0)
		assert.equal(recorded.output(), "Hello, Ada!\n")
	})

	it("stops at a breakpoint, shows Essence values and steps", async () => {
		breakAt("Greeting.es", 7)
		await open("Greeting.es")
		await vscode.commands.executeCommand("workbench.action.debug.start")

		let { session, body } = await recorded.event("stopped")

		assert.equal(body.reason, "breakpoint")

		let stopped = await topFrame(session)

		assert.equal(stopped.name, "greet")
		assert.equal(stopped.line, 7)
		assert.equal(stopped.path, workspaceFile("Greeting.es"))
		assert.equal(stopped.bindings.name, '"Ada"')

		await session.customRequest("continue", { threadId: 1 })
		await recorded.event("exited")
		assert.equal(recorded.output(), "Hello, Ada!\n")
	})

	it("stops inside a test that the Debug lens starts", async () => {
		breakAt("Greeting.tests.es", 10)

		// Answers once the session is over, so it is awaited at the end.
		let debugged = vscode.commands.executeCommand("essence.test.debug", {
			filePath: workspaceFile("Greeting.tests.es"),
		})
		let { session } = await recorded.event("stopped")
		let stopped = await topFrame(session)

		assert.equal(stopped.line, 10)
		assert.equal(stopped.path, workspaceFile("Greeting.tests.es"))
		assert.equal(stopped.bindings.greeting, '"Hello, Grace!"')

		await session.customRequest("continue", { threadId: 1 })

		let { body } = await recorded.event("exited")

		// The file's other test fails on purpose, and so does the session.
		assert.equal(body.exitCode, 1)
		assert.match(recorded.output(), /1 passed, 1 failed/)
		await debugged
	})
})
