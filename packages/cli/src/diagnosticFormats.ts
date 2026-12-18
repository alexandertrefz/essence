import { existsSync, realpathSync } from "node:fs"
import * as path from "node:path"

import {
	displayPath,
	type HelpPreview,
	renderDiagnostics,
	type RenderOptions,
} from "@essence-lang/compiler/diagnostics/render"
import type { common } from "@essence-lang/interfaces"

import type { LocationTarget } from "./editor"
import { link } from "./layout"
import { shownPath } from "./paths"
import type { Palette, Theme } from "./theme"

// How compile Diagnostics are written: the full report for a person, one line
// each for an editor or `grep`, or workflow commands for GitHub Actions.

export const diagnosticFormats = ["full", "short", "github"] as const

export type DiagnosticFormat = (typeof diagnosticFormats)[number]

// The Diagnostics of one file, with the text their Positions point into.
export type DiagnosticFile = {
	fileName: string
	sourceText: string
	diagnostics: Array<common.Diagnostic>
	// The name the full report gives the file, where `shownPath` is not it.
	shownName?: string
	// The lines the Helps ask for, which the full report shows.
	previews?: ReadonlyMap<common.Diagnostic, Array<HelpPreview>>
	// False for a file that is not Essence, such as `essence.json`.
	highlight?: boolean
}

type FormatContext = {
	theme: Theme
	palette: Palette
	hyperlinks: boolean
	locationTarget: LocationTarget
}

// Whether the full report closes each file with a count. The other formats never
// count.
type FormatOptions = { tally: boolean }

type DiagnosticRenderer = (
	files: Array<DiagnosticFile>,
	context: FormatContext,
	options: FormatOptions,
) => string

const renderers: Record<DiagnosticFormat, DiagnosticRenderer> = {
	full: renderFull,
	short: renderShort,
	github: renderGitHub,
}

// Only `full` ends in a line break, as the reports it draws do.
export function renderDiagnosticFiles(
	format: DiagnosticFormat,
	files: Array<DiagnosticFile>,
	context: FormatContext,
	options: FormatOptions = { tally: true },
): string {
	return renderers[format](files, context, options)
}

// What the shared renderer takes from the terminal a report is printed on.
// `filePath` is the file the Diagnostics are about, where it is known.
export function diagnosticOptions(
	context: FormatContext,
	filePath: string | null,
): RenderOptions {
	return {
		color: context.theme.color,
		inverse: context.theme.inverse,
		link: (url, text) => link(context, url, text),
		locationUrl: ({ line, column }) =>
			filePath === null
				? null
				: context.locationTarget(filePath, line, column),
	}
}

// The shared Ariadne renderer draws these, so they look the same in the Language
// Server.
function renderFull(
	files: Array<DiagnosticFile>,
	context: FormatContext,
	{ tally }: FormatOptions,
): string {
	return (
		files
			.map((file) =>
				renderDiagnostics(
					file.diagnostics,
					file.sourceText,
					file.shownName ?? shownPath(file.fileName),
					{
						...diagnosticOptions(context, file.fileName),
						highlight: file.highlight,
						previews: (diagnostic) =>
							file.previews?.get(diagnostic) ?? [],
						tally,
					},
				),
			)
			// A tally sets its block apart from the next one, and else a blank line
			// does.
			.join(tally ? "" : "\n")
	)
}

function onOneLine(text: string): string {
	return text.replace(/\s*[\r\n]+\s*/g, " ")
}

// `path:line:column: error[code]: message`, which Vim, Emacs and VS Code read.
// The path is `displayPath`, since none of them expands `~`.
function renderShort(
	files: Array<DiagnosticFile>,
	{ palette }: FormatContext,
): string {
	return files
		.flatMap(({ diagnostics, fileName }) =>
			diagnostics.map(({ severity, code, position, message }) => {
				let file = displayPath(fileName)
				let place =
					position === null
						? file
						: `${file}:${position.start.line}:${position.start.column}`
				let kind = `${severity}[${code}]`
				let styled =
					severity === "error"
						? palette.failed(kind)
						: severity === "warning"
							? palette.lookHere(kind)
							: kind

				return `${place}: ${styled}: ${onOneLine(message)}`
			}),
		)
		.join("\n")
}

const workflowCommands: Record<common.DiagnosticSeverity, string> = {
	error: "error",
	warning: "warning",
	information: "notice",
}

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

// Never coloured, since the runner only reads a line that starts with `::`. CI
// often sets `FORCE_COLOR`.
function renderGitHub(files: Array<DiagnosticFile>): string {
	return files
		.flatMap(({ diagnostics, fileName }) => {
			let file = repositoryPath(fileName)

			return diagnostics.map((diagnostic) =>
				workflowCommand(diagnostic, file),
			)
		})
		.join("\n")
}

function workflowCommand(diagnostic: common.Diagnostic, file: string): string {
	let properties = Object.entries({
		file,
		...annotatedSpan(diagnostic.position),
		title: diagnostic.code,
	}).map(([name, value]) => `${name}=${escapeWorkflowProperty(`${value}`)}`)

	return `::${workflowCommands[diagnostic.severity]} ${properties.join(
		",",
	)}::${escapeWorkflowData(annotationText(diagnostic))}`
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
