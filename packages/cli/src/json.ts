import { displayPath } from "@essence-lang/compiler/diagnostics/render"
import type { common } from "@essence-lang/interfaces"
import type {
	ReportedDiagnostic,
	TestEvent,
} from "@essence-lang/runtime/Testing"

import type { CLIContext } from "./context"
import type { JSONCrash } from "./crash"
import { type CompileOutcome, ownDiagnostics } from "./pipeline"

// The machine-readable form of a run. Positions are plain line and column
// numbers, and every field is present on every entry.

type JSONFile = {
	input: string
	output: string | null
	ok: boolean
	bytes: number | null
	gzipBytes: number | null
	durationMs: number
	stages: Record<string, number>
	diagnostics: Array<ReportedDiagnostic>
}

export type JSONReport = {
	version: string
	command: string
	ok: boolean
	errors: number
	warnings: number
	durationMs: number
	files: Array<JSONFile>
	// Only where the toolchain itself crashed.
	crash?: JSONCrash
}

function toJSONDiagnostic(
	diagnostic: common.Diagnostic,
	file: string,
): ReportedDiagnostic {
	return {
		file,
		severity: diagnostic.severity,
		message: diagnostic.message,
		code: diagnostic.code ?? null,
		line: diagnostic.position?.start.line ?? null,
		column: diagnostic.position?.start.column ?? null,
		endLine: diagnostic.position?.end.line ?? null,
		endColumn: diagnostic.position?.end.column ?? null,
	}
}

// Every Diagnostic under the file it was written in, which with Modules is often
// not the compiled entry.
function toJSONDiagnostics(outcome: CompileOutcome): Array<ReportedDiagnostic> {
	return [
		...outcome.modules.flatMap((module) =>
			module.diagnostics.map((diagnostic) =>
				toJSONDiagnostic(diagnostic, displayPath(module.fileName)),
			),
		),
		...ownDiagnostics(outcome).map((diagnostic) =>
			toJSONDiagnostic(diagnostic, outcome.inputFileName),
		),
	]
}

// What a test run says of a file that did not compile.
export function notCompiledEvent(outcome: CompileOutcome): TestEvent {
	return {
		schema: 1,
		kind: "not-compiled",
		entry: outcome.inputFileName,
		diagnostics: toJSONDiagnostics(outcome),
	}
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000
}

export function toJSONReport(
	outcomes: Array<CompileOutcome>,
	details: {
		command: string
		version: string
		duration: number
		crash?: JSONCrash | null
	},
): JSONReport {
	let errors = 0
	let warnings = 0

	let files = outcomes.map<JSONFile>((outcome) => {
		let stages: Record<string, number> = {}

		for (let timing of outcome.timings) {
			stages[timing.name] = round(timing.duration)
		}

		for (let diagnostic of outcome.diagnostics) {
			if (diagnostic.severity === "error") {
				errors += 1
			} else {
				warnings += 1
			}
		}

		return {
			input: outcome.inputFileName,
			output: outcome.outputFileName,
			ok: outcome.ok,
			bytes: outcome.bytes,
			gzipBytes: outcome.gzipBytes,
			durationMs: round(outcome.duration),
			stages,
			diagnostics: toJSONDiagnostics(outcome),
		}
	})

	return {
		version: details.version,
		command: details.command,
		ok: outcomes.every((outcome) => outcome.ok),
		errors,
		warnings,
		durationMs: round(details.duration),
		files,
		...(details.crash ? { crash: details.crash } : {}),
	}
}

// What `essence format` found. The envelope is the one every command has, and a file
// says whether formatting changes it and whether that was written.
export type JSONFormatReport = Omit<JSONReport, "files"> & {
	files: Array<{
		input: string
		ok: boolean
		changed: boolean
		changes: Array<string>
		written: boolean
		// As a patch, or null for a run without `--diff`.
		diff: string | null
		diagnostics: Array<ReportedDiagnostic>
	}>
}

export function toJSONFormatReport(
	files: Array<{
		fileName: string
		ok: boolean
		changed: boolean
		changes: Array<string>
		written: boolean
		diff: string | null
		diagnostics: Array<common.Diagnostic>
	}>,
	details: {
		command: string
		version: string
		duration: number
		crash: JSONCrash | null
	},
): JSONFormatReport {
	let diagnostics = files.flatMap((file) => file.diagnostics)
	let errors = diagnostics.filter(({ severity }) => severity === "error")

	return {
		version: details.version,
		command: details.command,
		ok: files.every((file) => file.ok),
		errors: errors.length,
		warnings: diagnostics.length - errors.length,
		durationMs: round(details.duration),
		files: files.map(({ fileName, diagnostics, ...file }) => {
			let input = displayPath(fileName)

			return {
				input,
				...file,
				diagnostics: diagnostics.map((diagnostic) =>
					toJSONDiagnostic(diagnostic, input),
				),
			}
		}),
		...(details.crash === null ? {} : { crash: details.crash }),
	}
}

export type JSONUsageError = JSONReport & {
	error: string
	suggestion: string | null
	// The arguments that are wrong, counted from 0 after the program's name. A `text` is
	// null where it may be a secret.
	wrong: Array<{ argument: number; text: string | null }>
	// The whole command that was probably meant, quoted for a shell.
	corrected: string | null
}

// The report of a command that failed before it compiled anything.
function nothingCompiled(
	details: Pick<JSONReport, "command" | "version">,
): JSONReport {
	return {
		version: details.version,
		command: details.command,
		ok: false,
		errors: 1,
		warnings: 0,
		durationMs: 0,
		files: [],
	}
}

// The document of a command that threw.
export function toJSONFailure(
	{ programName, version }: Pick<CLIContext, "programName" | "version">,
	message: string,
	command: string | null,
	crash: JSONCrash | null = null,
): string {
	return JSON.stringify(
		{
			...nothingCompiled({ command: command ?? programName, version }),
			error: message,
			...(crash === null ? {} : { crash }),
		},
		null,
		2,
	)
}

export function toJSONUsageError(
	message: string,
	details: { command: string; version: string } & Pick<
		JSONUsageError,
		"suggestion" | "wrong" | "corrected"
	>,
): JSONUsageError {
	return {
		...nothingCompiled(details),
		error: message,
		suggestion: details.suggestion,
		wrong: details.wrong,
		corrected: details.corrected,
	}
}
