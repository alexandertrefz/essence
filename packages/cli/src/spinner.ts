import type { LiveRegion, TabProgress, TabState, Terminal } from "./terminal"
import type { Theme } from "./theme"

// In milliseconds.
export type Pace = {
	// Progress appears only once a run proves slow, since lines that flash for two
	// frames read as a glitch.
	delay: number
	// The clock of the spinner.
	interval: number
	// The least time between two frames. A batch can report a stage every few
	// microseconds, far more often than a screen refreshes.
	minimum: number
}

const PACE: Pace = { delay: 90, interval: 80, minimum: 30 }
const ELAPSED_THRESHOLD = 1000

const unicodeFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const asciiFrames = ["-", "\\", "|", "/"]

// What a frame holds: the live lines, and those that leave it for good above them.
export type Drawing = { lines: Array<string>; above?: Array<string> }

// The same state in the terminal's tab, for a run that shows it there. Null takes
// it away.
type Tab = { progress: TabProgress; state: () => TabState | null }

type ProgressOptions = {
	terminal: Pick<Terminal, "live" | "isInteractive">
	theme: Theme
	enabled: boolean
	// Draws the state of the run as it is now.
	draw: (spinner: string) => Drawing
	// Called before the first frame.
	onShow?: () => void
	tab?: Tab | null
	pace?: Pace
}

// When the live lines of a run are drawn: after a delay, whenever the run moves
// on, and on a clock while it does not.
export class Progress {
	private theme: Theme
	private region: LiveRegion
	private enabled: boolean
	private draw: (spinner: string) => Drawing
	private onShow: () => void
	private tab: Tab | null
	private pace: Pace
	private frame = 0
	private startedAt = 0
	private drawnAt = 0
	private timer: ReturnType<typeof setTimeout> | null = null
	private state: "idle" | "delayed" | "visible" = "idle"

	constructor(options: ProgressOptions) {
		this.theme = options.theme
		this.region = options.terminal.live
		this.enabled = options.enabled && options.terminal.isInteractive
		this.draw = options.draw
		this.onShow = options.onShow ?? (() => {})
		this.tab = options.tab ?? null
		this.pace = options.pace ?? PACE
	}

	start(): void {
		if (!this.enabled || this.state !== "idle") {
			return
		}

		this.state = "delayed"
		this.startedAt = performance.now()
		this.wait(this.pace.delay, () => this.show())
	}

	// Says that the run moved on. A compile on the main thread may never let the
	// timer run, so this shows the first frame too.
	update(): void {
		let now = performance.now()

		if (this.state === "delayed") {
			if (now - this.startedAt >= this.pace.delay) {
				this.show()
			}
		} else if (
			this.state === "visible" &&
			now - this.drawnAt >= this.pace.minimum
		) {
			this.render()
		}
	}

	// Draws what `update` may leave for the next frame, for a run that is about to
	// keep the thread busy.
	flush(): void {
		if (this.state === "visible") {
			this.render()
		}
	}

	// Draws the first frame without waiting for the delay, where the thread may be busy
	// for good from now on.
	showNow(): void {
		if (this.state === "delayed") {
			this.show()
		}
	}

	stop(): void {
		this.replace(() => {})
	}

	// Ends the progress, with what `body` prints in its place. Nothing is drawn in
	// between, so lines that are printed again do not move.
	replace(body: () => void): void {
		if (this.timer !== null) {
			clearTimeout(this.timer)
			this.timer = null
		}

		let wasVisible = this.state === "visible"

		this.state = "idle"
		this.tab?.progress.clear()
		this.region.hold(() => {
			if (wasVisible) {
				this.region.clear()
			}

			body()
		})
	}

	private show(): void {
		this.state = "visible"
		this.onShow()
		this.render()
		this.tick()
	}

	private tick(): void {
		this.wait(this.pace.interval, () => {
			this.frame += 1
			this.render()
			this.tick()
		})
	}

	// Unref'd, so a spinner never keeps the process alive.
	private wait(delay: number, then: () => void): void {
		if (this.timer !== null) {
			clearTimeout(this.timer)
		}

		this.timer = setTimeout(then, delay)
		this.timer.unref?.()
	}

	private render(): void {
		let frames = this.theme.unicode ? unicodeFrames : asciiFrames
		let { lines, above } = this.draw(
			frames[this.frame % frames.length] as string,
		)

		this.drawnAt = performance.now()
		this.region.render(lines, above)

		let state = this.tab?.state() ?? null

		if (state === null) {
			this.tab?.progress.clear()
		} else {
			this.tab?.progress.show(state)
		}
	}
}

// The time since something started, once it is long enough to look stuck.
export function elapsedSince(startedAt: number): string | null {
	let elapsed = performance.now() - startedAt

	return elapsed < ELAPSED_THRESHOLD
		? null
		: `${(elapsed / 1000).toFixed(1)}s`
}
