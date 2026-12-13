import { parseProjectConfiguration } from "@essence-lang/compiler/configuration"
import { underPolicy } from "@essence-lang/compiler/diagnostics/policy"
import type { common } from "@essence-lang/interfaces"
import type { Connection, TextDocuments } from "vscode-languageserver"
import type { TextDocument } from "vscode-languageserver-textdocument"

import { uriOf } from "./analyse"
import { toLspDiagnostic } from "./conversion"
import type { Workspace } from "./workspace"

// What the Server has published, and to which URI. An unchanged list is not
// sent again, and a list nobody claims any more is cleared. See "Who owns a
// published list" in DEVELOPMENT.md.
export class Publisher {
	constructor(
		private readonly connection: Connection,
		private readonly documents: TextDocuments<TextDocument>,
		private readonly workspace: Workspace,
		// Open documents by canonical path, and open project files.
		private readonly openPaths: Map<string, string>,
		private readonly openProjectFiles: Map<string, string>,
	) {}

	// The URIs each entry published to, keyed by the entry's canonical path.
	// See "Who owns a published list" in DEVELOPMENT.md.
	private publishedByEntry = new Map<string, Set<string>>()
	// The list each URI was last sent, so an unchanged one is not sent again.
	private publishedContent = new Map<string, string>()
	// The URIs the project files' problems were last published to. A file
	// whose problems went away is owed an empty list.
	private publishedConfiguration = new Set<string>()

	// Whether an entry other than `exceptPath` still reports on the URI. See
	// "Who owns a published list" in DEVELOPMENT.md.
	claimedElsewhere(targetUri: string, exceptPath?: string): boolean {
		for (let [entryPath, published] of this.publishedByEntry) {
			if (entryPath !== exceptPath && published.has(targetUri)) {
				return true
			}
		}

		return false
	}

	// The open document's URI, so the Editor ties the list to its buffer, or
	// the path's URI for a file nobody has open.
	uriFor(filePath: string): string {
		return this.openPaths.get(filePath) ?? uriOf(filePath)
	}

	// Sends a list only when it changed. The `version` names the buffer it was
	// computed against, so a client can drop a list that raced a keystroke.
	publish(uri: string, diagnostics: Array<common.Diagnostic>): void {
		let sent = diagnostics.map((diagnostic) =>
			toLspDiagnostic(diagnostic, uri),
		)
		let signature = JSON.stringify(sent)

		if (this.publishedContent.get(uri) === signature) {
			return
		}

		this.publishedContent.set(uri, signature)
		// A connection that has gone away throws when closed and rejects when
		// the pipe went first. Inside an analysis callback, either would end the
		// process.
		try {
			void this.connection
				.sendDiagnostics({
					uri,
					version: this.documents.get(uri)?.version,
					diagnostics: sent,
				})
				.catch(() => {})
		} catch {}
	}

	// A URI this entry stopped reporting on is collected in `dropped`, for
	// the loop to retire. See "Who owns a published list" in DEVELOPMENT.md.
	publishEntry(
		entryPath: string,
		results: Map<string, Array<common.Diagnostic>>,
		dropped: Set<string>,
	) {
		// The entry's project weighs its warnings, as `essence check` would.
		let policy = this.workspace.configurationFor(entryPath).diagnostics

		for (let [targetUri, diagnostics] of results) {
			this.publish(targetUri, underPolicy(diagnostics, policy))
		}

		for (let staleUri of this.publishedByEntry.get(entryPath) ?? []) {
			if (results.has(staleUri)) {
				continue
			}

			dropped.add(staleUri)
		}

		this.publishedByEntry.set(entryPath, new Set(results.keys()))
	}

	// Publishes each project file's problems on that file, including a stale
	// `essence` key in a `package.json`. See "Project files" in DEVELOPMENT.md.
	publishConfiguration(): void {
		let byUri = new Map<string, Array<common.Diagnostic>>()

		for (let problem of this.workspace.configurationProblems()) {
			byUri.set(
				this.configurationUriFor(problem.filePath),
				problem.diagnostics,
			)
		}

		for (let [filePath, uri] of this.openProjectFiles) {
			let document = this.documents.get(uri)

			if (document === undefined) {
				continue
			}

			byUri.set(
				uri,
				parseProjectConfiguration(
					document.getText(),
					filePath,
				).problems.flatMap((each) => each.diagnostics),
			)
		}

		for (let [uri, diagnostics] of byUri) {
			this.publish(uri, diagnostics)
		}

		// A file whose problems went away is owed an empty list.
		for (let uri of this.publishedConfiguration) {
			if (!byUri.has(uri)) {
				this.publish(uri, [])
			}
		}

		this.publishedConfiguration = new Set(byUri.keys())
	}

	// `uriFor` for a project file, so it is never published under two URIs.
	private configurationUriFor(filePath: string): string {
		return this.openProjectFiles.get(filePath) ?? uriOf(filePath)
	}

	// Whether the entry has published since it became one.
	hasPublished(entryPath: string): boolean {
		return this.publishedByEntry.has(entryPath)
	}

	// Every entry that has published.
	entries(): Array<string> {
		return [...this.publishedByEntry.keys()]
	}

	// Forgets the entry and answers the URIs it published to.
	release(entryPath: string): Set<string> {
		let published = this.publishedByEntry.get(entryPath) ?? new Set()

		this.publishedByEntry.delete(entryPath)

		return published
	}
}
