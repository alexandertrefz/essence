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
import {
	endingOf,
	renderEnding,
	renderNotStarted,
	startProgram,
} from "./execute"
import { truncate } from "./layout"
import { createNotifier } from "./notifications"
import {
	renderChangeLine,
	renderWatchFooter,
	renderWatchLine,
	renderWatchStatus,
} from "./report"
import { createTabTitle, watchTitle } from "./tabTitle"
import { clearScreen } from "./terminal"
import { createDependentsIndex, createSourceWatcher } from "./watcher"
import { createSessionRecord } from "./watchState"

const CTRL_C = "\u0003"

// How long quitting waits for the program to end, in milliseconds. One that cleans
// up for longer is left to it.
const PROGRAM_END_LIMIT = 2000

function timestamp(): string {
	let now = new Date()
	let pad = (value: number) => String(value).padStart(2, "0")

	return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(
		now.getSeconds(),
	)}`
}

type ProgramRunner = {
	readonly isRunning: boolean
	// `onEnd` gets the line that says how the program ended. It is for a program
	// that ends by itself, not one that was stopped.
	start(fileName: string, onEnd: (line: string) => void): void
	stop(): void
	// Resolves once every program has ended, one that was stopped among them.
	ended(): Promise<void>
}

// The program of `--execute`, of which one runs at a time.
function createProgramRunner(context: CLIContext): ProgramRunner {
	let running: ChildProcess | null = null
	let ends = new Map<ChildProcess, Promise<void>>()

	return {
		get isRunning() {
			return running !== null
		},
		start(fileName, onEnd) {
			let started = performance.now()
			let program = startProgram(fileName, [], context.options.sourcemap)
			let end = Promise.withResolvers<void>()
			let settle = (line: string): void => {
				ends.delete(program)
				end.resolve()

				if (running === program) {
					running = null
					onEnd(line)
				}
			}

			program.once("exit", (code, signal) => {
				settle(
					renderEnding(
						context,
						endingOf(code, signal),
						performance.now() - started,
					),
				)
			})
			program.once("error", (error) => {
				settle(renderNotStarted(context, error))
			})
			ends.set(program, end.promise)
			running = program
		},
		stop() {
			running?.kill()
			running = null
		},
		async ended() {
			let limit: ReturnType<typeof setTimeout> | undefined

			await Promise.race([
				Promise.all(ends.values()),
				new Promise((resolve) => {
					limit = setTimeout(resolve, PROGRAM_END_LIMIT)
				}),
			])
			clearTimeout(limit)
		},
	}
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

	let programs = createProgramRunner(context)
	// What was asked for while a build ran: the entries, and the saved files behind
	// them.
	let pending = { entries: new Set<string>(), changed: new Set<string>() }
	let building = false
	// Aborted when the session ends, which ends the progress of a running build too.
	let ended = new AbortController()
	// What the status line says, once there has been a build.
	let status: string | null = null

	let dependents = createDependentsIndex()
	let session = createSessionRecord()
	let title = createTabTitle(context)
	let notify = createNotifier(context)

	let recordVerdict = (result: CompilationResult): void => {
		session.record(result.outcomes)

		let state = session.state()

		status = renderWatchStatus(
			{ verdict: state.verdict, builtAt: timestamp() },
			context.report,
			capabilities.keys,
		)
		title.set(watchTitle(state, context))
		notify(state)
	}

	// Keeps the status under the log. A running program writes to the same screen and
	// would write over it, so it is then a line of the log.
	let showStatus = (): void => {
		if (
			status === null ||
			!capabilities.liveRegion ||
			ended.signal.aborted
		) {
			return
		}

		if (!programs.isRunning) {
			terminal.live.pin(["", truncate(status, terminal.width)])
		} else {
			logStatus(status)
		}
	}

	let logStatus = (line: string): void => {
		terminal.live.pin([])
		log("")
		log(line)
	}

	// A line is cut to the width the window had, so a resize draws it again.
	let onResize = (): void => {
		if (!programs.isRunning) {
			showStatus()
		}
	}

	// What a log that is not on a terminal gets instead, once: from here on a save is
	// seen.
	let sayReady = (): void => {
		if (!capabilities.liveRegion) {
			log(renderWatchFooter(context.report, "rebuild", capabilities.keys))
		}
	}

	// One mistake in a shared file counts once, however many files import it.
	let compile = (
		inputFileNames: Array<string>,
		options: { report?: { heading: string | null } } = {},
	): Promise<CompilationResult> =>
		runCompilation(
			context,
			{ ...plan, inputFileNames },
			{
				...options,
				foldsFollowOn: true,
				hidesProgress: programs.isRunning,
				signal: ended.signal,
			},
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

	// The program to run after a build: the output of one that compiled one entry.
	let programOf = ({ outcomes }: CompilationResult): string | null =>
		context.options.execute && outcomes.length === 1 && outcomes[0]!.ok
			? outcomes[0]!.outputFileName
			: null

	let onProgramEnd = (line: string): void => {
		// On a shared screen it may have ended in the middle of a line.
		if (capabilities.programFrame) {
			log("")
		}

		if (!context.options.quiet) {
			log(line)
		}

		showStatus()
	}

	// Ends a build. The status is printed before the program starts, so the program
	// never writes over it.
	let finish = (result: CompilationResult): void => {
		recordVerdict(result)

		let program = programOf(result)

		if (program === null) {
			showStatus()

			return
		}

		programs.stop()

		if (status !== null && capabilities.liveRegion) {
			logStatus(status)
		}

		log("")
		programs.start(program, onProgramEnd)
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
			terminal.live.hold(() => clearScreen(logStream))
		}

		// Before the compile, so a slow one is explained while it runs.
		if (changed.length > 0 && !context.options.quiet) {
			log(renderChangeLine(changed, targets, context.report))
		}

		let result = await compile(targets)

		recordGraphs(result)
		await watchGraph()

		// The session may have ended in the meantime.
		if (ended.signal.aborted) {
			return
		}

		for (let outcome of result.outcomes) {
			printCountedDiagnostics(context, outcome)
			log(renderWatchLine(outcome, context.report, timestamp()))
		}

		finish(result)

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

	// Before the session says that it is ready, since a save made on reading that has
	// to be seen.
	recordGraphs(initial)
	await watchGraph()

	return new Promise<number>((resolve) => {
		// What the session changed outside itself, undone. A program puts back the mode
		// it found the terminal in when it ends, so the input is restored after that.
		let release = async () => {
			ended.abort()
			watcher.close()
			programs.stop()
			terminal.stderr.off("resize", onResize)
			terminal.live.pin([])
			title.restore()
			await programs.ended()
			restoreInput()
		}

		let shutdown = async () => {
			if (ended.signal.aborted) {
				return
			}

			await release()
			await plan.dispatcher.dispose()
			resolve(EXIT_SUCCESS)
		}

		let onKey = (chunk: Buffer) => {
			let key = chunk.toString()

			if (ended.signal.aborted) {
				return
			}

			if (key === "q" || key === CTRL_C) {
				void shutdown()

				return
			}

			if (key === "r") {
				void rebuild(plan.inputFileNames)

				return
			}

			if (key === "c") {
				terminal.live.hold(() => clearScreen(logStream))

				sayReady()

				// The clear took the line that stood for it.
				if (programs.isRunning) {
					showStatus()
				}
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
				void release().finally(() => {
					process.exit(128 + constants.signals[signal])
				})
			})
		}

		// Last, so the first program finds the terminal in raw mode too. Otherwise the
		// keys would stop working once it ends.
		sayReady()
		finish(initial)
		terminal.stderr.on("resize", onResize)
	})
}
