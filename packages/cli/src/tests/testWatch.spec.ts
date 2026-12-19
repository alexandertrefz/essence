import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { TestEvent } from "@essence-lang/runtime/Testing"

import { createDependentsIndex, createSourceWatcher } from "../watcher"

// The live half of `essence test`. The affected set and the file watching are
// unit tested. The session runs as a child process, since a watch never returns.

const essence = fileURLToPath(
	new URL("../../bin/essence", import.meta.url).href,
)
const endWithRunner = fileURLToPath(import.meta.resolve("./endWithRunner"))

let bundleCache = mkdtempSync(path.join(tmpdir(), "essence-watch-cache-"))
// A watch session reads no result cache, but its children inherit this
// environment, so the variable points somewhere harmless.
let resultCache = mkdtempSync(path.join(tmpdir(), "essence-watch-results-"))
let previousCache: string | undefined
let previousResults: string | undefined

beforeAll(() => {
	previousCache = process.env.ESSENCE_CLI_CACHE
	previousResults = process.env.ESSENCE_RESULTS_CACHE
	process.env.ESSENCE_CLI_CACHE = bundleCache
	process.env.ESSENCE_RESULTS_CACHE = resultCache
})

afterAll(() => {
	if (previousCache === undefined) {
		delete process.env.ESSENCE_CLI_CACHE
	} else {
		process.env.ESSENCE_CLI_CACHE = previousCache
	}

	if (previousResults === undefined) {
		delete process.env.ESSENCE_RESULTS_CACHE
	} else {
		process.env.ESSENCE_RESULTS_CACHE = previousResults
	}

	rmSync(bundleCache, { recursive: true, force: true })
	rmSync(resultCache, { recursive: true, force: true })
})

describe("The affected set", () => {
	it("wakes the entry a changed file sits in the graph of", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", ["/project/A.es", "/project/Lib.es"])
		dependents.record("/project/B.es", ["/project/B.es"])

		expect(dependents.entriesFor(["/project/Lib.es"])).toEqual([
			"/project/A.es",
		])
		expect(dependents.entriesFor(["/project/B.es"])).toEqual([
			"/project/B.es",
		])
	})

	it("wakes both entries a shared Module reaches", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", ["/project/A.es", "/project/Lib.es"])
		dependents.record("/project/B.es", ["/project/B.es", "/project/Lib.es"])

		expect(dependents.entriesFor(["/project/Lib.es"]).sort()).toEqual([
			"/project/A.es",
			"/project/B.es",
		])
	})

	it("says nothing about a file no entry reaches", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", ["/project/A.es"])

		expect(dependents.entriesFor(["/project/Elsewhere.es"])).toEqual([])
	})

	it("forgets a Module an import was deleted from", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", ["/project/A.es", "/project/Lib.es"])
		dependents.record("/project/A.es", ["/project/A.es"])

		expect(dependents.entriesFor(["/project/Lib.es"])).toEqual([])
	})

	it("keeps a Module the other entry still reaches", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", ["/project/A.es", "/project/Lib.es"])
		dependents.record("/project/B.es", ["/project/B.es", "/project/Lib.es"])
		dependents.record("/project/A.es", ["/project/A.es"])

		expect(dependents.entriesFor(["/project/Lib.es"])).toEqual([
			"/project/B.es",
		])
	})

	it("names the entry itself, resolved", () => {
		let dependents = createDependentsIndex()

		dependents.record("/project/A.es", [])

		expect(dependents.files()).toEqual(["/project/A.es"])
	})
})

// A report is waited for, never slept through: a busy machine delivers directory
// events late. The generous deadline is reached only when the watcher is wrong.
function arrival(): { arrived: Promise<void>; arrive: () => void } {
	let arrive = (): void => {}
	let arrived = new Promise<void>((resolve) => {
		arrive = resolve
	})

	return { arrived, arrive }
}

function within(
	deadline: number,
	arrived: Promise<void>,
	what: string,
): Promise<void> {
	return new Promise((resolve, reject) => {
		let timer = setTimeout(() => {
			reject(new Error(`${what} did not arrive within ${deadline} ms`))
		}, deadline)

		void arrived.then(() => {
			clearTimeout(timer)
			resolve()
		})
	})
}

// Under the per-test budget `scripts/testBudget.ts` sets. A deadline firing after
// the test timed out would surface as a second, unattributed error.
const DEADLINE = 4000

describe("The source watcher", () => {
	it("reports a file that changed and not the ones that did not", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let changed = path.join(directory, "Changed.es")
		let still = path.join(directory, "Still.es")

		writeFileSync(changed, "one")
		writeFileSync(still, "one")

		let seen: Array<Array<string>> = []
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 10,
			onChange: (files) => {
				seen.push(files)
				arrive()
			},
		})

		try {
			await watcher.watch([changed, still])

			// The signature is `mtimeMs:size`, so the text changes length, in case the save
			// lands within one millisecond.
			writeFileSync(changed, "one and a half")

			await within(DEADLINE, arrived, "the change")

			// One more debounce window, so an unchanged file has every chance to be reported
			// wrongly. This wait can only fail a wrong watcher.
			await new Promise((resolve) => setTimeout(resolve, 50))

			expect(seen).toEqual([[changed]])
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// On Linux a save can touch the file once more after its text is written, and no
	// event says so. It is the same save, so it takes one run.
	it("reports a save once that moves the file again before the report", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let file = path.join(directory, "Saved.es")

		writeFileSync(file, "one")

		let notify = () => {}
		let seen: Array<Array<string>> = []
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 100,
			poll: 0,
			projectPoll: 0,
			onChange: (files) => {
				seen.push(files)
				arrive()
			},
			watchDirectory: (_, _options, listener) => {
				notify = () => listener("change", "Saved.es")

				return { close: () => {}, on: () => {} }
			},
		})

		try {
			await watcher.watch([file])
			utimesSync(file, 1000, 1000)
			notify()
			// This timer is due before the one that reports, so it also runs before it
			// on a busy machine.
			await new Promise((resolve) => setTimeout(resolve, 30))
			utimesSync(file, 2000, 2000)

			await within(DEADLINE, arrived, "the change")

			// This wait can only fail a wrong watcher.
			notify()
			await new Promise((resolve) => setTimeout(resolve, 150))

			expect(seen).toEqual([[file]])
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("reports activity where a file nobody watches appears", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watched = path.join(directory, "Watched.es")

		writeFileSync(watched, "one")

		let activity = 0
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 10,
			onChange: () => {},
			onActivity: () => {
				activity += 1
				arrive()
			},
		})

		try {
			await watcher.watch([watched])
			writeFileSync(path.join(directory, "New.es"), "two")

			await within(DEADLINE, arrived, "the activity")

			expect(activity).toBeGreaterThan(0)
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// The timer covers events the platform never delivers. A silent directory
	// watcher stands in for that, so these prove the timer alone. See "Watching files"
	// in DEVELOPMENT.md.
	const silent = (): { close(): void; on(): void } => ({
		close() {},
		on() {},
	})

	// One watcher for a whole project, or one for each of its directories.
	for (let recursive of [true, false]) {
		describe(`of a project, ${recursive ? "as one" : "by the directory"}`, () => {
			// A project with a directory that a search leaves out.
			async function inProject(
				body: (project: {
					root: string
					place: (...names: Array<string>) => string
					project: Parameters<
						ReturnType<typeof createSourceWatcher>["watch"]
					>[1] & {}
				}) => Promise<void>,
			): Promise<void> {
				let root = realpathSync(
					mkdtempSync(path.join(tmpdir(), "essence-watcher-")),
				)
				let place = (...names: Array<string>) =>
					path.join(root, ...names)

				mkdirSync(place("docs", "notes"), { recursive: true })
				mkdirSync(place("node_modules"))
				writeFileSync(place("docs", "Plain.es"), "one")

				try {
					await body({
						root,
						place,
						project: {
							roots: [root],
							directories: [
								root,
								place("docs"),
								place("docs", "notes"),
							],
							files: [place("docs", "Plain.es")],
							since: Date.now() + 60_000,
						},
					})
				} finally {
					rmSync(root, { recursive: true, force: true })
				}
			}

			it("sees a new file and a changed one, wherever they are", async () => {
				await inProject(async ({ place, project }) => {
					let appeared = arrival()
					let changed = arrival()
					let changes: Array<string> = []
					let watcher = createSourceWatcher({
						recursive,
						projectPoll: 200,
						onActivity: appeared.arrive,
						onChange: (fileNames) => {
							changes.push(...fileNames)
							changed.arrive()
						},
					})

					try {
						expect(await watcher.watch([], project)).toBe(false)
						writeFileSync(place("docs", "notes", "New.es"), "one")
						await within(DEADLINE, appeared.arrived, "the activity")
						writeFileSync(place("docs", "Plain.es"), "one and two")
						await within(DEADLINE, changed.arrived, "the change")
						expect(changes).toEqual([place("docs", "Plain.es")])
					} finally {
						watcher.close()
					}
				})
			})

			it("opens no more watchers than it needs", async () => {
				await inProject(async ({ root, project }) => {
					let opened: Array<[string, boolean]> = []
					let watcher = createSourceWatcher({
						recursive,
						onChange: () => {},
						watchDirectory: (directory, options) => {
							opened.push([directory, options.recursive])

							return { close: () => {}, on: () => {} }
						},
					})

					try {
						await watcher.watch([], project)
						await watcher.watch([], project)
						expect(opened).toEqual(
							recursive
								? [[root, true]]
								: expect.arrayContaining(
										project.directories.map((each) => [
											each,
											false,
										]),
									),
						)
						expect(opened).toHaveLength(
							recursive ? 1 : project.directories.length,
						)
					} finally {
						watcher.close()
					}
				})
			})
		})
	}

	it("reads nothing for an event about a place that is left out", async () => {
		let root = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-watcher-")),
		)
		let notify = (_event: string, _name: string | null) => {}
		let { arrived, arrive } = arrival()
		let reports = 0
		let watcher = createSourceWatcher({
			recursive: true,
			poll: 0,
			projectPoll: 0,
			onChange: () => {},
			onActivity: () => {
				reports += 1
				arrive()
			},
			watchDirectory: (_, _options, listener) => {
				notify = listener

				return { close: () => {}, on: () => {} }
			},
		})

		mkdirSync(path.join(root, "node_modules", "package"), {
			recursive: true,
		})

		try {
			await watcher.watch([], {
				roots: [root],
				directories: [root],
				files: [],
				since: Date.now() + 60_000,
			})
			writeFileSync(path.join(root, "New.es"), "one")
			notify("rename", path.join("node_modules", "package", "a.js"))
			// Reads run in order, so a report of the first would be here by then.
			notify("rename", "New.es")
			await within(DEADLINE, arrived, "the activity")
			expect(reports).toBe(1)
		} finally {
			watcher.close()
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("says that a project changed while it was searched", async () => {
		let root = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watcher = createSourceWatcher({ onChange: () => {} })
		let project = {
			roots: [root],
			directories: [root],
			files: [],
			since: Date.now(),
		}

		writeFileSync(path.join(root, "New.es"), "one")

		try {
			expect(await watcher.watch([], project)).toBe(true)
			// It is known by now, so the watchers tell of the next change.
			expect(await watcher.watch([], project)).toBe(false)
		} finally {
			watcher.close()
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("reports activity for a file that appears together with a change", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watched = path.join(directory, "Watched.es")
		let { arrived, arrive } = arrival()
		let changes: Array<string> = []
		let watcher = createSourceWatcher({
			onChange: (changed) => {
				changes.push(...changed)
			},
			onActivity: arrive,
			// The timer alone, which sees both at once.
			watchDirectory: () => ({ close: () => {}, on: () => {} }),
			poll: 20,
		})

		writeFileSync(watched, "one")

		try {
			await watcher.watch([watched])
			writeFileSync(watched, "one and two")
			writeFileSync(path.join(directory, "New.es"), "one")
			await within(DEADLINE, arrived, "the activity")
			expect(changes).toEqual([watched])
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("watches a directory again that was deleted and made anew", async () => {
		let parent = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let directory = path.join(parent, "inner")
		let closed = arrival()
		let returned = arrival()
		let opened: Array<string> = []
		let watcher = createSourceWatcher({
			onChange: () => {},
			onActivity: returned.arrive,
			recursive: false,
			watchDirectory: (name) => {
				opened.push(name)

				return { close: closed.arrive, on: () => {} }
			},
			poll: 20,
		})

		mkdirSync(directory)

		try {
			await watcher.watch([path.join(directory, "A.es")])
			rmSync(directory, { recursive: true })
			await within(DEADLINE, closed.arrived, "the end of the watcher")
			mkdirSync(directory)
			await within(DEADLINE, returned.arrived, "the activity")
			await watcher.watch([])
			expect(opened).toEqual([directory, directory])
		} finally {
			watcher.close()
			rmSync(parent, { recursive: true, force: true })
		}
	})

	it("starts no directory watcher once it is closed", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let started = 0
		let watcher = createSourceWatcher({
			onChange: () => {},
			watchDirectory: () => {
				started += 1

				return silent()
			},
		})

		try {
			// It reads signatures first, so the close lands before it has a watcher.
			let watching = watcher.watch([path.join(directory, "Watched.es")])

			watcher.close()
			await watching

			expect(started).toBe(0)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("finds a change its directory watcher never reported", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let changed = path.join(directory, "Changed.es")

		writeFileSync(changed, "one")

		let seen: Array<Array<string>> = []
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 10,
			poll: 50,
			watchDirectory: silent,
			onChange: (files) => {
				seen.push(files)
				arrive()
			},
		})

		try {
			await watcher.watch([changed])
			writeFileSync(changed, "one and a half")

			await within(DEADLINE, arrived, "the change")

			expect(seen).toEqual([[changed]])
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// The disk answers in any order, and a report names the files.
	it("reports files that changed together in the order they are watched", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let files = Array.from({ length: 200 }, (_, index) =>
			path.join(directory, `File${index}.es`),
		)
		let write = (text: string) =>
			files.forEach((file) => writeFileSync(file, text))

		write("one")

		let seen: Array<Array<string>> = []
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 10,
			poll: 50,
			watchDirectory: silent,
			onChange: (changed) => {
				seen.push(changed)
				arrive()
			},
		})

		try {
			await watcher.watch(files)
			// All before the next tick, since nothing is awaited in between.
			write("one and a half")
			await within(DEADLINE, arrived, "the change")

			expect(seen).toEqual([files])
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("finds a file that appeared without its directory watcher saying so", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watched = path.join(directory, "Watched.es")

		writeFileSync(watched, "one")

		let activity = 0
		let { arrived, arrive } = arrival()
		let watcher = createSourceWatcher({
			debounce: 10,
			poll: 50,
			watchDirectory: silent,
			onChange: () => {},
			onActivity: () => {
				activity += 1
				arrive()
			},
		})

		try {
			await watcher.watch([watched])
			writeFileSync(path.join(directory, "New.es"), "two")

			await within(DEADLINE, arrived, "the activity")

			expect(activity).toBeGreaterThan(0)
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// An idle tick reports nothing, or a session would rebuild forever.
	it("says nothing from a tick where nothing changed", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watched = path.join(directory, "Watched.es")

		writeFileSync(watched, "one")

		let activity = 0
		let watcher = createSourceWatcher({
			debounce: 10,
			poll: 20,
			watchDirectory: silent,
			onChange: () => {},
			onActivity: () => {
				activity += 1
			},
		})

		try {
			await watcher.watch([watched])

			await new Promise((resolve) => setTimeout(resolve, 200))

			expect(activity).toBe(0)
		} finally {
			watcher.close()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// The timer closes with the watchers; `poll` is short, so a tick outliving
	// `close` is caught within the wait.
	it("says nothing once it is closed", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watcher-"))
		let watched = path.join(directory, "Watched.es")

		writeFileSync(watched, "one")

		let seen = 0
		let watcher = createSourceWatcher({
			debounce: 10,
			poll: 20,
			onChange: () => {
				seen += 1
			},
		})

		try {
			await watcher.watch([watched])
			watcher.close()
			writeFileSync(watched, "one and a half")

			await new Promise((resolve) => setTimeout(resolve, 300))

			expect(seen).toBe(0)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
})

// One session as a child process, with `--json` so its runs are readable.
// Assertions wait for a number of completed runs, never for a length of time.
type Session = {
	pid: number
	runs: () => Array<Array<TestEvent>>
	waitForRuns: (count: number) => Promise<Array<Array<TestEvent>>>
	waitForEvent: (kind: TestEvent["kind"]) => Promise<boolean>
	// Awaited, so no session outlives its test and keeps compiling. One the signal
	// does not end in time is killed, and answers null.
	stop: (signal?: NodeJS.Signals) => Promise<number | null>
}

function startSession(
	directory: string,
	extra: Array<string> = [],
	environment: Record<string, string> = {},
): Session {
	let child = Bun.spawn(
		[
			process.execPath,
			"--preload",
			endWithRunner,
			essence,
			"test",
			directory,
			"--watch",
			"--json",
			"--jobs",
			"1",
			"--color",
			"never",
			...extra,
		],
		{
			cwd: directory,
			env: { ...process.env, ...environment },
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	let complete: Array<Array<TestEvent>> = []
	let current: Array<TestEvent> = []
	let buffered = ""
	let reader = child.stdout.getReader()

	void (async () => {
		while (true) {
			let { done, value } = await reader.read()

			if (done) {
				return
			}

			buffered += new TextDecoder().decode(value)

			let lines = buffered.split("\n")

			buffered = lines.pop() ?? ""

			for (let line of lines) {
				if (line.trim() === "") {
					continue
				}

				let event = JSON.parse(line) as TestEvent

				current.push(event)

				if (event.kind === "run-end") {
					complete.push(current)
					current = []
				}
			}
		}
	})()

	let seen = (kind: TestEvent["kind"]) =>
		[...complete.flat(), ...current].some((event) => event.kind === kind)

	return {
		pid: child.pid,
		runs: () => complete,
		async waitForRuns(count: number): Promise<Array<Array<TestEvent>>> {
			let deadline = Date.now() + 30_000

			while (complete.length < count && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 25))
			}

			return complete
		},
		async waitForEvent(kind: TestEvent["kind"]): Promise<boolean> {
			let deadline = Date.now() + 30_000

			while (!seen(kind) && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 25))
			}

			return seen(kind)
		},
		async stop(signal: NodeJS.Signals = "SIGTERM"): Promise<number | null> {
			child.kill(signal)

			// `exited` rather than `exitCode`, which is null for a process a signal ended.
			let code = await Promise.race([
				child.exited,
				new Promise<null>((resolve) =>
					setTimeout(() => resolve(null), 10_000),
				),
			])

			if (code === null) {
				child.kill("SIGKILL")
				await child.exited
			}

			return code
		},
	}
}

function namesOf(events: Array<TestEvent>): Array<string> {
	return events.flatMap((event) =>
		event.kind === "test-start" ? [event.name] : [],
	)
}

describe("essence test --watch", () => {
	const library = [
		"implementation {",
		"\tfunction double(_ value: Integer) -> Integer {",
		"\t\t<- value::multiply(with 2)",
		"\t}",
		"}",
		"",
		"export {",
		"\tdouble",
		"}",
		"",
	].join("\n")

	const reader = [
		"import {",
		'	from "./Library.es" { double }',
		"}",
		"",
		"tests {",
		'\ttest "doubles" {',
		"\t\texpect double(2)::is(4)",
		"\t}",
		"}",
		"",
	].join("\n")

	const other = [
		"tests {",
		'\ttest "adds" {',
		"\t\texpect 2::add(2)::is(4)",
		"\t}",
		"}",
		"",
	].join("\n")

	// It ends by itself after a while, so that a session whose test was killed does not
	// keep a core busy forever.
	const spinning = [
		"implementation {",
		"\tfunction spin(_ value: Integer) -> Integer {",
		"\t\tif value::isGreaterThan(60_000_000_000) {",
		"\t\t\t<- value",
		"\t\t}",
		"",
		"\t\t<- spin(value::add(1))",
		"\t}",
		"}",
		"",
		"tests {",
		'\ttest "spins" {',
		"\t\texpect spin(1)::is(4)",
		"\t}",
		"}",
		"",
	].join("\n")

	const reader2 = [
		"tests {",
		'\ttest "subtracts" {',
		"\t\texpect 4::subtract(2)::is(2)",
		"\t}",
		"}",
		"",
	].join("\n")

	async function withProject<Value>(
		files: Record<string, string>,
		body: (directory: string) => Promise<Value>,
	): Promise<Value> {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-watch-"))

		try {
			for (let [fileName, source] of Object.entries(files)) {
				let filePath = path.join(directory, fileName)

				mkdirSync(path.dirname(filePath), { recursive: true })
				writeFileSync(filePath, source)
			}

			return await body(directory)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}

	it("runs everything once, then re-runs only what a change reached", async () => {
		await withProject(
			{
				"Library.es": library,
				"Reader.tests.es": reader,
				"Other.tests.es": other,
			},
			async (directory) => {
				let session = startSession(directory)

				try {
					let [first] = await session.waitForRuns(1)

					expect(first).toBeDefined()
					expect(namesOf(first!).sort()).toEqual(["adds", "doubles"])

					// A Module only the reader imports, so only the reader's test reruns.
					writeFileSync(
						path.join(directory, "Library.es"),
						library.replace("with 2", "with 2 "),
					)

					let runs = await session.waitForRuns(2)

					expect(runs).toHaveLength(2)
					expect(namesOf(runs[1]!)).toEqual(["doubles"])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	it("compares the suites that hold one benchmark", async () => {
		let held = (suite: string) =>
			`\tsuite "${suite}" {\n\t\tbenchmark "adding" {\n\t\t\texpect 2::is(2)\n\t\t}\n\t}\n`

		await withProject(
			{ "Adding.tests.es": `tests {\n${held("A")}\n${held("B")}}\n` },
			async (directory) => {
				let session = startSession(directory, ["--bench"])

				try {
					let [first = []] = await session.waitForRuns(1)

					expect(first.slice(-2)).toMatchObject([
						{ kind: "benchmark-comparison", name: "adding" },
						{ kind: "run-end", passed: 2 },
					])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	it("keeps the stream going and reports a test that started failing", async () => {
		await withProject({ "Other.tests.es": other }, async (directory) => {
			let session = startSession(directory)

			try {
				await session.waitForRuns(1)

				writeFileSync(
					path.join(directory, "Other.tests.es"),
					other.replace("::is(4)", "::is(5)"),
				)

				let runs = await session.waitForRuns(2)

				expect(runs).toHaveLength(2)
				expect(
					runs[1]!.some((event) => event.kind === "test-fail"),
				).toBe(true)
				expect(runs[1]!.at(-1)).toMatchObject({
					kind: "run-end",
					failed: 1,
				})
			} finally {
				await session.stop()
			}
		})
	}, 60_000)

	it("counts no test of a file that stopped compiling", async () => {
		await withProject(
			{ "Other.tests.es": other, "More.tests.es": reader2 },
			async (directory) => {
				let session = startSession(directory)

				try {
					await session.waitForRuns(1)

					writeFileSync(
						path.join(directory, "Other.tests.es"),
						other.replace("2::add(2)", "missing"),
					)

					let runs = await session.waitForRuns(2)

					expect(runs[0]!.at(-1)).toMatchObject({ passed: 2 })
					// Neither run again from its last bundle, nor in the totals.
					expect(namesOf(runs[1]!)).toEqual([])
					expect(runs[1]![1]).toMatchObject({
						kind: "not-compiled",
						entry: expect.stringMatching(/Other\.tests\.es$/),
						diagnostics: [{ severity: "error", line: 3 }],
					})
					expect(runs[1]!.at(-1)).toMatchObject({
						kind: "run-end",
						passed: 1,
						failed: 0,
						notCompiled: 1,
					})

					// A run of the other file says that this one is still broken.
					writeFileSync(
						path.join(directory, "More.tests.es"),
						`${reader2}\n`,
					)

					runs = await session.waitForRuns(3)

					expect(runs[2]!.map(({ kind }) => kind)).toEqual([
						"run-start",
						"test-start",
						"expect",
						"test-pass",
						"run-end",
					])
					expect(runs[2]!.at(-1)).toMatchObject({ notCompiled: 1 })

					writeFileSync(path.join(directory, "Other.tests.es"), other)

					runs = await session.waitForRuns(4)

					expect(runs[3]!.at(-1)).toMatchObject({
						passed: 2,
						notCompiled: 0,
					})
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	// A focus silences every test of the run, across files, so a change in focus
	// reruns everything.
	it("re-runs everything when a focus appears", async () => {
		await withProject(
			{ "Other.tests.es": other, "More.tests.es": reader2 },
			async (directory) => {
				let session = startSession(directory)

				try {
					await session.waitForRuns(1)

					writeFileSync(
						path.join(directory, "Other.tests.es"),
						other.replace('"adds" {', '"adds" focused {'),
					)

					let runs = await session.waitForRuns(2)

					expect(runs).toHaveLength(2)
					expect(
						runs[1]!.filter(
							(event) => event.kind === "test-deselected",
						),
					).toHaveLength(1)
					expect(namesOf(runs[1]!)).toEqual(["adds"])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	// A watching coverage run carries only what each cycle reran, and an untouched
	// file's coverage stays in the report. A `Foo.tests.es` counts nothing itself:
	// coverage is about the implementation Modules its tests reach.
	it("counts only the files a cycle re-ran", async () => {
		const second = [
			"implementation {",
			"\tfunction triple(_ value: Integer) -> Integer {",
			"\t\t<- value::multiply(with 3)",
			"\t}",
			"}",
			"",
			"export {",
			"\ttriple",
			"}",
			"",
		].join("\n")
		const secondReader = [
			"import {",
			'\tfrom "./Second.es" { triple }',
			"}",
			"",
			"tests {",
			'\ttest "triples" {',
			"\t\texpect triple(2)::is(6)",
			"\t}",
			"}",
			"",
		].join("\n")

		await withProject(
			{
				"Library.es": library,
				"Reader.tests.es": reader,
				"Second.es": second,
				"Second.tests.es": secondReader,
			},
			async (directory) => {
				let session = startSession(directory, ["--coverage"])

				try {
					let [first] = await session.waitForRuns(1)
					let covered = (events: Array<TestEvent>) =>
						events.flatMap((event) =>
							event.kind === "coverage" && event.module !== null
								? [path.basename(event.module)]
								: [],
						)

					expect(covered(first!).sort()).toEqual([
						"Library.es",
						"Second.es",
					])

					writeFileSync(
						path.join(directory, "Second.tests.es"),
						secondReader.replace('"triples"', '"triples it"'),
					)

					let runs = await session.waitForRuns(2)

					expect(covered(runs[1]!)).toEqual(["Second.es"])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	// The kept results count too, so a cycle that runs one file is of the whole project.
	it("holds every cycle to the coverage minimum", async () => {
		let source = (called: string): string =>
			[
				"implementation {",
				"\tfunction half(_ value: Integer) -> Integer {",
				"\t\tif value::is(0) {",
				"\t\t\t<- 1",
				"\t\t}",
				"",
				"\t\t<- value",
				"\t}",
				"}",
				"",
				"tests {",
				'\ttest "halves" {',
				`\t\texpect ${called}::is(1)`,
				"\t}",
				"}",
				"",
			].join("\n")

		await withProject(
			{
				"essence.json": JSON.stringify({
					test: { coverage: { minimum: { lines: 60 } } },
				}),
				"Half.es": source("half(0)"),
				"Other.tests.es": other,
			},
			async (directory) => {
				let session = startSession(directory, ["--coverage"])

				try {
					await session.waitForRuns(1)
					writeFileSync(path.join(directory, "Half.es"), source("1"))
					await session.waitForRuns(2)
					writeFileSync(
						path.join(directory, "Other.tests.es"),
						other.replace('"adds"', '"adds it"'),
					)

					let runs = await session.waitForRuns(3)

					expect(
						runs.map((events) =>
							events.flatMap((event) =>
								event.kind === "coverage-total"
									? [event.result]
									: [],
							),
						),
					).toEqual([["met"], ["short"], ["short"]])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	// Library.es has a test, Free.es none.
	it("follows the files that no test reaches", async () => {
		let free = library.replaceAll("double", "free")

		await withProject(
			{
				"Library.es": library,
				"Reader.tests.es": reader,
				"Free.es": free,
			},
			async (directory) => {
				let session = startSession(directory, ["--coverage"])
				let write = (name: string, source: string): void => {
					writeFileSync(path.join(directory, name), source)
				}

				try {
					await session.waitForRuns(1)
					// One more line in it.
					write(
						"Free.es",
						free.replace(
							"\t\t<-",
							"\t\tconstant two = 2\n\n\t\t<-",
						),
					)
					await session.waitForRuns(2)
					write("Late.es", library)
					await session.waitForRuns(3)
					// The first test of a file that had none.
					write(
						"Free.tests.es",
						reader
							.replaceAll("Library", "Free")
							.replaceAll("double", "free"),
					)
					await session.waitForRuns(4)
					rmSync(path.join(directory, "Late.es"))

					let runs = await session.waitForRuns(5)

					expect(
						runs.map((events) =>
							events.flatMap((event) =>
								event.kind === "coverage" &&
								event.module !== null &&
								event.untested === true
									? [path.basename(event.module)]
									: [],
							),
						),
					).toEqual([["Free.es"], ["Free.es"], ["Late.es"], [], []])
					expect(
						runs.map((events) =>
							events.flatMap((event) =>
								event.kind === "coverage-total"
									? [[event.lines.covered, event.lines.total]]
									: [],
							),
						),
					).toEqual([
						[[1, 2]],
						[[1, 3]],
						[[1, 4]],
						[[3, 4]],
						[[3, 3]],
					])
				} finally {
					await session.stop()
				}
			},
		)
	}, 60_000)

	it("picks up a tests file written while it watches", async () => {
		await withProject({ "Other.tests.es": other }, async (directory) => {
			let session = startSession(directory)

			try {
				await session.waitForRuns(1)

				writeFileSync(
					path.join(directory, "Late.tests.es"),
					other.replace('"adds"', '"adds late"'),
				)

				let runs = await session.waitForRuns(2)

				expect(runs).toHaveLength(2)
				expect(namesOf(runs[1]!)).toEqual(["adds late"])
			} finally {
				await session.stop()
			}
		})
	}, 60_000)

	describe("in a project without tests", () => {
		// Writes what `write` does once the session has said that there are no tests,
		// and answers the names of the tests that then ran.
		async function firstTests(
			files: Record<string, string>,
			write: (directory: string) => void,
			extra: Array<string> = [],
		): Promise<Array<string>> {
			return withProject(files, async (directory) => {
				let session = startSession(directory, extra)

				try {
					let [first] = await session.waitForRuns(1)

					expect(first?.map((event) => event.kind)).toEqual([
						"run-start",
						"run-end",
					])
					write(directory)
					await session.waitForEvent("test-start")

					return namesOf((await session.waitForRuns(2)).flat())
				} finally {
					await session.stop()
				}
			})
		}

		it("runs the first tests file that appears", async () => {
			expect(
				await firstTests({}, (directory) => {
					writeFileSync(path.join(directory, "First.tests.es"), other)
				}),
			).toEqual(["adds"])
		}, 60_000)

		it("finds it in a directory that is new as well", async () => {
			expect(
				await firstTests({ "Library.es": library }, (directory) => {
					let nested = path.join(directory, "tests", "numbers")

					mkdirSync(nested, { recursive: true })
					writeFileSync(path.join(nested, "First.tests.es"), other)
				}),
			).toEqual(["adds"])
		}, 60_000)

		it("finds a `tests` block written into a file that had none", async () => {
			expect(
				await firstTests({ "src/Library.es": library }, (directory) => {
					writeFileSync(
						path.join(directory, "src", "Library.es"),
						`${library}\n${other}`,
					)
				}),
			).toEqual(["adds"])
		}, 60_000)

		it("starts again at none when the last tests file is deleted", async () => {
			await withProject({ "Only.tests.es": other }, async (directory) => {
				let session = startSession(directory)
				let only = path.join(directory, "Only.tests.es")

				try {
					await session.waitForRuns(1)
					rmSync(only)

					let runs = await session.waitForRuns(2)

					expect(runs[1]?.map((event) => event.kind)).toEqual([
						"run-start",
						"run-end",
					])
					mkdirSync(path.join(directory, "later"))
					writeFileSync(
						path.join(directory, "later", "Next.tests.es"),
						other.replace('"adds"', '"adds later"'),
					)

					expect(namesOf((await session.waitForRuns(3))[2]!)).toEqual(
						["adds later"],
					)
				} finally {
					await session.stop()
				}
			})
		}, 60_000)
	})

	describe("in a project with tests", () => {
		// Starts with a test in `src` and does what `change` does. The answer is the
		// names of the tests that then run, up to the one that is waited for.
		async function testsAfter(
			files: Record<string, string>,
			change: (directory: string) => void,
			awaited: string,
		): Promise<Array<string>> {
			let project = { "src/Other.tests.es": other, ...files }

			return withProject(project, async (directory) => {
				let session = startSession(directory)

				try {
					await session.waitForRuns(1)
					change(directory)

					for (let count = 2; ; count += 1) {
						let runs = await session.waitForRuns(count)
						let names = namesOf(runs.slice(1).flat())

						if (names.includes(awaited) || runs.length < count) {
							return names
						}
					}
				} finally {
					await session.stop()
				}
			})
		}
		let named = (name: string) => other.replace('"adds"', `"${name}"`)
		let write = (source: string, ...place: Array<string>) => {
			mkdirSync(path.dirname(path.join(...place)), { recursive: true })
			writeFileSync(path.join(...place), source)
		}

		it("runs a new tests file in a directory that no test reaches", async () => {
			expect(
				await testsAfter(
					{ "docs/notes/Plain.es": library },
					(directory) => {
						write(
							named("adds late"),
							directory,
							"docs/notes/Late.tests.es",
						)
					},
					"adds late",
				),
			).toEqual(["adds late"])
		}, 60_000)

		it("finds a `tests` block written into a file that no test reaches", async () => {
			expect(
				await testsAfter(
					{ "lib/Library.es": library },
					(directory) => {
						write(
							`${library}\n${named("doubles")}`,
							directory,
							"lib/Library.es",
						)
					},
					"doubles",
				),
			).toEqual(["doubles"])
		}, 60_000)

		it("looks into no directory that the project leaves out", async () => {
			expect(
				await testsAfter(
					{
						"essence.json": '{ "exclude": ["generated"] }',
						"generated/Plain.es": library,
						"node_modules/package/Plain.es": library,
						"lib/Plain.es": library,
					},
					(directory) => {
						for (let place of [
							"generated",
							"node_modules/package",
							"lib",
						]) {
							write(
								named(`in ${place}`),
								directory,
								place,
								"New.tests.es",
							)
						}
					},
					"in lib",
				),
			).toEqual(["in lib"])
		}, 60_000)
	})

	// A session ends by signal as often as by keypress: SIGHUP from a closing
	// terminal, SIGTERM from a supervisor. It stages into this test's own directory.
	for (let [signal, status] of [
		["SIGTERM", 143],
		["SIGHUP", 129],
		["SIGINT", 130],
	] as const) {
		it(`removes its staging and exits ${status} when ${signal} ends it`, async () => {
			let temporary = mkdtempSync(
				path.join(tmpdir(), "essence-watch-temporary-"),
			)
			let staged = () =>
				readdirSync(temporary).filter((name) =>
					name.startsWith("essence-test-watch-"),
				)

			try {
				await withProject(
					{ "Other.tests.es": other },
					async (directory) => {
						let session = startSession(directory, [], {
							TMPDIR: temporary,
						})
						let runs = await session.waitForRuns(1)
						let during = staged()
						let code = await session.stop(signal)

						expect(runs).toHaveLength(1)
						expect(during).toHaveLength(1)
						expect(code).toBe(status)
						expect(staged()).toEqual([])
					},
				)
			} finally {
				rmSync(temporary, { recursive: true, force: true })
			}
		}, 60_000)
	}

	// The tests run on the session's own thread, and a handler waits for it.
	// So a test that never yields leaves a signal its default action, and the
	// next session sweeps what that leaves.
	it("stops on SIGTERM while a test spins, and the next session sweeps its staging", async () => {
		let temporary = mkdtempSync(
			path.join(tmpdir(), "essence-watch-temporary-"),
		)
		let staged = () =>
			readdirSync(temporary).filter((name) =>
				name.startsWith("essence-test-watch-"),
			)

		try {
			await withProject(
				{ "Spin.tests.es": spinning },
				async (directory) => {
					let session = startSession(directory, [], {
						TMPDIR: temporary,
					})
					let started = await session.waitForEvent("test-start")
					let code = await session.stop("SIGTERM")

					expect(started).toBe(true)
					expect(code).toBe(143)
					expect(staged()).toHaveLength(1)
				},
			)

			await withProject(
				{ "Other.tests.es": other },
				async (directory) => {
					let session = startSession(directory, [], {
						TMPDIR: temporary,
					})

					try {
						expect(await session.waitForRuns(1)).toHaveLength(1)
						expect(staged()).toEqual([
							expect.stringMatching(
								new RegExp(
									`^essence-test-watch-${session.pid}-`,
								),
							),
						])
					} finally {
						await session.stop()
					}
				},
			)
		} finally {
			rmSync(temporary, { recursive: true, force: true })
		}
	}, 60_000)
})
