import { format } from "node:util"

import { stackOf } from "@essence-lang/runtime/errorText"

// How running a bundle's code in this process redirects its output and reports
// what it throws. A leaf, so the mutant Worker can use it without importing
// `test.ts`.

let hasLoaded = false

// Whether code of the project may be running in this process. `loadBundles` says so.
export function hasProjectCode(): boolean {
	return hasLoaded
}

export function noteProjectCode(): void {
	hasLoaded = true
}

// While bundles load and run, stdout is pointed at stderr. A Module's top-level
// output belongs to no test, and stdout carries the report or the events.
// `console.log` is redirected too, because under Bun it writes straight to the
// file descriptor and `Terminal.inspect` writes through it. Writing through
// `process.stderr.write` lets a spec or a parent see it with everything else.
export function redirectStdout(): () => void {
	let original = process.stdout.write
	let log = console.log

	process.stdout.write = ((
		chunk: string | Uint8Array,
		...rest: Array<unknown>
	) =>
		(
			process.stderr.write as unknown as (
				value: string | Uint8Array,
				...args: Array<unknown>
			) => boolean
		)(chunk, ...rest)) as typeof process.stdout.write

	console.log = ((...values: Array<unknown>) => {
		process.stderr.write(`${format(...values)}\n`)
	}) as typeof console.log

	return () => {
		process.stdout.write = original
		console.log = log
	}
}

// Hands everything the process writes to `print`, one text without its last line
// break at a time. Between two runs of a watch session, a timer a test left behind
// may still write, and would write over the status line.
export function redirectOutput(
	print: (text: string, stream: "stdout" | "stderr") => void,
): () => void {
	let { stdout, stderr } = process
	let writes = { stdout: stdout.write, stderr: stderr.write }
	let { log, info, debug, warn, error } = console
	let writeTo =
		(name: "stdout" | "stderr") =>
		(chunk: string | Uint8Array, ...rest: Array<unknown>): boolean => {
			let text =
				typeof chunk === "string"
					? chunk
					: new TextDecoder().decode(chunk)
			let done = rest.find((each) => typeof each === "function")

			print(text.replace(/\n$/, ""), name)
			;(done as (() => void) | undefined)?.()

			return true
		}
	// Under Bun these do not go through the streams.
	let logTo =
		(name: "stdout" | "stderr") =>
		(...values: Array<unknown>): void =>
			print(format(...values), name)

	stdout.write = writeTo("stdout") as typeof stdout.write
	stderr.write = writeTo("stderr") as typeof stderr.write
	Object.assign(console, {
		log: logTo("stdout"),
		info: logTo("stdout"),
		debug: logTo("stdout"),
		warn: logTo("stderr"),
		error: logTo("stderr"),
	})

	return () => {
		stdout.write = writes.stdout
		stderr.write = writes.stderr
		Object.assign(console, { log, info, debug, warn, error })
	}
}

// A thrown thing as a reader needs it: an Error's stack, or how anything else
// renders. The Language Server's `testWorker.ts` has a twin of this.
export function rendered(error: unknown): string {
	return error instanceof Error ? stackOf(error) : String(error)
}
