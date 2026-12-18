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
	// Everything written so far, with the escapes. While the command runs, a frame that
	// has not ended is left out. See `wholeFrames`.
	text: () => string
	// Resolves once the text appears after what the last call found.
	until: (text: string) => Promise<void>
	// Resolves once something holds, asked again after all that is written.
	when: (holds: () => boolean) => Promise<void>
	type: (keys: string) => void
	resize: (size: { rows: number; columns: number }) => void
	signal: (name: NodeJS.Signals) => void
	// Closes the terminal, as its window does.
	close: () => void
	exitCode: Promise<number>
}

// The processes that a process started, and those that they started.
async function descendantsOf(id: number): Promise<Array<number>> {
	let listed = Bun.spawn(["ps", "-axo", "pid=,ppid="], { stdout: "pipe" })
	let parents = (await new Response(listed.stdout).text())
		.trim()
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
	let found = [id]

	// It grows while it is walked.
	for (let parent of found) {
		for (let [child, its] of parents) {
			if (its === parent) {
				found.push(child!)
			}
		}
	}

	return found.slice(1)
}

function killNow(id: number): void {
	try {
		process.kill(id, "SIGKILL")
	} catch {
		// It has ended.
	}
}

const FRAME_START = "\x1b[?2026h"
const FRAME_END = "\x1b[?2026l"

// An output without the synchronized frame that is open at its end. A terminal still
// shows the picture before that frame. So a wait that finds a new text inside it would
// go on to read the old screen. A frame can hold another, and the outer one counts.
export function wholeFrames(output: string): string {
	let start = output.indexOf(FRAME_START, output.lastIndexOf(FRAME_END) + 1)

	return start === -1 ? output : output.slice(0, start)
}

// Runs a command on a pseudo-terminal of its own, as a person would. Everything it has
// started is killed when the body ends. So neither a pager that stayed open nor a
// session under a shell outlives its test.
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
	let shown = () => (hasEnded ? text : wholeFrames(text))
	let exitCode = Promise.all([child.exited, drained.promise]).then(
		([code]) => {
			hasEnded = true
			wake()

			return code
		},
	)

	let when = async (holds: () => boolean, wanted: string): Promise<void> => {
		while (!holds()) {
			if (hasEnded) {
				throw new Error(
					`The command ended before it wrote ${wanted}:\n${text}`,
				)
			}

			await new Promise<void>((resolve) => {
				wake = resolve
			})
		}
	}

	try {
		return await body({
			text: shown,
			until: async (wanted) => {
				await when(
					() => shown().includes(wanted, read),
					JSON.stringify(wanted),
				)
				read = shown().indexOf(wanted, read) + wanted.length
			},
			when: (holds) => when(holds, "what was waited for"),
			resize: (size) => {
				child.terminal?.resize(size.columns, size.rows)
			},
			type: (keys) => {
				child.terminal?.write(keys)
			},
			signal: (name) => {
				child.kill(name)
			},
			close: () => {
				child.terminal?.close()
			},
			exitCode,
		})
	} finally {
		// A shell puts each job into a group of its own. Where the shell has ended, what
		// it left is still in the group of the child.
		let started = hasEnded ? [] : await descendantsOf(child.pid)

		;[child.pid, ...started, -child.pid].forEach(killNow)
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
	// Wraps every line again at the new width, as most terminals do.
	resize: (size: { rows: number; columns: number }) => void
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
	// The rows that continue a full row.
	let wrapped = new Set<number>()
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
			wrapped = new Set([...wrapped].filter((each) => each <= row))
		} else if (sequence === FRAME_START) {
			frozen = [...lines]
		} else if (sequence === FRAME_END) {
			frozen = null
		} else if (sequence === "\x1b[2J") {
			lines.fill("", top())
			wrapped = new Set([...wrapped].filter((each) => each < top()))
		} else if (sequence === "\x1b[H") {
			row = top()
			column = 0
		} else if (
			!sequence.endsWith("m") &&
			!sequence.startsWith("\x1b]") &&
			// The title of the tab, which is saved and given back.
			sequence !== "\x1b[22;0t" &&
			sequence !== "\x1b[23;0t"
		) {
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
						wrapped.add(row)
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
		resize: (size) => {
			let again: Array<string> = []
			let wrappedAgain = new Set<number>()
			let at = { row: 0, column: 0 }

			for (let first = 0; first < lines.length;) {
				let end = first + 1

				while (wrapped.has(end)) {
					end += 1
				}

				let line = lines
					.slice(first, end)
					.map((part, index) =>
						index < end - first - 1 ? part.padEnd(columns) : part,
					)
					.join("")

				if (row >= first && row < end) {
					let offset = (row - first) * columns + column

					at = {
						row: again.length + Math.floor(offset / size.columns),
						column: offset % size.columns,
					}
				}

				for (let start = 0; start === 0 || start < line.length;) {
					if (start > 0) {
						wrappedAgain.add(again.length)
					}

					again.push(line.slice(start, start + size.columns))
					start += size.columns
				}

				first = end
			}

			lines = again
			wrapped = wrappedAgain
			rows = size.rows
			columns = size.columns
			row = at.row
			column = at.column
		},
	}
}
