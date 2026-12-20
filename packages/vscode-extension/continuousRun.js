import * as vscode from "vscode"

const enabledSetting = "essence.tests.enabled"

// VS Code's continuous-run button, which switches the live session. It is not
// pressed for the reader at the start. See "The continuous-run button" in
// DEVELOPMENT.md.
export function createContinuousRun({ onLive, log }) {
	// How many are on: the whole view's, or one per test.
	let running = 0
	// What they make of the live session, null while the setting decides.
	let live = null

	function setLive(next) {
		if (next === live) {
			return
		}

		live = next
		onLive?.(live)
		log(
			live === null
				? `${enabledSetting} decides again whether tests run as you type`
				: `continuous run turned ${live ? "on" : "off"}: tests ${live ? "run" : "no longer run"} as you type`,
		)
	}

	// A reader who edits the setting after the button went off means the
	// setting. While the button is on, it still shows what the session does.
	let changes = vscode.workspace.onDidChangeConfiguration((event) => {
		if (live === false && event.affectsConfiguration(enabledSetting)) {
			setLive(null)
		}
	})

	return {
		// One press, which the token takes back.
		start(token) {
			running += 1
			setLive(true)

			token.onCancellationRequested(() => {
				running -= 1

				if (running === 0) {
					setLive(false)
				}
			})
		},
		live: () => live,
		dispose: () => changes.dispose(),
	}
}
