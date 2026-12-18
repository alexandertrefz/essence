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
import { crashesOf, printCrashes } from "./crash"
import {
	endingOf,
	renderEnding,
	renderNotStarted,
	startProgram,
} from "./execute"
import { readKeys } from "./keyInput"
import { renderChangeLine, renderWatchLine, verdicts } from "./report"
import { createWatchDisplay, timestamp } from "./watchDisplay"
import {
	createDependentsIndex,
	createPendingWork,
	createSourceWatcher,
	type Reach,
} from "./watcher"
import { buildResult, createSessionRecord } from "./watchState"

// How long quitting waits for the program to end, in milliseconds. One that cleans
// up for longer is left to it.
const PROGRAM_END_LIMIT = 2000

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

			context.github?.hold()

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
	let pending = createPendingWork()
	let building = false
	// Aborted when the session ends, which ends the progress of a running build too.
	let ended = new AbortController()

	let dependents = createDependentsIndex()
	let session = createSessionRecord()
	let display = createWatchDisplay(context, {
		command: "watch",
		words: verdicts.build,
		again: "rebuild",
		log,
	})

	// A running program writes to the same screen and would write over a pinned line,
	// so the status is then a line of the log.
	let showStatus = (): void => {
		if (programs.isRunning) {
			display.logStatus()
		} else {
			display.show()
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
		session.record(result.outcomes)
		display.record(buildResult(session.state()))

		let program = programOf(result)

		if (program === null) {
			showStatus()

			return
		}

		programs.stop()
		display.logStatus()
		log("")
		programs.start(program, onProgramEnd)
	}

	// `changed` is empty for the `r` key, which rebuilds without a save.
	let rebuild = async ({ entries, changed }: Reach) => {
		if (building) {
			pending.add({ entries, changed })

			return
		}

		building = true

		if (context.options.clear) {
			display.clear(logStream)
		}

		// Before the compile, so a slow one is explained while it runs.
		if (changed.length > 0 && !context.options.quiet) {
			log(renderChangeLine(changed, entries, context.report))
		}

		let result = await compile(entries)

		recordGraphs(result)
		await watchGraph()

		// The session may have ended in the meantime.
		if (ended.signal.aborted) {
			return
		}

		for (let outcome of result.outcomes) {
			printCountedDiagnostics(context, [outcome])
			log(renderWatchLine(outcome, context.report, timestamp()))
			printCrashes(context, crashesOf([outcome]), { print: log })
		}

		finish(result)

		building = false

		let next = pending.take()

		if (next !== null) {
			await rebuild(next)
		}
	}

	let watcher = createSourceWatcher({
		onChange: (changed) => {
			let reach = dependents.reachOf(changed)

			if (reach.entries.length > 0) {
				void rebuild(reach)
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

	printCompilationResult(context, initial, { print: log, isSession: true })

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
			display.end()
			await programs.ended()
			input.end()
		}

		let shutdown = async () => {
			if (ended.signal.aborted) {
				return
			}

			await release()
			await plan.dispatcher.dispose()
			resolve(EXIT_SUCCESS)
		}

		// With the status a shell reports for the signal, whatever fails on a terminal that
		// is gone.
		let stop = (signal: "SIGTERM" | "SIGHUP"): void => {
			void release().finally(() => {
				process.exit(128 + constants.signals[signal])
			})
		}

		let clear = (): void => {
			display.clear(logStream)
			display.sayReady()

			// The clear took the line that stood for it.
			if (programs.isRunning) {
				display.logStatus()
			}
		}

		let input = readKeys(context, {
			quit: () => {
				void shutdown()
			},
			hangUp: () => {
				stop("SIGHUP")
			},
			press: (key) => {
				if (ended.signal.aborted) {
					return
				}

				if (key === "r") {
					void rebuild({ entries: plan.inputFileNames, changed: [] })
				} else if (key === "c") {
					clear()
				}
			},
			suspend: () => {
				display.hide()
			},
			resume: () => {
				if (!programs.isRunning) {
					display.show()
				}
			},
		})

		process.on("SIGINT", () => {
			void shutdown()
		})

		for (let signal of ["SIGTERM", "SIGHUP"] as const) {
			process.on(signal, () => {
				stop(signal)
			})
		}

		// Last, so the first program finds the terminal in raw mode too. Otherwise the
		// keys would stop working once it ends.
		display.sayReady()
		finish(initial)
	})
}
