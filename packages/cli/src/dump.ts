import * as path from "node:path"

import { analyseLinkedModules } from "@essence-lang/compiler/analysis"
import { containsErrors } from "@essence-lang/compiler/diagnostics"
import { laterStage, stageJSON } from "@essence-lang/compiler/embed/stages"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { optimiserOptionsFor, UsageError } from "./args"
import type { CommandSpec } from "./commands"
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

	printStage(
		context,
		await laterStage(stage, {
			modules: linked,
			entryPath: entry.module.filePath,
			sourceFileName: fileName,
			optimisation: optimiserOptionsFor(context.options),
		}),
	)

	return EXIT_SUCCESS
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
