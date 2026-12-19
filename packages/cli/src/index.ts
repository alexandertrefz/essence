import { EXIT_SUCCESS, EXIT_USAGE, runBuild, runCheck, runRun } from "./actions"
import {
	closestCommand,
	type Invocation,
	parseArguments,
	readReportingOptions,
	UsageError,
} from "./args"
import { DEFAULT_PROGRAM_NAME, findCommand } from "./commands"
import { type CLIContext, createContext, version } from "./context"
import { catchEverything, endWith, reportFailure, setRunning } from "./failure"
import { runFormat } from "./format"
import { renderCommandHelp, renderOverview } from "./help"
import { runInit } from "./init"
import { printLong } from "./pager"
import {
	projectConfigurationFor,
	reportProjectSettings,
	resolveProjectOptions,
} from "./projectOptions"
import { printUsageError } from "./usageError"
import { runWatch } from "./watch"

async function showHelp(
	context: CLIContext,
	invocation: Invocation,
): Promise<number> {
	// `esc help build`, `esc build --help` and `esc build -h` all land here.
	let form = invocation.options.help ?? "full"
	let command = invocation.commandWasExplicit ? invocation.command : undefined
	let [requested] = invocation.files

	// `help` names another command, unless its own help was asked for.
	if (
		command?.name === "help" &&
		(requested !== undefined || invocation.options.help === null)
	) {
		command = requested === undefined ? undefined : findCommand(requested)

		if (requested !== undefined && command === undefined) {
			let closest = closestCommand(requested)

			throw new UsageError(
				`Unknown command "${requested}".`,
				null,
				closest?.suggestion ?? null,
				{
					places: [{ kind: "file", text: requested }],
					correction: closest?.correction,
				},
			)
		}
	}

	let text =
		command === undefined
			? renderOverview(context.help, form)
			: renderCommandHelp(command, context.help, form)

	// One screen is printed where it was asked for, and a manual can be paged.
	if (form === "short") {
		context.terminal.out(text)
	} else {
		let topic = command === undefined ? "" : ` ${command.name}`

		await printLong(context, `${context.programName} help${topic}`, text)
	}

	return EXIT_SUCCESS
}

// The Language Server is imported where it is used, so `essence check` never loads
// it.
async function runLanguageServer(): Promise<number> {
	let { startServer } = await import("@essence-lang/language-server")

	// The Server holds stdio until the Editor closes the connection, which ends the
	// process. The exit code is a clean start's.
	startServer()

	return EXIT_SUCCESS
}

// How `essence dap` compiles, in the Adapter's report shape. The Optimiser is
// off, so a debug session steps through the Program as written. Its passes drop
// unread Constants and unreachable Handlers, and fold literal operations.
export function debugAdapterCompile(): (
	programPath: string,
	outputFile: string,
	options?: { tests?: boolean },
) => Promise<{
	ok: boolean
	bundlePath: string | null
	diagnostics: Array<{
		file: string
		severity: string
		message: string
		code: string | null
		line: number | null
		column: number | null
	}>
}> {
	return async (
		programPath: string,
		outputFile: string,
		options: { tests?: boolean; mapsLibrary?: boolean } = {},
	) => {
		let { unoptimisedOptions } =
			await import("@essence-lang/compiler/optimiser")
		let { compileFile } = await import("./pipeline")

		let outcome = await compileFile({
			inputFileName: programPath,
			outputFileName: outputFile,
			minify: false,
			sourcemap: true,
			optimisation: unoptimisedOptions,
			// A build drops the `tests` block, so it is compiled only when the launch asks
			// for a test.
			tests: options.tests,
			mapsLibrary: options.mapsLibrary,
			debuggable: true,
		})

		return {
			ok: outcome.ok,
			bundlePath: outcome.ok
				? (outcome.outputFileName ?? outputFile)
				: null,
			diagnostics: outcome.modules.flatMap((module) =>
				module.diagnostics.map((diagnostic) => ({
					file: module.fileName,
					severity: diagnostic.severity,
					message: diagnostic.message,
					code: diagnostic.code ?? null,
					line: diagnostic.position?.start.line ?? null,
					column: diagnostic.position?.start.column ?? null,
				})),
			),
		}
	}
}

async function runDebugAdapter(): Promise<number> {
	let { startAdapter } = await import("@essence-lang/debug-adapter")

	// The Adapter is handed how to compile. stdout belongs to the protocol from here
	// on, so the command prints nothing.
	startAdapter({ compile: debugAdapterCompile() })

	return EXIT_SUCCESS
}

async function dispatch(
	context: CLIContext,
	invocation: Invocation,
): Promise<number> {
	let { command, files, options, programArguments } = invocation

	switch (command.name) {
		case "help":
			return showHelp(context, invocation)

		case "check":
			return runCheck(context, command, files)

		case "explain": {
			// Imported where used, like `dump`, so a report never waits for it.
			let { runExplain } = await import("./explain")

			return runExplain(context, command, files)
		}

		case "completions": {
			// Imported where used, so no other command loads the generators.
			let { runCompletions } = await import("./completions")

			return runCompletions(context, command, files)
		}

		case "dump": {
			// Imported where used, so no other command loads the emitter for it.
			let { runDump } = await import("./dump")

			return runDump(context, command, files)
		}

		case "cache": {
			let { runCache } = await import("./cacheCommand")

			return runCache(context, command, files)
		}

		case "doctor": {
			let { runDoctor } = await import("./doctor")

			return runDoctor(context, command, files)
		}

		case "init":
			return runInit(context, command, files)

		case "run":
			return runRun(context, command, files, programArguments)

		case "watch":
			return runWatch(context, command, files, { emit: true })

		case "test": {
			// Imported where used, so `esc check` never loads the test runtime or the
			// emitter. `--mutate` goes first because it refuses `--watch` itself, in
			// `runMutation`.
			if (options.list) {
				let { runTestList } = await import("./testList")

				return runTestList(context, command, files)
			}

			if (options.mutate) {
				let { runMutation } = await import("./mutate")

				return runMutation(context, command, files)
			}

			if (options.watch) {
				let { runTestWatch } = await import("./testWatch")

				return runTestWatch(context, command, files)
			}

			let { runTest } = await import("./test")

			return runTest(context, command, files)
		}

		case "format":
			return runFormat(context, command, files)

		case "lsp":
			return runLanguageServer()

		case "dap":
			return runDebugAdapter()

		default:
			if (options.watch) {
				return runWatch(context, command, files, { emit: true })
			}

			return runBuild(context, command, files)
	}
}

// Returns an exit code instead of calling `process.exit`, so specs can drive the
// whole CLI. The executables in `bin/` set `process.exitCode` from it.
export async function run(
	argv: Array<string>,
	programName: string = DEFAULT_PROGRAM_NAME,
): Promise<number> {
	let invocation: Invocation
	let context: CLIContext

	try {
		invocation = parseArguments(argv, programName)

		// The project file is read once, before any command runs, so commands find its
		// settings in their context. See `readsProjectConfiguration`.
		let configuration = projectConfigurationFor(invocation.command)

		// The flags are resolved against it here too, so a command reads the effective
		// value.
		context = createContext(
			resolveProjectOptions(
				invocation.options,
				configuration,
				invocation.command,
			),
			programName,
			undefined,
			configuration,
			argv,
		)
		setRunning(context, invocation.command.name)
	} catch (error) {
		// The arguments could not be used. `--json` and `--color` are read from them as
		// typed, so the error still looks the way the run asked for.
		let fallback = createContext(
			readReportingOptions(argv),
			programName,
			undefined,
			undefined,
			argv,
		)

		if (error instanceof UsageError) {
			printUsageError(fallback, error, argv)

			return EXIT_USAGE
		}

		return reportFailure(fallback, error)
	}

	if (invocation.options.version) {
		context.terminal.out(version)

		return EXIT_SUCCESS
	}

	// A bare `esc` shows what it can do, since nothing is wrong, only missing.
	if (
		invocation.options.help !== null ||
		(invocation.files.length === 0 && !invocation.commandWasExplicit)
	) {
		return showHelp(context, invocation)
	}

	// After `--version` and help, which are answered without a project.
	reportProjectSettings(context, invocation.command)

	try {
		return await dispatch(context, invocation)
	} catch (error) {
		if (error instanceof UsageError) {
			printUsageError(context, error, argv)

			return EXIT_USAGE
		}

		return reportFailure(context, error, invocation.command.name)
	}
}

// The whole process of an executable in `bin/`, unless a shell asks. See `start`.
export async function main(programName: string): Promise<void> {
	catchEverything()

	try {
		process.exitCode = await run(process.argv.slice(2), programName)
	} catch (error) {
		endWith(error)
	}
}
