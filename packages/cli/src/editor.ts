import * as path from "node:path"
import { pathToFileURL } from "node:url"

// Where a click on the location of a Diagnostic leads.

// The place a location names: a file, and a line and column counted from 1.
// `null` where no link could reach it.
export type LocationTarget = (
	fileName: string,
	line: number,
	column: number,
) => URL | null

// A template that fills in to no address a terminal could open is no template.
function parsed(text: string): URL | null {
	return URL.canParse(text) ? new URL(text) : null
}

// `pathname` is percent-encoded, with a `/` in front of a drive letter.
function encodedPath(fileName: string): string {
	return pathToFileURL(path.resolve(fileName)).pathname
}

// VS Code and the editors built from it, and Zed, share one form of address.
function schemeTarget(scheme: string): LocationTarget {
	return (fileName, line, column) =>
		parsed(`${scheme}://file${encodedPath(fileName)}:${line}:${column}`)
}

// A template may put the path in a query, where `&` and `+` mean something else.
function templateTarget(template: string): LocationTarget {
	return (fileName, line, column) =>
		parsed(
			template
				.replaceAll("{path}", () =>
					encodedPath(fileName)
						.replaceAll("&", "%26")
						.replaceAll("+", "%2B"),
				)
				.replaceAll("{line}", String(line))
				.replaceAll("{column}", String(column)),
		)
}

// A plain file address has no place for a line, so it opens the file at the top.
const fileTarget: LocationTarget = (fileName) =>
	pathToFileURL(path.resolve(fileName))

// The editor whose own terminal this is. The editors built from VS Code keep its
// `TERM_PROGRAM`, so the ones that can be told apart are asked for first.
function editorOfTerminal(env: NodeJS.ProcessEnv): string | null {
	if (env.TERM_PROGRAM !== "vscode") {
		return null
	}

	if (env.CURSOR_TRACE_ID !== undefined) {
		return "cursor"
	}

	return env.TERM_PROGRAM_VERSION?.endsWith("-insider")
		? "vscode-insiders"
		: "vscode"
}

// The files are on another machine than the terminal, which would look for them on
// its own disk. VS Code sets the second variable in its remote terminals alone.
function isRemote(env: NodeJS.ProcessEnv): boolean {
	return (
		env.SSH_CONNECTION !== undefined ||
		env.VSCODE_IPC_HOOK_CLI !== undefined
	)
}

// `ESSENCE_EDITOR` is the scheme of an editor's addresses, such as `cursor`, or a
// whole address with `{path}`, `{line}` and `{column}` in it.
export function locationTarget(
	env: NodeJS.ProcessEnv = process.env,
): LocationTarget {
	let named = env.ESSENCE_EDITOR ?? ""

	if (named.includes("{path}")) {
		return templateTarget(named)
	}

	if (named !== "" && named !== "file") {
		return schemeTarget(named)
	}

	if (named === "" && isRemote(env)) {
		return () => null
	}

	let editor = named === "" ? editorOfTerminal(env) : null

	return editor === null ? fileTarget : schemeTarget(editor)
}
