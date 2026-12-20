// The debugger at an app that runs already, which `testHost.js` started.
const assert = require("node:assert/strict")
const path = require("node:path")

const vscode = require("vscode")

const { endSession, recordSession, topFrame } = require("./debugging.js")
const { activated } = require("./host.js")

describe("Attaching to a running app", () => {
	let recorded

	before(activated)

	beforeEach(() => {
		recorded = recordSession()
	})

	afterEach(async function () {
		await endSession(recorded, this.currentTest)
	})

	it("stops in its Essence module and lets it go on again", async () => {
		let file = path.join(process.env.ESSENCE_APP, "src", "Order.es")

		vscode.debug.addBreakpoints([
			new vscode.SourceBreakpoint(
				new vscode.Location(
					vscode.Uri.file(file),
					new vscode.Position(4, 0),
				),
			),
		])
		assert.equal(
			await vscode.debug.startDebugging(undefined, {
				type: "essence",
				request: "attach",
				name: "Attach",
				port: Number(process.env.ESSENCE_APP_PORT),
			}),
			true,
		)

		let { session, body } = await recorded.event("stopped")

		assert.equal(body.reason, "breakpoint")

		let stopped = await topFrame(session)

		assert.equal(stopped.name, "order")
		assert.equal(stopped.line, 5)
		assert.equal(stopped.path, file)
		assert.deepEqual(stopped.bindings, { count: "3", whole: "4" })

		// The app calls it again, which it can only once it goes on.
		await session.customRequest("continue", { threadId: 1 })
		await recorded.event("stopped", 2)
	})
})
