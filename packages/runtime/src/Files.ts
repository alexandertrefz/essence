import { type BooleanType, createBoolean } from "./Boolean"
import type { DictionaryType } from "./Dictionary"
import {
	failed,
	type FileFailureType,
	notFound,
	notPermitted,
} from "./FileFailure"
import { type Context, type FutureType, of } from "./Future"
import { capability, noteHostFiles } from "./Host"
import { createList, type ListType } from "./List"
import type { RecordType } from "./Record"
import { createFailure, createValue, type ResultType } from "./Result"
import { createString, type StringType } from "./String"
import { liveEntriesOf, typeKeySymbol } from "./type"

// The `Files` Namespace: the store `holding` keeps, and the host's own files.
// Emitted code reads `$host.files ?? Files.standardFiles`, so the host's file
// system is linked only where a Program names `files`. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

type Answer<Value extends RecordType | StringType | ListType<StringType>> =
	FutureType<ResultType<Value, FileFailureType>>

type FileMembers = {
	readText: (path: StringType) => Answer<StringType>
	writeText: (text: StringType, path: StringType) => Answer<RecordType>
	append: (text: StringType, path: StringType) => Answer<RecordType>
	exists: (path: StringType) => FutureType<BooleanType>
	list: (path: StringType) => Answer<ListType<StringType>>
	remove: (path: StringType) => Answer<RecordType>
}

// A capability's Record, as `holding` answers it.
export type FilesType = RecordType & FileMembers

const UNIT: RecordType = { [typeKeySymbol]: "Record" }

// What a stopped run answers, so that no Program sees it.
function neverAnswers<Value>(): Promise<Value> {
	return new Promise<Value>(() => {})
}

// Work that does nothing once its run was stopped.
function unlessStopped<Value>(
	work: () => Value | Promise<Value>,
): FutureType<Value> {
	return of(async (context: Context) => {
		if (context.signal.aborted) {
			return neverAnswers<Value>()
		}

		let answered = await work()

		return context.signal.aborted ? neverAnswers<Value>() : answered
	})
}

// A path's names, without the empty ones and `.`, and with `..` applied. A
// path that starts with `/` keeps it, so `/a` and `a` are two paths.
function normalised(path: string): string {
	let names: Array<string> = []

	for (let name of path.split("/")) {
		if (name === "" || name === ".") {
			continue
		}

		if (name === "..") {
			names.pop()
		} else {
			names.push(name)
		}
	}

	return (path.startsWith("/") ? "/" : "") + names.join("/")
}

// The prefix every path inside a folder starts with.
function insideOf(folder: string): string {
	return folder === "" || folder === "/" ? folder : `${folder}/`
}

// Files kept in a Map by normalised path. A folder is any prefix of a stored
// path, so it exists while a file inside it does.
export function memoryFiles(stored: Map<string, string>): FilesType {
	let isRelative = (path: string) => !path.startsWith("/")
	let isFolder = (path: string) =>
		path === "" ||
		path === "/" ||
		[...stored.keys()].some((key) => key.startsWith(`${path}/`))
	let blockedFolder = (path: string) => {
		let names = path.split("/")

		return names.some(
			(_, end) => end > 0 && stored.has(names.slice(0, end).join("/")),
		)
	}
	let write = (text: StringType, written: StringType, adding: boolean) =>
		unlessStopped((): ResultType<RecordType, FileFailureType> => {
			let path = normalised(written.value)

			if (isFolder(path)) {
				return createFailure(failed(written.value, "it is a folder"))
			}

			if (blockedFolder(path)) {
				return createFailure(
					failed(written.value, "a part of the path is not a folder"),
				)
			}

			let before = adding ? (stored.get(path) ?? "") : ""

			stored.set(path, before + text.value)

			return createValue(UNIT)
		})

	let members: FileMembers = {
		readText: (written: StringType): Answer<StringType> =>
			unlessStopped(() => {
				let path = normalised(written.value)
				let text = stored.get(path)

				if (text !== undefined) {
					return createValue(createString(text))
				}

				return createFailure(
					isFolder(path)
						? failed(written.value, "it is a folder")
						: notFound(written.value),
				)
			}),
		writeText: (
			text: StringType,
			written: StringType,
		): Answer<RecordType> => write(text, written, false),
		append: (text: StringType, written: StringType): Answer<RecordType> =>
			write(text, written, true),
		exists: (written: StringType): FutureType<BooleanType> =>
			unlessStopped(() => {
				let path = normalised(written.value)

				return createBoolean(stored.has(path) || isFolder(path))
			}),
		list: (written: StringType): Answer<ListType<StringType>> =>
			unlessStopped(() => {
				let path = normalised(written.value)

				if (stored.has(path)) {
					return createFailure(
						failed(written.value, "it is not a folder"),
					)
				}

				if (!isFolder(path)) {
					return createFailure(notFound(written.value))
				}

				let inside = insideOf(path)
				let names = new Set<string>()

				for (let key of stored.keys()) {
					if (
						key.startsWith(inside) &&
						(inside !== "" || isRelative(key))
					) {
						names.add(key.slice(inside.length).split("/")[0]!)
					}
				}

				return createValue(
					createList([...names].sort(byCodePoint).map(createString)),
				)
			}),
		remove: (written: StringType): Answer<RecordType> =>
			unlessStopped(() => {
				let path = normalised(written.value)

				if (stored.delete(path)) {
					return createValue(UNIT)
				}

				return createFailure(
					isFolder(path)
						? failed(written.value, "it is a folder")
						: notFound(written.value),
				)
			}),
	}

	return capability("Files", members) as FilesType
}

function byCodePoint(first: string, second: string): number {
	return first < second ? -1 : first > second ? 1 : 0
}

export function holding(
	contents: DictionaryType<StringType, StringType>,
): FilesType {
	let stored = new Map<string, string>()

	for (let [path, text] of liveEntriesOf(contents)) {
		stored.set(
			normalised((path as StringType).value),
			(text as StringType).value,
		)
	}

	return memoryFiles(stored)
}

type HostFileSystem = {
	readFile: (path: string, encoding: "utf8") => Promise<string>
	writeFile: (path: string, text: string) => Promise<void>
	appendFile: (path: string, text: string) => Promise<void>
	mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
	stat: (path: string) => Promise<{ isDirectory: () => boolean }>
	readdir: (path: string) => Promise<Array<string>>
	unlink: (path: string) => Promise<void>
}

// The host's file system, where it has one. Read through
// `getBuiltinModule`, so a bundle for a browser builds and answers failures.
function hostFileSystem(): HostFileSystem | null {
	let host = (
		globalThis as {
			process?: { getBuiltinModule?: (name: string) => unknown }
		}
	).process

	if (typeof host?.getBuiltinModule !== "function") {
		return null
	}

	return (host.getBuiltinModule("node:fs/promises") ??
		null) as HostFileSystem | null
}

// The folder a path names its file in, or `null` where it names none.
function folderOf(path: string): string | null {
	let end = path.replace(/\/+$/, "").lastIndexOf("/")

	if (end === -1) {
		return null
	}

	return end === 0 ? "/" : path.slice(0, end)
}

function failureOf(thrown: unknown, path: string): FileFailureType {
	let code = (thrown as { code?: unknown } | null)?.code

	switch (code) {
		case "ENOENT":
			return notFound(path)
		case "EACCES":
		case "EPERM":
			return notPermitted(path)
		case "EISDIR":
			return failed(path, "it is a folder")
		case "ENOTDIR":
			return failed(path, "a part of the path is not a folder")
		default:
			return failed(
				path,
				thrown instanceof Error ? thrown.message : String(thrown),
			)
	}
}

// Runs one call on the host's file system, and answers its failure as a
// FileFailure. A host with none fails every call.
function onHost<Value extends AnyAnswer>(
	written: StringType,
	call: (system: HostFileSystem, path: string) => Promise<Value>,
): FutureType<ResultType<Value, FileFailureType>> {
	return unlessStopped(async () => {
		noteHostFiles()

		let system = hostFileSystem()
		let path = written.value

		if (system === null) {
			return createFailure(failed(path, "this host has no file system"))
		}

		try {
			return createValue(await call(system, path))
		} catch (thrown) {
			return createFailure(failureOf(thrown, path))
		}
	})
}

type AnyAnswer = RecordType | StringType | ListType<StringType>

async function makeFolderOf(
	system: HostFileSystem,
	path: string,
): Promise<void> {
	let folder = folderOf(path)

	if (folder !== null) {
		await system.mkdir(folder, { recursive: true })
	}
}

// The host's own files, which emitted code reads where no double is installed.
export const standardFiles = /* @__PURE__ */ capability("Files", {
	readText: (written: StringType): Answer<StringType> =>
		onHost(written, async (system, path) =>
			createString(await system.readFile(path, "utf8")),
		),
	writeText: (text: StringType, written: StringType): Answer<RecordType> =>
		onHost(written, async (system, path) => {
			await makeFolderOf(system, path)
			await system.writeFile(path, text.value)

			return UNIT
		}),
	append: (text: StringType, written: StringType): Answer<RecordType> =>
		onHost(written, async (system, path) => {
			await makeFolderOf(system, path)
			await system.appendFile(path, text.value)

			return UNIT
		}),
	exists: (written: StringType): FutureType<BooleanType> =>
		unlessStopped(async () => {
			noteHostFiles()

			let system = hostFileSystem()

			if (system === null) {
				return createBoolean(false)
			}

			try {
				await system.stat(written.value)

				return createBoolean(true)
			} catch {
				return createBoolean(false)
			}
		}),
	list: (written: StringType): Answer<ListType<StringType>> =>
		onHost(written, async (system, path) =>
			createList(
				(await system.readdir(path))
					.sort(byCodePoint)
					.map(createString),
			),
		),
	remove: (written: StringType): Answer<RecordType> =>
		onHost(written, async (system, path) => {
			if ((await system.stat(path)).isDirectory()) {
				throw Object.assign(new Error("it is a folder"), {
					code: "EISDIR",
				})
			}

			await system.unlink(path)

			return UNIT
		}),
} satisfies FileMembers) as FilesType
