import { spawn } from "node:child_process"

import { needsPager, pagerVariable } from "./capabilities"
import type { CLIContext } from "./context"

// The pager a run uses where no variable names one.
const DEFAULT_PAGER = "less"

// Splits a pager's command line into words, so that it starts without a shell.
// Quotes keep a path with spaces whole. A backslash is a plain character, as a
// Windows path needs.
export function pagerWords(commandLine: string): Array<string> {
	return (commandLine.match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? []).map((word) =>
		word.replace(/"([^"]*)"|'([^']*)'/g, "$1$2"),
	)
}

// The options reach `less` through its variable, so one the user names has them
// too and any other pager ignores them. `F` quits when the text fits, `R` keeps
// colours and `X` leaves the text on the screen. The user's own come last, so
// they win.
export function lessOptions(title: string, own: string = ""): string {
	// These characters have a meaning in a prompt, and `$` ends it.
	let name = title.replace(/[?:.%\\]/g, "\\$&").replaceAll("$", "")
	let place = "?ltlines %lt-%lb?L/%L..?e (END):?pB %pB\\%.."

	return `-FRX -M -PM${name}  ${place}  (h for help, q to quit)$ ${own}`.trimEnd()
}

// Whether the pager started. It is waited for, since it shares the terminal.
function openPager(
	[program = "", ...programArguments]: Array<string>,
	text: string,
	title: string,
): Promise<boolean> {
	return new Promise((resolve) => {
		// Ctrl+C reaches both processes. What it means is the pager's to decide, so this
		// one must outlive it.
		let ignore = () => {}
		let settle = (started: boolean) => {
			process.off("SIGINT", ignore)
			resolve(started)
		}

		process.on("SIGINT", ignore)

		let pager = spawn(program, programArguments, {
			stdio: ["pipe", "inherit", "inherit"],
			env: {
				...process.env,
				LESS: lessOptions(title, process.env.LESS),
				// Without a locale, `less` draws each byte of a dash on its own.
				LESSCHARSET: process.env.LESSCHARSET ?? "utf-8",
			},
		})

		pager.on("error", () => settle(false))
		pager.on("exit", () => settle(true))
		// A reader who quits early closes the pipe, which is no failure.
		pager.stdin.on("error", () => {})
		pager.stdin.end(`${text}\n`)
	})
}

// Writes a result to stdout, through the pager when it is taller than the
// screen. `title` names the text in the pager's prompt. However the pager ends,
// the exit code stays the command's own.
export async function printLong(
	{ capabilities, palette, terminal, theme }: CLIContext,
	title: string,
	text: string,
): Promise<void> {
	if (!needsPager(capabilities, text)) {
		terminal.out(text)

		return
	}

	let variable = pagerVariable()
	let words = pagerWords(
		variable === null ? DEFAULT_PAGER : (process.env[variable] ?? ""),
	)

	if (await openPager(words, text, title)) {
		return
	}

	terminal.out(text)

	// Windows usually has no `less`, so only a pager the user named is missed.
	if (variable !== null) {
		terminal.err(
			`  ${palette.lookHere(theme.symbols.warning)} ${variable} names a pager that did not start: ${words[0]}`,
		)
	}
}
