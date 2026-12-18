import { enrichDocument, parseDocument } from "@essence-lang/compiler/documents"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { type DiagnosticFile, renderDiagnosticFiles } from "./diagnosticFormats"
import { toJSONFormatReport } from "./json"
import { shownPath } from "./paths"
import { formatDuration } from "./report"

// `essence format`. The Formatter does the work and lays out the report, and knows
// nothing about the CLI. So the theme and the terminal are handed to it here.

// Imported where it is used, so `essence check` never loads it.
type Formatter = typeof import("@essence-lang/formatter/cli")
type FormatRun = Awaited<ReturnType<Formatter["formatFiles"]>>

export async function runFormat(
	context: CLIContext,
	command: CommandSpec,
	patterns: Array<string>,
): Promise<number> {
	refuseContradictions(context, command, patterns)

	let formatter = await import("@essence-lang/formatter/cli")
	let { check, json, stdin, stdinFilepath } = context.options
	let { stdout } = context.terminal

	if (stdin) {
		let { run, text } = await formatter.formatInput(stdinFilepath ?? null, {
			check,
		})

		if (!check && formatter.succeeded(run)) {
			// An editor reads this, so it is the source to the byte.
			stdout.write(text)

			return EXIT_SUCCESS
		}

		if (json) {
			return printJSON(context, formatter, run)
		}

		let { out, err } = await reportOf(context, formatter, run)

		// Standard output is where the source goes, so no report does.
		print(context.terminal.err, [...out, ...err])

		return formatter.succeeded(run) ? EXIT_SUCCESS : EXIT_FAILURE
	}

	let files = await formatter.resolveFiles(patterns)

	if (files.length === 0) {
		throw new UsageError(
			`No files match ${patterns.map((each) => `"${each}"`).join(" or ")}.`,
			command,
			"Name Essence files, or a directory that holds some.",
			{ places: patterns.map((text) => ({ kind: "file", text })) },
		)
	}

	let run = await formatter.formatFiles(files, { check })

	if (json) {
		return printJSON(context, formatter, run)
	}

	let report = await reportOf(context, formatter, run)

	print(context.terminal.out, report.out)
	print(context.terminal.err, report.err)

	return formatter.succeeded(run) ? EXIT_SUCCESS : EXIT_FAILURE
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

	if (options.stdin && options.json && !options.check) {
		throw new UsageError(
			"--stdin and --json both write to standard output — say one.",
			command,
			"With --check as well, nothing but the report is written.",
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

async function reportOf(
	{ options, palette, programName, report, terminal, theme }: CLIContext,
	{ renderReport }: Formatter,
	run: FormatRun,
): Promise<ReturnType<Formatter["renderReport"]>> {
	let refused = run.files.filter((file) => file.refusal !== null)
	let reports = renderDiagnosticFiles(
		options.diagnostics,
		await Promise.all(
			refused.map(async (file) => ({
				fileName: file.fileName,
				sourceText: file.source,
				diagnostics: file.refusal?.diagnostics ?? [],
				previews:
					options.diagnostics === "full"
						? await previewsOf(file)
						: undefined,
			})),
		),
		// Standard input is no file that a click could open.
		options.stdin && options.stdinFilepath === undefined
			? { ...report, locationTarget: () => null }
			: report,
		{ tally: false },
	)

	return renderReport(run, {
		programName: `${programName} format`,
		palette,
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
	})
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
	{ terminal, version }: CLIContext,
	{ succeeded }: Formatter,
	run: FormatRun,
): number {
	let { check, duration, files } = run
	let report = toJSONFormatReport(
		files.map(({ changed, changes, fileName, refusal }) => ({
			fileName,
			ok: refusal === null && !(check && changed),
			changed,
			changes,
			written: changed && !check && refusal === null,
			diagnostics: refusal?.diagnostics ?? [],
		})),
		{ command: "format", version, duration },
	)

	terminal.out(JSON.stringify(report, null, 2))

	return succeeded(run) ? EXIT_SUCCESS : EXIT_FAILURE
}
