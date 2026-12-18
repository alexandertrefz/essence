import { type ChildProcess, spawn } from "node:child_process"
import { constants } from "node:os"

import type { CLIContext } from "./context"
import { formatDuration } from "./report"

// The bundle runs under the runtime running the Compiler, Bun or Node, so `esc
// run` names no runtime.

type ExecutionResult = {
	code: number
	duration: number
}

// How a program ended: with a code of its own, or by a signal.
export type Ending = { code: number } | { signal: NodeJS.Signals }

// The ending in the two values of a child process's "exit" event.
export function endingOf(
	code: number | null,
	signal: NodeJS.Signals | null,
): Ending {
	return signal === null ? { code: code ?? 1 } : { signal }
}

// The signals that end a run from outside.
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

// Node maps stack traces through a source map only when asked, while Bun reads
// `sourceMappingURL` itself. So the flag is added only for Node with a map.
export function runtimeArguments(
	sourceMaps: boolean,
	runningOnBun = process.versions.bun !== undefined,
): Array<string> {
	return sourceMaps && !runningOnBun ? ["--enable-source-maps"] : []
}

function rule(context: CLIContext, label: string | null): string {
	let { palette, theme, terminal } = context
	let width = Math.min(terminal.width, 88) - 2
	let text = label === null ? "" : ` ${label} `
	let remaining = Math.max(0, width - text.length)
	let left = theme.symbols.line.repeat(Math.min(3, remaining))
	let right = theme.symbols.line.repeat(Math.max(0, remaining - left.length))

	return `  ${palette.chrome(left)}${palette.context(text)}${palette.chrome(
		right,
	)}`
}

// The form used while watching: the program keeps running until the next rebuild
// stops it, since servers and loops never exit.
export function startProgram(
	fileName: string,
	programArguments: Array<string> = [],
	sourceMaps = false,
): ChildProcess {
	return spawn(
		process.execPath,
		[...runtimeArguments(sourceMaps), fileName, ...programArguments],
		{
			stdio: "inherit",
		},
	)
}

// `✔ exited 0 after 14 ms`, or `✖ stopped by SIGINT after 4.2 s`.
export function renderEnding(
	{ palette, theme }: Pick<CLIContext, "palette" | "theme">,
	ending: Ending,
	duration: number,
): string {
	let worked = "code" in ending && ending.code === 0
	let said =
		"code" in ending
			? `exited ${ending.code}`
			: `stopped by ${ending.signal}`
	let mark = worked
		? palette.worked(theme.symbols.success)
		: palette.failed(theme.symbols.error)

	return `  ${mark} ${worked ? said : palette.failed(said)} ${palette.context(
		"after",
	)} ${palette.measure(formatDuration(duration))}`
}

// The line for a program that could not be started at all.
export function renderNotStarted(
	{ palette, theme }: Pick<CLIContext, "palette" | "theme">,
	error: Error,
): string {
	return `  ${palette.failed(theme.symbols.error)} Could not execute the program: ${error.message}`
}

// The code a shell gives for a program that ended by a signal.
function exitCodeOf(ending: Ending): number {
	return "code" in ending
		? ending.code
		: 128 + constants.signals[ending.signal]
}

// Keeps this process alive until the program has ended, so that it can say how. A
// signal sent to this process alone is passed on, and Ctrl+C in a terminal reaches
// the program without help.
//
// INVARIANT: it is called before the program starts. A signal that came first would end
// this process alone, and leave the program running.
function outliveSignals(
	context: CLIContext,
	passOn: (signal: NodeJS.Signals) => void,
): { caught: () => NodeJS.Signals | null; release: () => void } {
	let caught: NodeJS.Signals | null = null
	let listener = (signal: NodeJS.Signals): void => {
		caught = signal

		if (signal !== "SIGINT" || !context.capabilities.sharedInterrupt) {
			passOn(signal)
		}
	}

	for (let signal of STOP_SIGNALS) {
		process.on(signal, listener)
	}

	return {
		caught: () => caught,
		release: () => {
			for (let signal of STOP_SIGNALS) {
				process.off(signal, listener)
			}
		},
	}
}

// Stdout has one owner per run: the JSON report under `--json`, otherwise the
// program. Everything else goes to stderr, where a terminal also gets the frame.
// The program's output is inherited, so it streams and keeps its colours.
export function execute(
	context: CLIContext,
	fileName: string,
	programArguments: Array<string>,
	// Called as soon as the program has ended. A signal that stopped it ends this process
	// too, and nothing after the returned Promise is then sure to run.
	onEnd: () => void = () => {},
): Promise<ExecutionResult> {
	return new Promise((resolve) => {
		let { terminal } = context
		let started = performance.now()
		let reported = !context.options.quiet && !context.options.json
		let framed = reported && context.capabilities.programFrame

		if (framed) {
			terminal.err("")
			terminal.err(rule(context, "program output"))
		}

		// The program may print what GitHub's runner would take for a command.
		context.github?.hold()

		// A listener runs on a later turn, so there is a program by then.
		let signals = outliveSignals(context, (signal) => child.kill(signal))
		let child = spawn(
			process.execPath,
			[
				...runtimeArguments(context.options.sourcemap),
				fileName,
				...programArguments,
			],
			{
				stdio: context.options.json
					? ["inherit", 2, "inherit"]
					: "inherit",
			},
		)

		// A program can emit both "error" and "exit", so the result settles once.
		let settled = false
		let settle = (code: number, line: string | null): void => {
			if (settled) {
				return
			}

			settled = true
			signals.release()
			context.github?.release()
			onEnd()

			if (framed) {
				// The terminal has written `^C` without ending its line.
				if (signals.caught() === "SIGINT") {
					terminal.err("")
				}

				terminal.err(rule(context, null))
				terminal.err("")
			}

			if (line !== null) {
				terminal.err(line)
			}

			resolve({ code, duration: performance.now() - started })
		}

		child.on("error", (error) => {
			settle(1, renderNotStarted(context, error))
		})

		child.on("exit", (code, signal) => {
			let ending = endingOf(code, signal)

			settle(
				exitCodeOf(ending),
				reported
					? renderEnding(context, ending, performance.now() - started)
					: null,
			)

			// The caller of this process then sees the signal too, so that Ctrl+C ends a
			// shell's loop over several runs.
			if (signal !== null && signal === signals.caught()) {
				terminal.stderr.write("", () => {
					process.kill(process.pid, signal)
				})
			}
		})
	})
}
