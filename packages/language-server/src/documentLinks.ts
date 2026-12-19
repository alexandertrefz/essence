import * as path from "node:path"

import { Lexer } from "@essence-lang/compiler/lexer"
import { resolveSpecifier } from "@essence-lang/compiler/modules"
import { type common, lexer, type parser } from "@essence-lang/interfaces"

import { uriOf } from "./analyse"

// What a reader can open from the text: the file a `from` clause names, and a
// URL in a `///` comment.

export type DocumentLink = {
	position: common.Position
	target: string
}

const urlPattern = /https?:\/\/[^\s<>"'`]+/g

export function findDocumentLinks(
	program: parser.Program,
	sourceText: string,
	filePath: string,
): Array<DocumentLink> {
	return [...specifierLinks(program, filePath), ...urlLinks(sourceText)]
}

// A specifier that names a file which is not there still links, since an Editor
// offers to create it.
function specifierLinks(
	program: parser.Program,
	filePath: string,
): Array<DocumentLink> {
	let links: Array<DocumentLink> = []
	let add = (source: parser.ModuleSpecifierNode, target: string | null) => {
		if (target !== null) {
			links.push({
				position: withinQuotes(source.position),
				target: uriOf(target),
			})
		}
	}

	for (let { source } of [
		...(program.imports?.groups ?? []),
		...(program.exports?.groups ?? []),
	]) {
		add(source, moduleTarget(source.path, filePath))
	}

	for (let { source } of program.imports?.javascript ?? []) {
		add(source, relativeTarget(source.path, filePath))
	}

	return links
}

// A library source names its siblings by path, which `resolveSpecifier`
// refuses to everyone, though there is a file to open.
function moduleTarget(specifier: string, filePath: string): string | null {
	let resolution = resolveSpecifier(specifier, filePath)

	if (resolution.kind !== "rejected") {
		return resolution.filePath
	}

	return resolution.reason === "standard-library"
		? relativeTarget(specifier, filePath)
		: null
}

function relativeTarget(specifier: string, filePath: string): string | null {
	return specifier.startsWith("./") || specifier.startsWith("../")
		? path.resolve(path.dirname(filePath), specifier)
		: null
}

function withinQuotes({ start, end }: common.Position): common.Position {
	return {
		start: { line: start.line, column: start.column + 1 },
		end: { line: end.line, column: end.column - 1 },
	}
}

// Read off the Tokens, so a `///` inside a String is not taken for a comment.
function urlLinks(sourceText: string): Array<DocumentLink> {
	let links: Array<DocumentLink> = []
	let sourceLexer = new Lexer()

	sourceLexer.reset(sourceText)

	try {
		let token = sourceLexer.next()

		while (token !== undefined) {
			if (token.type === lexer.TokenType.DocComment) {
				links.push(...urlsIn(token, sourceText))
			}

			token = sourceLexer.next()
		}
	} catch {
		// The Lexer throws on a String left open. The links before it stand.
	}

	return links
}

function urlsIn(token: lexer.Token, sourceText: string): Array<DocumentLink> {
	let { line, column } = token.position.start
	let text = sourceText.slice(token.start, token.end)

	return [...text.matchAll(urlPattern)].map((match) => {
		let target = withoutPunctuation(match[0])
		let start = column + match.index

		return {
			position: {
				start: { line, column: start },
				end: { line, column: start + target.length },
			},
			target,
		}
	})
}

// A URL at the end of a sentence, or in a Markdown link, is followed by
// characters that are not part of it. A bracket stays where the URL opens it.
function withoutPunctuation(url: string): string {
	let trimmed = url

	while (true) {
		let last = trimmed.at(-1)!
		let opening = last === ")" ? "(" : last === "]" ? "[" : null
		let isExtra =
			opening === null
				? ".,;:!?*".includes(last)
				: trimmed.split(last).length > trimmed.split(opening).length

		if (!isExtra) {
			return trimmed
		}

		trimmed = trimmed.slice(0, -1)
	}
}
