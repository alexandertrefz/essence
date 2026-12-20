import { spawn } from "node:child_process"

import * as vscode from "vscode"

// The mutants no test notices, marked where each one changes the source. The CLI
// that ships in the extension does the work. See "Surviving mutants" in
// DEVELOPMENT.md.

// What one line of `essence test --mutate --json` says, or null for a line that
// is no event.
function eventOf(line) {
	try {
		return JSON.parse(line)
	} catch {
		return null
	}
}

// Positions count from 1 in the compiler and from 0 in VS Code.
function markOf({ position: { start, end }, description, tests }) {
	let mark = new vscode.Diagnostic(
		new vscode.Range(
			start.line - 1,
			start.column - 1,
			end.line - 1,
			end.column - 1,
		),
		`No test fails if you ${description}. ${tests === 1 ? "1 test runs" : `${tests} tests run`} this.`,
		vscode.DiagnosticSeverity.Information,
	)

	mark.source = "essence"
	mark.code = "surviving-mutant"

	return mark
}

export function createMutantView({ resolveCli, log }) {
	let marks = vscode.languages.createDiagnosticCollection("essence-mutants")
	let running = false
	// Files edited since the run began, whose positions no longer hold.
	let edited = new Set()

	let changes = vscode.workspace.onDidChangeTextDocument((event) => {
		if (event.contentChanges.length > 0) {
			edited.add(event.document.uri.toString())
			marks.delete(event.document.uri)
		}
	})

	function show(event) {
		let uri = vscode.Uri.file(event.module)

		if (!edited.has(uri.toString())) {
			marks.set(uri, [...(marks.get(uri) ?? []), markOf(event)])
		}
	}

	// Resolves to the tally, or to null where the run was cancelled or judged
	// nothing.
	function judge(cli, folder, progress, token) {
		return new Promise((resolve) => {
			let child = spawn(
				cli.command,
				[...cli.args, "test", "--mutate", "--json"],
				{
					cwd: folder.uri.fsPath,
					env: { ...process.env, ...cli.env },
					stdio: ["ignore", "pipe", "pipe"],
				},
			)
			let rest = ""
			let judged = 0
			let tally = null
			let exit = null

			// On the exit and the tally, its last line. Waiting for `close` would wait
			// for every process that inherited the output.
			function settle() {
				if (exit !== null && exit !== 0) {
					resolve(null)
				} else if (
					exit === 0 &&
					(tally !== null || child.stdout.readableEnded)
				) {
					resolve(tally)
				}
			}

			token.onCancellationRequested(() => child.kill())
			child.stdout.setEncoding("utf8").on("data", (text) => {
				let lines = (rest + text).split("\n")

				rest = lines.pop() ?? ""

				for (let event of lines.map(eventOf)) {
					if (event?.kind === "mutant") {
						judged += 1
						progress.report({ message: `${judged} judged` })

						if (
							event.status === "survived" &&
							event.module !== null
						) {
							show(event)
						}
					} else if (event?.kind === "mutation-end") {
						tally = event
						settle()
					}
				}
			})
			child.stderr.setEncoding("utf8").on("data", log)
			child.on("error", (error) => {
				log(String(error))
				resolve(null)
			})
			child.stdout.on("end", settle)
			child.on("exit", (code) => {
				exit = code ?? 1
				settle()
			})
		})
	}

	async function find() {
		let active = vscode.window.activeTextEditor
		let folder =
			(active === undefined
				? undefined
				: vscode.workspace.getWorkspaceFolder(active.document.uri)) ??
			vscode.workspace.workspaceFolders?.[0]

		if (running || folder === undefined) {
			void vscode.window.showInformationMessage(
				running
					? "Essence: mutants are being judged already."
					: "Essence: open a folder to look for surviving mutants.",
			)

			return
		}

		running = true

		try {
			let cli = await resolveCli()

			if (cli === undefined) {
				return
			}

			// The run reads the disk, as every task does.
			await vscode.workspace.saveAll(false)
			marks.clear()
			edited.clear()

			let cancelled = false
			let tally = await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: "Looking for surviving mutants",
					cancellable: true,
				},
				(progress, token) => {
					token.onCancellationRequested(() => {
						cancelled = true
					})

					return judge(cli, folder, progress, token)
				},
			)

			if (!cancelled) {
				void vscode.window.showInformationMessage(verdictOf(tally))
			}
		} finally {
			running = false
		}
	}

	return {
		find,
		dispose: () => {
			changes.dispose()
			marks.dispose()
		},
	}
}

function verdictOf(tally) {
	if (tally === null) {
		return "Essence: no mutant was judged. Every test has to pass first, and the Essence output says more."
	}

	if (tally.sites === 0) {
		return "Essence: the tests reach nothing that could be changed."
	}

	return tally.survived === 0
		? `Essence: no mutant survived, of ${tally.sites}.`
		: `Essence: ${tally.survived} of ${tally.sites} mutants survived. Problems lists them.`
}
