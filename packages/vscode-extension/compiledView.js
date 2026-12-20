import path from "node:path"

import * as vscode from "vscode"

// What the compiler makes of the file being edited, in a read-only document
// beside it. There is one document per stage, and each follows the active
// Essence file. See "Compiled output" in DEVELOPMENT.md.

export const scheme = "essence-compiled"

// In pipeline order. The file name gives the tab its title, and its extension
// the colours. A tree is JSON under a line of comment.
export const stages = [
	{
		name: "parsed",
		file: "Parsed.jsonc",
		label: "Parsed",
		detail: "The syntax tree.",
	},
	{
		name: "typed",
		file: "Typed.jsonc",
		label: "Typed",
		detail: "The tree with every type inferred.",
	},
	{
		name: "simplified",
		file: "Simplified.jsonc",
		label: "Simplified",
		detail: "The tree the optimiser starts from.",
	},
	{
		name: "optimised",
		file: "Optimised.jsonc",
		label: "Optimised",
		detail: "The tree after every optimisation.",
	},
	{
		name: "javascript",
		file: "Compiled.js",
		label: "JavaScript",
		detail: "What a build writes for this file.",
	},
]

// How long typing has to rest. A refresh compiles every module the file
// reaches, and the server answers nothing else meanwhile.
const restMilliseconds = 200

const notices = {
	errors: "has errors, and this stage needs a program without them",
	failed: "could not be compiled, and the Essence output says why",
	unknown: "is read by a language server that does not know this stage",
}

// The text of a document: a line that says what it shows, then the output. What
// the file compiled to last stays while it can not be compiled.
/**
 * @param {{ label: string }} stage
 * @param {string} fileName
 * @param {{ text?: string, problem?: string }} answer
 * @param {string | undefined} lastText
 */
export function describe(stage, fileName, { text, problem }, lastText) {
	if (problem === undefined) {
		return `// ${stage.label} — ${fileName}\n${text}\n`
	}

	let notice = `// ${stage.label} — ${fileName} ${notices[problem]}.`

	return lastText === undefined
		? `${notice}\n`
		: `${notice}\n// Below is what it compiled to before.\n${lastText}\n`
}

// `ask` answers `{ text }` or `{ problem }` for a file and a stage, or undefined
// where the file moved on before the answer. A refresh for that is on its way.
export function createCompiledView({ ask }) {
	let changed = new vscode.EventEmitter()
	// The URI of the Essence file the documents follow.
	let source
	// By stage: what the document shows, and the last output with its source.
	let contents = new Map()
	let last = new Map()
	let running = new Set()
	let overtaken = new Set()
	let timer

	let uriOf = (stage) => vscode.Uri.from({ scheme, path: `/${stage.file}` })
	let visibleEditorOf = (stage) =>
		vscode.window.visibleTextEditors.find(
			({ document }) =>
				document.uri.toString() === uriOf(stage).toString(),
		)

	async function refresh(stage) {
		// One request per stage at a time. What arrives meanwhile asks once more.
		if (running.has(stage)) {
			overtaken.add(stage)

			return
		}

		running.add(stage)

		try {
			do {
				overtaken.delete(stage)

				let asked = source
				let answer =
					asked === undefined
						? undefined
						: await ask(asked.toString(), stage.name)

				if (answer === undefined || asked !== source) {
					continue
				}

				let before = last.get(stage)
				let lastText =
					before?.uri === asked.toString() ? before.text : undefined

				if (answer.text !== undefined) {
					last.set(stage, {
						uri: asked.toString(),
						text: answer.text,
					})
				}

				contents.set(
					stage,
					describe(
						stage,
						path.posix.basename(asked.path),
						answer,
						lastText,
					),
				)
				changed.fire(uriOf(stage))
			} while (overtaken.has(stage))
		} finally {
			running.delete(stage)
		}
	}

	function refreshVisible() {
		for (let stage of stages) {
			if (visibleEditorOf(stage) !== undefined) {
				void refresh(stage)
			}
		}
	}

	function follow(editor) {
		let document = editor?.document

		// A read-only document beside the source becomes active too, and leaves the
		// source as it is.
		if (
			document?.languageId !== "essence" ||
			document.uri.toString() === source?.toString()
		) {
			return
		}

		source = document.uri
		refreshVisible()
	}

	async function show(name) {
		follow(vscode.window.activeTextEditor)

		if (source === undefined) {
			void vscode.window.showInformationMessage(
				"Open an Essence file to see what it compiles to.",
			)

			return
		}

		let stage =
			stages.find((each) => each.name === name) ??
			(await vscode.window.showQuickPick(stages, {
				title: "Show Compiled Output",
				placeHolder: "The stage to show beside the source",
			}))

		if (stage === undefined) {
			return
		}

		await refresh(stage)
		await vscode.window.showTextDocument(
			await vscode.workspace.openTextDocument(uriOf(stage)),
			{
				viewColumn:
					visibleEditorOf(stage)?.viewColumn ??
					vscode.ViewColumn.Beside,
				preserveFocus: true,
				preview: false,
			},
		)
	}

	let subscriptions = [
		changed,
		vscode.workspace.registerTextDocumentContentProvider(scheme, {
			onDidChange: changed.event,
			provideTextDocumentContent: (uri) =>
				contents.get(
					stages.find((stage) => uri.path === `/${stage.file}`),
				) ?? "",
		}),
		vscode.window.onDidChangeActiveTextEditor(follow),
		// A document brought back to the front missed what happened meanwhile.
		vscode.window.onDidChangeVisibleTextEditors(refreshVisible),
		// Any Essence file, since the source may import it.
		vscode.workspace.onDidChangeTextDocument(({ document }) => {
			if (document.languageId === "essence") {
				clearTimeout(timer)
				timer = setTimeout(refreshVisible, restMilliseconds)
			}
		}),
	]

	return {
		show,
		// For a server that has just started.
		refresh: refreshVisible,
		dispose: () => {
			clearTimeout(timer)

			for (let subscription of subscriptions) {
				subscription.dispose()
			}
		},
	}
}
