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

export type Screen = {
	// Everything written so far, with the escapes.
	text: () => string
	// Resolves once the text appears after what the last call found.
	until: (text: string) => Promise<void>
	type: (keys: string) => void
	signal: (name: NodeJS.Signals) => void
	exitCode: Promise<number>
}

// Runs a command on a pseudo-terminal of its own, as a person would. The child is
// killed when the body ends, so a pager that stayed open never outlives its test.
export async function onTerminal<Value>(
	command: Array<string>,
	{
		rows = 24,
		columns = 80,
		cwd,
		env = {},
	}: {
		rows?: number
		columns?: number
		cwd?: string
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
		ESSENCE_KEYS: _keys,
		ESSENCE_TAB_TITLE: _tabTitle,
		ESSENCE_NOTIFICATIONS: _notifications,
		TERM_PROGRAM: _termProgram,
		...inherited
	} = process.env
	// The last output can arrive after the exit, and the end of the stream can not.
	let drained = Promise.withResolvers<void>()
	let child = Bun.spawn(command, {
		cwd,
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
			signal: (name) => {
				child.kill(name)
			},
			exitCode,
		})
	} finally {
		child.kill("SIGKILL")
		child.terminal?.close()
	}
}

export type Emulator = {
	write: (text: string) => void
	// Every line so far, those that scrolled away among them. A line that wraps
	// takes several.
	lines: () => Array<string>
	// The rows the window shows now.
	window: () => Array<string>
}

// The part of a terminal that live output depends on. Lines wrap and scroll, and
// the cursor can not go back to one that scrolled away. An unknown sequence throws.
export function emulateTerminal({
	rows,
	columns,
}: {
	rows: number
	columns: number
}): Emulator {
	let lines = [""]
	let row = 0
	let column = 0
	// What the window shows while a synchronized frame is being written.
	let frozen: Array<string> | null = null
	let top = () => Math.max(0, lines.length - rows)
	let newLine = () => {
		row += 1
		column = 0

		if (row === lines.length) {
			lines.push("")
		}
	}
	let control = (sequence: string): void => {
		// oxlint-disable-next-line no-control-regex
		let up = /^\x1b\[(\d+)A$/.exec(sequence)

		if (up !== null) {
			row = Math.max(top(), row - Number(up[1]))
		} else if (sequence === "\x1b[J") {
			lines[row] = lines[row]!.slice(0, column)
			lines.fill("", row + 1)
		} else if (sequence === "\x1b[?2026h") {
			frozen = [...lines]
		} else if (sequence === "\x1b[?2026l") {
			frozen = null
		} else if (sequence === "\x1b[2J") {
			lines.fill("", top())
		} else if (sequence === "\x1b[H") {
			row = top()
			column = 0
		} else if (!sequence.endsWith("m") && !sequence.startsWith("\x1b]")) {
			throw new Error(`Unknown sequence ${JSON.stringify(sequence)}`)
		}
	}

	return {
		write: (text) => {
			for (let [token] of text.matchAll(
				// oxlint-disable-next-line no-control-regex
				/\x1b\[[?\d;]*[a-zA-Z]|\x1b\][^\x1b]*\x1b\\|[\s\S]/g,
			)) {
				if (token.length > 1) {
					control(token)
				} else if (token === "\n") {
					newLine()
				} else if (token === "\r") {
					column = 0
				} else {
					// A full row wraps only once another character follows.
					if (column === columns) {
						newLine()
					}

					let line = lines[row]!.padEnd(column)

					lines[row] =
						line.slice(0, column) + token + line.slice(column + 1)
					column += 1
				}
			}
		},
		lines: () => {
			let shown = (frozen ?? lines).map((line) => line.trimEnd())

			while (shown.at(-1) === "") {
				shown.pop()
			}

			return shown
		},
		window: () =>
			(frozen ?? lines).slice(-rows).map((line) => line.trimEnd()),
	}
}
