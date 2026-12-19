const vscode = require("vscode")

const { workspaceFile } = require("./host.js")

// Records the messages of the Debug Adapter, when called before the launch.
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
	// The first event of a name, or a later one by its count.
	let event = (name, count = 1) =>
		new Promise((resolve) => {
			waiting.push({
				matches: (message) =>
					message.type === "event" &&
					message.event === name &&
					messages
						.filter((each) => each.event === name)
						.indexOf(message) ===
						count - 1,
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
			messages.map(({ session: _, ...message }) =>
				JSON.stringify(message),
			),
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

function breakAt(name, line, { condition, logMessage } = {}) {
	vscode.debug.addBreakpoints([
		new vscode.SourceBreakpoint(
			new vscode.Location(
				vscode.Uri.file(workspaceFile(name)),
				new vscode.Position(line - 1, 0),
			),
			true,
			condition,
			undefined,
			logMessage,
		),
	])
}

async function endSession(recorded, test) {
	if (test.state === "failed") {
		console.error("The Debug Adapter said:")

		// A line each, and no long ones: VS Code prints nothing of a text it
		// finds too large.
		for (let line of recorded.transcript()) {
			console.error(line.slice(0, 1000))
		}
	}

	await vscode.debug.stopDebugging()
	vscode.debug.removeBreakpoints(vscode.debug.breakpoints)
	recorded.dispose()
}

module.exports = { breakAt, endSession, recordSession, topFrame }
