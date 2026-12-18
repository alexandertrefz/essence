import { randomUUID } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import type { CLIContext } from "./context"
import { type DiagnosticFile, renderDiagnosticFiles } from "./diagnosticFormats"
import { shownPath } from "./paths"
import { countWords, pluralise } from "./report"
import type { Terminal } from "./terminal"

// What the runner of GitHub Actions is told under `--diagnostics github`. See
// "GitHub Actions" in DEVELOPMENT.md.

// #region Commands

// The rules of GitHub's own runner. The percent sign goes first, or it would
// escape the other escapes.
export function escapeWorkflowData(text: string): string {
	return text
		.replaceAll("%", "%25")
		.replaceAll("\r", "%0D")
		.replaceAll("\n", "%0A")
}

export function escapeWorkflowProperty(text: string): string {
	return escapeWorkflowData(text)
		.replaceAll(":", "%3A")
		.replaceAll(",", "%2C")
}

// What the runner may take for a command: `::` at the start of a line, behind any
// whitespace, and `##[` anywhere in it. It counts U+0085 as whitespace too.
const COMMAND = /(?:^|[\r\n])(?:[^\S\r\n]|\x85)*::|##\[/g

// A word joiner, which has no width and is no whitespace.
const BREAK = "\u2060"

// A text in which the runner finds no command. The log shows it as it was.
export function withoutCommands(text: string): string {
	return text.replace(COMMAND, (command) =>
		command === "##["
			? `##${BREAK}[`
			: `${command.slice(0, -"::".length)}${BREAK}::`,
	)
}

// #endregion

// #region Annotations

type AnnotationKind = "error" | "warning" | "notice"

export type Annotation = {
	kind: AnnotationKind
	// The path from the root of the repository, or null for no file at all.
	file: string | null
	position: common.Position | null
	title: string
	text: string
}

const kinds: Record<common.DiagnosticSeverity, AnnotationKind> = {
	error: "error",
	warning: "warning",
	information: "notice",
}

// The runner keeps the first ten of each kind in a step, and drops the others.
export const MOST_ANNOTATIONS = 10

// It cuts a longer text. The log would still show all of it, and a difference
// between two snapshots can be long.
const LONGEST_TEXT = 4096

export function renderAnnotation({
	kind,
	file,
	position,
	title,
	text,
}: Annotation): string {
	let properties = Object.entries({
		...(file === null ? {} : { file }),
		...annotatedSpan(position),
		title,
	}).map(([name, value]) => `${name}=${escapeWorkflowProperty(`${value}`)}`)
	let shown =
		text.length > LONGEST_TEXT
			? `${text.slice(0, LONGEST_TEXT - 1)}…`
			: text

	return `::${kind} ${properties.join(",")}::${escapeWorkflowData(shown)}`
}

// GitHub refuses columns on an annotation over several lines.
function annotatedSpan(
	position: common.Position | null,
): Record<string, number> {
	if (position === null) {
		return {}
	}

	let { start, end } = position

	return start.line === end.line
		? {
				line: start.line,
				endLine: end.line,
				col: start.column,
				endColumn: end.column,
			}
		: { line: start.line, endLine: end.line }
}

export function annotationOf(
	diagnostic: common.Diagnostic,
	fileName: string,
): Annotation {
	return {
		kind: kinds[diagnostic.severity],
		file: repositoryPath(fileName),
		position: diagnostic.position,
		title: diagnostic.code,
		text: annotationText(diagnostic),
	}
}

// An annotation shows no source, so its text has to say what the report would.
// Helps go before notes, as they do there. A secondary Label stands somewhere
// else, so it names its line.
function annotationText({
	message,
	labels,
	helps,
	notes,
}: common.Diagnostic): string {
	let primary = labels.filter((label) => label.kind !== "secondary")
	let secondary = labels.filter((label) => label.kind === "secondary")

	return [
		message,
		...primary.map((label) => label.message),
		...secondary.map(
			(label) => `Line ${label.position.start.line}: ${label.message}`,
		),
		...helps.map((help) => `Help: ${help}`),
		...notes.map((note) => `Note: ${note}`),
	].join("\n")
}

// One annotation of every file, then a second one of each. So a file with many
// errors does not take all the places.
export function inTurns<Value>(lists: Array<Array<Value>>): Array<Value> {
	let rounds = Math.max(0, ...lists.map((list) => list.length))

	return Array.from({ length: rounds }, (_, round) =>
		lists.flatMap((list) => (round < list.length ? [list[round]!] : [])),
	).flat()
}

// #endregion

// #region The log

// What there is to say about one file.
export type FileReport = {
	title: string
	// The full report, or null where only the annotations are wanted.
	body: string | null
	annotations: Array<Annotation>
}

// What one command writes for the runner. Every command of a run goes through it,
// so that it knows how many annotations are left, and whether commands are held.
//
// INVARIANT: everything goes to stderr. The runner reads the two streams apart, so
// only the order within one of them is certain.
export class WorkflowLog {
	private terminal: Terminal
	private left: Record<AnnotationKind, number> = {
		error: MOST_ANNOTATIONS,
		warning: MOST_ANNOTATIONS,
		notice: MOST_ANNOTATIONS,
	}
	// What ends the hold, or null where commands are read.
	private token: string | null = null

	constructor(terminal: Terminal) {
		this.terminal = terminal
	}

	// Makes the runner read nothing as a command while code of the project runs, since
	// that may print anything. A timer may print after the tests, so a hold that
	// nobody releases lasts until the process ends.
	hold(): void {
		if (this.token !== null) {
			return
		}

		// Nobody can know it, so nothing the project prints ends the hold.
		this.token = `essence-${randomUUID()}`
		this.terminal.raw(`::stop-commands::${this.token}`)
		process.on("exit", this.release)
	}

	release = (): void => {
		if (this.token === null) {
			return
		}

		process.off("exit", this.release)
		// What ran may have left its last line open, and the runner reads a command
		// only at the start of one.
		this.terminal.raw(`\n::${this.token}::`)
		this.token = null
	}

	// The reports, each in a group that the log shows folded, and then the
	// annotations. Those beyond the limit are left out, which is said.
	report(files: Array<FileReport>): void {
		let groups = files.flatMap(({ body, title }) =>
			body === null
				? []
				: [
						`::group::${escapeWorkflowData(title)}`,
						withoutCommands(body),
						"::endgroup::",
					],
		)
		let kept: Array<string> = []
		let omitted = 0

		for (let annotation of inTurns(
			files.map(({ annotations }) => annotations),
		)) {
			if (this.left[annotation.kind] === 0) {
				omitted += 1
			} else {
				this.left[annotation.kind] -= 1
				kept.push(renderAnnotation(annotation))
			}
		}

		if (groups.length + kept.length + omitted === 0) {
			return
		}

		let isHeld = this.token !== null

		this.release()
		this.terminal.raw(
			[
				...groups,
				...kept,
				...(omitted === 0
					? []
					: [
							`  ${pluralise(omitted, "more annotation")} left out, since GitHub shows ${MOST_ANNOTATIONS} of a kind for a step. The reports have all of them.`,
						]),
			].join("\n"),
		)

		if (isHeld) {
			this.hold()
		}
	}
}

// Reports files to GitHub, and answers whether it did. Under another format the
// caller writes the report itself.
export function reportToGitHub(
	{ github, report }: Pick<CLIContext, "github" | "report">,
	files: Array<DiagnosticFile>,
): boolean {
	github?.report(
		files.map((file) => ({
			title: `${file.shownName ?? shownPath(file.fileName)} ${report.theme.symbols.bullet} ${countWords(file.diagnostics)}`,
			body: renderDiagnosticFiles("full", [file], report, {
				tally: false,
			}).replace(/\n$/, ""),
			annotations: file.diagnostics.map((diagnostic) =>
				annotationOf(diagnostic, file.fileName),
			),
		})),
	)

	return github !== null
}

// #endregion

// #region Paths

function realPath(fileName: string): string {
	try {
		return realpathSync(fileName)
	} catch {
		// A file that could not be read is still reported.
		return path.resolve(fileName)
	}
}

// GitHub matches an annotation to a file by its path from the repository root.
// The runner checks a repository out into `GITHUB_WORKSPACE`, or into a folder
// of it under `path:`. So the root is the outermost repository inside it.
export function repositoryPath(
	fileName: string,
	workspace: string = process.env.GITHUB_WORKSPACE || process.cwd(),
): string {
	let file = realPath(fileName)
	let root = realPath(workspace)
	let relative = path.relative(root, file)
	let folders = relative.split(path.sep)

	// GitHub can not annotate a file outside the workspace, so it keeps its whole
	// path. On Windows, one on another drive has no relative path.
	if (folders[0] === ".." || path.isAbsolute(relative)) {
		return file
	}

	for (let depth = 0; depth < folders.length; depth += 1) {
		let candidate = path.join(root, ...folders.slice(0, depth))

		if (existsSync(path.join(candidate, ".git"))) {
			return folders.slice(depth).join("/")
		}
	}

	return folders.join("/")
}

// #endregion
