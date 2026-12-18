import { enrichDocument, parseDocument } from "@essence-lang/compiler/documents"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { type Crash, crashForJSON, printCrashes } from "./crash"
import { type DiagnosticFile, renderDiagnosticFiles } from "./diagnosticFormats"
import { reportToGitHub } from "./githubActions"
import { toJSONFormatReport } from "./json"
import { printLong } from "./pager"
import { shownPath } from "./paths"
import { formatDuration, verdicts } from "./report"

// `essence format`. The Formatter does the work and lays out the report, and knows
// nothing about the CLI. So the theme and the terminal are handed to it here.

// Imported where it is used, so `essence check` never loads it.
type Formatter = typeof import("@essence-lang/formatter/cli")
type FormatRun = Awaited<ReturnType<Formatter["formatFiles"]>>
type ReportStyle = Parameters<Formatter["renderReport"]>[1]

export async function runFormat(
	context: CLIContext,
	command: CommandSpec,
	patterns: Array<string>,
): Promise<number> {
	refuseContradictions(context, command, patterns)

	let formatter = await import("@essence-lang/formatter/cli")
	let { check, diff, json, stdin, stdinFilepath } = context.options
	let mode = check
		? ("check" as const)
		: diff
			? ("preview" as const)
			: ("write" as const)
	let run: FormatRun

	if (stdin) {
		run = await formatter.formatInput(stdinFilepath ?? null, { mode })
	} else {
		let files = await formatter.resolveFiles(patterns)

		if (files.length === 0) {
			throw new UsageError(
				`No files match ${patterns.map((each) => `"${each}"`).join(" or ")}.`,
				command,
				"Name Essence files, or a directory that holds some.",
				{ places: patterns.map((text) => ({ kind: "file", text })) },
			)
		}

		run = await formatter.formatFiles(files, { mode })
	}

	let code = formatter.succeeded(run) ? EXIT_SUCCESS : EXIT_FAILURE

	if (json) {
		printJSON(context, formatter, run)

		return code
	}

	let { err, out, stdout } = context.terminal

	// An editor reads this, so it is the source to the byte.
	if (stdin && mode === "write" && code === EXIT_SUCCESS) {
		stdout.write(run.files[0]!.result)

		return code
	}

	let style = await styleOf(context, run)

	if (diff && run.files.some((file) => file.changed)) {
		// Anything but a screen gets the patch, which must not hold a drawn space.
		if (stdout.isTTY === true) {
			await printLong(
				context,
				`${context.programName} format --diff`,
				formatter.renderDiffs(run, style),
			)
		} else {
			stdout.write(formatter.renderPatch(run))
		}
	}

	let report = formatter.renderReport(run, style, { showsDiff: diff })

	// Standard output belongs to the source or the diff, where there is one.
	print(stdin || diff ? err : out, report.out)
	print(err, report.err)
	printCrashes(context, crashesIn(run))

	return code
}

// The files that the formatter threw on. It left them as they were.
function crashesIn({ files }: FormatRun): Array<Crash> {
	return files.flatMap(({ fileName, refusal }) =>
		refusal?.trace === undefined
			? []
			: [{ stage: "format", fileName, trace: refusal.trace }],
	)
}

function refuseContradictions(
	{ options, programName }: CLIContext,
	command: CommandSpec,
	patterns: Array<string>,
): void {
	if (options.stdin && patterns.length > 0) {
		throw new UsageError(
			"--stdin formats standard input, so it takes no files.",
			command,
			"Leave out --stdin to format files.",
			{ places: [{ kind: "option", name: "stdin" }] },
		)
	}

	if (options.stdin && options.json && !options.check && !options.diff) {
		throw new UsageError(
			"--stdin and --json both write to standard output — say one.",
			command,
			"With --check or --diff as well, only the report is written.",
			{
				places: [
					{ kind: "option", name: "stdin" },
					{ kind: "option", name: "json" },
				],
			},
		)
	}

	if (!options.stdin && options.stdinFilepath !== undefined) {
		throw new UsageError(
			"--stdin-filepath needs --stdin, since it says where that source belongs.",
			command,
			"Try --stdin --stdin-filepath App.es.",
			{ places: [{ kind: "option", name: "stdin-filepath" }] },
		)
	}

	if (!options.stdin && patterns.length === 0) {
		throw new UsageError(
			`${programName} ${command.name} needs at least one file or directory.`,
			command,
			`For example: ${programName} ${command.name} src`,
		)
	}
}

async function styleOf(
	{
		github,
		options,
		palette,
		programName,
		report,
		terminal,
		theme,
	}: CLIContext,
	run: FormatRun,
): Promise<ReportStyle> {
	let refused = run.files.filter((file) => file.refusal !== null)
	let files = await Promise.all(
		refused.map(async (file) => ({
			fileName: file.fileName,
			sourceText: file.source,
			diagnostics: file.refusal?.diagnostics ?? [],
			previews:
				options.diagnostics === "short"
					? undefined
					: await previewsOf(file),
		})),
	)
	let reports = reportToGitHub({ github, report }, files)
		? ""
		: renderDiagnosticFiles(
				options.diagnostics,
				files,
				// Standard input is no file that a click could open.
				options.stdin && options.stdinFilepath === undefined
					? { ...report, locationTarget: () => null }
					: report,
				{ tally: false },
			)

	return {
		programName: `${programName} format`,
		palette,
		crashed: verdicts.crash.failed,
		symbols: theme.symbols,
		shownPath,
		renderDiagnostics: () => reports,
		formatDuration,
		width:
			terminal.stdout.isTTY === true || terminal.stderr.isTTY === true
				? terminal.width
				: undefined,
		quiet: options.quiet,
		verbose: options.verbose,
	}
}

// The lines the Helps ask for, as `essence check` shows them. The Quick Fixes are
// loaded only once there is a mistake to fix.
async function previewsOf({
	fileName,
	refusal,
	source,
}: FormatRun["files"][number]): Promise<DiagnosticFile["previews"]> {
	let diagnostics = refusal?.diagnostics ?? []

	if (diagnostics.every(({ helps }) => helps.length === 0)) {
		return undefined
	}

	let { helpPreviews } =
		await import("@essence-lang/language-server/codeActions/previews")

	// A throw in a Quick Fix costs the previews, never the reports.
	try {
		let { program } = parseDocument(source, fileName)

		return helpPreviews(
			source,
			{
				program,
				enrichedProgram: enrichDocument(program, fileName).program,
				imported: null,
			},
			diagnostics,
		)
	} catch {
		return undefined
	}
}

function print(write: (text: string) => void, lines: Array<string>): void {
	if (lines.length > 0) {
		write(lines.join("\n"))
	}
}

function printJSON(
	context: CLIContext,
	{ patchOf }: Formatter,
	run: FormatRun,
): void {
	let { options, terminal, version } = context
	let { duration, files, mode } = run
	let report = toJSONFormatReport(
		files.map((file) => {
			let { changed, changes, fileName, refusal } = file

			return {
				fileName,
				ok: refusal === null && !(mode === "check" && changed),
				changed,
				changes,
				written: changed && mode === "write" && refusal === null,
				diff: options.diff && changed ? patchOf(file) : null,
				diagnostics: refusal?.diagnostics ?? [],
			}
		}),
		{
			command: "format",
			version,
			duration,
			crash: crashForJSON(context, crashesIn(run)),
		},
	)

	terminal.out(JSON.stringify(report, null, 2))
}
