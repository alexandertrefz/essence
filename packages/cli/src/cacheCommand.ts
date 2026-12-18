import * as path from "node:path"

import { displayPath } from "@essence-lang/compiler/diagnostics/render"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { closestName, UsageError } from "./args"
import {
	bytesOf,
	type CacheSurvey,
	cleanCache,
	type CleanedCache,
	surveyCaches,
} from "./caches"
import {
	type CacheName,
	cacheNames,
	type CommandSpec,
	PROGRAM,
} from "./commands"
import type { CLIContext } from "./context"
import { prose, proseMeasure, wrap } from "./help"
import { columns, padEnd, padStart, visibleLength, widest } from "./layout"
import { shownPath } from "./paths"
import { formatBytes, nameFiles, pluralise, verdicts } from "./report"
import { systemFailureOf } from "./trace"

// `essence cache`, which lists the caches, and `essence cache clean`.

const INDENT = "  "
const GAP = "   "
// How many names a line about other files has.
const SHOWN_OTHERS = 3

function isCacheName(name: string): name is CacheName {
	return cacheNames.some((each) => each === name)
}

// The caches that were named after `clean`, or null for the plain list.
function readWords(
	{ programName }: CLIContext,
	command: CommandSpec,
	[action, ...names]: Array<string>,
): Array<CacheName> | null {
	if (action === undefined) {
		return null
	}

	// A correction is never offered, since the command would then delete something.
	if (action !== "clean") {
		throw new UsageError(
			`${programName} cache has no action "${action}".`,
			command,
			closestName(action, ["clean"])?.suggestion ??
				(isCacheName(action)
					? `Did you mean "clean ${action}"?`
					: `The only one is clean.`),
			{ places: [{ kind: "file", text: action }] },
		)
	}

	let unknown = names.find((name) => !isCacheName(name))

	if (unknown !== undefined) {
		throw new UsageError(
			`There is no cache called "${unknown}".`,
			command,
			closestName(unknown, [...cacheNames])?.suggestion ??
				`They are ${cacheNames.join(", ")}.`,
			{ places: [{ kind: "file", text: unknown }] },
		)
	}

	return cacheNames.filter((name) => names.includes(name))
}

function messageOf(error: unknown): string {
	return (
		systemFailureOf(error)?.message ??
		(error instanceof Error ? error.message : String(error))
	)
}

// Prose under a report, in which the commands stand out.
function note(text: string, { help, palette }: CLIContext): Array<string> {
	return wrap(prose(text, help, palette.context), proseMeasure(help), INDENT)
}

// #region The list

// What a variable does to a cache, as a part of a line.
function stateOf({ isOff, movedBy, variable }: CacheSurvey): string | null {
	return isOff
		? `turned off by ${variable}`
		: movedBy === null
			? null
			: `moved by ${movedBy}`
}

// Each cache with its size, what it is for and its folder. A folder that the window is too
// narrow for starts at the left, so that it can still be copied.
export function renderCaches(
	surveys: Array<CacheSurvey>,
	context: CLIContext,
): string {
	let { help, palette, theme } = context
	let measure = proseMeasure(help)
	let names = [...surveys.map(({ name }) => name), "total"]
	let total = bytesOf(surveys.flatMap(({ files }) => files))
	let sizes = [
		...surveys.map(({ files, problem }) =>
			problem === null ? formatBytes(bytesOf(files)) : "?",
		),
		formatBytes(total),
	]
	let lead = (index: number): string =>
		INDENT +
		palette.strong(padEnd(names[index]!, widest(names))) +
		GAP +
		palette.measure(padStart(sizes[index]!, widest(sizes))) +
		GAP
	let hanging = " ".repeat(visibleLength(lead(0)))
	let lines = [""]

	for (let [index, survey] of surveys.entries()) {
		let [first = "", ...others] = wrap(survey.purpose, measure, hanging)
		let folder = shownPath(survey.folder)
		let state = stateOf(survey)
		let below = [
			palette.path(folder),
			...(state === null ? [] : [palette.context(state)]),
			...(survey.problem === null
				? []
				: wrap(
						`${palette.lookHere(theme.symbols.warning)} ${messageOf(survey.problem)}`,
						measure - hanging.length,
					)),
		]

		lines.push(
			`${lead(index)}${first.trimStart()}`,
			...others,
			...below.map((line) =>
				hanging.length + visibleLength(line) <= help.width
					? hanging + line
					: INDENT + INDENT + line,
			),
		)
	}

	lines.push(
		"",
		lead(surveys.length).trimEnd(),
		"",
		...note(
			`\`${PROGRAM} cache clean\` empties them, and keeps the crash reports. ` +
				"What it deletes is made again when it is needed.",
			context,
		),
		"",
	)

	return lines.join("\n")
}

function listJSON(survey: CacheSurvey) {
	return {
		name: survey.name,
		folder: displayPath(survey.folder),
		variable: survey.variable,
		enabled: !survey.isOff,
		movedBy: survey.movedBy,
		files: survey.files.length,
		bytes: bytesOf(survey.files),
		problem: survey.problem === null ? null : messageOf(survey.problem),
	}
}

// #endregion

// #region Cleaning

function hasFailed({ kept, problem }: CleanedCache): boolean {
	return kept.length > 0 || problem !== null
}

// What was not deleted because it failed: a sentence for each cache, with the first
// reason. The files of a folder nearly always share one.
function renderProblems(
	cleaned: Array<CleanedCache>,
	context: CLIContext,
): Array<string> {
	let { help, palette, theme } = context

	return cleaned.filter(hasFailed).flatMap(({ kept, problem }) => {
		let error = problem ?? kept[0]!.error
		let more = problem === null ? kept.length - 1 : 0
		let advice = systemFailureOf(error)?.help

		return [
			...wrap(
				`${palette.failed(theme.symbols.error)} ${messageOf(error)}${
					more === 0
						? ""
						: `, and ${pluralise(more, "more file")} could not be removed`
				}`,
				proseMeasure(help),
				INDENT,
			),
			...(advice === undefined
				? []
				: wrap(
						palette.context(advice),
						proseMeasure(help),
						INDENT + INDENT,
					)),
		]
	})
}

function renderNotes(
	cleaned: Array<CleanedCache>,
	reports: number,
	context: CLIContext,
): Array<string> {
	let { palette } = context
	let notes: Array<string> = []
	let isSize = (file: string): boolean =>
		path.basename(path.dirname(file)) === "sizes"

	if (
		cleaned.some(
			({ name, deleted }) =>
				name === "cli" && deleted.some((file) => isSize(file.path)),
		)
	) {
		notes.push(
			"The last size of each output is forgotten, so the next build does not say how much one grew.",
		)
	}

	if (reports > 0) {
		notes.push(
			`Kept ${pluralise(reports, "crash report")}. \`${PROGRAM} cache clean crashes\` deletes ${
				reports === 1 ? "it" : "them"
			}.`,
		)
	}

	let unfinished = cleaned
		.flatMap(({ files }) => files)
		.filter((file) => file.isUnfinished).length

	if (unfinished > 0) {
		notes.push(
			`Left ${pluralise(unfinished, "file")} that another run is writing.`,
		)
	}

	let lines = notes.flatMap((text) => note(text, context))

	for (let { folder, others } of byFolder(cleaned)) {
		let shown =
			others.length > SHOWN_OTHERS
				? pluralise(
						others.length,
						"other file or folder",
						"other files and folders",
					)
				: nameFiles(others.map((file) => path.relative(folder, file)))

		lines.push(
			...wrap(
				`${palette.context("Left")} ${shown} ${palette.context("in")} ${palette.path(
					shownPath(folder),
				)}${palette.context(`, which ${context.programName} did not write.`)}`,
				proseMeasure(context.help),
				INDENT,
			),
		)
	}

	return lines
}

// Two caches can share a folder, and then what else it holds is named once.
function byFolder(
	cleaned: Array<CleanedCache>,
): Array<{ folder: string; others: Array<string> }> {
	let folders = new Map<string, Set<string>>()

	for (let { folder, others } of cleaned) {
		if (others.length > 0) {
			let known = folders.get(folder) ?? new Set()

			others.forEach((file) => known.add(file))
			folders.set(folder, known)
		}
	}

	return [...folders].map(([folder, others]) => ({
		folder,
		others: [...others],
	}))
}

// `reports` is how many crash reports stay because nobody named them.
export function renderCleaned(
	cleaned: Array<CleanedCache>,
	reports: number,
	context: CLIContext,
): string {
	let { options, palette } = context
	let failed = cleaned.some(hasFailed)
	let deleted = cleaned.flatMap((cache) => cache.deleted)
	let freed = `${palette.measure(formatBytes(bytesOf(deleted)))} freed`
	let verdict = `${INDENT}${
		failed
			? palette.badge.failed(verdicts.clean.failed)
			: palette.badge.worked(verdicts.clean.worked)
	}${INDENT}${
		deleted.length > 0 || failed ? freed : "there was nothing to delete"
	}`
	let problems = renderProblems(cleaned, context)

	if (options.quiet) {
		return [verdict, ...problems].join("\n")
	}

	let rows = cleaned
		.filter((cache) => cache.deleted.length > 0)
		.map((cache) => [
			palette.strong(cache.name),
			palette.measure(formatBytes(bytesOf(cache.deleted))),
			palette.context(pluralise(cache.deleted.length, "file")),
		])
	let notes = renderNotes(cleaned, reports, context)

	return [
		"",
		verdict,
		...[
			columns(rows, { gap: GAP.length, alignEnd: [1] }).map(
				(line) => INDENT + line,
			),
			problems,
			notes,
		].flatMap((lines) => (lines.length === 0 ? [] : ["", ...lines])),
		"",
	].join("\n")
}

function cleanedJSON(cache: CleanedCache) {
	return {
		name: cache.name,
		folder: displayPath(cache.folder),
		deletedFiles: cache.deleted.length,
		freedBytes: bytesOf(cache.deleted),
		// What stays, and why.
		failed: cache.kept.map(({ file, error }) => ({
			file: displayPath(file.path),
			reason: messageOf(error),
		})),
		unfinished: cache.files
			.filter((file) => file.isUnfinished)
			.map((file) => displayPath(file.path)),
		others: cache.others.map((file) => displayPath(file)),
		problem: cache.problem === null ? null : messageOf(cache.problem),
	}
}

// #endregion

export async function runCache(
	context: CLIContext,
	command: CommandSpec,
	words: Array<string>,
): Promise<number> {
	let { options, terminal, version } = context
	let named = readWords(context, command, words)
	let surveys = await surveyCaches()
	let envelope = (ok: boolean) => ({ version, command: command.name, ok })

	if (named === null) {
		terminal.out(
			options.json
				? JSON.stringify(
						{
							...envelope(true),
							bytes: bytesOf(
								surveys.flatMap(({ files }) => files),
							),
							caches: surveys.map(listJSON),
						},
						null,
						2,
					)
				: renderCaches(surveys, context),
		)

		return EXIT_SUCCESS
	}

	let isChosen = ({ name }: CacheSurvey): boolean =>
		named.length === 0 ? name !== "crashes" : named.includes(name)
	let cleaned: Array<CleanedCache> = []

	for (let survey of surveys.filter(isChosen)) {
		cleaned.push(await cleanCache(survey))
	}

	let failed = cleaned.some(hasFailed)

	if (options.json) {
		terminal.out(
			JSON.stringify(
				{
					...envelope(!failed),
					freedBytes: bytesOf(
						cleaned.flatMap(({ deleted }) => deleted),
					),
					caches: cleaned.map(cleanedJSON),
				},
				null,
				2,
			),
		)
	} else {
		let reports =
			named.length > 0
				? 0
				: surveys.find(({ name }) => name === "crashes")!.files.length
		let print = failed ? terminal.err : terminal.out

		print(renderCleaned(cleaned, reports, context))
	}

	return failed ? EXIT_FAILURE : EXIT_SUCCESS
}
