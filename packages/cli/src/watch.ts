import type { ChildProcess } from "node:child_process"
import { constants } from "node:os"
import * as path from "node:path"

import { EXIT_SUCCESS } from "./actions"
import type { CommandSpec } from "./commands"
import {
	type CompilationResult,
	planCompilation,
	printCompilationResult,
	printCountedDiagnostics,
	runCompilation,
} from "./compile"
import type { CLIContext } from "./context"
import { startProgram } from "./execute"
import { createNotifier } from "./notifications"
import { renderChangeLine, renderWatchFooter, renderWatchLine } from "./report"
import { createTabTitle, watchTitle } from "./tabTitle"
import { clearScreen } from "./terminal"
import { createDependentsIndex, createSourceWatcher } from "./watcher"
import { createSessionRecord } from "./watchState"

const CTRL_C = "\u0003"

function timestamp(): string {
	let now = new Date()
	let pad = (value: number) => String(value).padStart(2, "0")

	return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(
		now.getSeconds(),
	)}`
}

export async function runWatch(
	context: CLIContext,
	command: CommandSpec,
	files: Array<string>,
	options: { emit: boolean },
): Promise<number> {
	let { capabilities, palette, terminal, theme } = context
	// A program it runs owns stdout, as under `execute`, so the log moves to stderr.
	let [logStream, log] = context.options.execute
		? [terminal.stderr, terminal.err]
		: [terminal.stdout, terminal.out]
	let plan = await planCompilation(context, command, files, {
		emit: options.emit,
	})

	let running: ChildProcess | null = null
	// What was asked for while a build ran: the entries, and the saved files behind
	// them.
	let pending = { entries: new Set<string>(), changed: new Set<string>() }
	let building = false
	let stopped = false

	let dependents = createDependentsIndex()
	let session = createSessionRecord()
	let title = createTabTitle(context)
	let notify = createNotifier(context)

	let showVerdict = (result: CompilationResult): void => {
		session.record(result.outcomes)

		let state = session.state()

		title.set(watchTitle(state, context))
		notify(state)
	}

	// One mistake in a shared file counts once, however many files import it.
	let compile = (
		inputFileNames: Array<string>,
		options: { report?: { heading: string | null } } = {},
	): Promise<CompilationResult> =>
		runCompilation(
			context,
			{ ...plan, inputFileNames },
			{ ...options, foldsFollowOn: true },
		)

	let recordGraphs = (result: CompilationResult): void => {
		for (let outcome of result.outcomes) {
			// A JavaScript file a Module imports from changes the bundle too.
			dependents.record(
				outcome.inputFileName,
				outcome.modules.flatMap((module) => [
					module.fileName,
					...(module.javascript?.keys() ?? []),
				]),
			)
		}
	}

	let watchedFiles = (): Array<string> => [
		...new Set([
			...plan.inputFileNames.map((fileName) => path.resolve(fileName)),
			...dependents.files(),
		]),
	]

	let stopProgram = () => {
		if (running !== null && running.exitCode === null) {
			running.kill()
		}

		running = null
	}

	let maybeExecute = (outputFileName: string | null) => {
		if (!context.options.execute || outputFileName === null) {
			return
		}

		stopProgram()
		log("")
		running = startProgram(outputFileName, [], context.options.sourcemap)
	}

	let footer = () => {
		log("")
		log(renderWatchFooter(context.report, "rebuild", capabilities.keys))
	}

	// `changed` is empty for the `r` key, which rebuilds without a save.
	let rebuild = async (
		targets: Array<string>,
		changed: Array<string> = [],
	) => {
		if (building) {
			for (let target of targets) {
				pending.entries.add(target)
			}

			for (let fileName of changed) {
				pending.changed.add(fileName)
			}

			return
		}

		building = true

		if (context.options.clear) {
			clearScreen(logStream)
		}

		// Before the compile, so a slow one is explained while it runs.
		if (changed.length > 0 && !context.options.quiet) {
			log(renderChangeLine(changed, targets, context.report))
		}

		let result = await compile(targets)

		// The session may have ended during the build.
		if (stopped) {
			return
		}

		recordGraphs(result)
		await watchGraph()

		for (let outcome of result.outcomes) {
			printCountedDiagnostics(context, outcome)
			log(renderWatchLine(outcome, context.report, timestamp()))
		}

		if (result.outcomes.length === 1 && result.outcomes[0].ok) {
			maybeExecute(result.outcomes[0].outputFileName)
		}

		showVerdict(result)
		footer()

		building = false

		if (pending.entries.size > 0) {
			let entries = [...pending.entries]
			let saved = [...pending.changed]

			pending.entries.clear()
			pending.changed.clear()

			await rebuild(entries, saved)
		}
	}

	let watcher = createSourceWatcher({
		onChange: (changed) => {
			// A file stays watched after its last import is deleted.
			let reaching = changed.filter(
				(fileName) => dependents.entriesFor([fileName]).length > 0,
			)

			if (reaching.length > 0) {
				void rebuild(dependents.entriesFor(reaching), reaching)
			}
		},
		onError: (directory, error) => {
			terminal.err(
				`  ${palette.lookHere(theme.symbols.warning)} ${palette.context(
					`Could not watch ${directory}: ${
						error instanceof Error ? error.message : String(error)
					}`,
				)}`,
			)
		},
	})

	// The watched set grows, since an import written during the session can bring a
	// new directory.
	async function watchGraph(): Promise<void> {
		await watcher.watch(watchedFiles())
	}

	log("")
	log(
		`  ${palette.strong(`${context.programName} watch`)} ${palette.chrome(theme.symbols.bullet)} ${palette.context(
			plan.inputFileNames.length === 1
				? plan.inputFileNames[0]
				: `${plan.inputFileNames.length} files`,
		)}`,
	)

	// It has no heading of its own, since the session has just printed one.
	let initial = await compile(plan.inputFileNames, {
		report: { heading: null },
	})

	printCompilationResult(context, initial, { print: log })

	// Before the footer says so, since a save made on reading it has to be seen.
	recordGraphs(initial)
	await watchGraph()

	if (initial.outcomes.length === 1 && initial.outcomes[0].ok) {
		maybeExecute(initial.outcomes[0].outputFileName)
	}

	showVerdict(initial)
	footer()

	return new Promise<number>((resolve) => {
		// What the session changed outside itself, undone at once.
		let release = () => {
			stopped = true
			watcher.close()
			stopProgram()
			restoreInput()
			title.restore()
		}

		let shutdown = async () => {
			if (stopped) {
				return
			}

			release()
			await plan.dispatcher.dispose()
			log("")
			resolve(EXIT_SUCCESS)
		}

		let onKey = (chunk: Buffer) => {
			let key = chunk.toString()

			if (key === "q" || key === CTRL_C) {
				void shutdown()

				return
			}

			if (key === "r") {
				void rebuild(plan.inputFileNames)

				return
			}

			if (key === "c") {
				clearScreen(logStream)
				footer()
			}
		}

		let restoreInput = () => {
			if (capabilities.keys) {
				process.stdin.setRawMode(false)
				process.stdin.pause()
			}

			process.stdin.off("data", onKey)
		}

		// Raw mode delivers single keypresses without return. It also delivers Ctrl+C as
		// data rather than as a signal, so `onKey` handles it.
		if (capabilities.keys) {
			process.stdin.setRawMode(true)
			process.stdin.resume()
			process.stdin.on("data", onKey)
		}

		process.on("SIGINT", () => {
			void shutdown()
		})

		// With the status a shell reports for the signal.
		for (let signal of ["SIGTERM", "SIGHUP"] as const) {
			process.on(signal, () => {
				release()
				process.exit(128 + constants.signals[signal])
			})
		}
	})
}
