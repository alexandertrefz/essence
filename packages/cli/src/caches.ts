import type { Dirent } from "node:fs"
import { lstat, readdir, readFile, unlink } from "node:fs/promises"
import * as path from "node:path"

import {
	cacheDirectory,
	cacheVariable,
	isCacheDisabled,
} from "@essence-lang/compiler/cache"

import type { CacheName } from "./commands"

// What every cache of the toolchain holds, and how it is emptied. See "Cleaning the
// caches" in DEVELOPMENT.md.

// The files of one kind, in the cache itself or in one folder of it.
type Kind = {
	folder: string
	name: RegExp
	// Whether the text could be one of these. It is asked only in a folder that a
	// variable of the cache names, where a file of somebody else can have such a name.
	fits: (text: string) => boolean
}

type Store = {
	name: CacheName
	area: string
	purpose: string
	kinds: Array<Kind>
}

const HASH = "[0-9a-f]{64}"
// What `temporaryPath` puts after a name.
const TEMPORARY = "(?:\\.\\d+\\.[0-9a-f]{12})?"

function named(pattern: string): RegExp {
	return new RegExp(`^${pattern}${TEMPORARY}$`)
}

// Every bundle but an empty one holds the runtime, also when it is minified.
function isBundle(text: string): boolean {
	return text === "" || text.includes('Symbol("$type")')
}

// A spec fills every cache and checks that each file is known here.
const stores: Array<Store> = [
	{
		name: "cli",
		area: "cli",
		purpose: "compiled programs, and the last size of each output",
		kinds: [
			{
				folder: "",
				name: named(`${HASH}(?:\\.run)?\\.mjs`),
				fits: isBundle,
			},
			{
				folder: "",
				name: named(`${HASH}\\.mjs\\.map`),
				fits: (text) => text.startsWith('{"version":3'),
			},
			{
				folder: "sizes",
				name: named(`${HASH}\\.json`),
				fits: (text) => text.startsWith('{"output":'),
			},
		],
	},
	{
		name: "compiler",
		area: "compiler",
		purpose: "the standard library, ready to use",
		kinds: [
			{
				folder: "",
				name: named(`(?:stdlib|prelude)-${HASH}\\.v8`),
				fits: () => true,
			},
		],
	},
	{
		name: "results",
		area: "results",
		purpose: "results and lists of tests whose files have not changed",
		kinds: [
			{
				folder: "",
				name: named(`${HASH}\\.json`),
				fits: (text) => text.startsWith('{"format":"essence-results-'),
			},
			{
				// What completes the names of a project's tests in a shell.
				folder: "names",
				name: named(`${HASH}\\.json`),
				fits: (text) => text.startsWith('{"format":"essence-names-'),
			},
			{
				// What `essence test --list` read off a project.
				folder: "lists",
				name: named(`${HASH}\\.json`),
				fits: (text) => text.startsWith('{"format":"essence-lists-'),
			},
		],
	},
	{
		name: "client",
		area: "client",
		purpose: "modules that JavaScript programs loaded",
		kinds: [
			{
				// Each host that is handed in gets a numbered copy.
				folder: "",
				name: named(`${HASH}(?:\\.\\d+)?\\.mjs`),
				fits: isBundle,
			},
		],
	},
	{
		name: "crashes",
		area: "cli",
		purpose: "reports of compiler crashes",
		kinds: [
			{
				folder: "crashes",
				name: /^crash-[0-9a-f]{8}\.txt$/,
				fits: (text) => text.startsWith("Essence crash report"),
			},
		],
	},
]

type CachedFile = {
	path: string
	bytes: number
	// Whether another process is still writing it.
	isUnfinished: boolean
}

export type CacheSurvey = {
	name: CacheName
	purpose: string
	folder: string
	variable: string
	isOff: boolean
	// The variable that names the folder, or null where it is the platform's own.
	movedBy: string | null
	files: Array<CachedFile>
	// What else is in the folder, by its path.
	others: Array<string>
	// Why the folder can not be read. One that does not exist is only empty.
	problem: unknown
}

// A write takes milliseconds, so an older temporary file belongs to a run that ended.
// Its process is not asked, since another machine or container may share the folder.
const UNFINISHED = 60_000

function isTemporary(name: string): boolean {
	return /\.\d+\.[0-9a-f]{12}$/.test(name)
}

// The file where the toolchain wrote it, or null. A link is never one of its files.
async function readEntry(
	folder: string,
	entry: Dirent,
	kinds: Array<Kind>,
	checksText: boolean,
): Promise<CachedFile | null> {
	let kind = kinds.find(({ name }) => name.test(entry.name))

	if (kind === undefined || !entry.isFile()) {
		return null
	}

	let file = path.join(folder, entry.name)
	let { mtimeMs, size } = await lstat(file)
	let isUnfinished =
		isTemporary(entry.name) && Date.now() - mtimeMs < UNFINISHED

	return checksText &&
		!isUnfinished &&
		!kind.fits(await readFile(file, "utf8"))
		? null
		: { path: file, bytes: size, isUnfinished }
}

// How many files are looked at or deleted at once.
const AT_ONCE = 64

async function forEach<Item>(
	items: Array<Item>,
	work: (item: Item) => Promise<void>,
): Promise<void> {
	let waiting = items.values()

	await Promise.all(
		Array.from({ length: AT_ONCE }, async () => {
			for (let item of waiting) {
				await work(item)
			}
		}),
	)
}

async function isFolder(folder: string): Promise<boolean> {
	try {
		return (await lstat(folder)).isDirectory()
	} catch {
		return false
	}
}

async function surveyStore(store: Store): Promise<CacheSurvey> {
	let variable = cacheVariable(store.area)
	let root = cacheDirectory(store.area)
	let isOff = store.area !== "client" && isCacheDisabled(store.area)
	let own = process.env[variable]
	let isOwnChoice =
		own !== undefined && own !== "" && !isCacheDisabled(store.area)
	let subfolders = new Set(
		stores
			.filter(({ area }) => cacheDirectory(area) === root)
			.flatMap(({ kinds }) => kinds.map(({ folder }) => folder)),
	)
	let folders = [...new Set(store.kinds.map(({ folder }) => folder))]
	let survey: CacheSurvey = {
		name: store.name,
		purpose: store.purpose,
		folder: folders.length === 1 ? path.join(root, folders[0]!) : root,
		variable,
		isOff,
		movedBy: isOwnChoice
			? variable
			: process.env.XDG_CACHE_HOME
				? "XDG_CACHE_HOME"
				: null,
		files: [],
		others: [],
		problem: null,
	}

	for (let name of folders) {
		let folder = path.join(root, name)

		// The folder of a cache may be a link that somebody made, and the toolchain
		// writes through it. One inside is not followed.
		if (name !== "" && !(await isFolder(folder))) {
			continue
		}

		let entries: Array<Dirent>

		try {
			entries = await readdir(folder, { withFileTypes: true })
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				survey.problem ??= error
			}

			continue
		}

		let kinds = store.kinds.filter((kind) => kind.folder === name)

		await forEach(entries, async (entry) => {
			if (
				name === "" &&
				subfolders.has(entry.name) &&
				entry.isDirectory()
			) {
				return
			}

			try {
				let file = await readEntry(folder, entry, kinds, isOwnChoice)

				if (file === null) {
					survey.others.push(path.join(folder, entry.name))
				} else {
					survey.files.push(file)
				}
			} catch (error) {
				// Another run can delete a file at any time.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
					survey.others.push(path.join(folder, entry.name))
				}
			}
		})
	}

	survey.others.sort()

	return survey
}

// What every cache holds. Two of them can share a folder, and then a file counts for
// the first one that knows it.
export async function surveyCaches(): Promise<Array<CacheSurvey>> {
	let surveys = await Promise.all(stores.map(surveyStore))
	let known = new Set<string>()

	for (let survey of surveys) {
		survey.files = survey.files.filter((file) => !known.has(file.path))

		for (let file of survey.files) {
			known.add(file.path)
		}
	}

	for (let survey of surveys) {
		survey.others = survey.others.filter((file) => !known.has(file))
	}

	return surveys
}

export function bytesOf(files: Array<{ bytes: number }>): number {
	return files.reduce((total, { bytes }) => total + bytes, 0)
}

export type CleanedCache = CacheSurvey & {
	deleted: Array<CachedFile>
	kept: Array<{ file: CachedFile; error: unknown }>
}

// WARNING: a variable can name any folder as a cache, such as the home directory. So
// only the files that the survey knows are deleted. The folders stay, since another
// run may be about to write into one.
export async function cleanCache(survey: CacheSurvey): Promise<CleanedCache> {
	let cleaned: CleanedCache = { ...survey, deleted: [], kept: [] }

	await forEach(survey.files, async (file) => {
		// Its writer is about to rename it, and would fail without it.
		if (file.isUnfinished) {
			return
		}

		try {
			await unlink(file.path)
			cleaned.deleted.push(file)
		} catch (error) {
			// Another run was faster.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				cleaned.kept.push({ file, error })
			}
		}
	})

	return cleaned
}
