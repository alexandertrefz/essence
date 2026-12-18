import { traceOf } from "@essence-lang/compiler/diagnostics"

import { EXIT_FAILURE } from "./actions"
import { emptyOptions } from "./args"
import { type CLIContext, createContext } from "./context"
import { type Crash, crashEvent, crashForJSON, printCrashes } from "./crash"
import { toJSONFailure } from "./json"
import { verdicts } from "./report"
import { hasProjectCode } from "./running"
import { LiveRegion } from "./terminal"
import { framesOf, headOf, isFromProject, systemFailureOf } from "./trace"

// What a command that threw ends with. A compile turns its own throws into
// Diagnostics, so what comes here was thrown around one, or was never caught.

// The command of the process, for a throw that no caller of it sees.
let running: { context: CLIContext; command: string | null } | null = null

export function setRunning(context: CLIContext, command: string | null): void {
	running = { context, command }
}

// Says what went wrong, and answers the exit code. A full disk and a throw in the
// project's own code are told apart from a crash of the toolchain.
export function reportFailure(
	context: CLIContext,
	error: unknown,
	command: string | null = null,
): number {
	let { options, palette, programName, terminal, theme } = context
	let trace = traceOf(error)
	let mark = palette.failed(theme.symbols.error)
	let name = command === null ? programName : `${programName} ${command}`
	// A thrown text has no frames, so it is the project's where its code has run.
	let isProject =
		isFromProject(trace) ||
		(hasProjectCode() && framesOf(trace).length === 0)
	let failure = isProject ? null : systemFailureOf(error)

	if (isProject || failure !== null) {
		let message =
			failure?.message ??
			"The project's code threw an error that nothing caught."

		// The lines of `test` are events, and a tool reads the exit code there.
		if (options.json && command !== "test") {
			terminal.out(toJSONFailure(context, message, command))
		} else {
			terminal.err("")
			terminal.err(`  ${mark} ${message}`)

			if (failure !== null) {
				terminal.err(`    ${palette.context(failure.help)}`)
			}
		}

		if (isProject || options.verbose) {
			terminal.err("")
			terminal.err(indented(trace, palette.chrome))
		}

		if (!options.json) {
			terminal.err("")
		}

		return EXIT_FAILURE
	}

	let crashes: Array<Crash> = [{ stage: null, fileName: null, trace }]

	if (options.json) {
		let crash = crashForJSON(context, crashes)!

		terminal.out(
			command === "test"
				? crashEvent(crash)
				: toJSONFailure(context, headOf(trace), command, crash),
		)

		return EXIT_FAILURE
	}

	terminal.err("")
	terminal.err(
		`  ${palette.badge.failed(verdicts.crash.failed)}  while running ${name}`,
	)
	terminal.err(indented(headOf(trace), (line) => line))
	printCrashes(context, crashes)
	terminal.err("")

	return EXIT_FAILURE
}

function indented(text: string, paint: (line: string) => string): string {
	return text
		.split("\n")
		.map((line) => `    ${paint(line)}`)
		.join("\n")
}

function restoreTerminal(): void {
	LiveRegion.clearAll()

	if (process.stdin.isRaw === true) {
		process.stdin.setRawMode(false)
	}
}

let isEnding = false

// Ends the process after a throw that nothing caught.
export function endWith(error: unknown): void {
	// A reader such as `head` took what it wanted and left.
	if ((error as NodeJS.ErrnoException | null)?.code === "EPIPE") {
		process.exit(EXIT_FAILURE)
	}

	// The first one is the cause of those that follow it.
	if (isEnding) {
		return
	}

	isEnding = true

	try {
		restoreTerminal()

		let { context, command } = running ?? {
			context: createContext(emptyOptions),
			command: null,
		}

		reportFailure(context, error, command)
	} catch (second) {
		// The report itself failed, so what there is goes out as it is.
		process.stderr.write(`${traceOf(error)}\n${traceOf(second)}\n`)
	}

	// Once everything that was written is out.
	process.stdout.write("", () => {
		process.stderr.write("", () => process.exit(EXIT_FAILURE))
	})
}

export function catchEverything(): void {
	process.on("uncaughtException", endWith)
	process.on("unhandledRejection", endWith)
}
