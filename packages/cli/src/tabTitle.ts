import * as path from "node:path"

import type { CLIContext } from "./context"
import { ST } from "./layout"
import { pluralise } from "./report"
import type { SessionState } from "./watchState"

// The title of the tab, so a session in a background tab can be read without
// switching to it.

const SAVE_TITLE = "\x1b[22;0t"
const RESTORE_TITLE = "\x1b[23;0t"

// A file name may hold a control character, which would end the sequence early.
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f]/g

export function withoutControls(text: string): string {
	return text.replace(CONTROL_CHARACTERS, "")
}

function titleSequence(title: string): string {
	return `\x1b]2;${withoutControls(title)}${ST}`
}

export type TabTitle = {
	set(title: string): void
	// Gives the tab its old title back, for good: a build that ends later can not
	// change it again.
	restore(): void
}

export function createTabTitle({
	capabilities,
	terminal,
}: Pick<CLIContext, "capabilities" | "terminal">): TabTitle {
	let shown: string | null = null
	let closed = !capabilities.tabTitle

	let restore = (): void => {
		closed = true

		if (shown === null) {
			return
		}

		shown = null
		process.off("exit", restore)
		// The empty title is for a terminal that keeps no old titles. It then shows its
		// own default rather than the last verdict.
		terminal.stderr.write(`${titleSequence("")}${RESTORE_TITLE}`)
	}

	return {
		set(title) {
			if (closed || title === shown) {
				return
			}

			if (shown === null) {
				terminal.stderr.write(SAVE_TITLE)
				// Also after a crash, which no other way out sees.
				process.on("exit", restore)
			}

			shown = title
			terminal.stderr.write(titleSequence(title))
		},
		restore,
	}
}

export function projectName({
	root,
}: Pick<CLIContext["configuration"], "root">): string {
	return path.basename(root ?? process.cwd())
}

// A failure leads with its count, since a narrow tab cuts off the end. The name
// is that of the project's folder, which tells two sessions apart.
export function watchTitle(
	{ verdict, errors, warnings }: SessionState,
	{
		configuration,
		programName,
		theme,
	}: Pick<CLIContext, "configuration" | "programName" | "theme">,
): string {
	let { bullet, error, success, warning } = theme.symbols
	let command = `${programName} watch`
	let project = projectName(configuration)

	switch (verdict) {
		case "failed":
			return `${error} ${
				errors === 0 ? "not built" : pluralise(errors, "error")
			} ${bullet} ${command} ${bullet} ${path.basename(configuration.root ?? process.cwd())}`
		case "lookHere":
			return `${warning} ${pluralise(warnings, "warning")} ${bullet} ${command} ${bullet} ${path.basename(configuration.root ?? process.cwd())}`
		case "worked":
			return `${success} ${command} ${bullet} ${project}`
	}
}
