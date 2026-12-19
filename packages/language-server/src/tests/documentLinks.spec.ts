import { describe, expect, it } from "bun:test"
import * as path from "node:path"

import { parseDocument } from "@essence-lang/compiler/documents"
import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"
import { DocumentLinkRequest } from "vscode-languageserver/node"

import { uriOf } from "../analyse"
import { findDocumentLinks } from "../documentLinks"
import { makeSessionWorkspace, startSession } from "./lspSession"

const directory = "/nowhere/project"

// Each link by the text it covers, which shows its span as well.
function linksOf(source: string, filePath = `${directory}/Main.es`) {
	let { program } = parseDocument(source, filePath)
	let lines = source.split("\n")

	return findDocumentLinks(program, source, filePath).map(
		({ position, target }) => [
			lines[position.start.line - 1]!.slice(
				position.start.column - 1,
				position.end.column - 1,
			),
			target,
		],
	)
}

describe("Document Links", () => {
	it("should link the path of every 'from' clause", () => {
		let source = [
			"import {",
			'\tfrom "./shapes/Circle.es" { Circle }',
			'\tfrom javascript "../slug.js" { slugify(_ text: String) -> String }',
			"}",
			"",
			"implementation {}",
			"",
			"export {",
			'\tfrom "./My Shapes.es" { Square }',
			"}",
		].join("\n")

		expect(linksOf(source)).toEqual([
			["./shapes/Circle.es", "file:///nowhere/project/shapes/Circle.es"],
			["./My Shapes.es", "file:///nowhere/project/My%20Shapes.es"],
			["../slug.js", "file:///nowhere/slug.js"],
		])
	})

	it("should link a library Module to its source", () => {
		let source = [
			"import {",
			'\tfrom "essence:http" { Http }',
			"}",
			"",
			"implementation {}",
		].join("\n")

		expect(linksOf(source)).toEqual([
			["essence:http", uriOf(path.join(STDLIB_DIRECTORY, "Http.es"))],
		])
	})

	it("should link a library source to its siblings", () => {
		let source = [
			"import {",
			'\tfrom "./List.es" { List }',
			"}",
			"",
			"declarations {}",
		].join("\n")

		expect(linksOf(source, path.join(STDLIB_DIRECTORY, "Set.es"))).toEqual([
			["./List.es", uriOf(path.join(STDLIB_DIRECTORY, "List.es"))],
		])
	})

	it("should leave a path that names no Module alone", () => {
		let source = [
			"import {",
			'\tfrom "./Circle" { Circle }',
			'\tfrom "/Circle.es" { Round }',
			'\tfrom "essence:nothing" { Nothing }',
			"}",
			"",
			"implementation {}",
		].join("\n")

		expect(linksOf(source)).toEqual([])
	})

	it("should link a URL in documentation, without what follows it", () => {
		let source = [
			"implementation {",
			"\t/// See https://example.com/a_(b)?c=d#e, or",
			"\t/// [the page](https://example.com/page).",
			"\t/// `https://example.com/code`",
			"\tfunction answer() -> Integer {",
			"\t\t<- 42",
			"\t}",
			"}",
		].join("\n")

		expect(linksOf(source)).toEqual(
			[
				"https://example.com/a_(b)?c=d#e",
				"https://example.com/page",
				"https://example.com/code",
			].map((url) => [url, url]),
		)
	})

	it("should link no URL outside documentation", () => {
		let source = [
			"implementation {",
			"\t// https://example.com/note",
			'\tconstant page = "/// https://example.com/text"',
			"}",
		].join("\n")

		expect(linksOf(source)).toEqual([])
	})

	it("should answer an Editor with a link it can open", async () => {
		let source = [
			"import {",
			'\tfrom "./Answer.es" { answer }',
			"}",
			"",
			"implementation {",
			"\tconstant copy = answer",
			"}",
		].join("\n")
		let files = makeSessionWorkspace({
			"Main.es": source,
			"Answer.es":
				"implementation {\n\tconstant answer = 42\n}\n\nexport {\n\tanswer\n}\n",
		})
		let session = startSession()

		try {
			await session.initialize([files.root])
			await session.open(files.pathOf("Main.es"), source)

			let { result } = await session.request(DocumentLinkRequest.type, {
				textDocument: { uri: uriOf(files.pathOf("Main.es")) },
			})

			expect(result).toEqual([
				{
					range: {
						start: { line: 1, character: 7 },
						end: { line: 1, character: 18 },
					},
					target: uriOf(files.pathOf("Answer.es")),
				},
			])
		} finally {
			await session.dispose()
			files.dispose()
		}
	})
})
