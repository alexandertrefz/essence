import {
	EXIT_FAILURE,
	EXIT_SUCCESS,
	EXIT_USAGE,
	runBuild,
	runCheck,
	runRun,
} from "./actions"
import {
	type Invocation,
	parseArguments,
	readReportingOptions,
	UsageError,
} from "./args"
import { DEFAULT_PROGRAM_NAME, findCommand } from "./commands"
import { type CLIContext, createContext, version } from "./context"
import { renderCommandHelp, renderOverview, renderUsageLine } from "./help"
import { runInit } from "./init"
import { toJSONUsageError } from "./json"
import { printLong } from "./pager"
import {
	projectConfigurationFor,
	reportProjectSettings,
	resolveProjectOptions,
} from "./projectOptions"
import { runWatch } from "./watch"

function printUsageError(context: CLIContext, error: UsageError): void {
	let { palette, terminal, theme } = context

	if (context.options.json) {
		terminal.out(
			JSON.stringify(
				toJSONUsageError(error.message, {
					command: error.command?.name ?? context.programName,
					version: context.version,
				}),
				null,
				2,
			),
		)

		return
	}

	terminal.err("")
	terminal.err(`  ${palette.failed(theme.symbols.error)} ${error.message}`)

	if (error.suggestion !== null) {
		terminal.err(`  ${palette.context(error.suggestion)}`)
	}

	if (error.command !== null) {
		terminal.err("")
		terminal.err(renderUsageLine(error.command, context.help))
		terminal.err(
			`  ${palette.context("Help:")}  ${palette.typeable(
				`${context.programName} help ${error.command.name}`,
			)}`,
		)
	} else {
		terminal.err("")
		terminal.err(
			`  ${palette.context("Help:")}  ${palette.typeable(
				`${context.programName} help`,
			)}`,
		)
	}

	terminal.err("")
}

async function showHelp(
	context: CLIContext,
	invocation: Invocation,
): Promise<number> {
	// `esc help build` and `esc build --help` both land here. The explicit command
	// wins, else the argument to `help`.
	let command = invocation.commandWasExplicit ? invocation.command : undefined

	if (command?.name === "help") {
		let requested = invocation.files[0]

		command = requested === undefined ? undefined : findCommand(requested)

		if (requested !== undefined && command === undefined) {
			throw new UsageError(
				`Unknown command "${requested}".`,
				null,
				`Run "${context.programName} help" to see every command.`,
			)
		}
	}

	let title = `${context.programName} help`

	if (command === undefined) {
		await printLong(context, title, renderOverview(context.help))
	} else {
		await printLong(
			context,
			`${title} ${command.name}`,
			renderCommandHelp(command, context.help),
		)
	}

	return EXIT_SUCCESS
}

// The Formatter and the Language Server are imported where they are used, so
// `essence check` never loads them.
async function runFormat(
	context: CLIContext,
	rawArguments: Array<string>,
): Promise<number> {
	let { run: runFormatter } = await import("@essence-lang/formatter/cli")

	return runFormatter(rawArguments, {
		programName: `${context.programName} format`,
	})
}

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
		options: { tests?: boolean } = {},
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
	let { command, files, options, programArguments, rawArguments } = invocation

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

		case "dump": {
			// Imported where used, so no other command loads the emitter for it.
			let { runDump } = await import("./dump")

			return runDump(context, command, files)
		}

		case "init":
			return runInit(context, command)

		case "run":
			return runRun(context, command, files, programArguments)

		case "watch":
			return runWatch(context, command, files, { emit: true })

		case "test": {
			// Imported where used, so `esc check` never loads the test runtime or the
			// emitter. `--mutate` goes first because it refuses `--watch` itself, in
			// `runMutation`.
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
			return runFormat(context, rawArguments)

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
		)
	} catch (error) {
		// The arguments could not be used. `--json` and `--color` are read from them as
		// typed, so the error still looks the way the run asked for.
		let fallback = createContext(readReportingOptions(argv), programName)

		if (error instanceof UsageError) {
			printUsageError(fallback, error)

			return EXIT_USAGE
		}

		throw error
	}

	if (invocation.options.version) {
		context.terminal.out(version)

		return EXIT_SUCCESS
	}

	// A bare `esc` shows what it can do, since nothing is wrong, only missing.
	if (
		invocation.options.help ||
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
			printUsageError(context, error)

			return EXIT_USAGE
		}

		let { palette, terminal, theme } = context

		terminal.err("")
		terminal.err(
			`  ${palette.failed(theme.symbols.error)} ${palette.failed(
				"Internal Compiler Error",
			)}`,
		)
		terminal.err(
			`  ${palette.context(
				error instanceof Error ? error.message : String(error),
			)}`,
		)

		if (error instanceof Error && error.stack !== undefined) {
			terminal.err("")

			for (let line of error.stack.split("\n").slice(1)) {
				terminal.err(palette.chrome(line))
			}
		}

		terminal.err("")

		return EXIT_FAILURE
	}
}
