// The Test Explorer walkthrough. The test observer API is a proposed one, and it
// reads what the Testing view holds. The released API only writes it.
const assert = require("node:assert/strict")

const vscode = require("vscode")

const { activated, eventually, open, workspaceFile } = require("./host.js")

// Nests the labels as the Testing view does.
function tree(result) {
	return result.children.length === 0
		? result.label
		: { [result.label]: result.children.map(tree) }
}

// Every result at the end of a branch.
function leaves(result) {
	return result.children.length === 0
		? [result]
		: result.children.flatMap(leaves)
}

describe("The Test Explorer", () => {
	let observer
	// Every test VS Code heard of, by label, in the order it did.
	let listed = []

	before(async () => {
		observer = vscode.tests.createTestObserver()
		observer.onDidChangeTest(({ added }) => {
			listed.push(...added.map((test) => test.label))
		})
		await activated()
	})

	after(() => observer?.dispose())

	it("lists the workspace's tests without a run being asked for", async () => {
		// The first is the root VS Code puts over the extension's tests.
		let names = [
			"Essence Tests",
			"Greeting.tests.es",
			"greet",
			"greets by name",
			"says goodbye",
		]

		await eventually(observer.onDidChangeTest, () =>
			names.every((name) => listed.includes(name)) ? true : undefined,
		)
		assert.deepEqual([...listed].sort(), names)
	})

	it("shows a failed run's expected and actual values", async () => {
		let known = vscode.tests.testResults.length

		await vscode.commands.executeCommand("testing.runAll")

		let { results } = await eventually(
			vscode.tests.onDidChangeTestResults,
			() =>
				vscode.tests.testResults.length > known
					? vscode.tests.testResults[0]
					: undefined,
		)

		assert.deepEqual(results.map(tree), [
			{
				"Essence Tests": [
					{
						"Greeting.tests.es": [
							{ greet: ["greets by name", "says goodbye"] },
						],
					},
				],
			},
		])

		let states = new Map(
			results
				.flatMap(leaves)
				.map((result) => [result.label, result.taskStates[0]]),
		)

		assert.equal(
			states.get("greets by name").state,
			vscode.TestResultState.Passed,
		)

		let failed = states.get("says goodbye")

		assert.equal(failed.state, vscode.TestResultState.Failed)
		assert.equal(failed.messages.length, 1)

		let [message] = failed.messages

		assert.equal(message.expectedOutput, '"Goodbye, Grace!"')
		assert.equal(message.actualOutput, '"Hello, Grace!"')
		assert.equal(
			message.location.uri.fsPath,
			workspaceFile("Greeting.tests.es"),
		)
		// Line 15 of the file, the failed `expect`.
		assert.equal(message.location.range.start.line, 14)
	})

	// Read off Problems, since VS Code's observer leaves out the session's own
	// runs. A session that is off holds no failure to publish after an edit, and
	// starting it runs everything once. The edit is in the file under test, since
	// the task specs need the test file closed. VS Code counts a file as open for
	// minutes after an extension opened it.
	it("switches the live session with the continuous-run button", async () => {
		let uri = vscode.Uri.file(workspaceFile("Greeting.tests.es"))
		let failing = () =>
			vscode.languages
				.getDiagnostics(uri)
				.some(({ code }) => (code?.value ?? code) === "test-failed")
		let failure = (expected) =>
			eventually(vscode.languages.onDidChangeDiagnostics, () =>
				failing() === expected ? true : undefined,
			)

		await open("Greeting.es")
		await failure(true)
		await vscode.commands.executeCommand("testing.startContinuousRun")
		await vscode.commands.executeCommand("testing.stopContinuousRun")

		let edit = new vscode.WorkspaceEdit()

		edit.insert(
			vscode.window.activeTextEditor.document.uri,
			new vscode.Position(0, 0),
			"\n",
		)
		assert.equal(await vscode.workspace.applyEdit(edit), true)
		await failure(false)

		// Left on, as the setting has it.
		await vscode.commands.executeCommand("testing.startContinuousRun")
		await failure(true)
		await vscode.commands.executeCommand(
			"workbench.action.revertAndCloseActiveEditor",
		)
	})
})
