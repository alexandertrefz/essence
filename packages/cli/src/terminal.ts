import { isInteractive, terminalHeight, terminalWidth } from "./capabilities"
import { visibleLength } from "./layout"

// Progress is drawn to stderr, so stdout carries only data, as pipes and
// `--json` need.

const CLEAR_BELOW = "\r\x1b[J"
// Synchronized output. The terminal shows nothing between the two, so a frame
// appears whole. One that does not know the mode ignores it.
const BEGIN_FRAME = "\x1b[?2026h"
const END_FRAME = "\x1b[?2026l"
const CLEAR_SCREEN = "\x1b[2J\x1b[H"

export type Terminal = {
	stdout: NodeJS.WriteStream
	stderr: NodeJS.WriteStream
	isInteractive: boolean
	width: number
	// The lines redrawn at the bottom of the screen. `out` and `err` print above
	// them, so a report never has to take them down first.
	live: LiveRegion
	out: (text: string) => void
	err: (text: string) => void
	// As `out` and `err` do, but never changed on the way. Commands for GitHub and
	// data that a program reads go through it.
	raw: (text: string, stream?: NodeJS.WriteStream) => void
}

export function createTerminal(
	stdout: NodeJS.WriteStream = process.stdout,
	stderr: NodeJS.WriteStream = process.stderr,
	env: NodeJS.ProcessEnv = process.env,
): Terminal {
	let screen: Screen = {
		stream: stderr,
		isInteractive: isInteractive(stderr, env),
		// The window's own size, however small, since the rows have to be counted.
		get width() {
			return stderr.columns || terminalWidth({ stdout, stderr }, env)
		},
		get height() {
			return stderr.rows || terminalHeight({ stdout, stderr }, env)
		},
	}
	let live = new LiveRegion(screen)

	return {
		stdout,
		stderr,
		isInteractive: screen.isInteractive,
		get width() {
			return terminalWidth({ stdout, stderr }, env)
		},
		live,
		out: (text: string) => {
			live.print(text, stdout)
		},
		err: (text: string) => {
			live.print(text, stderr)
		},
		raw: (text, stream = stderr) => {
			live.print(text, stream)
		},
	}
}

// The same terminal, with `change` made to every text that `out` and `err` print.
export function changingText(
	terminal: Terminal,
	change: (text: string) => string,
): Terminal {
	return Object.create(terminal, {
		out: { value: (text: string) => terminal.out(change(text)) },
		err: { value: (text: string) => terminal.err(change(text)) },
	}) as Terminal
}

// A terminal over the process's streams as they write now. It goes on writing to
// them when `redirectOutput` or `redirectStdout` takes their place.
export function createOwnTerminal(): Terminal {
	let own = (stream: NodeJS.WriteStream): NodeJS.WriteStream => {
		let write = stream.write.bind(stream)

		return new Proxy(stream, {
			get(target, key) {
				if (key === "write") {
					return write
				}

				let value: unknown = Reflect.get(target, key, target)

				return typeof value === "function" ? value.bind(target) : value
			},
		})
	}

	return createTerminal(own(process.stdout), own(process.stderr))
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

export type Screen = {
	// Where the live lines are drawn.
	stream: NodeJS.WriteStream
	isInteractive: boolean
	readonly width: number
	readonly height: number
}

// The lines at the bottom of the screen that are redrawn in place, of which a
// terminal has one block. See "Live output" in DEVELOPMENT.md. Each change is
// one synchronized frame, and one `write` where a single stream is enough.
//
// The cursor stays visible. Hiding it would need a signal handler to bring it
// back, and one can not run while the main thread compiles, so Ctrl+C would wait.
export class LiveRegion {
	// The regions that show something now, for a process that ends without its usual
	// way out.
	static readonly active = new Set<LiveRegion>()

	private screen: Screen
	private lines: Array<string> = []
	private pinned: Array<string> = []
	// What the screen shows now, which the next frame erases.
	private drawn: Array<string> = []
	private isHeld = false

	constructor(screen: Screen) {
		this.screen = screen
	}

	get isActive(): boolean {
		return this.drawn.length > 0
	}

	// The rows `render` may fill. The cursor stands on a row of its own.
	get room(): number {
		return Math.max(1, this.screen.height - 1 - this.rowsOf(this.pinned))
	}

	// The rows some lines take, a line wider than the window more than one.
	rowsOf(lines: Array<string>): number {
		let { width } = this.screen

		return lines.reduce(
			(sum, line) =>
				sum + Math.max(1, Math.ceil(visibleLength(line) / width)),
			0,
		)
	}

	// Replaces the live lines. `above` leaves the region in the same frame: it is
	// printed over it for good, as by `print`.
	render(lines: Array<string>, above: Array<string> = []): void {
		this.lines = lines
		this.write(above.map((line) => `${line}\n`).join(""))
	}

	// Lines that stay under whatever `render` draws, such as a status line.
	pin(lines: Array<string>): void {
		this.pinned = lines
		this.write("")
	}

	// Prints a text for good, above the live lines.
	print(text: string, stream: NodeJS.WriteStream = this.screen.stream): void {
		this.write(`${text}\n`, stream)
	}

	clear(): void {
		this.render([])
	}

	// Takes the region down while `body` prints, and draws it once afterwards. So
	// a report can replace the live lines in a single frame.
	hold(body: () => void): void {
		if (this.isHeld) {
			body()

			return
		}

		let { stream } = this.screen
		let wasActive = this.isActive

		if (wasActive) {
			stream.write(`${BEGIN_FRAME}${this.eraseSequence()}`)
			this.drawn = []
		}

		this.isHeld = true

		try {
			body()
		} finally {
			this.isHeld = false
			this.write("")

			if (wasActive) {
				stream.write(END_FRAME)
			}
		}
	}

	private write(
		above: string,
		stream: NodeJS.WriteStream = this.screen.stream,
	): void {
		let live = this.screen.stream
		let lines =
			this.screen.isInteractive && !this.isHeld ? this.fittingLines() : []
		// A pipe shares no screen with the region, and a held one is not on it.
		let standsApart =
			this.isHeld || (stream !== live && stream.isTTY !== true)

		if (standsApart || (lines.length === 0 && !this.isActive)) {
			if (above !== "") {
				stream.write(above)
			}

			return
		}

		let begin = `${BEGIN_FRAME}${this.eraseSequence()}`
		let end = `${lines.map((line) => `${line}\n`).join("")}${END_FRAME}`

		if (stream === live || above === "") {
			live.write(`${begin}${above}${end}`)
		} else {
			live.write(begin)
			stream.write(above)
			live.write(end)
		}

		this.drawn = lines

		if (this.isActive) {
			LiveRegion.active.add(this)
		} else {
			LiveRegion.active.delete(this)
		}
	}

	// Takes away everything it shows, for good.
	private takeDown(): void {
		this.pinned = []
		this.clear()
	}

	static clearAll(): void {
		for (let region of LiveRegion.active) {
			region.takeDown()
		}
	}

	// The last lines that fit, since one that scrolls away can not be erased.
	private fittingLines(): Array<string> {
		let lines = [...this.lines, ...this.pinned]

		while (
			lines.length > 0 &&
			this.rowsOf(lines) > this.screen.height - 1
		) {
			lines.shift()
		}

		return lines
	}

	// Counted at the width the window has now, since a terminal wraps what it shows
	// again when it is resized.
	private eraseSequence(): string {
		return this.isActive
			? `\x1b[${this.rowsOf(this.drawn)}A${CLEAR_BELOW}`
			: ""
	}
}

// What a tab or a taskbar shows of a run. `share` is how much of it is done.
export type TabState = { share: number; hasFailed: boolean }

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

// The progress a terminal draws in its tab or the taskbar, which is OSC 9;4. Only
// a terminal that is known to draw it gets any. See `Capabilities.tabProgress`.
//
// The tab keeps its bar until it is told to drop it, so a signal and a crash do that
// too. The main thread has to be free for the handler of a signal to run.
export class TabProgress {
	private stream: NodeJS.WriteStream
	private shown = ""

	constructor(stream: NodeJS.WriteStream) {
		this.stream = stream
	}

	show({ share, hasFailed }: TabState): void {
		let percentage = Math.round(Math.min(1, Math.max(0, share)) * 100)

		if (this.shown === "") {
			for (let signal of STOP_SIGNALS) {
				process.on(signal, this.stop)
			}

			process.on("exit", this.leave)
		}

		this.write(`${hasFailed ? 2 : 1};${percentage}`)
	}

	clear(): void {
		if (this.shown === "") {
			return
		}

		for (let signal of STOP_SIGNALS) {
			process.off(signal, this.stop)
		}

		process.off("exit", this.leave)
		this.write("0;0")
		this.shown = ""
	}

	private write(state: string): void {
		if (state !== this.shown) {
			this.shown = state
			this.stream.write(`\x1b]9;4;${state}\x1b\\`)
		}
	}

	private leave = (): void => this.clear()

	// The signal is raised again for its usual ending, unless the command handles it
	// too.
	private stop = (signal: NodeJS.Signals): void => {
		this.clear()

		if (process.listenerCount(signal) === 0) {
			process.kill(process.pid, signal)
		}
	}
}
