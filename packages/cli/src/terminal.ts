import { isInteractive, terminalWidth } from "./capabilities"
import { visibleLength } from "./theme"

// Progress is drawn to stderr, so stdout carries only data, as pipes and
// `--json` need.

const HIDE_CURSOR = "\x1b[?25l"
export const SHOW_CURSOR = "\x1b[?25h"
const CLEAR_LINE = "\x1b[2K"
const CURSOR_UP = "\x1b[1A"
const CURSOR_START = "\x1b[G"
const CLEAR_SCREEN = "\x1b[2J\x1b[H"

export type Terminal = {
	stdout: NodeJS.WriteStream
	stderr: NodeJS.WriteStream
	isInteractive: boolean
	width: number
	out: (text: string) => void
	err: (text: string) => void
}

export function createTerminal(
	stdout: NodeJS.WriteStream = process.stdout,
	stderr: NodeJS.WriteStream = process.stderr,
	env: NodeJS.ProcessEnv = process.env,
): Terminal {
	return {
		stdout,
		stderr,
		isInteractive: isInteractive(stderr, env),
		get width() {
			return terminalWidth({ stdout, stderr }, env)
		},
		out: (text: string) => {
			stdout.write(`${text}\n`)
		},
		err: (text: string) => {
			stderr.write(`${text}\n`)
		},
	}
}

// Given the stream a log is written to, since that is the screen to clear. A
// pipe, or a CI log, keeps every line and gets no escape codes.
export function clearScreen(
	stream: NodeJS.WriteStream,
	env: NodeJS.ProcessEnv = process.env,
): void {
	if (isInteractive(stream, env)) {
		stream.write(CLEAR_SCREEN)
	}
}

// Truncation counts visible characters only, leaving colour escapes in place.
// The caller's styling appends the closing reset.
export function truncate(text: string, width: number): string {
	if (width <= 1 || visibleLength(text) <= width) {
		return text
	}

	let result = ""
	let visible = 0
	let index = 0

	while (index < text.length && visible < width - 1) {
		if (text[index] === "\x1b") {
			let end = text.indexOf("m", index)

			if (end === -1) {
				break
			}

			result += text.slice(index, end + 1)
			index = end + 1

			continue
		}

		result += text[index]
		index += 1
		visible += 1
	}

	return `${result}…`
}

// A block of lines redrawn in place. Each frame is one `write`, since a frame
// split across writes flickers.
export class LiveRegion {
	private terminal: Terminal
	private renderedLines = 0
	private cursorHidden = false

	constructor(terminal: Terminal) {
		this.terminal = terminal
	}

	get isActive(): boolean {
		return this.renderedLines > 0
	}

	render(lines: Array<string>): void {
		if (!this.terminal.isInteractive) {
			return
		}

		let width = this.terminal.width
		let frame = ""

		if (!this.cursorHidden) {
			frame += HIDE_CURSOR
			this.cursorHidden = true
		}

		frame += this.eraseSequence()

		for (let line of lines) {
			frame += `${CLEAR_LINE}${truncate(line, width)}\n`
		}

		this.renderedLines = lines.length
		this.terminal.stderr.write(frame)
	}

	// Erases without redrawing, so scrollback never keeps a half-drawn frame.
	clear(): void {
		if (!this.terminal.isInteractive || this.renderedLines === 0) {
			this.showCursor()

			return
		}

		this.terminal.stderr.write(this.eraseSequence())
		this.renderedLines = 0
		this.showCursor()
	}

	private eraseSequence(): string {
		if (this.renderedLines === 0) {
			return ""
		}

		return (
			`${CURSOR_UP}${CLEAR_LINE}`.repeat(this.renderedLines) +
			CURSOR_START
		)
	}

	private showCursor(): void {
		if (this.cursorHidden) {
			this.terminal.stderr.write(SHOW_CURSOR)
			this.cursorHidden = false
		}
	}
}
