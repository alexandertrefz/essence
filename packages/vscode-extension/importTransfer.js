import * as vscode from "vscode"

// Code pasted from one Essence file into another brings its imports, and a file
// dropped into one is imported. The server works both out. See "Imports on
// paste and on drop" in DEVELOPMENT.md.

const selector = [
	{ scheme: "file", language: "essence" },
	{ scheme: "untitled", language: "essence" },
]
// What the copied text reads from outside itself, beside the text. VS Code
// keeps it to the window the copy was made in.
const copiedType = "application/vnd.essence.imports"
const uriListType = "text/uri-list"

function kindOf(name) {
	return vscode.DocumentDropOrPasteEditKind.Text.append("essence", name)
}

// A `vscode.Range` sent as it is arrives as a pair, which the protocol does not
// know.
function toProtocolRange({ start, end }) {
	return {
		start: { line: start.line, character: start.character },
		end: { line: end.line, character: end.character },
	}
}

// The server's edits, or undefined where there is nothing to add. Undefined too
// where one touches a place the paste writes to, as inside the import block.
function workspaceEditOf(uri, edits, ranges, lines = "") {
	let converted = (edits ?? []).map(
		({ range, newText }) =>
			new vscode.TextEdit(
				new vscode.Range(
					range.start.line,
					range.start.character,
					range.end.line,
					range.end.character,
				),
				newText,
			),
	)

	if (
		converted.length === 0 ||
		converted.some((edit) =>
			ranges.some(
				(range) => range.intersection(edit.range) !== undefined,
			),
		)
	) {
		return undefined
	}

	let edit = new vscode.WorkspaceEdit()

	edit.set(uri, [
		...converted,
		...(lines === ""
			? []
			: ranges.map((range) => new vscode.TextEdit(range, lines))),
	])

	return edit
}

// Copying with nothing selected takes the whole line and its line break, while VS
// Code hands over the line alone as the range.
function isWholeLine(document, ranges) {
	let [range] = ranges

	return (
		ranges.length === 1 &&
		range.start.line === range.end.line &&
		range.start.character === 0 &&
		range.end.character === document.lineAt(range.start.line).text.length
	)
}

// `ask` sends the server a request, and answers undefined where it has none to
// give.
export function createImportTransfer({ ask }) {
	let paste = {
		async prepareDocumentPaste(document, ranges, dataTransfer) {
			let imports = await ask("essence/copiedImports", {
				uri: document.uri.toString(),
				ranges: ranges.map(toProtocolRange),
			})

			if (imports?.length > 0) {
				dataTransfer.set(
					copiedType,
					new vscode.DataTransferItem(
						JSON.stringify({
							imports,
							isWholeLine: isWholeLine(document, ranges),
						}),
					),
				)
			}
		},

		async provideDocumentPasteEdits(document, ranges, dataTransfer) {
			let copied = await dataTransfer.get(copiedType)?.asString()
			let text = await dataTransfer.get("text/plain")?.asString()

			if (!copied || !text) {
				return undefined
			}

			let { imports, isWholeLine } = JSON.parse(copied)
			// Such a line goes above the cursor's, wherever in it the cursor is.
			let goesAbove =
				isWholeLine &&
				text.endsWith("\n") &&
				ranges.every((range) => range.isEmpty)
			let additionalEdit = workspaceEditOf(
				document.uri,
				await ask("essence/pastedImports", {
					uri: document.uri.toString(),
					imports,
				}),
				goesAbove
					? ranges.map(
							({ start }) =>
								new vscode.Range(start.line, 0, start.line, 0),
						)
					: ranges,
				goesAbove ? text : "",
			)

			if (additionalEdit === undefined) {
				return undefined
			}

			let edit = new vscode.DocumentPasteEdit(
				goesAbove ? "" : text,
				"Paste with Imports",
				kindOf("imports"),
			)

			edit.additionalEdit = additionalEdit

			return [edit]
		},
	}

	let drop = {
		async provideDocumentDropEdits(document, _position, dataTransfer) {
			let list = await dataTransfer.get(uriListType)?.asString()
			let files = (list ?? "")
				.split(/\r?\n/)
				.filter(
					(uri) =>
						uri.endsWith(".es") && uri !== document.uri.toString(),
				)

			if (files.length === 0) {
				return undefined
			}

			let additionalEdit = workspaceEditOf(
				document.uri,
				await ask("essence/droppedFiles", {
					uri: document.uri.toString(),
					files,
				}),
				[],
			)

			if (additionalEdit === undefined) {
				return undefined
			}

			let edit = new vscode.DocumentDropEdit(
				"",
				files.length === 1 ? "Import the File" : "Import the Files",
				kindOf("import"),
			)

			edit.additionalEdit = additionalEdit

			return edit
		},
	}

	return vscode.Disposable.from(
		vscode.languages.registerDocumentPasteEditProvider(selector, paste, {
			providedPasteEditKinds: [kindOf("imports")],
			copyMimeTypes: [copiedType],
			pasteMimeTypes: [copiedType],
		}),
		vscode.languages.registerDocumentDropEditProvider(selector, drop, {
			providedDropEditKinds: [kindOf("import")],
			dropMimeTypes: [uriListType],
		}),
	)
}
