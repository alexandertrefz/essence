import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"
import {
	type Location,
	TypeDefinitionRequest,
} from "vscode-languageserver/node"

import { filePathOfUri, uriOf } from "../analyse"
import { makeSessionWorkspace, startSession } from "./lspSession"

const shapes = [
	"implementation {",
	"\ttype Circle = { radius: Integer }",
	"\ttype Pair<T> = { first: T, second: T }",
	"\ttype Positive = Integer where @::isGreaterThan(0)",
	"\ttype UserId = distinct Integer",
	"\tchoice Colour { Red, Green { shade: Integer } }",
	"\ttype Either = Circle | Colour",
	"\tprotocol Sized {",
	"\t\tsize() -> Integer",
	"\t}",
	"\tfunction unit() -> Circle {",
	"\t\t<- { radius = 1 }",
	"\t}",
	"}",
	"",
	"export {",
	"\tCircle",
	"\tColour",
	"\tEither",
	"\tPair",
	"\tPositive",
	"\tSized",
	"\tUserId",
	"\tunit",
	"}",
].join("\n")

// Nothing imports this file's `Circle`, and its members differ.
const elsewhere = [
	"implementation {",
	"\ttype Circle = { diameter: Integer }",
	"\tfunction wide() -> Circle {",
	"\t\t<- { diameter = 2 }",
	"\t}",
	"}",
	"",
	"export {",
	"\twide",
	"}",
].join("\n")

const main = [
	"import {",
	'\tfrom "./Elsewhere.es" {',
	"\t\twide",
	"\t}",
	'\tfrom "./Shapes.es" {',
	"\t\tCircle as Round",
	"\t\tColour",
	"\t\tEither",
	"\t\tPair",
	"\t\tPositive",
	"\t\tSized",
	"\t\tUserId",
	"\t\tunit",
	"\t}",
	"}",
	"",
	"implementation {",
	"\ttype Local = { name: String }",
	"",
	"\tconstant aliased: Round = { radius = 1 }",
	"\tconstant called = unit()",
	"\tconstant other = wide()",
	"\tconstant colour: Colour = #Red",
	"\tconstant pair: Pair<Integer> = { first = 1, second = 2 }",
	"\tconstant positive: Positive = 3",
	"\tconstant user = UserId(4)",
	"\tconstant either: Either = #Red",
	'\tconstant near: Local = { name = "x" }',
	"\tconstant list: List<Round> = [aliased]",
	"\tconstant held = list::firstItem()",
	"\tconstant number: Optional<Integer> = #Empty",
	"\tconstant order: Ordering = #Equal",
	"\tconstant bare = { x = 1 }",
	"\tconstant whole = 1",
	"\tfunction measure(_ sized: any Sized) -> Integer {",
	"\t\t<- sized::size()",
	"\t}",
	"}",
].join("\n")

// Where each name of `main` leads, as `File: declared name`.
async function leadsOf(
	names: Array<string>,
	source = main,
): Promise<Record<string, Array<string>>> {
	let files = makeSessionWorkspace({
		"Main.es": source,
		"Shapes.es": shapes,
		"Elsewhere.es": elsewhere,
	})
	let session = startSession()
	let lines = source.split("\n")

	try {
		await session.initialize([files.root])
		await session.open(files.pathOf("Main.es"), source)

		let leads: Record<string, Array<string>> = {}

		for (let name of names) {
			let line = lines.findLastIndex((each) =>
				new RegExp(`\\b${name}(?!\\w)`).test(each),
			)
			let { result } = await session.request<
				Location | Array<Location> | null
			>(TypeDefinitionRequest.type, {
				textDocument: { uri: uriOf(files.pathOf("Main.es")) },
				position: { line, character: lines[line]!.indexOf(name) },
			})

			leads[name] = (result === null ? [] : [result].flat()).map(
				({ uri, range: { start, end } }) => {
					let filePath = filePathOfUri(uri)
					let text =
						path.basename(filePath) === "Main.es"
							? source
							: readFileSync(filePath, "utf-8")

					return `${path.basename(filePath)}: ${text
						.split("\n")
						[start.line]!.slice(start.character, end.character)}`
				},
			)
		}

		return leads
	} finally {
		await session.dispose()
		files.dispose()
	}
}

describe("Go to Type Definition", () => {
	it("should lead from a value to the Type another Module declares", async () => {
		expect(
			await leadsOf([
				"aliased:",
				"called",
				"unit",
				"colour",
				"pair",
				"positive",
				"user",
				"either",
				"sized:",
				"measure",
			]),
		).toEqual({
			"aliased:": ["Shapes.es: Circle"],
			called: ["Shapes.es: Circle"],
			unit: ["Shapes.es: Circle"],
			colour: ["Shapes.es: Colour"],
			pair: ["Shapes.es: Pair"],
			positive: ["Shapes.es: Positive"],
			user: ["Shapes.es: UserId"],
			either: ["Shapes.es: Either"],
			"sized:": ["Shapes.es: Sized"],
			measure: [],
		})
	})

	it("should tell two Types of one name apart", async () => {
		expect(await leadsOf(["other"])).toEqual({
			other: ["Elsewhere.es: Circle"],
		})
	})

	it("should lead to a Type of the same file", async () => {
		expect(await leadsOf(["near"])).toEqual({ near: ["Main.es: Local"] })
	})

	it("should lead from a container to what it holds", async () => {
		expect(await leadsOf(["list:", "held"])).toEqual({
			"list:": ["Shapes.es: Circle"],
			held: ["Shapes.es: Circle"],
		})
	})

	it("should lead into the standard library", async () => {
		expect(await leadsOf(["number", "order"])).toEqual({
			number: ["Optional.es: Optional"],
			order: ["Ordering.es: Ordering"],
		})
	})

	it("should lead nowhere from a Type nobody declared", async () => {
		expect(await leadsOf(["bare", "whole"])).toEqual({
			bare: [],
			whole: [],
		})
	})

	// The Workspace holds nothing for a library source, so it is read apart.
	it("should answer inside a library source", async () => {
		let session = startSession()
		let uri = uriOf(path.join(STDLIB_DIRECTORY, "Ordering.es"))
		let text = readFileSync(filePathOfUri(uri), "utf-8")
		let lines = text.split("\n")
		let line = lines.findIndex((each) => each.includes("lazy Ordering"))
		let declared = lines.findIndex((each) =>
			each.includes("choice Ordering"),
		)

		try {
			await session.initialize([])
			await session.open(filePathOfUri(uri), text)

			let { result } = await session.request<Location>(
				TypeDefinitionRequest.type,
				{
					textDocument: { uri },
					position: {
						line,
						character: lines[line]!.indexOf("next"),
					},
				},
			)

			expect(result.uri).toBe(uri)
			expect(result.range.start.line).toBe(declared)
		} finally {
			await session.dispose()
		}
	})
})
