import { writeFile } from "node:fs/promises"
import * as path from "node:path"

import {
	PROJECT_FILE_NAME,
	PROJECT_SCHEMA_URL,
	readProjectConfiguration,
} from "@essence-lang/compiler/configuration"
import { displayPath } from "@essence-lang/compiler/diagnostics/render"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { surveyTests, type TestSurvey } from "./discovery"
import { type HelpContext, proseMeasure, wrap } from "./help"
import { toJSONFailure } from "./json"
import { highlightJSON } from "./jsonHighlight"
import { truncate } from "./layout"
import { projectSteps, renderNextSteps } from "./nextSteps"
import { shownPath } from "./paths"
import { nameFiles, pluralise, type ReportContext } from "./report"

const INDENT = "  "
// How long the tests are counted for. A project takes a small part of it, and a
// home directory would take minutes.
const PATIENCE = 1000
const FIRST_PROGRAM =
	"https://essencelang.org/docs/getting-started/your-first-program"
// From here on the number of sources is worth a second look.
const MANY_SOURCES = 100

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

// What a project holds, such as `5 sources · 4 with tests · 49 tests`.
export function renderCounts(
	{ isWhole, sources, tests }: TestSurvey,
	{ palette, theme }: Pick<ReportContext, "palette" | "theme">,
): string {
	let counted = (count: number, noun: string): string =>
		pluralise(count, noun).replace(/^\d+/, palette.measure)

	return [
		`${isWhole ? "" : "more than "}${counted(sources.length, "source")}`,
		...(tests === null
			? ["too many to count their tests here"]
			: tests.files === 0
				? ["no tests yet"]
				: [
						`${palette.measure(String(tests.files))} with tests`,
						// Nothing was counted where no file with tests parses.
						...(tests.unparsed.length === tests.files
							? []
							: [counted(tests.count, "test")]),
					]),
	].join(` ${palette.chrome(theme.symbols.bullet)} `)
}

// What `essence test` will find, with what a new project may have to change.
export function renderSurvey(
	survey: TestSurvey,
	context: Pick<ReportContext, "palette" | "theme">,
	width: number,
): string {
	let { isWhole, sources, tests } = survey
	let { palette, theme } = context

	if (sources.length === 0) {
		return isWhole
			? [
					`${INDENT}No Essence sources here yet. How to write a first program:`,
					`${INDENT}${FIRST_PROGRAM}`,
				].join("\n")
			: `${INDENT}No Essence sources found in the first second`
	}

	let lines = [`${INDENT}${renderCounts(survey, context)}`]
	let unparsed = tests?.unparsed ?? []

	if (unparsed.length > 0) {
		lines.push(
			...wrap(
				`${palette.lookHere(theme.symbols.warning)} ${nameFiles(
					unparsed.map((file) => palette.path(shownPath(file))),
				)} ${
					unparsed.length === 1
						? "does not parse, so its"
						: "do not parse, so their"
				} tests are not counted.`,
				width,
				INDENT,
			),
		)
	}

	if (sources.length >= MANY_SOURCES || tests === null) {
		lines.push(...wrap(excludeAdvice(survey), width, INDENT))
	}

	return lines.join("\n")
}

// Many sources are often those of a copied library, so this names the directory
// that most of them are in.
function excludeAdvice({ root, sources }: TestSurvey): string {
	let crowded = mostCrowded(
		sources.map((file) => path.relative(root, file).split(path.sep)),
	)

	return crowded === null
		? `Add each directory that is not this project's to "exclude".`
		: `${crowded.count} of them are in ${crowded.directory}/. Add ` +
				`"${crowded.directory}" to "exclude" if they are not this project's.`
}

// The deepest directory that holds more than half of the files, or null where
// that is all of them or none does.
function mostCrowded(
	files: Array<Array<string>>,
): { directory: string; count: number } | null {
	let counts = new Map<string, number>()

	for (let steps of files) {
		for (let depth = 1; depth < steps.length; depth += 1) {
			let directory = steps.slice(0, depth).join("/")

			counts.set(directory, (counts.get(directory) ?? 0) + 1)
		}
	}

	// A directory is counted before those in it, so the last one is the deepest.
	let [directory, count] = [...counts]
		.filter(([, held]) => held * 2 > files.length && held < files.length)
		.at(-1) ?? [null, 0]

	return directory === null ? null : { directory, count }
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
	patience: number = PATIENCE,
): Promise<number> {
	let { help, options, programName, report, terminal } = context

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

	if (options.quiet && !options.json) {
		terminal.out(renderVerdict(target, help))

		return EXIT_SUCCESS
	}

	// The file is shown before the tests are counted, so nobody waits to see whether
	// it worked.
	if (!options.json) {
		terminal.out(renderCreated({ target, outer }, help))
	}

	let { exclude, root } = readProjectConfiguration(path.dirname(target))
	let deadline = performance.now() + patience
	let survey = await surveyTests(
		command,
		{ root: root ?? path.dirname(target), exclude },
		() => performance.now() > deadline,
	)

	if (options.json) {
		terminal.out(
			JSON.stringify(
				{
					version: context.version,
					command: command.name,
					ok: true,
					file: displayPath(target),
					outerFile: outer === null ? null : displayPath(outer),
					...surveyJSON(survey),
				},
				null,
				2,
			),
		)
	} else {
		terminal.out(
			[
				renderSurvey(survey, report, proseMeasure(help)),
				"",
				...renderNextSteps(projectSteps(survey), help),
				"",
			].join("\n"),
		)
	}

	return EXIT_SUCCESS
}

// A count that was given up on is null, never a part of it.
function surveyJSON({ isWhole, sources, tests }: TestSurvey): {
	sources: number | null
	filesWithTests: number | null
	tests: number | null
	unparsed: Array<string>
} {
	return {
		sources: isWhole ? sources.length : null,
		filesWithTests: tests?.files ?? null,
		tests: tests?.count ?? null,
		unparsed: (tests?.unparsed ?? []).map((file) => displayPath(file)),
	}
}
