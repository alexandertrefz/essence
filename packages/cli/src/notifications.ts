import type { NotificationProtocol } from "./capabilities"
import type { CLIContext } from "./context"
import { ST } from "./layout"
import { projectName, withoutControls } from "./tabTitle"
import type { WatchResult } from "./watchState"

// Desktop notifications of a watch session, sent only under `--notify`.

const BELL = "\x07"

type Notification = { title: string; body: string }

// The text of an OSC 9 has to start with a word. ConEmu and Windows Terminal read
// a number there as a command, and `4;` is the progress bar in every terminal.
export function notificationSequence(
	protocol: NotificationProtocol,
	{ title, body }: Notification,
): string {
	switch (protocol) {
		case "osc9":
			return `\x1b]9;${withoutControls(`${title}: ${body}`)}${ST}`
		case "osc777":
			// A semicolon ends the title.
			return `\x1b]777;notify;${withoutControls(title).replaceAll(
				";",
				",",
			)};${withoutControls(body)}${ST}`
		case "bell":
			return BELL
	}
}

// Takes how the session stands after each run, and notifies when that turns from
// working to failed or back. The first run only sets where it starts, since the
// reader has just started it.
export function createNotifier(
	{
		capabilities,
		configuration,
		options,
		programName,
		terminal,
		theme,
	}: Pick<
		CLIContext,
		| "capabilities"
		| "configuration"
		| "options"
		| "programName"
		| "terminal"
		| "theme"
	>,
	command: string,
): (result: WatchResult) => void {
	let protocol = options.notify ? capabilities.notifications : null
	let wasBroken: boolean | null = null

	return ({ verdict, summary }) => {
		let isBroken = verdict === "failed"
		let changed = wasBroken !== null && wasBroken !== isBroken

		wasBroken = isBroken

		if (protocol === null || !changed) {
			return
		}

		terminal.stderr.write(
			notificationSequence(protocol, {
				title: `${programName} ${command} ${theme.symbols.bullet} ${projectName(
					configuration,
				)}`,
				body: summary,
			}),
		)
	}
}
