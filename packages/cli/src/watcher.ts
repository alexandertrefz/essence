import { watch as watchPath } from "node:fs"
import { stat } from "node:fs/promises"
import * as path from "node:path"

// The file watching that `esc watch` and `essence test --watch` share. See
// "Watching files" in DEVELOPMENT.md.

export const DEFAULT_DEBOUNCE = 60

// How often, in milliseconds, the signatures are read without an event.
export const DEFAULT_POLL = 500

// The same for everything in a project that no entry reaches. It only stands in for
// an event that got lost, and there may be thousands of places to read.
const PROJECT_POLL = 20_000

// How far the clock of a file system may lag behind, in milliseconds.
const CLOCK_STEP = 20

// Saved files, and the entries they reach.
export type Reach = { entries: Array<string>; changed: Array<string> }

// Every file of every entry's graph, and the entries a change to it reaches. A
// dependency is never rebuilt on its own, and a file two entries reach wakes both.
export type DependentsIndex = {
	record(entry: string, fileNames: Array<string>): void
	entriesFor(fileNames: Array<string>): Array<string>
	// The same, with the files that reach an entry. A file stays watched after its
	// last import is deleted.
	reachOf(fileNames: Array<string>): Reach
	files(): Array<string>
}

export function createDependentsIndex(): DependentsIndex {
	let dependents = new Map<string, Set<string>>()
	let entriesFor = (fileNames: Array<string>): Array<string> => {
		let entries = new Set<string>()

		for (let fileName of fileNames) {
			for (let entry of dependents.get(fileName) ?? []) {
				entries.add(entry)
			}
		}

		return [...entries]
	}

	return {
		record(entry: string, fileNames: Array<string>): void {
			// The entry leaves every set first, so a Module whose import was just deleted
			// stops waking it.
			for (let entries of dependents.values()) {
				entries.delete(entry)
			}

			for (let fileName of [path.resolve(entry), ...fileNames]) {
				let entries = dependents.get(fileName)

				if (entries === undefined) {
					dependents.set(fileName, new Set([entry]))
				} else {
					entries.add(entry)
				}
			}

			for (let [fileName, entries] of dependents) {
				if (entries.size === 0) {
					dependents.delete(fileName)
				}
			}
		},
		entriesFor,
		reachOf: (fileNames) => ({
			entries: entriesFor(fileNames),
			changed: fileNames.filter((fileName) => dependents.has(fileName)),
		}),
		files: () => [...dependents.keys()],
	}
}

// What was asked for while a run was going on, kept until it ends.
export type PendingWork = {
	add(work: Reach): void
	// Everything so far, which is then no longer pending. Null for nothing.
	take(): Reach | null
}

export function createPendingWork(): PendingWork {
	let entries = new Set<string>()
	let changed = new Set<string>()

	return {
		add(work) {
			entries = new Set([...entries, ...work.entries])
			changed = new Set([...changed, ...work.changed])
		},
		take() {
			if (entries.size === 0) {
				return null
			}

			let work = { entries: [...entries], changed: [...changed] }

			entries = new Set()
			changed = new Set()

			return work
		},
	}
}

export type SourceWatcher = {
	// Adds files to the watched set, since an import written during a session can
	// bring a new directory. Everything in `project` is watched as well, and the
	// answer says whether any of it changed while the project was searched.
	watch(fileNames: Array<string>, project?: WatchedProject): Promise<boolean>
	// What is being watched.
	files(): Array<string>
	close(): void
}

// What a search of a project looked at, where a new source may appear.
export type WatchedProject = {
	// The directories the search started in.
	roots: Array<string>
	directories: Array<string>
	files: Array<string>
	// When the search began, in milliseconds since the epoch.
	since: number
}

type SourceWatcherOptions = {
	onChange: (changed: Array<string>) => void
	// A watched directory gained or lost something, which is how a new file looks. A
	// session watching a project searches again.
	onActivity?: () => void
	onError?: (directory: string, error: unknown) => void
	debounce?: number
	// The timers' intervals in milliseconds; `DEFAULT_POLL` and `PROJECT_POLL` when
	// absent, zero for none.
	poll?: number
	projectPoll?: number
	// Whether one watcher reports everything under a root. See "Watching files" in
	// DEVELOPMENT.md.
	recursive?: boolean
	// How a directory watcher is made, `fs.watch` when absent. A spec passes a silent
	// one to prove the timer alone.
	watchDirectory?: (
		directory: string,
		options: { recursive: boolean },
		listener: (event: string, name: string | null) => void,
	) => DirectoryWatcher
}

// What `fs.watch` answers with, as far as this file reads it.
type DirectoryWatcher = {
	close(): void
	on(event: "error", listener: (error: unknown) => void): unknown
}

const MISSING = "missing"

async function signature(fileName: string): Promise<string> {
	try {
		let info = await stat(fileName)

		return `${info.mtimeMs}:${info.size}`
	} catch {
		return MISSING
	}
}

function isInside(directory: string, root: string): boolean {
	return directory === root || directory.startsWith(`${root}${path.sep}`)
}

export function createSourceWatcher(
	options: SourceWatcherOptions,
): SourceWatcher {
	let debounce = options.debounce ?? DEFAULT_DEBOUNCE
	let recursive =
		options.recursive ??
		(process.platform === "darwin" || process.platform === "win32")
	let watchDirectory = options.watchDirectory ?? watchPath
	// Of everything watched, and the files by their directory.
	let signatures = new Map<string, string>()
	let directorySignatures = new Map<string, string>()
	let filesIn = new Map<string, Array<string>>()
	// What the short timer reads, and all that `files` answers.
	let watched = new Set<string>()
	let watchers = new Map<string, DirectoryWatcher>()
	// The roots that one watcher reports whole.
	let trees = new Set<string>()
	// Only the timers read these.
	let unwatchable = new Set<string>()
	let pending = new Set<string>()
	// Whether a directory has moved since the last report.
	let hasMoved = false
	let timer: ReturnType<typeof setTimeout> | null = null
	let tickers: Array<ReturnType<typeof setInterval>> = []
	let reading: Promise<void> = Promise.resolve()
	let closed = false

	let report = (): void => {
		let batch = [...pending]
		let appeared = hasMoved

		pending.clear()
		hasMoved = false

		if (closed) {
			return
		}

		if (batch.length > 0) {
			options.onChange(batch)
		}

		if (appeared) {
			options.onActivity?.()
		}
	}

	let readSignatures = async (
		fileNames: Iterable<string>,
		directories: Iterable<string>,
	): Promise<void> => {
		let hasChanged = false

		let files = [...fileNames]
		let read = Promise.all(files.map(signature))

		await Promise.all([
			read,
			...[...directories].map(async (directory) => {
				let current = await signature(directory)

				if (directorySignatures.get(directory) === current) {
					return
				}

				directorySignatures.set(directory, current)

				// Its watcher does not see a directory that takes its place.
				if (current === MISSING) {
					watchers.get(directory)?.close()
					watchers.delete(directory)
					trees.delete(directory)

					return
				}

				hasMoved = true
				hasChanged = true
			}),
		])

		// In the order of the files, and not in the one that the disk answered in, since a
		// report names them.
		for (let [index, current] of (await read).entries()) {
			let fileName = files[index]!

			if (current !== MISSING && signatures.get(fileName) !== current) {
				signatures.set(fileName, current)
				pending.add(fileName)
				hasChanged = true
			}
		}

		if (hasChanged) {
			if (timer !== null) {
				clearTimeout(timer)
			}

			timer = setTimeout(settle, debounce)
		}
	}

	// A save is more than one step, and a read can fall between two of them. No event has
	// to follow the last one. So what is about to be reported is read once more, and
	// whatever moved again waits again.
	let settle = (): void => {
		timer = null
		reading = reading.then(async () => {
			await readSignatures(pending, [])

			if (timer === null) {
				report()
			}
		})
	}

	// Reads run one after another, so an event and a tick together never report one
	// save twice.
	let check = (
		fileNames: Iterable<string>,
		directories: Iterable<string>,
	): void => {
		reading = reading.then(() => readSignatures(fileNames, directories))
	}

	// An event only says where to look. Most of those under a root are about places
	// that nothing is watched in, such as `node_modules`.
	let checkPlace = (place: string): void => {
		let near = [place, path.dirname(place)].filter((directory) =>
			directorySignatures.has(directory),
		)

		if (near.length > 0) {
			check(
				near.flatMap((directory) => filesIn.get(directory) ?? []),
				near,
			)
		}
	}

	let startWatcher = (directory: string, isTree: boolean): void => {
		let fail = (error: unknown): void => {
			options.onError?.(directory, error)
		}

		try {
			let watcher = watchDirectory(
				directory,
				{ recursive: isTree },
				(_, name) => {
					checkPlace(
						isTree && name !== null
							? path.join(directory, name)
							: directory,
					)
				},
			)

			// A watcher can fail after it starts, when its directory goes or handles run out.
			// An unheard "error" event would crash the session, so it goes to `onError`.
			watcher.on("error", fail)
			watchers.set(directory, watcher)

			if (isTree) {
				trees.add(directory)
			}
		} catch (error) {
			unwatchable.add(directory)
			fail(error)
		}
	}

	let needsWatcher = (directory: string): boolean =>
		!watchers.has(directory) &&
		!unwatchable.has(directory) &&
		directorySignatures.get(directory) !== MISSING &&
		![...trees].some((root) => isInside(directory, root))

	// The timers keep the process alive until the watcher is closed. A directory watcher
	// ends with its directory, and Bun keeps a core busy while a top-level `await` waits
	// and nothing else does.
	let startTimers = (): void => {
		let start = (interval: number, read: () => void): void => {
			if (interval > 0) {
				tickers.push(setInterval(read, interval))
			}
		}

		start(options.poll ?? DEFAULT_POLL, () => {
			check(
				watched,
				new Set([...watched].map((each) => path.dirname(each))),
			)
		})
		start(options.projectPoll ?? PROJECT_POLL, () => {
			check(signatures.keys(), directorySignatures.keys())
		})
	}

	// Takes the first signature of every place that is new. It is taken before a
	// watcher exists, so anything landing in between is a change the timer finds.
	let addPlaces = async (
		places: Iterable<string>,
		known: Map<string, string>,
	): Promise<Array<string>> => {
		let added = [...new Set(places)].filter((place) => !known.has(place))
		let found = await Promise.all(added.map(signature))

		return added.filter((place, index) => {
			let isNew = !known.has(place)

			if (isNew) {
				known.set(place, found[index]!)
			}

			return isNew
		})
	}

	let movedSince = (signature: string | undefined, since: number): boolean =>
		Number.parseFloat(signature ?? "") >= since - CLOCK_STEP

	return {
		async watch(fileNames, project): Promise<boolean> {
			for (let fileName of fileNames) {
				watched.add(path.resolve(fileName))
			}

			let files = await addPlaces(
				[...watched, ...(project?.files ?? [])],
				signatures,
			)

			for (let fileName of files) {
				let directory = path.dirname(fileName)
				let beside = filesIn.get(directory)

				if (beside === undefined) {
					filesIn.set(directory, [fileName])
				} else {
					beside.push(fileName)
				}
			}

			let directories = await addPlaces(
				[
					...files.map((fileName) => path.dirname(fileName)),
					...(project?.directories ?? []),
				],
				directorySignatures,
			)

			// A watcher made after `close` would keep the process alive.
			if (closed) {
				return false
			}

			for (let root of recursive ? (project?.roots ?? []) : []) {
				if (needsWatcher(root)) {
					startWatcher(root, true)
				}
			}

			for (let directory of directorySignatures.keys()) {
				if (needsWatcher(directory)) {
					startWatcher(directory, false)
				}
			}

			if (tickers.length === 0 && watchers.size > 0) {
				startTimers()
			}

			return (
				project !== undefined &&
				(files.some((file) =>
					movedSince(signatures.get(file), project.since),
				) ||
					directories.some((directory) =>
						movedSince(
							directorySignatures.get(directory),
							project.since,
						),
					))
			)
		},
		files: () => [...watched],
		close(): void {
			closed = true

			if (timer !== null) {
				clearTimeout(timer)
				timer = null
			}

			for (let ticker of tickers) {
				clearInterval(ticker)
			}

			for (let watcher of watchers.values()) {
				watcher.close()
			}

			watchers.clear()
		},
	}
}
