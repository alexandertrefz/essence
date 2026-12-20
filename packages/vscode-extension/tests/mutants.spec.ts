import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

// As much of VS Code as the view asks for, over a CLI that only prints.

type Mark = {
	range: Array<number>
	message: string
	source?: string
	code?: string
}

let directory = mkdtempSync(path.join(tmpdir(), "mutants-"))
let marks = new Map<string, Array<Mark>>()
let messages: Array<string> = []
let edit: (path: string) => void = () => {}
let cancel: () => void = () => {}
let uriOf = (filePath: string) => ({ toString: () => filePath })

mock.module("vscode", () => ({
	Uri: { file: uriOf },
	DiagnosticSeverity: { Information: 2 },
	ProgressLocation: { Notification: 15 },
	Range: class {
		constructor(...values: Array<number>) {
			return values
		}
	},
	Diagnostic: class {
		constructor(
			public range: Array<number>,
			public message: string,
		) {}
	},
	languages: {
		createDiagnosticCollection: () => ({
			get: (uri: object) => marks.get(String(uri)),
			set: (uri: object, held: Array<Mark>) =>
				marks.set(String(uri), held),
			delete: (uri: object) => marks.delete(String(uri)),
			clear: () => marks.clear(),
			dispose: () => {},
		}),
	},
	window: {
		activeTextEditor: undefined,
		showInformationMessage: (text: string) => messages.push(text),
		withProgress: (
			_options: unknown,
			task: (progress: object, token: object) => Promise<unknown>,
		) => {
			let listeners: Array<() => void> = []

			cancel = () => listeners.forEach((listener) => listener())

			return task(
				{ report: () => {} },
				{
					onCancellationRequested: (listener: () => void) =>
						listeners.push(listener),
				},
			)
		},
	},
	workspace: {
		workspaceFolders: [{ uri: { fsPath: directory } }],
		saveAll: () => Promise.resolve(true),
		onDidChangeTextDocument: (listener: (event: object) => void) => {
			edit = (filePath) =>
				listener({
					document: { uri: uriOf(filePath) },
					contentChanges: [{}],
				})

			return { dispose: () => {} }
		},
	},
}))

// Imported after the mock, which a static import would evaluate before.
const { createMutantView } = await import("../mutants.js")

let mutant = (module: string, status: string, line: number) => ({
	schema: 1,
	kind: "mutant",
	module,
	position: { start: { line, column: 14 }, end: { line, column: 22 } },
	description: "swap ::multiply for ::add",
	status,
	tests: line,
})

// A view over a program that prints these lines, then runs `end`.
function viewOver(lines: Array<unknown>, end = "") {
	let program = path.join(directory, "cli.mjs")

	writeFileSync(
		program,
		`${lines.map((line) => `console.log(${JSON.stringify(typeof line === "string" ? line : JSON.stringify(line))})`).join("\n")}\n${end}`,
	)

	return createMutantView({
		resolveCli: () =>
			Promise.resolve({ command: process.execPath, args: [program] }),
		log: () => {},
	})
}

let tally = (survived: number) => ({
	schema: 1,
	kind: "mutation-end",
	sites: 3,
	survived,
})

describe("the surviving mutants", () => {
	beforeEach(() => {
		marks.clear()
		messages.length = 0
	})
	afterAll(() => rmSync(directory, { recursive: true, force: true }))

	it("marks each one where it changes the source, and no other", async () => {
		await viewOver([
			"not an event",
			mutant("/a.es", "killed", 4),
			mutant("/a.es", "survived", 1),
			mutant("/a.es", "survived", 2),
			mutant("/a.es", "uncovered", 3),
			tally(2),
		]).find()

		expect(marks.get("/a.es")).toMatchObject([
			{
				range: [0, 13, 0, 21],
				message:
					"No test fails if you swap ::multiply for ::add. 1 test runs this.",
				code: "surviving-mutant",
			},
			{
				range: [1, 13, 1, 21],
				message:
					"No test fails if you swap ::multiply for ::add. 2 tests run this.",
			},
		])
		expect(messages).toEqual([
			"Essence: 2 of 3 mutants survived. Problems lists them.",
		])
	})

	it("drops a file's marks once the file is edited", async () => {
		await viewOver([
			mutant("/a.es", "survived", 1),
			mutant("/b.es", "survived", 1),
			tally(2),
		]).find()
		edit("/a.es")

		expect([...marks.keys()]).toEqual(["/b.es"])
	})

	it("says that nothing was judged where the run failed", async () => {
		await viewOver([tally(0)], "process.exitCode = 1").find()

		expect(messages[0]).toStartWith("Essence: no mutant was judged.")
	})

	// A process the run leaves behind keeps its output open after it ended.
	it("ends with the run, whoever still holds its output", async () => {
		let held = path.join(directory, "held.pid")

		try {
			await viewOver(
				[mutant("/a.es", "survived", 1), tally(1)],
				`let { spawn } = await import("node:child_process")
let { writeFileSync } = await import("node:fs")
let left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" })
writeFileSync(${JSON.stringify(held)}, String(left.pid))
left.unref()`,
			).find()

			expect(messages).toEqual([
				"Essence: 1 of 3 mutants survived. Problems lists them.",
			])
		} finally {
			process.kill(Number(readFileSync(held, "utf8")))
		}
	}, 10_000)

	it("stops the run when it is cancelled, and says nothing", async () => {
		let finding = viewOver(
			[mutant("/a.es", "survived", 1)],
			"setInterval(() => {}, 1000)",
		).find()

		// The mark shows that the program runs.
		while (!marks.has("/a.es")) {
			await new Promise((resolve) => setTimeout(resolve, 5))
		}

		cancel()
		await finding

		expect(messages).toEqual([])
	}, 30_000)
})
