import { beforeEach, describe, expect, it, mock } from "bun:test"

// As much of VS Code as the two providers ask for.
class StubRange {
	start: { line: number; character: number }
	end: { line: number; character: number }

	constructor(
		line: number,
		character: number,
		endLine: number,
		endCharacter: number,
	) {
		this.start = { line, character }
		this.end = { line: endLine, character: endCharacter }
	}

	get isEmpty() {
		return (
			this.start.line === this.end.line &&
			this.start.character === this.end.character
		)
	}

	// As VS Code's own Range reads on the wire.
	toJSON() {
		return [this.start, this.end]
	}

	// Whole lines are enough here. Two that only touch do intersect.
	intersection(other: StubRange) {
		return this.start.line <= other.end.line &&
			other.start.line <= this.end.line
			? this
			: undefined
	}
}

class StubEdit {
	additionalEdit: { edits: Array<{ newText: string }> } | undefined

	constructor(
		public insertText: string,
		public title: string,
	) {}
}

type Transfer = Map<string, { asString: () => Promise<string> }>
type Provider = {
	prepareDocumentPaste: (
		document: unknown,
		ranges: Array<StubRange>,
		transfer: Transfer,
	) => Promise<void>
	provideDocumentPasteEdits: (
		document: unknown,
		ranges: Array<StubRange>,
		transfer: Transfer,
	) => Promise<Array<StubEdit> | undefined>
	provideDocumentDropEdits: (
		document: unknown,
		position: unknown,
		transfer: Transfer,
	) => Promise<StubEdit | undefined>
}

let paste: Provider
let drop: Provider

class StubItem {
	constructor(private value: string) {}
	asString = () => Promise.resolve(this.value)
}

mock.module("vscode", () => ({
	Range: StubRange,
	TextEdit: class {
		constructor(
			public range: StubRange,
			public newText: string,
		) {}
	},
	WorkspaceEdit: class {
		edits: Array<unknown> = []
		set(_uri: unknown, edits: Array<unknown>) {
			this.edits = edits
		}
	},
	DataTransferItem: StubItem,
	DocumentPasteEdit: StubEdit,
	DocumentDropEdit: StubEdit,
	DocumentDropOrPasteEditKind: {
		Text: { append: (...parts: Array<string>) => parts.join(".") },
	},
	Disposable: { from: () => ({ dispose: () => {} }) },
	languages: {
		registerDocumentPasteEditProvider: (_: unknown, given: Provider) => {
			paste = given
		},
		registerDocumentDropEditProvider: (_: unknown, given: Provider) => {
			drop = given
		},
	},
}))

// Imported after the mock, which a static import would evaluate before.
const { createImportTransfer } = await import("../importTransfer.js")

const imports = [{ local: "greet", from: { kind: "host" } }]
const importEdit = {
	range: {
		start: { line: 0, character: 0 },
		end: { line: 0, character: 0 },
	},
	newText: "import {}\n\n",
}
let documentOf = (name: string) => ({
	lineAt: () => ({ text: "\tgreet()" }),
	uri: { toString: () => `file:///project/${name}` },
})
let asked: Array<{ method: string; params: Record<string, unknown> }>
let answers: Record<string, unknown>

describe("imports on paste and on drop", () => {
	beforeEach(() => {
		asked = []
		answers = {
			"essence/copiedImports": imports,
			"essence/pastedImports": [importEdit],
			"essence/droppedFiles": [importEdit],
		}
		createImportTransfer({
			ask: async (method: string, params: Record<string, unknown>) => {
				asked.push({
					method,
					params: JSON.parse(JSON.stringify(params)),
				})

				return answers[method]
			},
		})
	})

	async function copied(
		text = "greet()",
		range = new StubRange(4, 0, 6, 0),
	): Promise<Transfer> {
		let transfer: Transfer = new Map([["text/plain", new StubItem(text)]])

		await paste.prepareDocumentPaste(
			documentOf("Source.es"),
			[range],
			transfer,
		)

		return transfer
	}

	let pasteAt = (
		transfer: Transfer,
		line = 9,
		range = new StubRange(line, 0, line, 0),
	) =>
		paste.provideDocumentPasteEdits(
			documentOf("Main.es"),
			[range],
			transfer,
		)

	it("hands the server what the copy answered, and pastes the text as it is", async () => {
		let [edit] = (await pasteAt(await copied()))!

		expect(asked.at(-1)).toEqual({
			method: "essence/pastedImports",
			params: { uri: "file:///project/Main.es", imports },
		})
		expect(edit!.insertText).toBe("greet()")
		expect(edit!.additionalEdit!.edits).toMatchObject([
			{ newText: "import {}\n\n" },
		])
	})

	it("sends the copied ranges as the protocol writes them", async () => {
		await copied()

		expect(asked).toEqual([
			{
				method: "essence/copiedImports",
				params: {
					uri: "file:///project/Source.es",
					ranges: [
						{
							start: { line: 4, character: 0 },
							end: { line: 6, character: 0 },
						},
					],
				},
			},
		])
	})

	// Without an edit VS Code pastes as it always does.
	it("stays out of a paste that needs no import", async () => {
		answers["essence/copiedImports"] = []
		expect(await pasteAt(await copied())).toBeUndefined()
		expect(asked).toHaveLength(1)

		answers["essence/copiedImports"] = imports
		answers["essence/pastedImports"] = []
		expect(await pasteAt(await copied())).toBeUndefined()

		answers["essence/pastedImports"] = undefined
		expect(await pasteAt(await copied())).toBeUndefined()
	})

	// Copied with nothing selected, which VS Code pastes above the cursor's line.
	it("puts a line copied whole above the line of the cursor", async () => {
		let line = new StubRange(4, 0, 4, 8)
		let [above] = (await pasteAt(
			await copied("\tgreet()\n", line),
			9,
			new StubRange(9, 5, 9, 5),
		))!

		expect(above!.insertText).toBe("")
		expect(above!.additionalEdit!.edits).toMatchObject([
			{ newText: "import {}\n\n" },
			{
				newText: "\tgreet()\n",
				range: { start: { line: 9, character: 0 } },
			},
		])

		// The same line selected by hand has no line break, and a selection to
		// paste over is replaced.
		let [selected] = (await pasteAt(await copied("\tgreet()", line)))!
		let [over] = (await pasteAt(
			await copied("\tgreet()\n", line),
			9,
			new StubRange(9, 0, 9, 5),
		))!

		expect(selected!.insertText).toBe("\tgreet()")
		expect(over!.insertText).toBe("\tgreet()\n")
	})

	it("stays out of a paste into the import block", async () => {
		expect(await pasteAt(await copied(), 0)).toBeUndefined()
	})

	it("imports the Essence files of a drop, apart from the file itself", async () => {
		let edit = await drop.provideDocumentDropEdits(
			documentOf("Main.es"),
			{},
			new Map([
				[
					"text/uri-list",
					new StubItem(
						[
							"file:///project/Shapes.es",
							"file:///project/Main.es",
							"file:///project/notes.md",
						].join("\r\n"),
					),
				],
			]),
		)

		expect(asked).toEqual([
			{
				method: "essence/droppedFiles",
				params: {
					uri: "file:///project/Main.es",
					files: ["file:///project/Shapes.es"],
				},
			},
		])
		expect(edit!.insertText).toBe("")
		expect(edit!.additionalEdit!.edits).toHaveLength(1)
	})

	it("leaves the drop of any other file to VS Code", async () => {
		expect(
			await drop.provideDocumentDropEdits(
				documentOf("Main.es"),
				{},
				new Map([
					["text/uri-list", new StubItem("file:///project/a.png")],
				]),
			),
		).toBeUndefined()
		expect(asked).toEqual([])
	})
})
