import type { CLIContext } from "./context"
import { cellsOf, truncate, visibleLength } from "./layout"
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
// tab's title and the notifications.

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
	// The lines under the status, asked for whenever it is drawn. The keys are in them
	// then, and not in the status itself.
	below?: () => Array<string>
}

export type WatchDisplay = {
	// Whether a line can be pinned under the log.
	readonly isLive: boolean
	// Takes how the session stands after a run, and why that run was. `show` then draws
	// it.
	record(result: WatchResult, reason?: string): void
	// Pins the status line. `gap` sets it apart from a log that does not end in a
	// blank line.
	show(options?: { gap?: boolean }): void
	// Draws the line again where it is pinned.
	refresh(): void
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
	{ command, words, again, log, below }: DisplayOptions,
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
	// Rendered anew for each picture, since it depends on the width of the window.
	let status: (() => string) | null = null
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
			...[status(), ...(below?.() ?? [])].map((line) =>
				truncate(
					line,
					terminal.width - (cellsOf(line) - visibleLength(line)),
				),
			),
		])
	}
	// A line is cut to the width the window had, so a resize draws it again.
	let refresh = (): void => {
		if (pinned !== null) {
			show(pinned)
		}
	}

	terminal.stderr.on("resize", refresh)

	return {
		isLive,
		record(result, reason) {
			if (hasEnded) {
				return
			}

			let ranAt = timestamp()

			status = () =>
				renderWatchStatus(
					{ verdict: result.verdict, ranAt, reason },
					{ words: result.words ?? words, again },
					report,
					capabilities.keys && below === undefined,
				)
			title.set(watchTitle(result, command, context))
			notify(result)
		},
		show,
		refresh,
		hide,
		logStatus() {
			hide()

			if (status !== null && isLive && !hasEnded) {
				log("")
				log(status())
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
			terminal.stderr.off("resize", refresh)
			hide()
			title.restore()
		},
	}
}
