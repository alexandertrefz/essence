import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { type FileFailureType, toString as failureText } from "../FileFailure"
import { type FilesType, memoryFiles, standardFiles } from "../Files"
import { type FutureType, root } from "../Future"
import { hasTouchedHostFiles } from "../Host"
import type { FailureType } from "../Result"
import { createString } from "../String"
import { getStringRepresentation } from "../Terminal"
import { type AnyType, typeKeySymbol } from "../type"

// The store `Files.holding` keeps, and the host's own files, asked directly.
// The language half is `Files.es`'s examples and `StdlibExhaustive.es`.

// Prints what the work answered, with a failure in its own words. A value
// prints as `Terminal.inspect` prints one.
async function answered(work: FutureType<unknown>): Promise<string> {
	let value = (await work.run(root())) as AnyType

	if ((value[typeKeySymbol] as string) === "Result#Failure") {
		let { reason } = value as unknown as FailureType<FileFailureType>

		return `Failure(${failureText(reason).value})`
	}

	if ((value[typeKeySymbol] as string) === "Result#Value") {
		let { item } = value as unknown as { item: AnyType }

		return `Value(${getStringRepresentation(item)})`
	}

	return getStringRepresentation(value)
}

describe("A store in memory", () => {
	let store = (entries: Record<string, string>): FilesType =>
		memoryFiles(new Map(Object.entries(entries)))
	let text = (written: string) => createString(written)

	it("reads a path written any way that names the same file", async () => {
		let files = store({ "a/b.txt": "one" })

		expect(await answered(files.readText(text("./a/../a//b.txt")))).toBe(
			'Value("one")',
		)
	})

	it("keeps a relative path and an absolute one apart", async () => {
		let files = store({ "a.txt": "one", "/b.txt": "two" })

		expect(await answered(files.list(text(".")))).toBe('Value([ "a.txt" ])')
		expect(await answered(files.list(text("/")))).toBe('Value([ "b.txt" ])')
	})

	it("names each thing in a folder once, files and folders alike", async () => {
		let files = store({ "n/b/x": "", "n/b/y": "", "n/a": "" })

		expect(await answered(files.list(text("n")))).toBe(
			'Value([ "a", "b" ])',
		)
	})

	it("refuses to write through a file, or over a folder", async () => {
		let files = store({ "a/b.txt": "one" })

		expect(
			await answered(files.writeText(text("x"), text("a/b.txt/c"))),
		).toBe(
			'Failure(Failed({ path = "a/b.txt/c", reason = "a part of the path is not a folder" }))',
		)
		expect(await answered(files.writeText(text("x"), text("a")))).toBe(
			'Failure(Failed({ path = "a", reason = "it is a folder" }))',
		)
	})

	it("answers where there is nothing to read, list or remove", async () => {
		let files = store({})

		for (let work of [
			files.readText(text("a")),
			files.list(text("a")),
			files.remove(text("a")),
		]) {
			expect(await answered(work)).toBe('Failure(NotFound("a"))')
		}
	})

	it("makes a file by appending to it", async () => {
		let files = store({})

		await files.append(text("one"), text("log")).run(root())
		await files.append(text(" two"), text("log")).run(root())

		expect(await answered(files.readText(text("log")))).toBe(
			'Value("one two")',
		)
	})
})

describe("The host's own files", () => {
	let directory = ""
	let at = (name: string) => createString(path.join(directory, name))

	beforeAll(() => {
		directory = realpathSync.native(
			mkdtempSync(path.join(tmpdir(), "essence-files-")),
		)
	})

	afterAll(() => {
		rmSync(directory, { recursive: true, force: true })
	})

	it("reads and writes text, making the folders a path names", async () => {
		await standardFiles
			.writeText(createString("one"), at("x/y/a.txt"))
			.run(root())
		await standardFiles
			.append(createString(" two"), at("x/y/a.txt"))
			.run(root())

		expect(await answered(standardFiles.readText(at("x/y/a.txt")))).toBe(
			'Value("one two")',
		)
		expect(await answered(standardFiles.list(at("x")))).toBe(
			'Value([ "y" ])',
		)
		expect(hasTouchedHostFiles()).toBe(true)
	})

	it("answers a missing file, a folder and a file that is no folder", async () => {
		writeFileSync(path.join(directory, "plain"), "")

		expect(await answered(standardFiles.readText(at("missing")))).toBe(
			`Failure(NotFound(${JSON.stringify(path.join(directory, "missing"))}))`,
		)
		expect(await answered(standardFiles.remove(at("x")))).toStartWith(
			"Failure(Failed({",
		)
		expect(await answered(standardFiles.list(at("plain")))).toStartWith(
			"Failure(Failed({",
		)
		expect(await answered(standardFiles.exists(at("x")))).toBe("true")
		expect(await answered(standardFiles.exists(at("missing")))).toBe(
			"false",
		)
	})

	it("removes a file", async () => {
		writeFileSync(path.join(directory, "gone"), "")

		expect(await answered(standardFiles.remove(at("gone")))).toBe(
			"Value({})",
		)
		expect(await answered(standardFiles.exists(at("gone")))).toBe("false")
	})
})
