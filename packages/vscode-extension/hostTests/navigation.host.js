// Where the editor leads from a name, through the requests its menus send.
const assert = require("node:assert/strict")
const path = require("node:path")

const vscode = require("vscode")

const { activated, open, workspaceFile } = require("./host.js")

// The first place a text is written in the open file.
function placeOf(text) {
	let { document } = vscode.window.activeTextEditor

	return document.positionAt(document.getText().indexOf(text))
}

// What a command answers for a place in `Shapes.es`.
function ask(command, text) {
	return vscode.commands.executeCommand(
		command,
		vscode.Uri.file(workspaceFile("Shapes.es")),
		placeOf(text),
	)
}

// A Location as its file and the line it starts on, counted from 1.
function labelled(location) {
	let uri = location.targetUri ?? location.uri
	let range = location.targetSelectionRange ?? location.range

	return `${path.basename(uri.fsPath)}:${range.start.line + 1}`
}

describe("Navigation", () => {
	before(async () => {
		await activated()
		await open("Shapes.es")
	})

	it("links the path of an import and a URL in documentation", async () => {
		let links = await vscode.commands.executeCommand(
			"vscode.executeLinkProvider",
			vscode.Uri.file(workspaceFile("Shapes.es")),
		)
		let targets = links.map(({ target }) => target.toString())

		assert.ok(
			targets.includes(
				vscode.Uri.file(workspaceFile("Greeting.es")).toString(),
			),
			targets.join("\n"),
		)
		assert.ok(
			targets.includes("https://example.com/area"),
			targets.join("\n"),
		)
	})

	it("shows an example and a link to the website over a library method", async () => {
		let [hover] = await ask("vscode.executeHoverProvider", "multiply(")
		let text = hover.contents.map(({ value }) => value).join("\n")

		assert.match(text, /\*\*Example\*\*\s+```essence\n/)
		assert.ok(
			text.includes(
				"(https://essencelang.org/docs/library/integer#multiply)",
			),
			text,
		)
	})

	it("leads from a value to its type", async () => {
		let found = await ask("vscode.executeTypeDefinitionProvider", "tile:")

		assert.deepEqual(found.map(labelled), ["Shapes.es:11"])
	})

	it("leads from a protocol and its method to what fulfils them", async () => {
		let conformers = await ask(
			"vscode.executeImplementationProvider",
			"Shape {",
		)
		let methods = await ask(
			"vscode.executeImplementationProvider",
			"area() ->",
		)

		assert.deepEqual(conformers.map(labelled), ["Shapes.es:13"])
		assert.deepEqual(methods.map(labelled), ["Shapes.es:14"])
	})

	it("follows a call into the file that declares the function", async () => {
		let [item] = await ask("vscode.prepareCallHierarchy", 'greet("Square")')
		let calls = await vscode.commands.executeCommand(
			"vscode.provideIncomingCalls",
			item,
		)

		assert.equal(path.basename(item.uri.fsPath), "Greeting.es")
		assert.deepEqual(
			calls
				.map(
					({ from }) =>
						`${path.basename(from.uri.fsPath)} ${from.name}`,
				)
				.sort(),
			[
				"Greeting.es implementation",
				"Greeting.tests.es tests",
				"Shapes.es introduction",
			],
		)
	})

	it("shows a protocol with what conforms to it", async () => {
		let [item] = await ask("vscode.prepareTypeHierarchy", "Shape {")
		let below = await vscode.commands.executeCommand(
			"vscode.provideSubtypes",
			item,
		)

		assert.equal(item.name, "Shape")
		assert.deepEqual(
			below.map(({ name }) => name),
			["Square"],
		)
	})
})
