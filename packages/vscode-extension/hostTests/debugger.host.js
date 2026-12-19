const assert = require("node:assert/strict")

const vscode = require("vscode")

const { activated, open, workspaceFile } = require("./host.js")

// The debugging walkthrough, over the debugger the extension bundles.

// Records the messages of the Debug Adapter. Listening starts before the launch,
// so none is missed.
function recordSession() {
	let messages = []
	let waiting = []
	let settle = () => {
		waiting = waiting.filter(({ matches, resolve }) => {
			let found = messages.find(matches)

			if (found !== undefined) {
				resolve(found)
			}

			return found === undefined
		})
	}
	let registration = vscode.debug.registerDebugAdapterTrackerFactory(
		"essence",
		{
			createDebugAdapterTracker: (session) => ({
				onDidSendMessage: (message) => {
					messages.push({ session, ...message })
					settle()
				},
			}),
		},
	)
	let event = (name) =>
		new Promise((resolve) => {
			waiting.push({
				matches: (message) =>
					message.type === "event" && message.event === name,
				resolve,
			})
			settle()
		})

	return {
		event,
		output: () =>
			messages
				.filter(
					(message) =>
						message.event === "output" &&
						message.body.category === "stdout",
				)
				.map((message) => message.body.output)
				.join(""),
		// For a spec that failed, since a timeout says nothing itself.
		transcript: () =>
			messages
				.map(({ session: _, ...message }) => JSON.stringify(message))
				.join("\n"),
		dispose: () => registration.dispose(),
	}
}

// The top frame of a stopped session, and its bindings by name.
async function topFrame(session) {
	let { stackFrames } = await session.customRequest("stackTrace", {
		threadId: 1,
	})
	let { scopes } = await session.customRequest("scopes", {
		frameId: stackFrames[0].id,
	})
	let { variables } = await session.customRequest("variables", {
		variablesReference: scopes[0].variablesReference,
	})

	return {
		name: stackFrames[0].name,
		line: stackFrames[0].line,
		path: stackFrames[0].source.path,
		bindings: Object.fromEntries(
			variables.map((variable) => [variable.name, variable.value]),
		),
	}
}

function breakAt(name, line) {
	vscode.debug.addBreakpoints([
		new vscode.SourceBreakpoint(
			new vscode.Location(
				vscode.Uri.file(workspaceFile(name)),
				new vscode.Position(line - 1, 0),
			),
		),
	])
}

describe("The debugger", () => {
	let recorded

	before(activated)

	beforeEach(() => {
		recorded = recordSession()
	})

	afterEach(async function () {
		if (this.currentTest.state === "failed") {
			console.error(
				`The Debug Adapter said:\n${recorded.transcript() || "nothing"}`,
			)
		}

		await vscode.debug.stopDebugging()
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints)
		recorded.dispose()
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
