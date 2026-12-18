import { glob, readFile, stat } from "node:fs/promises"
import * as path from "node:path"

import {
	essenceFilesUnder,
	isExcludedPath,
	readProjectConfiguration,
	skippedDirectories,
} from "@essence-lang/compiler/configuration"
import { placelessDiagnostic } from "@essence-lang/compiler/diagnostics"
import { readError } from "@essence-lang/compiler/diagnostics/readError"
import { displayPath } from "@essence-lang/compiler/diagnostics/render"
import type { common } from "@essence-lang/interfaces"

import { describeChanges } from "./changes"
import { format, type Refusal, WIDTH } from "./index"
import { replaceFile, stoppingBetweenFiles } from "./replaceFile"
import {
	type FileRefusal,
	type FormatMode,
	type FormatRun,
	type FormattedFile,
	plainStyle,
	renderPatch,
	renderReport,
	succeeded,
} from "./report"

export {
	patchOf,
	renderDiffs,
	renderPatch,
	renderReport,
	succeeded,
} from "./report"

export const EXIT_SUCCESS = 0
export const EXIT_FAILURE = 1
export const EXIT_USAGE = 2

const DEFAULT_PROGRAM_NAME = "esfmt"

// What standard input is called where no path names it.
const STANDARD_INPUT = "<stdin>"

// The argument lists' width, gap included. Descriptions start three spaces past
// the longest list that shares their line.
const ARGUMENTS_WIDTH = "--check <files…>   ".length

function usage(programName: string): string {
	let entries: Array<{ arguments: string; description: Array<string> }> = [
		{ arguments: "<files…>", description: ["format each file in place"] },
		{
			arguments: "--check <files…>",
			description: [
				"report which files are not formatted; write nothing",
			],
		},
		{
			arguments: "--diff <files…>",
			description: ["print what would change as a diff; write nothing"],
		},
		{
			arguments: "--stdin",
			description: [
				"format standard input onto standard output",
				"(with --check or --diff, write that instead)",
			],
		},
		{
			arguments: "--stdin-filepath <path>",
			description: [
				"the path standard input should be read as, so that",
				"path-dependent sources — the standard library's",
				"declarations — parse as themselves",
			],
		},
		{
			arguments: "--version",
			description: [`print ${programName}'s version`],
		},
	]

	// A longer program name, such as `essence format`, moves the description
	// column right until the longest description would pass `WIDTH`. An
	// argument list that does not fit before the column puts its description on
	// the next line.
	let widest = Math.max(
		...entries.flatMap((entry) =>
			entry.description.map((line) => line.length),
		),
	)
	let column = Math.min(
		2 + programName.length + 1 + ARGUMENTS_WIDTH,
		WIDTH - widest,
	)
	let indent = " ".repeat(column)
	let lines: Array<string> = []

	for (let entry of entries) {
		let invocation = `  ${programName} ${entry.arguments}`
		let [first, ...rest] = entry.description as [string, ...Array<string>]

		if (invocation.length < column) {
			lines.push(invocation.padEnd(column) + first)
		} else {
			lines.push(invocation, indent + first)
		}

		for (let line of rest) {
			lines.push(indent + line)
		}
	}

	return `${programName} — the Essence source formatter.

${lines.join("\n")}

Arguments may be paths, globs, or directories — a directory is every .es file
under it. A directory or a glob skips ${[...skippedDirectories].join(", ")}
and what the project's essence.json excludes; a file named on its own is always
formatted. There is nothing to configure: Essence is written with tabs, and
lines are laid out to fit ${WIDTH} columns.`
}

type Options = {
	check: boolean
	diff: boolean
	stdin: boolean
	stdinFilepath: string | null
	version: boolean
	help: boolean
	patterns: Array<string>
}

function parseArguments(argv: Array<string>): Options | string {
	let options: Options = {
		check: false,
		diff: false,
		stdin: false,
		stdinFilepath: null,
		version: false,
		help: false,
		patterns: [],
	}

	for (let index = 0; index < argv.length; index++) {
		let argument = argv[index] as string

		if (argument === "--check") {
			options.check = true
		} else if (argument === "--diff") {
			options.diff = true
		} else if (argument === "--stdin") {
			options.stdin = true
		} else if (argument === "--stdin-filepath") {
			let value = argv[++index]

			if (value === undefined || value.startsWith("-")) {
				return "'--stdin-filepath' needs a path."
			}

			options.stdinFilepath = value
		} else if (argument === "--version") {
			options.version = true
		} else if (argument === "--help" || argument === "-h") {
			// Ends the parse, so an argument after it cannot get it rejected.
			options.help = true

			return options
		} else if (argument === "--") {
			// Everything after `--` is a file name, so a path starting with `-`
			// can be named. Bun drops one right after the script path.
			options.patterns.push(...argv.slice(index + 1))

			return options
		} else if (argument.startsWith("-")) {
			return `Unknown option '${argument}'.`
		} else {
			options.patterns.push(argument)
		}
	}

	return options
}

const GLOB_CHARACTERS = /[*?[\]{}]/

// The directory a glob's walk starts in: its segments up to the first
// one that holds a pattern.
function globBase(pattern: string): string {
	let segments = pattern.split("/")
	let first = segments.findIndex((segment) => GLOB_CHARACTERS.test(segment))
	let fixed = segments.slice(0, first).join("/")

	return path.resolve(fixed === "" && pattern.startsWith("/") ? "/" : fixed)
}

// A glob leaves out what a walk from its base would: a match under a
// skipped directory below the base, or one the project excludes.
function walkLeavesOut(
	base: string,
	match: string,
	exclude: Array<string>,
): boolean {
	let directories = path.relative(base, match).split(path.sep).slice(0, -1)

	return (
		directories.some((name) => skippedDirectories.has(name)) ||
		isExcludedPath(match, exclude)
	)
}

export async function resolveFiles(
	patterns: Array<string>,
): Promise<Array<string>> {
	let found = new Set<string>()
	// Found from the working directory, as every command finds it.
	let { exclude } = readProjectConfiguration()

	for (let pattern of patterns) {
		// A plain path is its own match, since `glob` would read a `[` in it as
		// a pattern. A named file is taken whatever its extension, even when the
		// project excludes it. Only a directory filters.
		if (!GLOB_CHARACTERS.test(pattern)) {
			let resolved = path.resolve(pattern)
			let isDirectory = await stat(resolved).then(
				(stats) => stats.isDirectory(),
				() => false,
			)

			if (!isDirectory) {
				found.add(resolved)

				continue
			}

			for (let match of await essenceFilesUnder(resolved, exclude)) {
				found.add(match)
			}

			continue
		}

		let base = globBase(pattern)

		for await (let match of glob(pattern)) {
			let resolved = path.resolve(match)

			if (!walkLeavesOut(base, resolved, exclude)) {
				found.add(resolved)
			}
		}
	}

	return [...found].sort()
}

// Formats each file where it stands, or only looks at it under `check`. One that
// is refused or can not be read keeps no other from being formatted.
export async function formatFiles(
	fileNames: Array<string>,
	{ mode }: { mode: FormatMode },
): Promise<FormatRun> {
	let started = performance.now()
	let files = await stoppingBetweenFiles(async () => {
		let files: Array<FormattedFile> = []

		for (let fileName of fileNames) {
			files.push(await formatFile(fileName, mode))
		}

		return files
	})

	return { files, mode, duration: performance.now() - started }
}

async function formatFile(
	fileName: string,
	mode: FormatMode,
): Promise<FormattedFile> {
	let source: string

	try {
		source = await readFile(fileName, "utf8")
	} catch (error) {
		return {
			fileName,
			source: "",
			result: "",
			changed: false,
			changes: [],
			refusal: refusedWith(
				"unreadable",
				readError(error, displayPath(fileName)),
			),
		}
	}

	let file = formatSource(fileName, source, fileName)

	if (!file.changed || mode !== "write") {
		return file
	}

	try {
		replaceFile(fileName, file.result)
	} catch (error) {
		return {
			...file,
			changes: [],
			refusal: refusedWith("unwritable", writeError(error, fileName)),
		}
	}

	return file
}

// `filePath` is where the source belongs, where that is known.
function formatSource(
	fileName: string,
	source: string,
	filePath?: string,
): FormattedFile {
	let { changed, refusal, text } = format(source, { filePath })

	return {
		fileName,
		source,
		result: text,
		changed,
		changes: changed ? describeChanges(source, text, filePath) : [],
		refusal: reportable(refusal),
	}
}

function refusedWith(
	kind: "unreadable" | "unwritable",
	diagnostic: common.Diagnostic,
): FileRefusal {
	return { kind, message: diagnostic.message, diagnostics: [diagnostic] }
}

function writeError(error: unknown, fileName: string): common.Diagnostic {
	let file = displayPath(fileName)
	let code = (error as NodeJS.ErrnoException | undefined)?.code
	let isRefused = code === "EACCES" || code === "EPERM"
	let reason = error instanceof Error ? error.message : String(error)

	return {
		...placelessDiagnostic(
			"error",
			isRefused
				? `Not allowed to write ${file}`
				: `Could not write ${file}: ${reason}`,
			"unwritable-file",
		),
		helps: [
			isRefused
				? "Check the permissions of the file and of its directory."
				: "The file is as it was. Try again once the cause is gone.",
		],
	}
}

// A refusal with what to report about it. Of a source that does not parse, that is
// its errors. One that was refused to keep it safe is the formatter's own mistake.
function reportable(refusal: Refusal | null): Refusal | null {
	if (refusal === null) {
		return null
	}

	let { diagnostics, kind, message } = refusal

	return {
		...refusal,
		diagnostics:
			kind === "unsafe"
				? [
						{
							...placelessDiagnostic(
								"error",
								message,
								"internal-error",
							),
							notes: [
								"This is a bug in the formatter, not in the file. The file was left unchanged.",
							],
						},
					]
				: diagnostics.filter(({ severity }) => severity === "error"),
	}
}

// Formats standard input, read as the file at `filePath` where one is given.
export async function formatInput(
	filePath: string | null,
	{ mode }: { mode: FormatMode },
): Promise<FormatRun> {
	// Read through the Node stream rather than `Bun.stdin`, so the
	// published formatter reads its input under either runtime.
	let chunks: Array<Buffer> = []

	for await (let chunk of process.stdin) {
		chunks.push(chunk as Buffer)
	}

	let started = performance.now()
	let resolved = filePath === null ? undefined : path.resolve(filePath)
	let file = formatSource(
		resolved ?? STANDARD_INPUT,
		Buffer.concat(chunks).toString("utf8"),
		resolved,
	)

	return { files: [file], mode, duration: performance.now() - started }
}

// What the `esfmt` executable runs. `essence format` reads its arguments and
// prints the report itself, with the CLI's own terminal and colours.
export async function run(
	argv: Array<string>,
	options: { programName?: string } = {},
): Promise<number> {
	let programName = options.programName ?? DEFAULT_PROGRAM_NAME
	let parsed = parseArguments(argv)

	if (typeof parsed === "string") {
		process.stderr.write(parsed + "\n\n" + usage(programName) + "\n")

		return EXIT_USAGE
	}

	if (parsed.help) {
		process.stdout.write(usage(programName) + "\n")

		return EXIT_SUCCESS
	}

	if (parsed.version) {
		let packageJson = JSON.parse(
			await readFile(new URL("../package.json", import.meta.url), "utf8"),
		) as { version: string }

		process.stdout.write(packageJson.version + "\n")

		return EXIT_SUCCESS
	}

	if (parsed.stdinFilepath !== null && !parsed.stdin) {
		process.stderr.write(
			"'--stdin-filepath' names what standard input is read as, so it only goes with '--stdin'.\n",
		)

		return EXIT_USAGE
	}

	let style = plainStyle(programName)
	let mode: FormatMode = parsed.check
		? "check"
		: parsed.diff
			? "preview"
			: "write"
	let run: FormatRun

	if (parsed.stdin) {
		if (parsed.patterns.length > 0) {
			process.stderr.write(
				"'--stdin' reads one Program from standard input, so it takes no file arguments.\n",
			)

			return EXIT_USAGE
		}

		run = await formatInput(parsed.stdinFilepath, { mode })
	} else if (parsed.patterns.length === 0) {
		process.stderr.write(usage(programName) + "\n")

		return EXIT_USAGE
	} else {
		let files = await resolveFiles(parsed.patterns)

		if (files.length === 0) {
			process.stderr.write("No files matched.\n")

			return EXIT_USAGE
		}

		run = await formatFiles(files, { mode })
	}

	let isDone = succeeded(run)

	// An editor reads this, so it is the source to the byte.
	if (parsed.stdin && mode === "write" && isDone) {
		process.stdout.write(run.files[0]!.result)

		return EXIT_SUCCESS
	}

	if (parsed.diff) {
		process.stdout.write(renderPatch(run))
	}

	let { out, err } = renderReport(run, style, { showsDiff: parsed.diff })
	// Standard output belongs to the source or the diff, where there is one.
	let isApart = parsed.stdin || parsed.diff

	writeLines(isApart ? process.stderr : process.stdout, out)
	writeLines(process.stderr, err)

	return isDone ? EXIT_SUCCESS : EXIT_FAILURE
}

function writeLines(stream: NodeJS.WriteStream, lines: Array<string>): void {
	if (lines.length > 0) {
		stream.write(`${lines.join("\n")}\n`)
	}
}
