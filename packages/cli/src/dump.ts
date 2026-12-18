import * as path from "node:path"

import { analyseLinkedModules } from "@essence-lang/compiler/analysis"
import { containsErrors } from "@essence-lang/compiler/diagnostics"
import { generateModules } from "@essence-lang/compiler/embed"
import type { LinkedModule } from "@essence-lang/compiler/modules"
import { optimise } from "@essence-lang/compiler/optimiser"
import { printType } from "@essence-lang/compiler/printType"
import { simplify } from "@essence-lang/compiler/simplifier"
import { isTypeRecord } from "@essence-lang/compiler/types"
import type { common } from "@essence-lang/interfaces"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { optimiserOptionsFor, UsageError } from "./args"
import type { CommandSpec, DumpStage } from "./commands"
import type { CLIContext } from "./context"
import { crashesOf, printCrashes } from "./crash"
import { renderDiagnosticFiles } from "./diagnosticFormats"
import { reportToGitHub } from "./githubActions"
import { resolveInputFiles } from "./inputs"
import { shownPath } from "./paths"
import { type CompiledModule, foldFollowOnErrors, withStages } from "./pipeline"
import { verdicts } from "./report"
import { createCompileSession } from "./session"

// `essence dump`: what one stage makes of one source, so a miscompile can be
// pinned to the stage that made it. It compiles in this process, past every
// cache, so what it prints is what this Compiler builds now.

export async function runDump(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
): Promise<number> {
	let inputs = await resolveInputFiles(files, command, context.programName)

	if (inputs.length !== 1) {
		throw new UsageError(
			`${context.programName} dump prints one source at a time.`,
			command,
			"Name a single file.",
			{ places: [{ kind: "extraFiles" }] },
		)
	}

	let fileName = path.resolve(inputs[0]!)
	let session = createCompileSession([fileName])
	let read = session.read(fileName)

	if ("error" in read) {
		context.terminal.err(
			`Could not read ${shownPath(fileName)}: ${String(read.error)}`,
		)

		return EXIT_FAILURE
	}

	let stage = context.options.stage

	if (stage === "parsed") {
		let entry = session.modules(fileName).at(-1)!

		printDiagnostics(context, [{ ...entry, fileName: entry.filePath }])
		printStage(context, stageJSON(entry.program))

		return EXIT_SUCCESS
	}

	let linked = session.linked(fileName)
	let analyses = analyseLinkedModules(linked)
	let modules = linked.map((module) => ({
		fileName: module.module.filePath,
		sourceText: module.module.sourceText,
		diagnostics: withStages(
			analyses?.get(module.module.filePath) ?? [...module.diagnostics],
			module.diagnostics,
		),
	}))
	let diagnostics = modules.flatMap((module) => module.diagnostics)
	let entry = linked.at(-1)!

	let crashes = crashesOf([{ inputFileName: fileName, modules, diagnostics }])

	// As in every command, `--json` keeps the errors that follow from an import.
	printDiagnostics(
		context,
		context.options.json
			? modules
			: foldFollowOnErrors([{ modules, diagnostics }])[0]!.modules,
	)

	// What was made before the crash is still printed, since it may show the cause.
	let exitCode = crashes.length > 0 ? EXIT_FAILURE : EXIT_SUCCESS

	if (crashes.length > 0) {
		let { palette, terminal } = context

		terminal.err(
			`  ${palette.badge.failed(verdicts.crash.failed)}  while dumping ${shownPath(fileName)}`,
		)
		printCrashes(context, crashes)
	}

	if (stage === "typed") {
		printStage(context, stageJSON(entry.program))

		return exitCode
	}

	if (containsErrors(diagnostics)) {
		context.terminal.err(
			`The ${stage} stage needs a Program without errors. The parsed ` +
				"and typed stages print one with them.",
		)

		return EXIT_FAILURE
	}

	printStage(context, await laterStage(context, stage, fileName, linked))

	return EXIT_SUCCESS
}

// The stages past validation, through the emitter's own hooks, so each is
// what a build makes of the entry.
async function laterStage(
	context: CLIContext,
	stage: Exclude<DumpStage, "parsed" | "typed">,
	fileName: string,
	linked: Array<LinkedModule>,
): Promise<string> {
	let entry = linked.at(-1)!.program
	let seen: Partial<Record<DumpStage, unknown>> = {}
	let sources = await generateModules(
		{
			modules: linked.map((module) => ({
				filePath: module.module.filePath,
				program: module.program,
				sourceText: module.module.sourceText,
			})),
			entryPath: linked.at(-1)!.module.filePath,
			sourceFileName: fileName,
			outputFileName: fileName.replace(/\.es$/, ".js"),
			optimisation: optimiserOptionsFor(context.options),
		},
		{
			simplify: (program, options) => {
				let simplified = simplify(program, options)

				if (program === entry) {
					seen.simplified = simplified
				}

				return simplified
			},
			optimise: (program, options) => {
				let optimised = optimise(program, options)

				if (program === seen.simplified) {
					seen.optimised = optimised
				}

				return optimised
			},
		},
	)

	return stage === "javascript"
		? (sources.sources.get(sources.entry) ?? "")
		: stageJSON(seen[stage])
}

// A program may read it, so nothing changes it on the way.
function printStage({ terminal }: CLIContext, text: string): void {
	terminal.raw(text, terminal.stdout)
}

function printDiagnostics(
	context: CLIContext,
	modules: Array<
		Pick<CompiledModule, "fileName" | "sourceText" | "diagnostics">
	>,
): void {
	let files = modules.filter((module) => module.diagnostics.length > 0)

	if (!reportToGitHub(context, files)) {
		for (let module of files) {
			context.terminal.err(
				renderDiagnosticFiles(
					context.report.diagnostics,
					[module],
					context.report,
				),
			)
		}
	}
}

// A stage's tree as JSON a reader can scan. Each Type is spelled as it would
// be written, each Position is `line:column-line:column`, and a cycle is cut
// where it closes.
export function stageJSON(root: unknown): string {
	let ancestors = new Set<object>()

	let plain = (value: unknown): unknown => {
		if (typeof value === "bigint") {
			return value.toString()
		}

		if (typeof value !== "object" || value === null) {
			return value
		}

		if (ancestors.has(value)) {
			return "[cycle]"
		}

		let spelled = spelledLeaf(value)

		if (spelled !== null) {
			return spelled
		}

		ancestors.add(value)

		try {
			if (Array.isArray(value) || value instanceof Set) {
				return [...value].map(plain)
			}

			let entries =
				value instanceof Map
					? [...value].map(([key, entry]) => [String(key), entry])
					: Object.entries(value)

			return Object.fromEntries(
				entries.map(([key, entry]) => [key, plain(entry)]),
			)
		} finally {
			ancestors.delete(value)
		}
	}

	return JSON.stringify(plain(root), null, 2)
}

// A Type or a Position, spelled in one line, or null for anything else.
function spelledLeaf(value: object): string | null {
	let record = value as Record<string, unknown>

	if (isPosition(record)) {
		let { start, end } = record

		return `${start.line}:${start.column}-${end.line}:${end.column}`
	}

	if (!isTypeRecord(record)) {
		return null
	}

	// A Protocol is not a Type, and is only ever named.
	return record["kind"] === "Protocol"
		? `protocol ${String(record["name"])}`
		: printType(record as common.Type)
}

function isPosition(record: Record<string, unknown>): record is {
	start: { line: number; column: number }
	end: { line: number; column: number }
} {
	let isPoint = (point: unknown): boolean =>
		typeof point === "object" &&
		point !== null &&
		typeof (point as { line?: unknown }).line === "number" &&
		typeof (point as { column?: unknown }).column === "number"

	return (
		Object.keys(record).length === 2 &&
		isPoint(record["start"]) &&
		isPoint(record["end"])
	)
}
