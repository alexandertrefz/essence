import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import * as path from "node:path"

import {
	cacheDirectory,
	compilerFingerprint,
	isCacheDisabled,
	toolchainKey,
	writeAtomic,
} from "@essence-lang/compiler/cache"
import type { DiagnosticPolicy } from "@essence-lang/compiler/diagnostics/policy"
import { canonicalPath } from "@essence-lang/compiler/documents"
import type { ListedModule } from "@essence-lang/compiler/testing/manifest"

import type { TestListing } from "./pipeline"

// What `essence test --list` read off each file, so that only changed files are checked
// again. See "Listing the tests" in DEVELOPMENT.md.

const FORMAT = "essence-lists-1"

const KEPT_PROJECTS = 64

type Pair = [path: string, value: string]

// Files share most of what they import, so an entry names its parts by their place in
// the tables.
type ListsFile = {
	format: string
	// What read the sources, and how it weighed its warnings.
	toolchain: string
	root: string
	// The path and the hash of every file that was read.
	texts: Array<Pair>
	// A path as an import wrote it, made absolute, and the file that it led to.
	links: Array<Pair>
	modules: Array<ListedModule>
	entries: Record<
		string,
		{ texts: Array<number>; links: Array<number>; modules: Array<number> }
	>
}

export type ListCache = {
	// The tests of a file, or null where anything they were read from has changed.
	read(entry: string): Array<ListedModule> | null
	// Keeps what a check of these files said, which holds no file with an error.
	write(listings: Array<[entry: string, listing: TestListing]>): Promise<void>
}

const noCache: ListCache = { read: () => null, write: async () => {} }

function hashOf(text: string): string {
	return createHash("sha256").update(text).digest("hex")
}

function textOf(file: string): string | null {
	try {
		return readFileSync(file, "utf8")
	} catch {
		return null
	}
}

function readLists(file: string, wanted: ListsFile): ListsFile {
	try {
		let read = JSON.parse(readFileSync(file, "utf8")) as ListsFile

		return read.format === wanted.format &&
			read.toolchain === wanted.toolchain &&
			read.root === wanted.root
			? read
			: wanted
	} catch {
		return wanted
	}
}

export function openListCache({
	root,
	contracts,
	policy,
}: {
	root: string
	contracts: boolean
	// It decides which warnings stop a file.
	policy: DiagnosticPolicy
}): ListCache {
	let fingerprint = compilerFingerprint()

	// A compiler that can not name itself could not tell that it has changed.
	if (isCacheDisabled("results") || fingerprint === "") {
		return noCache
	}

	let directory = path.join(cacheDirectory("results"), "lists")
	let home = canonicalPath(root)
	let file = path.join(
		directory,
		`${hashOf(JSON.stringify([home, contracts]))}.json`,
	)
	let held = readLists(file, {
		format: FORMAT,
		toolchain: hashOf(
			JSON.stringify([toolchainKey(), fingerprint, policy]),
		),
		root: home,
		texts: [],
		links: [],
		modules: [],
		entries: {},
	})
	// Each file is looked at once, however many entries reach it.
	let hasText = once(([name, hash]: Pair) => {
		let text = textOf(name)

		return text !== null && hashOf(text) === hash
	})
	let leadsTo = once(
		([written, target]: Pair) => canonicalPath(written) === target,
	)

	return {
		read(entry) {
			let found = Object.hasOwn(held.entries, entry)
				? held.entries[entry]!
				: null

			return found !== null &&
				found.texts.every((index) => hasText(held.texts, index)) &&
				found.links.every((index) => leadsTo(held.links, index))
				? found.modules.map((index) => held.modules[index]!)
				: null
		},
		async write(listings) {
			let kept = withListings(held, listings)

			try {
				let { prune } = await import("./cache")

				await writeAtomic(file, JSON.stringify(kept), { replace: true })
				await prune(directory, file, {
					extension: ".json",
					kept: KEPT_PROJECTS,
				})
			} catch {
				// The next list then only takes as long as this one.
			}
		},
	}
}

function once(
	holds: (pair: Pair) => boolean,
): (table: Array<Pair>, index: number) => boolean {
	let answers = new Map<number, boolean>()

	return (table, index) => {
		let pair = table[index]
		let answer = answers.get(index) ?? (pair !== undefined && holds(pair))

		answers.set(index, answer)

		return answer
	}
}

// A table that holds each value once.
class Table<Value> {
	readonly values: Array<Value> = []
	private places = new Map<string, number>()

	add(value: Value): number {
		let key = JSON.stringify(value)
		let place = this.places.get(key)

		if (place === undefined) {
			place = this.values.push(value) - 1
			this.places.set(key, place)
		}

		return place
	}
}

// The lists with the new ones laid over them, without the files that are gone.
function withListings(
	held: ListsFile,
	listings: Array<[entry: string, listing: TestListing]>,
): ListsFile {
	let texts = new Table<Pair>()
	let links = new Table<Pair>()
	let modules = new Table<ListedModule>()
	let entries: ListsFile["entries"] = {}

	for (let [entry, found] of Object.entries(held.entries)) {
		if (existsSync(entry)) {
			entries[entry] = {
				texts: found.texts.map((at) => texts.add(held.texts[at]!)),
				links: found.links.map((at) => links.add(held.links[at]!)),
				modules: found.modules.map((at) =>
					modules.add(held.modules[at]!),
				),
			}
		}
	}

	for (let [entry, listing] of listings) {
		entries[entry] = {
			// The text that was checked, which may be gone from the disk by now.
			texts: [...listing.texts].map(([name, text]) =>
				texts.add([name, hashOf(text)]),
			),
			links: [...listing.links].map((pair) => links.add(pair)),
			modules: listing.modules.map((module) => modules.add(module)),
		}
	}

	return {
		...held,
		texts: texts.values,
		links: links.values,
		modules: modules.values,
		entries,
	}
}
