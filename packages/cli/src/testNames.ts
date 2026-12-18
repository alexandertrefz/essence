import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import * as path from "node:path"

import {
	cacheDirectory,
	isCacheDisabled,
	writeAtomic,
} from "@essence-lang/compiler/cache"
import {
	nameOfKey,
	relativeKeyOf,
} from "@essence-lang/compiler/testing/identity"
import type { TestEvent } from "@essence-lang/runtime/Testing"

// The names and tags of a project's tests, as its last runs saw them. A shell asks for
// them while somebody types, so there is one small file for each project. The records of
// the result cache can not answer: a file with a failed test has none. See "Completing in
// a shell" in DEVELOPMENT.md.

const FORMAT = "essence-names-1"

const KEPT_PROJECTS = 256

// The suites and the name of a test as the source writes them, which a filter matches.
export type TestName = { steps: Array<string>; row: number | null }

export type EntryNames = { tests: Array<TestName>; tags: Array<string> }

type NamesFile = {
	format: string
	root: string
	entries: Record<string, EntryNames>
}

export type RanEntry = {
	entry: string
	events: Array<TestEvent>
	tags: Array<string>
}

function directoryOfNames(): string | null {
	return isCacheDisabled("results")
		? null
		: path.join(cacheDirectory("results"), "names")
}

function realPath(directory: string): string {
	try {
		return realpathSync(directory)
	} catch {
		return path.resolve(directory)
	}
}

function fileOf(directory: string, root: string): string {
	let name = createHash("sha256").update(root).digest("hex")

	return path.join(directory, `${name}.json`)
}

function readNames(directory: string, root: string): NamesFile["entries"] {
	try {
		let read = JSON.parse(
			readFileSync(fileOf(directory, root), "utf8"),
		) as NamesFile

		return read.format === FORMAT && read.root === root ? read.entries : {}
	} catch {
		return {}
	}
}

// What is known of a project's tests, without the files that are gone.
export function rememberedTestNames(projectRoot: string): Array<EntryNames> {
	let directory = directoryOfNames()

	return directory === null
		? []
		: Object.entries(readNames(directory, realPath(projectRoot))).flatMap(
				([entry, names]) => (existsSync(entry) ? [names] : []),
			)
}

function namesOf(events: Array<TestEvent>): Array<TestName> {
	return events.flatMap((event): Array<TestName> => {
		if (
			event.kind !== "test-start" &&
			event.kind !== "test-skip" &&
			event.kind !== "test-deselected"
		) {
			return []
		}

		let { id, row, suitePath } = event
		// The suites of a row end in the name of its table.
		let suites = row === null ? suitePath : suitePath.slice(0, -1)

		return [{ steps: [...suites, nameOfKey(relativeKeyOf(id), row)], row }]
	})
}

// Keeps the names that a run saw. `isWhole` says whether it ran the whole project, and
// `broken` names the files that did not compile, whose names stay. It never throws,
// since no run depends on it.
export async function rememberTestNames(
	projectRoot: string | null,
	ran: Array<RanEntry>,
	{ isWhole, broken }: { isWhole: boolean; broken: Array<string> },
): Promise<void> {
	let directory = directoryOfNames()

	if (directory === null) {
		return
	}

	let root = realPath(projectRoot ?? process.cwd())
	let entries = Object.fromEntries(
		Object.entries(readNames(directory, root)).filter(
			([entry]) =>
				(!isWhole || broken.includes(entry)) && existsSync(entry),
		),
	)

	for (let { entry, events, tags } of ran) {
		// A file of another project can be named on the command line.
		if (entry.startsWith(path.join(root, path.sep))) {
			entries[entry] = {
				tests: namesOf(events),
				tags: [...new Set(tags)],
			}
		}
	}

	let file = fileOf(directory, root)
	let contents: NamesFile = { format: FORMAT, root, entries }

	try {
		// Imported here, since a shell waits for whoever reads the names.
		let { prune } = await import("./cache")

		await writeAtomic(file, JSON.stringify(contents), { replace: true })
		await prune(directory, file, {
			extension: ".json",
			kept: KEPT_PROJECTS,
		})
	} catch {
		// Names that were not kept are only not offered.
	}
}
