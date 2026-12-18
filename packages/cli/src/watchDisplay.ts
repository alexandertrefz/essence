import type { CLIContext } from "./context"
import { truncate } from "./layout"
import { createNotifier } from "./notifications"
import {
	renderWatchFooter,
	renderWatchStatus,
	type VerdictWords,
} from "./report"
import { createTabTitle, watchTitle } from "./tabTitle"
import { clearScreen } from "./terminal"
import type { WatchResult } from "./watchState"

// What `watch` and `test --watch` show besides their log: the status line, the
// tab's title, the notifications and the keys.

const CTRL_C = "\u0003"

export function timestamp(): string {
	let now = new Date()
	let pad = (value: number) => String(value).padStart(2, "0")

	return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(
		now.getSeconds(),
	)}`
}

type DisplayOptions = {
	// The command as it is typed, `watch` or `test`.
	command: string
	words: VerdictWords
	// What the `r` key does.
	again: string
	log: (text: string) => void
}

export type WatchDisplay = {
	// Whether a line can be pinned under the log.
	readonly isLive: boolean
	// Takes how the session stands after a run. `show` then draws it.
	record(result: WatchResult): void
	// Pins the status line. `gap` sets it apart from a log that does not end in a
	// blank line.
	show(options?: { gap?: boolean }): void
	// Takes the line away, for output that does not go through the terminal.
	hide(): void
	// Writes the status as a line of the log, and pins none.
	logStatus(): void
	// What a log that is not on a terminal says instead, once a save is seen.
	sayReady(): void
	// Clears the screen the log is on. A pinned line comes back.
	clear(stream: NodeJS.WriteStream): void
	// Ends it all for good, and gives the tab its old title back.
	end(): void
}

export function createWatchDisplay(
	context: CLIContext,
	{ command, words, again, log }: DisplayOptions,
): WatchDisplay {
	let { capabilities, options, report, terminal } = context
	// A reader of JSON gets no sequence at all.
	let isLive = capabilities.liveRegion && !options.json
	let title = createTabTitle({
		terminal,
		capabilities: {
			...capabilities,
			tabTitle: capabilities.tabTitle && !options.json,
		},
	})
	let notify = createNotifier(
		options.json
			? { ...context, options: { ...options, notify: false } }
			: context,
		command,
	)
	let status: string | null = null
	let pinned: { gap: boolean } | null = null
	let hasEnded = false

	let hide = (): void => {
		pinned = null
		terminal.live.pin([])
	}
	let show = ({ gap = true }: { gap?: boolean } = {}): void => {
		if (status === null || !isLive || hasEnded) {
			return
		}

		pinned = { gap }
		terminal.live.pin([
			...(gap ? [""] : []),
			truncate(status, terminal.width),
		])
	}
	// A line is cut to the width the window had, so a resize draws it again.
	let onResize = (): void => {
		if (pinned !== null) {
			show(pinned)
		}
	}

	terminal.stderr.on("resize", onResize)

	return {
		isLive,
		record(result) {
			if (hasEnded) {
				return
			}

			status = renderWatchStatus(
				{ verdict: result.verdict, ranAt: timestamp() },
				{ words: result.words ?? words, again },
				report,
				capabilities.keys,
			)
			title.set(watchTitle(result, command, context))
			notify(result)
		},
		show,
		hide,
		logStatus() {
			hide()

			if (status !== null && isLive && !hasEnded) {
				log("")
				log(status)
			}
		},
		sayReady() {
			if (!isLive && !options.json) {
				log(renderWatchFooter(report, again, capabilities.keys))
			}
		},
		clear(stream) {
			terminal.live.hold(() => clearScreen(stream))
		},
		end() {
			hasEnded = true
			terminal.stderr.off("resize", onResize)
			hide()
			title.restore()
		},
	}
}

export type KeyInput = {
	// Gives the terminal its lines back for a while. Ctrl+C is a signal again then, which
	// ends a process whose thread is busy. What is typed meanwhile is read later.
	pause(): void
	resume(): void
	// Gives them back for good.
	end(): void
}

// Reads single keypresses until it is ended. Raw mode also delivers Ctrl+C as data
// rather than as a signal.
export function readKeys(
	{ capabilities }: Pick<CLIContext, "capabilities">,
	keys: { again: () => void; clear: () => void; quit: () => void },
): KeyInput {
	let { stdin } = process

	if (!capabilities.keys) {
		return { pause() {}, resume() {}, end() {} }
	}

	let state: "reading" | "paused" | "ended" = "reading"
	let onData = (chunk: Buffer): void => {
		let text = chunk.toString()

		// Such as an arrow key, which is several characters.
		if (text.startsWith("\x1b")) {
			return
		}

		// Keys typed while the thread was busy arrive together.
		for (let key of text) {
			switch (key) {
				case "q":
				case CTRL_C:
					keys.quit()
					break
				case "r":
					keys.again()
					break
				case "c":
					keys.clear()
					break
			}
		}
	}

	stdin.setRawMode(true)
	stdin.resume()
	stdin.on("data", onData)

	return {
		pause() {
			if (state === "reading") {
				state = "paused"
				stdin.setRawMode(false)
			}
		},
		resume() {
			if (state !== "paused") {
				return
			}

			state = "reading"
			// What was typed meanwhile is only handed over on the second change.
			stdin.setRawMode(true)
			stdin.setRawMode(false)
			stdin.setRawMode(true)
		},
		end() {
			state = "ended"
			stdin.setRawMode(false)
			stdin.pause()
			stdin.off("data", onData)
		},
	}
}
