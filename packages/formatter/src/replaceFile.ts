import {
	accessSync,
	chmodSync,
	constants,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"

import { temporaryPath } from "@essence-lang/compiler/cache"

// Writing over a source that a person wrote. It is there whole before and after,
// whatever stops the run between two files.

// Puts the text in place of the file, whose permissions it keeps. Nothing waits in
// here, so no signal is handled before it is done.
export function replaceFile(fileName: string, text: string): void {
	// A link goes on pointing at the file it names.
	let target = realpathSync(fileName)

	// A rename would also replace a file that is write-protected.
	accessSync(target, constants.W_OK)

	let { mode } = statSync(target)
	let temporary = temporaryPath(target)

	try {
		writeFileSync(temporary, text, { encoding: "utf8", flag: "wx" })
		chmodSync(temporary, mode)
		renameSync(temporary, target)
	} catch (error) {
		rmSync(temporary, { force: true })

		throw error
	}
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

// Ends the process on a signal only once it waits for something, which is never
// while a file is replaced. The signal is raised again for its usual ending.
export async function stoppingBetweenFiles<Value>(
	body: () => Promise<Value>,
): Promise<Value> {
	let leave = () => {
		for (let signal of STOP_SIGNALS) {
			process.off(signal, stop)
		}
	}
	let stop = (signal: NodeJS.Signals) => {
		leave()

		if (process.listenerCount(signal) === 0) {
			process.kill(process.pid, signal)
		}
	}

	for (let signal of STOP_SIGNALS) {
		process.on(signal, stop)
	}

	try {
		return await body()
	} finally {
		leave()
	}
}
