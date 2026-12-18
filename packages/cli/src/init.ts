import { writeFile } from "node:fs/promises"
import * as path from "node:path"

import {
	PROJECT_FILE_NAME,
	PROJECT_SCHEMA_URL,
} from "@essence-lang/compiler/configuration"
import { displayPath } from "@essence-lang/compiler/diagnostics/render"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { type HelpContext, proseMeasure, wrap } from "./help"
import { toJSONFailure } from "./json"
import { highlightJSON } from "./jsonHighlight"
import { truncate } from "./layout"
import { shownPath } from "./paths"

const INDENT = "  "

// A new project's file: two settings at their defaults, each under a comment
// saying what it is for. `essence help` documents the rest. It is text, since
// JSON cannot hold comments, with `$schema` first for editors. The website's spec
// checks the documentation shows it as written.
export function projectFileTemplate(): string {
	return `{
	"$schema": "${PROJECT_SCHEMA_URL}",

	// Directories whose sources are not this project's.
	"exclude": [],

	"test": {
		// Tags an everyday \`essence test\` leaves out.
		// \`--tag\` brings one back.
		"skipTags": []
	}
}
`
}

// The file as it was written, on lines that fit the window. Its tabs are two
// spaces here, since a terminal's own are eight.
function renderFile({
	palette,
	width,
}: Pick<HelpContext, "palette" | "width">): Array<string> {
	return highlightJSON(projectFileTemplate().trimEnd(), palette)
		.split("\n")
		.map((line) => {
			let indented = line.replace(/^\t+/, (tabs) =>
				INDENT.repeat(tabs.length),
			)

			return truncate(`${INDENT}${INDENT}${indented}`, width).trimEnd()
		})
}

// What `init` says when it worked. `outer` is the project file further up that
// applied here until now. A project inside a project is allowed, as for a package
// of a monorepo, but may be a mistake.
export function renderCreated(
	{ target, outer }: { target: string; outer: string | null },
	context: HelpContext,
): string {
	let { palette } = context
	let note =
		outer === null
			? []
			: [
					"",
					...wrap(
						`This is a project of its own now. The settings of ${palette.path(
							shownPath(outer),
						)} no longer apply here.`,
						proseMeasure(context),
						INDENT,
					),
				]

	return [
		"",
		renderVerdict(target, context),
		"",
		...renderFile(context),
		...note,
		"",
	].join("\n")
}

function renderVerdict(target: string, { palette }: HelpContext): string {
	return `${INDENT}${palette.badge.worked("PROJECT CREATED")}${INDENT}${palette.path(
		shownPath(target),
	)}`
}

// Why the file could not be written, as far as the reader can do something about
// it. The path is left out, since the line before names it.
function reasonFor(error: unknown): string {
	switch ((error as NodeJS.ErrnoException).code) {
		case "EACCES":
		case "EPERM":
			return "Not allowed to write into this directory. Check its permissions."
		case "EROFS":
			return "This directory is on a read-only disk."
		case "ENOSPC":
			return "There is no space left on the disk."
		default:
			return error instanceof Error ? error.message : String(error)
	}
}

function reportNotWritten(
	{ help, options, palette, programName, terminal, version }: CLIContext,
	command: CommandSpec,
	target: string,
	error: unknown,
): void {
	let reason = reasonFor(error)

	if (options.json) {
		terminal.out(
			toJSONFailure(
				{ programName, version },
				`Could not write ${displayPath(target)}. ${reason}`,
				command.name,
			),
		)

		return
	}

	terminal.err(
		[
			"",
			`${INDENT}${palette.badge.failed("PROJECT NOT CREATED")}${INDENT}${palette.path(
				shownPath(target),
			)}`,
			...wrap(reason, proseMeasure(help), INDENT),
			"",
		].join("\n"),
	)
}

// The file marks the project root: what `essence test` walks with no arguments,
// and what the editor's Problems panel covers.
export async function runInit(
	context: CLIContext,
	command: CommandSpec,
	names: Array<string>,
): Promise<number> {
	let { help, options, programName, terminal } = context

	// A name is not taken for a directory to create, since the file would land in
	// this one.
	if (names.length > 0) {
		throw new UsageError(
			`${programName} init takes no names.`,
			command,
			`It writes ${PROJECT_FILE_NAME} into the directory it runs in.`,
		)
	}

	let target = path.join(process.cwd(), PROJECT_FILE_NAME)
	let outer = context.configuration.filePath

	try {
		// An existing file is never merged or overwritten, since it holds the project's
		// own decisions. `wx` refuses also one that can not be read, or a dead link.
		await writeFile(target, projectFileTemplate(), {
			encoding: "utf8",
			flag: "wx",
		})
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			throw new UsageError(
				`${displayPath(target)} already exists.`,
				command,
				`Open it — \`${programName} help test\` and ` +
					`\`${programName} help build\` say what it may hold.`,
			)
		}

		reportNotWritten(context, command, target, error)

		return EXIT_FAILURE
	}

	if (options.json) {
		terminal.out(
			JSON.stringify(
				{
					version: context.version,
					command: command.name,
					ok: true,
					file: displayPath(target),
					outerFile: outer === null ? null : displayPath(outer),
				},
				null,
				2,
			),
		)
	} else if (options.quiet) {
		terminal.out(renderVerdict(target, help))
	} else {
		terminal.out(renderCreated({ target, outer }, help))
	}

	return EXIT_SUCCESS
}
