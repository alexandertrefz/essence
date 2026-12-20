import { isDeepStrictEqual } from "node:util"

import { PROJECT_FILE_NAME } from "@essence-lang/compiler/configuration"
import { loadStdlib } from "@essence-lang/compiler/stdlib/load"
import {
	type ClientCapabilities,
	DidChangeConfigurationNotification,
	DidChangeWatchedFilesNotification,
	FileChangeType,
	type TextEdit,
} from "vscode-languageserver/node"

import { filePathOfUri, uriOf } from "../analyse"
import { toLspRange } from "../conversion"
import { importRewrites } from "../fileRename"
import { inlayHintSettingsOf } from "../meaningHints"
import {
	type ClientSupport,
	IDLE_REQUEST,
	type Server,
	serverCapabilities,
	yieldToConnection,
} from "../server"
import { type TestSettings } from "../testProtocol"
import { switchSession } from "./tests"

// How the Server starts, stops, and follows the files and documents the
// client changes.

// Loads the standard library while the client sets up, so the first Hover
// does not pay for it. The folders come only from the client: the Server
// ships bundled inside the extension, so its own location names nothing.
export function serveInitialize(server: Server): void {
	let { connection, workspace, state } = server

	connection.onInitialize(async (params, _token, progress) => {
		// Reported on the request's own token, which a client may leave out.
		// Loading blocks the process, so the message goes out before it starts.
		progress.begin(
			"Essence",
			undefined,
			"Loading the standard library",
			false,
		)
		await yieldToConnection()
		loadStdlib()
		progress.done()
		state.client = clientSupportOf(params.capabilities)

		workspace.setFolders(
			params.workspaceFolders?.map((folder) =>
				filePathOfUri(folder.uri),
			) ??
				(params.rootUri === null || params.rootUri === undefined
					? []
					: [filePathOfUri(params.rootUri)]),
		)

		return { capabilities: serverCapabilities }
	})
}

export function serveInitialized(server: Server): void {
	let { connection, workspace, publisher, progress, loop, state, session } =
		server

	connection.onInitialized(() => {
		// The sweep this schedules takes over from here and ends it.
		progress.step("Reading the workspace", 0, 0)

		// Sources change on disk without a document event, for example on a
		// branch switch. `essence.json` moves which files are sources. A
		// `package.json` is watched only to report an `essence` key it still has.
		connection.client
			.register(DidChangeWatchedFilesNotification.type, {
				watchers: [
					{ globPattern: "**/*.es" },
					{ globPattern: `**/${PROJECT_FILE_NAME}` },
					{ globPattern: "**/package.json" },
				],
			})
			.catch(() => {})

		// Pulled on every change, since the notification only says something
		// under `essence` changed. A changed setting refreshes the Hints.
		if (state.client.configuration) {
			let readInlayHintSetting = () =>
				connection.workspace
					.getConfiguration("essence.inlayHints")
					.then((section) => {
						let settings = inlayHintSettingsOf(section)

						if (isDeepStrictEqual(settings, state.inlayHints)) {
							return
						}

						state.inlayHints = settings
						connection.languages.inlayHint.refresh().catch(() => {})
					})
					.catch(() => {})

			// The whole `essence.tests` section in one request. The tags a run
			// skips belong to the project, so they come from its `essence.json`.
			let readTestSettings = () =>
				connection.workspace
					.getConfiguration("essence.tests")
					.then((tests: TestSettings | null | undefined) => {
						if (typeof tests?.debounce === "number") {
							session.setDebounce(tests.debounce)
						}

						// Off unless asked for: counting coverage compiles a
						// different bundle that does more work per run.
						session.setCoverage(tests?.coverage === true)

						// Last, so a session switched on runs with the debounce
						// just read.
						state.testsEnabled = tests?.enabled !== false
						switchSession(server)
					})
					.catch(() => {})

			connection.client
				.register(DidChangeConfigurationNotification.type, {
					section: "essence",
				})
				.catch(() => {})
			connection.onDidChangeConfiguration(() => {
				readInlayHintSetting()
				readTestSettings()
			})
			readInlayHintSetting()
			readTestSettings()
		}

		// First, since the project files configure the walk and the run.
		publisher.publishConfiguration()

		// Here rather than in `onInitialize`, which is owed a prompt answer:
		// the first run walks the workspace for test files.
		session.runAll("open")

		// The whole project, so the Problems panel lists every file. Debounced,
		// so the documents a client restores cost one window.
		loop.scheduleSweep()

		connection.workspace.onDidChangeWorkspaceFolders((event) => {
			let folders = new Set(workspace.folders())

			for (let removed of event.removed) {
				folders.delete(filePathOfUri(removed.uri))
			}

			for (let added of event.added) {
				folders.add(filePathOfUri(added.uri))
			}

			workspace.setFolders([...folders])
			state.tags = null
			session.runAll("open")
			// A folder arriving brings files nothing analysed, and one leaving
			// takes the owners of its squiggles, so every entry runs again.
			loop.scheduleSweep()
		})
	})
}

export function serveIdleRequests(server: Server): void {
	let { connection, loop } = server

	connection.onRequest(IDLE_REQUEST, () => loop.whenIdle())
}

export function serveShutdown(server: Server): void {
	let { connection, loop, session } = server

	connection.onShutdown(() => {
		loop.shutdown()

		void session.dispose()
	})
}

export function serveWatchedFileChanges(server: Server): void {
	let {
		connection,
		workspace,
		publisher,
		loop,
		state,
		session,
		isProjectFile,
		isManifest,
	} = server

	connection.onDidChangeWatchedFiles((params) => {
		let changed: Array<string> = []
		let projectFileChanged = false
		let manifestChanged = false

		for (let change of params.changes) {
			let filePath = filePathOfUri(change.uri)

			if (isProjectFile(filePath)) {
				projectFileChanged = true

				continue
			}

			if (isManifest(filePath)) {
				manifestChanged = true

				continue
			}

			changed.push(filePath)

			if (change.type === FileChangeType.Deleted) {
				workspace.removed(filePath)
			} else {
				workspace.changed(filePath)
			}
		}

		// A project file draws the boundary every cached answer assumes, so the
		// whole project is worked out again. The sweep and the run also cover the
		// `.es` files of this notification.
		if (projectFileChanged) {
			workspace.setFolders(workspace.folders())
			state.tags = null
			publisher.publishConfiguration()
			session.runAll("open")
			loop.scheduleSweep()

			return
		}

		// A manifest moves no boundary: the settings are read again to find the
		// `essence` key, and its Diagnostic is published.
		if (manifestChanged) {
			workspace.forgetConfiguration()
			publisher.publishConfiguration()
		}

		if (changed.length === 0) {
			return
		}

		state.tags = null
		session.changed(changed)

		// The same debounce as a keystroke, so a branch switch is one window. An
		// importer records an edge to a missing file, so a file appearing reaches
		// the root that waited for it.
		loop.scheduleAnalysis(changed)
	})
}

// The import edits a move needs so the workspace still means the same.
// The Workspace holds the open buffer where there is one.
export function serveFileRenames(server: Server): void {
	let { connection, workspace } = server

	connection.workspace.onWillRenameFiles((params) => {
		let rewrites = importRewrites(
			workspace,
			params.files.map((file) => ({
				oldPath: filePathOfUri(file.oldUri),
				newPath: filePathOfUri(file.newUri),
			})),
		)

		if (rewrites.length === 0) {
			return null
		}

		let changes: Record<string, Array<TextEdit>> = {}

		for (let rewrite of rewrites) {
			changes[uriOf(rewrite.filePath)] = rewrite.edits.map((edit) => ({
				range: toLspRange(edit.range),
				newText: edit.newText,
			}))
		}

		return { changes }
	})
}

// `onDidChangeContent` also fires when a document is opened.
export function serveDocumentChanges(server: Server): void {
	let {
		documents,
		openPaths,
		openProjectFiles,
		workspace,
		publisher,
		loop,
		state,
		session,
		isProjectDocument,
	} = server

	documents.onDidChangeContent((event) => {
		let filePath = filePathOfUri(event.document.uri)

		// A project file is kept out of `openPaths` and reported on per
		// keystroke. See "Project files" in DEVELOPMENT.md.
		if (isProjectDocument(filePath)) {
			openProjectFiles.set(filePath, event.document.uri)
			publisher.publishConfiguration()

			return
		}

		openPaths.set(filePath, event.document.uri)
		workspace.changed(filePath)
		state.tags = null
		loop.scheduleAnalysis([filePath], filePath)
		// The session runs on the unsaved buffer, as the analysis does.
		session.changed([filePath])
	})
}

export function serveDocumentCloses(server: Server): void {
	let { documents, openPaths, openProjectFiles, workspace, publisher, loop } =
		server

	documents.onDidClose((event) => {
		let filePath = filePathOfUri(event.document.uri)

		// The file on disk answers for a closed project file again.
		if (openProjectFiles.delete(filePath)) {
			publisher.publishConfiguration()

			return
		}

		openPaths.delete(filePath)
		// What the Workspace held came from the buffer; the file is the truth
		// again.
		workspace.changed(filePath)

		// Nothing is cleared; the roots reaching the file run again against the
		// disk. A closed document no root reaches is retired by the same batch.
		loop.scheduleAnalysis([filePath])
	})
}

function clientSupportOf(capabilities: ClientCapabilities): ClientSupport {
	let workspaceEdit = capabilities.workspace?.workspaceEdit
	let documentChanges = workspaceEdit?.documentChanges === true

	return {
		configuration: capabilities.workspace?.configuration === true,
		documentChanges,
		createsFiles:
			documentChanges &&
			(workspaceEdit?.resourceOperations ?? []).includes("create"),
		workDoneProgress: capabilities.window?.workDoneProgress === true,
		refreshesLenses:
			capabilities.workspace?.codeLens?.refreshSupport === true,
		resolvesHintEdits: (
			capabilities.textDocument?.inlayHint?.resolveSupport?.properties ??
			[]
		).includes("textEdits"),
	}
}
