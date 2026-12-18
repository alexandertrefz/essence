import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

// What every spec driving the command line end to end needs: a throwaway project
// on disk, and a hold on the CLI's two streams.

// A project written into a fresh directory and removed afterwards, whatever the
// body did. The caller's prefix names the suite a crash's leftovers belong to.
export async function withFiles<Value>(
	files: Record<string, string>,
	body: (directory: string) => Promise<Value>,
	prefix = "essence-cli-",
): Promise<Value> {
	let directory = mkdtempSync(path.join(tmpdir(), prefix))

	try {
		for (let [fileName, source] of Object.entries(files)) {
			let filePath = path.join(directory, fileName)

			mkdirSync(path.dirname(filePath), { recursive: true })
			writeFileSync(filePath, source)
		}

		return await body(directory)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

// Holds `process.stdout` and `process.stderr` for the call, including while the
// runner points stdout at stderr as a bundle loads.
export async function capture(
	invoke: () => Promise<number>,
): Promise<{ code: number; out: string; err: string }> {
	let out = ""
	let err = ""
	let writeOut = process.stdout.write
	let writeErr = process.stderr.write

	process.stdout.write = ((chunk: string): boolean => {
		out += chunk

		return true
	}) as typeof process.stdout.write
	process.stderr.write = ((chunk: string): boolean => {
		err += chunk

		return true
	}) as typeof process.stderr.write

	try {
		return { code: await invoke(), out, err }
	} finally {
		process.stdout.write = writeOut
		process.stderr.write = writeErr
	}
}

// Runs in a directory, since a project's settings are found by walking up from
// the working directory. It restores the directory before `withFiles` removes it.
export async function within<Value>(
	directory: string,
	body: () => Promise<Value>,
): Promise<Value> {
	let previous = process.cwd()

	process.chdir(directory)

	try {
		return await body()
	} finally {
		process.chdir(previous)
	}
}

type Screen = {
	// Everything written so far, with the escapes.
	text: () => string
	// Resolves once the text appears after what the last call found.
	until: (text: string) => Promise<void>
	type: (keys: string) => void
	exitCode: Promise<number>
}

// Runs a command on a pseudo-terminal of its own, as a person would. The child is
// killed when the body ends, so a pager that stayed open never outlives its test.
export async function onTerminal<Value>(
	command: Array<string>,
	{
		rows = 24,
		columns = 80,
		env = {},
	}: {
		rows?: number
		columns?: number
		env?: Record<string, string>
	},
	body: (screen: Screen) => Promise<Value>,
): Promise<Value> {
	let decoder = new TextDecoder()
	let text = ""
	let read = 0
	let wake = () => {}
	// Nothing about the pager or the colours comes from whoever runs the suite.
	let {
		CI: _ci,
		PAGER: _pager,
		ESSENCE_PAGER: _essencePager,
		LESS: _less,
		NO_COLOR: _noColor,
		FORCE_COLOR: _forceColor,
		...inherited
	} = process.env
	// The last output can arrive after the exit, and the end of the stream can not.
	let drained = Promise.withResolvers<void>()
	let child = Bun.spawn(command, {
		env: { ...inherited, TERM: "xterm-256color", ...env },
		terminal: {
			rows,
			cols: columns,
			data: (_, chunk) => {
				text += decoder.decode(chunk, { stream: true })
				wake()
			},
			exit: () => drained.resolve(),
		},
	})
	let hasEnded = false
	let exitCode = Promise.all([child.exited, drained.promise]).then(
		([code]) => {
			hasEnded = true
			wake()

			return code
		},
	)

	try {
		return await body({
			text: () => text,
			until: async (wanted) => {
				let found = text.indexOf(wanted, read)

				while (found === -1) {
					if (hasEnded) {
						throw new Error(
							`The command ended before it wrote ${JSON.stringify(wanted)}:\n${text}`,
						)
					}

					await new Promise<void>((resolve) => {
						wake = resolve
					})
					found = text.indexOf(wanted, read)
				}

				read = found + wanted.length
			},
			type: (keys) => {
				child.terminal?.write(keys)
			},
			exitCode,
		})
	} finally {
		child.kill("SIGKILL")
		child.terminal?.close()
	}
}
