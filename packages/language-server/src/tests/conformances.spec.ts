import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"
import {
	ImplementationRequest,
	type Location,
	type TypeHierarchyItem,
	TypeHierarchyPrepareRequest,
	TypeHierarchySubtypesRequest,
	TypeHierarchySupertypesRequest,
} from "vscode-languageserver/node"

import { filePathOfUri, uriOf } from "../analyse"
import { makeSessionWorkspace, startSession } from "./lspSession"

const files = {
	"Sized.es": [
		"implementation {",
		"\tprotocol Sized {",
		"\t\ttype Unit",
		"\t\tsize() -> Integer",
		"\t\tisEmpty() -> Boolean {",
		"\t\t\t<- @::size()::is(0)",
		"\t\t}",
		"\t}",
		"\tprotocol Boxed is Sized {",
		"\t\tlabel() -> String",
		"\t}",
		"}",
		"",
		"export {",
		"\tBoxed",
		"\tSized",
		"}",
	].join("\n"),
	"Index.es":
		'implementation {}\n\nexport {\n\tfrom "./Sized.es" { Sized as Measured }\n}\n',
	"Crate.es": [
		"import {",
		'\tfrom "./Sized.es" { Boxed }',
		"}",
		"",
		"implementation {",
		"\ttype Crate = { count: Integer }",
		"\tnamespace Crate for Crate is Boxed {",
		"\t\ttype Unit = Integer",
		"\t\tsize() -> Integer {",
		"\t\t\t<- @.count",
		"\t\t}",
		"\t\tlabel() -> String {",
		'\t\t\t<- "crate"',
		"\t\t}",
		"\t}",
		"}",
	].join("\n"),
	"Shelf.es": [
		"import {",
		'\tfrom "./Index.es" { Measured as Countable }',
		"}",
		"",
		"implementation {",
		"\ttype Shelf = { books: Integer }",
		"\tnamespace Shelf for Shelf is Countable, is Comparable {",
		"\t\ttype Unit = Integer",
		"\t\tsize() -> Integer {",
		"\t\t\t<- @.books",
		"\t\t}",
		"\t\tisEmpty() -> Boolean {",
		"\t\t\t<- false",
		"\t\t}",
		"\t\tcompare(to other: Shelf) -> Ordering {",
		"\t\t\t<- @.books::compare(to other.books)",
		"\t\t}",
		"\t}",
		"\tfunction sizeOf<Item is Countable>(_ item: Item) -> Integer {",
		"\t\t<- item::size() // call",
		"\t}",
		"\tfunction order<Item is Orderable>(_ one: Item, _ two: Item) -> Ordering {",
		"\t\t<- one::compare(to two)",
		"\t}",
		"}",
	].join("\n"),
	// A Protocol of the same name that nothing else means.
	"Apart.es": [
		"implementation {",
		"\tprotocol Sized {",
		"\t\tsize() -> Integer",
		"\t}",
		"\ttype Dot = { size: Integer }",
		"\tnamespace Dot for Dot is Sized {",
		"\t\tsize() -> Integer {",
		"\t\t\t<- @.size",
		"\t\t}",
		"\t}",
		"}",
	].join("\n"),
}

type FileName = keyof typeof files

// Places are asked for by the text that follows them, as in `size()`, and told
// as `File:line`, with the line counted from 1.
function placeOf(text: string, needle: string) {
	let lines = text.split("\n")
	let line = lines.findIndex((each) => each.includes(needle))

	return { line, character: lines[line]!.indexOf(needle) }
}

function lineOf(fileName: FileName, needle: string): string {
	return `${fileName}:${placeOf(files[fileName], needle).line + 1}`
}

async function implementationsOf(
	fileName: FileName,
	needle: string,
): Promise<{ workspace: Array<string>; library: Array<string> }> {
	let workspace = makeSessionWorkspace(files)
	let session = startSession()

	try {
		await session.initialize([workspace.root])
		await session.open(workspace.pathOf(fileName), files[fileName])

		let { result } = await session.request<
			Location | Array<Location> | null
		>(ImplementationRequest.type, {
			textDocument: { uri: uriOf(workspace.pathOf(fileName)) },
			position: placeOf(files[fileName], needle),
		})
		let found = (result === null ? [] : [result].flat()).map(
			({ uri, range }) => ({
				filePath: filePathOfUri(uri),
				line: range.start.line,
			}),
		)
		let label = ({ filePath, line }: (typeof found)[number]) =>
			`${path.basename(filePath)}:${line + 1}`
		let isOwn = ({ filePath }: (typeof found)[number]) =>
			filePath.startsWith(workspace.root)

		return {
			workspace: found.filter(isOwn).map(label).sort(),
			library: found.filter((each) => !isOwn(each)).map(label),
		}
	} finally {
		await session.dispose()
		workspace.dispose()
	}
}

// The library's Namespaces whose written head names one of the Protocols.
function libraryConformers(...protocols: Array<string>): Array<string> {
	return ["Integer.es", "Number.es", "String.es", "Time.es"].flatMap(
		(fileName) =>
			readFileSync(path.join(STDLIB_DIRECTORY, fileName), "utf-8")
				.split("\n")
				.flatMap((line, index) =>
					line.startsWith("	namespace ") &&
					protocols.some((each) =>
						new RegExp(`is ${each}\\b`).test(line),
					)
						? [`${fileName}:${index + 1}`]
						: [],
				),
	)
}

describe("Go to Implementations", () => {
	it("should list the Namespaces that conform, through imports and extension", async () => {
		expect(await implementationsOf("Sized.es", "Sized {")).toEqual({
			workspace: [
				lineOf("Crate.es", "namespace Crate"),
				lineOf("Shelf.es", "namespace Shelf"),
			],
			library: [],
		})
		expect(await implementationsOf("Sized.es", "Boxed is")).toEqual({
			workspace: [lineOf("Crate.es", "namespace Crate")],
			library: [],
		})
	})

	it("should answer the same from every place that names the Protocol", async () => {
		let declared = await implementationsOf("Sized.es", "Sized {")

		for (let [fileName, needle] of [
			["Index.es", "Sized as"],
			["Shelf.es", "Countable }"],
			["Shelf.es", "Countable, is"],
			["Shelf.es", "Countable>("],
		] as Array<[FileName, string]>) {
			expect(await implementationsOf(fileName, needle)).toEqual(declared)
		}
	})

	it("should keep a Protocol of the same name apart", async () => {
		expect(await implementationsOf("Apart.es", "Sized {")).toEqual({
			workspace: [lineOf("Apart.es", "namespace Dot")],
			library: [],
		})
	})

	it("should list the library's conformers beside the workspace's", async () => {
		let { workspace, library } = await implementationsOf(
			"Shelf.es",
			"Comparable {",
		)

		expect(workspace).toEqual([lineOf("Shelf.es", "namespace Shelf")])
		expect(library).toEqual(
			expect.arrayContaining(
				libraryConformers("Comparable", "Orderable"),
			),
		)
		// A conditional conformance, whose list spans several lines.
		expect(
			library.filter((each) => each.startsWith("List.es")),
		).not.toEqual([])
		// A conformer of other Protocols alone.
		expect(library.filter((each) => each.startsWith("Json.es"))).toEqual([])
	})

	it("should list the methods that answer a requirement", async () => {
		let expected = {
			workspace: [
				lineOf("Crate.es", "size()"),
				lineOf("Shelf.es", "size()"),
			],
			library: [],
		}

		expect(await implementationsOf("Sized.es", "size()")).toEqual(expected)
		// From a call on a bounded value, which stands behind `item::`.
		expect(await implementationsOf("Shelf.es", "size() // call")).toEqual(
			expected,
		)
	})

	it("should list the body a Protocol provides with those in its place", async () => {
		expect(await implementationsOf("Sized.es", "isEmpty()")).toEqual({
			workspace: [
				lineOf("Shelf.es", "isEmpty()"),
				lineOf("Sized.es", "isEmpty()"),
			],
			library: [],
		})
	})

	it("should list what each conformer fixes an associated Type to", async () => {
		expect(await implementationsOf("Sized.es", "Unit")).toEqual({
			workspace: [
				lineOf("Crate.es", "type Unit"),
				lineOf("Shelf.es", "type Unit"),
			],
			library: [],
		})
	})

	it("should lead from a call on a bounded value to the methods it may reach", async () => {
		let { workspace, library } = await implementationsOf(
			"Shelf.es",
			"compare(to two)",
		)

		expect(workspace).toEqual([lineOf("Shelf.es", "compare(to other: ")])
		expect(library.some((each) => each.startsWith("Integer.es"))).toBe(true)
	})

	it("should answer nothing for a name that is no Protocol", async () => {
		expect(await implementationsOf("Shelf.es", "books")).toEqual({
			workspace: [],
			library: [],
		})
	})
})

describe("Type Hierarchy", () => {
	// The Item under a place and one step in each direction, as `File: name`.
	// `through` opens an Item of the first step instead, by its label.
	async function hierarchyOf(
		fileName: FileName,
		needle: string,
		through?: string,
	) {
		let workspace = makeSessionWorkspace(files)
		let session = startSession()
		let label = ({ detail, name }: TypeHierarchyItem) =>
			`${detail}: ${name}`

		try {
			await session.initialize([workspace.root])
			await session.open(workspace.pathOf(fileName), files[fileName])

			let step = async (
				type: { method: string },
				item: TypeHierarchyItem,
			) =>
				(
					await session.request<Array<TypeHierarchyItem>>(type, {
						item,
					})
				).result
			let { result: items } =
				await session.request<Array<TypeHierarchyItem> | null>(
					TypeHierarchyPrepareRequest.type,
					{
						textDocument: {
							uri: uriOf(workspace.pathOf(fileName)),
						},
						position: placeOf(files[fileName], needle),
					},
				)
			let item = items?.[0]

			if (item !== undefined && through !== undefined) {
				item = [
					...(await step(TypeHierarchySupertypesRequest.type, item)),
					...(await step(TypeHierarchySubtypesRequest.type, item)),
				].find((each) => label(each) === through)
			}

			return item === undefined
				? null
				: {
						item: label(item),
						above: (
							await step(
								TypeHierarchySupertypesRequest.type,
								item,
							)
						).map(label),
						below: (
							await step(TypeHierarchySubtypesRequest.type, item)
						).map(label),
					}
		} finally {
			await session.dispose()
			workspace.dispose()
		}
	}

	it("should show what extends a Protocol and what conforms to it", async () => {
		expect(await hierarchyOf("Sized.es", "Sized {")).toEqual({
			item: "Sized.es: Sized",
			above: [],
			below: ["Sized.es: Boxed", "Shelf.es: Shelf"],
		})
	})

	it("should show a Protocol between what it extends and its conformers", async () => {
		expect(await hierarchyOf("Sized.es", "Boxed is")).toEqual({
			item: "Sized.es: Boxed",
			above: ["Sized.es: Sized"],
			below: ["Crate.es: Crate"],
		})
	})

	it("should start from an import and from a Namespace", async () => {
		expect((await hierarchyOf("Shelf.es", "Countable }"))?.item).toBe(
			"Sized.es: Sized",
		)
		expect(await hierarchyOf("Shelf.es", "Shelf for")).toEqual({
			item: "Shelf.es: Shelf",
			above: ["Sized.es: Sized", "Comparable.es: Comparable"],
			below: [],
		})
	})

	it("should show the library's Protocols", async () => {
		let orderable = await hierarchyOf("Shelf.es", "Orderable>")

		expect(orderable?.item).toBe("Orderable.es: Orderable")
		expect(orderable?.above).toEqual(["Comparable.es: Comparable"])
		expect(orderable?.below).toEqual(
			expect.arrayContaining(["Integer.es: Integer", "Time.es: Date"]),
		)
	})

	// Neither file is open, and the Workspace holds no library source.
	it("should go on from an Item in a file that is not open", async () => {
		let comparable = await hierarchyOf(
			"Shelf.es",
			"Shelf for",
			"Comparable.es: Comparable",
		)

		expect(comparable?.below).toEqual(
			expect.arrayContaining([
				"Orderable.es: Orderable",
				"Shelf.es: Shelf",
				"String.es: String",
			]),
		)
		expect(
			await hierarchyOf("Crate.es", "Boxed }", "Sized.es: Sized"),
		).toEqual(await hierarchyOf("Sized.es", "Sized {"))
	})

	it("should start nowhere else", async () => {
		expect(await hierarchyOf("Shelf.es", "books")).toBeNull()
		expect(await hierarchyOf("Sized.es", "size()")).toBeNull()
	})
})
