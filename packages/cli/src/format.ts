import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { type Reportable, toJSONFormatReport } from "./json"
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

		let { out, err } = reportOf(context, formatter, run)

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

	let report = reportOf(context, formatter, run)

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

function reportOf(
	{ options, palette, programName, theme }: CLIContext,
	{ renderReport }: Formatter,
	run: FormatRun,
): ReturnType<Formatter["renderReport"]> {
	return renderReport(run, {
		programName: `${programName} format`,
		palette,
		symbols: theme.symbols,
		shownPath,
		formatDuration,
		quiet: options.quiet,
		verbose: options.verbose,
	})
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
		files.map(({ changed, fileName, refusal }) => ({
			fileName,
			ok: refusal === null && !(check && changed),
			changed,
			written: changed && !check,
			diagnostics: refusal === null ? [] : diagnosticsOf(refusal),
		})),
		{ command: "format", version, duration },
	)

	terminal.out(JSON.stringify(report, null, 2))

	return succeeded(run) ? EXIT_SUCCESS : EXIT_FAILURE
}

type Refusal = NonNullable<FormatRun["files"][number]["refusal"]>

// What the Parser said, or the refusal itself where it was not the Parser's.
function diagnosticsOf({
	diagnostics,
	kind,
	message,
}: Refusal): Array<Reportable> {
	return kind === "syntax"
		? diagnostics.filter(({ severity }) => severity === "error")
		: [
				{
					severity: "error",
					message,
					position: null,
				},
			]
}
