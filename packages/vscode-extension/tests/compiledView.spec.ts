import { beforeEach, describe, expect, it, mock } from "bun:test"

// As much of VS Code as the view asks for. An event is a list of listeners, and
// `fire` calls them.
function createEvent() {
	let listeners: Array<(value: unknown) => void> = []

	return {
		event: (listener: (value: unknown) => void) => {
			listeners.push(listener)

			return { dispose: () => {} }
		},
		fire: (value?: unknown) => {
			for (let listener of listeners) {
				listener(value)
			}
		},
	}
}

type StubUri = { scheme: string; path: string; toString: () => string }
type Editor = {
	document: { uri: StubUri; languageId: string }
	viewColumn?: number
}
type Provider = { provideTextDocumentContent: (uri: StubUri) => string }

let uri = (scheme: string, path: string): StubUri => ({
	scheme,
	path,
	toString: () => `${scheme}:${path}`,
})
let source = (name: string): Editor => ({
	document: { uri: uri("file", `/project/${name}`), languageId: "essence" },
	viewColumn: 1,
})

let window: {
	activeTextEditor: Editor | undefined
	visibleTextEditors: Array<Editor>
	shown: Array<number>
	messages: Array<string>
}
let provider: Provider
let active = createEvent()

mock.module("vscode", () => ({
	Uri: {
		from: ({ scheme, path }: { scheme: string; path: string }) =>
			uri(scheme, path),
	},
	ViewColumn: { Beside: -2 },
	EventEmitter: class {
		private source = createEvent()
		event = this.source.event
		fire = this.source.fire
		dispose() {}
	},
	window: {
		get activeTextEditor() {
			return window.activeTextEditor
		},
		get visibleTextEditors() {
			return window.visibleTextEditors
		},
		onDidChangeActiveTextEditor: (listener: (value: unknown) => void) =>
			active.event(listener),
		onDidChangeVisibleTextEditors: createEvent().event,
		showInformationMessage: (message: string) => {
			window.messages.push(message)
		},
		showTextDocument: (
			document: Editor["document"],
			{ viewColumn }: { viewColumn: number },
		) => {
			window.shown.push(viewColumn)
			window.visibleTextEditors.push({ document, viewColumn: 2 })
		},
	},
	workspace: {
		onDidChangeTextDocument: createEvent().event,
		registerTextDocumentContentProvider: (
			_scheme: string,
			registered: Provider,
		) => {
			provider = registered

			return { dispose: () => {} }
		},
		openTextDocument: (opened: StubUri) => ({
			uri: opened,
			languageId: "javascript",
		}),
	},
}))

// Imported after the mock, which a static import would evaluate before.
const {
	createCompiledView,
	describe: described,
	stages,
} = await import("../compiledView.js")

const javascript = stages.find(
	({ name }: { name: string }) => name === "javascript",
)!

type Answer = { text?: string; problem?: string } | undefined

// Answers on demand, so a spec decides what overtakes what.
function createServer() {
	let asked: Array<{ uri: string; answer: (value: Answer) => void }> = []

	return {
		asked,
		ask: (askedUri: string) =>
			new Promise<Answer>((resolve) => {
				asked.push({ uri: askedUri, answer: resolve })
			}),
	}
}

let content = () =>
	provider.provideTextDocumentContent(
		uri("essence-compiled", `/${javascript.file}`),
	)
// Every promise that can settle has, as nothing here waits on a clock.
let settled = () => new Promise((resolve) => setImmediate(resolve))

describe("the compiled output beside a file", () => {
	beforeEach(() => {
		active = createEvent()
		window = {
			activeTextEditor: source("Main.es"),
			visibleTextEditors: [source("Main.es")],
			shown: [],
			messages: [],
		}
	})

	it("says what it shows, and keeps the last output through errors", () => {
		expect(
			described(javascript, "Main.es", { text: "let a = 1" }, undefined),
		).toBe("// JavaScript — Main.es\nlet a = 1\n")
		expect(
			described(
				javascript,
				"Main.es",
				{ problem: "errors" },
				"let a = 1",
			),
		).toBe(
			"// JavaScript — Main.es has errors, and this stage needs a program without them.\n// Below is what it compiled to before.\nlet a = 1\n",
		)
		expect(
			described(javascript, "Main.es", { problem: "errors" }, undefined),
		).toBe(
			"// JavaScript — Main.es has errors, and this stage needs a program without them.\n",
		)
	})

	it("opens beside the source, and again where it already stands", async () => {
		let server = createServer()
		let view = createCompiledView(server)

		for (let _ of ["first", "second"]) {
			let showing = view.show("javascript")

			server.asked.at(-1)!.answer({ text: "let a = 1" })
			await showing
		}

		expect(window.shown).toEqual([-2, 2])
		expect(content()).toContain("let a = 1")
	})

	it("asks for a file once, and once more for all that came meanwhile", async () => {
		let server = createServer()
		let view = createCompiledView(server)
		let showing = view.show("javascript")

		server.asked[0]!.answer({ text: "first" })
		await showing

		view.refresh()
		view.refresh()
		view.refresh()
		expect(server.asked).toHaveLength(2)

		server.asked[1]!.answer({ text: "second" })
		await settled()
		expect(server.asked).toHaveLength(3)

		server.asked[2]!.answer({ text: "third" })
		await settled()
		expect(server.asked).toHaveLength(3)
		expect(content()).toContain("third")
	})

	it("drops an answer for the file before, and its last output", async () => {
		let server = createServer()
		let view = createCompiledView(server)
		let showing = view.show("javascript")

		server.asked[0]!.answer({ text: "main" })
		await showing

		view.refresh()
		active.fire(source("Other.es"))
		server.asked[1]!.answer({ text: "main again" })
		await settled()
		expect(content()).not.toContain("main again")

		expect(server.asked[2]!.uri).toBe("file:/project/Other.es")
		server.asked[2]!.answer({ problem: "errors" })
		await settled()
		expect(content()).toBe(
			"// JavaScript — Other.es has errors, and this stage needs a program without them.\n",
		)
	})

	it("keeps its file while another kind of document is active", async () => {
		let server = createServer()
		let view = createCompiledView(server)
		let showing = view.show("javascript")

		server.asked[0]!.answer({ text: "main" })
		await showing
		active.fire(window.visibleTextEditors.at(-1))
		active.fire(undefined)

		expect(server.asked).toHaveLength(1)
	})

	it("asks for an Essence file where none was open", async () => {
		window.activeTextEditor = undefined

		let server = createServer()

		await createCompiledView(server).show("javascript")

		expect(server.asked).toHaveLength(0)
		expect(window.messages).toEqual([
			"Open an Essence file to see what it compiles to.",
		])
	})
})
