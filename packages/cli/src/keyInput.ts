import { closeSync, constants as files, openSync, readSync } from "node:fs"
import { constants } from "node:os"

import type { CLIContext } from "./context"

// The keys of a watching command, read one at a time from a terminal in raw mode.

export type Key =
	// What was typed or pasted, without control characters.
	| { name: "text"; text: string }
	| { name: "enter" }
	| { name: "escape" }
	// Takes back a character, a word or the whole line.
	| { name: "erase"; what: "character" | "word" | "line" }
	// Ctrl+C and Ctrl+Z. Raw mode delivers both as data rather than as signals.
	| { name: "interrupt" }
	| { name: "suspend" }

// An arrow key, for example, is a sequence of several characters. An Escape with
// nothing after it is the key itself.
const SEQUENCE =
	// oxlint-disable-next-line no-control-regex
	/\x1b(?:\[[0-?]*[ -/]*[@-~]|O[ -~]|[^[O\x1b])/g

const CONTROLS: Record<string, Key> = {
	"\r": { name: "enter" },
	"\n": { name: "enter" },
	"\x1b": { name: "escape" },
	"\x7f": { name: "erase", what: "character" },
	"\b": { name: "erase", what: "character" },
	"\x17": { name: "erase", what: "word" },
	"\x15": { name: "erase", what: "line" },
	"\x03": { name: "interrupt" },
	"\x1a": { name: "suspend" },
}

// The keys in what a terminal sent at once, which is more than one where they came fast
// or were pasted.
export function keysIn(input: string): Array<Key> {
	let keys: Array<Key> = []

	for (let part of input
		.replace(SEQUENCE, "\0")
		.split(/(\p{Cc})/u)
		.filter((part) => part !== "")) {
		if (!/^\p{Cc}$/u.test(part)) {
			keys.push({ name: "text", text: part })
		} else if (Object.hasOwn(CONTROLS, part)) {
			keys.push(CONTROLS[part]!)
		}
	}

	return keys
}

export type KeyInput = {
	// Gives the terminal its lines back for a while. Ctrl+C is a signal again then, which
	// ends a process whose thread is busy. What is typed meanwhile is read later.
	pause(): void
	// Makes Ctrl+C a key again, before a run says that it is over.
	prepare(): void
	// Reads the keys again, those among them that were typed meanwhile.
	resume(): void
	// Gives them back for good.
	end(): void
}

export type KeyHandlers = {
	// `q` and Ctrl+C.
	quit(): void
	// The terminal is gone, such as a window that was closed. A signal says so too, but
	// only to the job in the foreground.
	hangUp(): void
	// Any other single key, or `escape`. `isAlone` is false for one that came with others
	// or waited in the terminal during a run. One that was typed then can also arrive
	// later. See `createReadingTime`.
	press(key: string, isAlone: boolean): void
	// What takes the keys while a line is being typed, and null while none is.
	line?(): ((key: Key) => void) | null
	// Around a stop by Ctrl+Z, after which other programs have the screen.
	suspend(): void
	resume(): void
}

// The longest that a stopped process may need to notice that it runs again, in
// milliseconds. Without job control, Ctrl+Z stops nothing.
const CONTINUE_LIMIT = 200

// What was typed while the terminal kept its lines. Nothing tells a reader that it is
// there once the mode changes, so it is fetched, without waiting for more. Changing the
// mode a second time tells the reader, but a key that comes in between is stuck.
function typedMeanwhile(): string {
	let decoder = new TextDecoder()
	let chunk = new Uint8Array(1024)
	let text = ""
	let terminal: number | null = null

	try {
		terminal = openSync("/dev/tty", files.O_RDONLY | files.O_NONBLOCK)

		for (
			let length = readSync(terminal, chunk);
			length > 0;
			length = readSync(terminal, chunk)
		) {
			text += decoder.decode(chunk.subarray(0, length), { stream: true })
		}
	} catch {
		// Nothing is left, or there is no such terminal.
	} finally {
		if (terminal !== null) {
			closeSync(terminal)
		}
	}

	return text
}

export function readKeys(
	{ capabilities }: Pick<CLIContext, "capabilities">,
	handlers: KeyHandlers,
): KeyInput {
	let { stdin } = process

	if (!capabilities.keys) {
		return { pause() {}, prepare() {}, resume() {}, end() {} }
	}

	let decoder = new TextDecoder()
	let state: "reading" | "paused" | "suspended" | "ended" = "reading"
	// After Ctrl+Z, or after a signal of another process, where the shell may have
	// changed the mode.
	let wakeUp = (): void => {
		if (state === "suspended" || state === "reading") {
			state = "reading"
			stdin.setRawMode(false)
			stdin.setRawMode(true)
			handlers.resume()
			take(typedMeanwhile(), true)
		}
	}
	let suspend = (): void => {
		// Windows has no such thing.
		if (!("SIGTSTP" in constants.signals)) {
			return
		}

		state = "suspended"
		handlers.suspend()
		stdin.setRawMode(false)
		// The whole job, as a terminal does it.
		process.kill(0, "SIGTSTP")
		setTimeout(() => {
			if (state === "suspended") {
				wakeUp()
			}
		}, CONTINUE_LIMIT)
	}
	let take = (input: string, isLate: boolean): void => {
		let keys = keysIn(input)
		let isAlone = !isLate && keys.length === 1

		if (keys.some((key) => key.name === "interrupt")) {
			handlers.quit()

			return
		}

		for (let key of keys) {
			if (key.name === "suspend") {
				suspend()

				return
			}

			let line = handlers.line?.() ?? null

			if (line !== null) {
				line(key)

				// The rest of what was pasted belonged to the line that has ended.
				if (handlers.line?.() == null) {
					return
				}

				continue
			}

			if (key.name === "escape") {
				handlers.press("escape", isAlone)
			}

			if (key.name !== "text") {
				continue
			}

			// Several characters at once were pasted, unless they were waiting here.
			if (key.text.length > 1 && !isLate) {
				continue
			}

			for (let [index, each] of [...key.text].entries()) {
				if (each === "q") {
					handlers.quit()

					return
				}

				handlers.press(each, isAlone)

				// The key may have opened a line, which takes what follows.
				let opened = handlers.line?.() ?? null

				if (opened !== null) {
					let text = [...key.text].slice(index + 1).join("")

					opened({ name: "text", text })
					break
				}
			}
		}
	}

	let onData = (chunk: Buffer): void => {
		take(decoder.decode(chunk, { stream: true }), false)
	}

	// Without a terminal, setting its mode is an error too. The listener stays to the end,
	// since an error that nobody handles would keep the session from ending.
	let onGone = (): void => {
		if (state !== "ended") {
			state = "ended"
			handlers.hangUp()
		}
	}

	stdin.on("end", onGone)
	stdin.on("error", onGone)
	stdin.setRawMode(true)
	stdin.resume()
	stdin.on("data", onData)
	process.on("SIGCONT", wakeUp)

	return {
		pause() {
			if (state !== "ended") {
				state = "paused"
				// Read now, a Ctrl+D would be the end of the input for good.
				stdin.pause()
				stdin.setRawMode(false)
			}
		},
		prepare() {
			if (state === "paused") {
				stdin.setRawMode(true)
			}
		},
		resume() {
			if (state !== "paused") {
				return
			}

			state = "reading"
			stdin.setRawMode(true)

			let typed = typedMeanwhile()

			stdin.resume()
			take(typed, true)
		},
		end() {
			state = "ended"
			stdin.setRawMode(false)
			stdin.pause()
			stdin.off("data", onData)
			process.off("SIGCONT", wakeUp)
		},
	}
}
