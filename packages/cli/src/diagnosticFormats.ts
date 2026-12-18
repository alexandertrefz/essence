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

// How compile Diagnostics are written: the full report for a person, or one line
// each for an editor or `grep`. GitHub Actions gets the full report with commands
// around it, which `githubActions.ts` writes.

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

// Whether the full report closes each file with a count. The short one never does.
type FormatOptions = { tally: boolean }

type DiagnosticRenderer = (
	files: Array<DiagnosticFile>,
	context: FormatContext,
	options: FormatOptions,
) => string

const renderers: Record<DiagnosticFormat, DiagnosticRenderer> = {
	full: renderFull,
	short: renderShort,
	github: renderFull,
}

// Only a full report ends in a line break.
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

export function onOneLine(text: string): string {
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
