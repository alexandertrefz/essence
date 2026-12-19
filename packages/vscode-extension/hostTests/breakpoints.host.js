// What a paused program offers beyond a plain breakpoint, as VS Code asks for it.
const assert = require("node:assert/strict")
const path = require("node:path")

const vscode = require("vscode")

const {
	breakAt,
	endSession,
	recordSession,
	topFrame,
} = require("./debugging.js")
const { activated, eventually, open, workspaceFile } = require("./host.js")

const program = "Totals.es"
const doubleBody = 7
const total = 11
const within = 12

describe("A paused program", () => {
	let recorded

	before(activated)

	beforeEach(async () => {
		recorded = recordSession()
		await open(program)
	})

	afterEach(async function () {
		await endSession(recorded, this.currentTest)
	})

	async function start() {
		await vscode.commands.executeCommand("workbench.action.debug.start")
	}

	it("stops only where a breakpoint's condition holds", async () => {
		breakAt(program, doubleBody, { condition: "value::is(6)" })
		await start()

		let { session } = await recorded.event("stopped")

		assert.equal((await topFrame(session)).bindings.value, "6")
		await session.customRequest("continue", { threadId: 1 })
		await recorded.event("exited")
	})

	it("writes a log message and runs on", async () => {
		breakAt(program, doubleBody, { logMessage: "doubling {value}" })
		await start()
		await recorded.event("exited")

		let written = recorded.transcript().join("\n")

		assert.match(written, /doubling 3/)
		assert.match(written, /doubling 6/)
		assert.doesNotMatch(written, /"event":"stopped"/)
	})

	it("stops on a Function by its name", async () => {
		vscode.debug.addBreakpoints([new vscode.FunctionBreakpoint("double")])
		await start()

		let { session, body } = await recorded.event("stopped")
		let stopped = await topFrame(session)

		assert.equal(body.reason, "function breakpoint")
		assert.equal(stopped.name, "double")
		assert.equal(stopped.line, doubleBody)
	})

	it("shows the values of a line in the editor", async () => {
		breakAt(program, within)
		await start()

		let { session } = await recorded.event("stopped")
		let { stackFrames } = await session.customRequest("stackTrace", {
			threadId: 1,
		})
		let stoppedLocation = new vscode.Range(within - 1, 0, within - 1, 0)
		let values = await vscode.commands.executeCommand(
			"vscode.executeInlineValueProvider",
			vscode.Uri.file(workspaceFile(program)),
			new vscode.Range(0, 0, within, 0),
			{ frameId: stackFrames[0].id, stoppedLocation },
		)

		assert.ok(
			values.some(
				(value) =>
					value.range.start.line === total - 1 &&
					(value.variableName ?? value.expression) === "total",
			),
			JSON.stringify(values),
		)
	})

	it("evaluates and completes Essence where it is paused", async () => {
		breakAt(program, within)
		await start()

		let { session } = await recorded.event("stopped")
		let { stackFrames } = await session.customRequest("stackTrace", {
			threadId: 1,
		})
		let frameId = stackFrames[0].id
		let { result } = await session.customRequest("evaluate", {
			expression: "double(total)::add(lowest)",
			frameId,
			context: "repl",
		})
		let text = "total::isBe"
		let { targets } = await session.customRequest("completions", {
			frameId,
			text,
			column: text.length + 1,
		})

		assert.equal(result, "27")
		assert.ok(targets.some(({ label }) => label === "isBetween"))
	})

	it("enters the call that is chosen", async () => {
		breakAt(program, total)
		await start()

		let { session } = await recorded.event("stopped")
		let { stackFrames } = await session.customRequest("stackTrace", {
			threadId: 1,
		})
		let { targets } = await session.customRequest("stepInTargets", {
			frameId: stackFrames[0].id,
		})

		assert.deepEqual(
			targets.map(({ label }) => label),
			["double()", "double()"],
		)

		let stepped = recorded.event("stopped", 2)

		// The outer call is written first, and takes what the inner one answers.
		await session.customRequest("stepIn", {
			threadId: 1,
			targetId: targets[0].id,
		})
		await stepped
		assert.equal((await topFrame(session)).bindings.value, "6")
	})

	it("opens the standard library's source on a step into it", async () => {
		breakAt(program, within)
		await start()

		let { session } = await recorded.event("stopped")

		// The command steps the frame that VS Code shows, which it picks after the
		// stop. Until then it still shows one of the session before.
		await eventually(vscode.debug.onDidChangeActiveStackItem, () => {
			let shown = vscode.debug.activeStackItem

			return shown?.session.id === session.id ? shown.frameId : undefined
		})
		await vscode.commands.executeCommand("workbench.action.debug.stepInto")

		let editor = await eventually(
			vscode.window.onDidChangeActiveTextEditor,
			() => {
				let active = vscode.window.activeTextEditor

				return active !== undefined &&
					path.basename(active.document.uri.fsPath) !== program
					? active
					: undefined
			},
		)

		assert.equal(path.basename(editor.document.uri.fsPath), "Orderable.es")
		assert.match(editor.document.getText(), /isBetween/)
	})
})
