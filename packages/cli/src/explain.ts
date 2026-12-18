import { readFileSync } from "node:fs"
import * as path from "node:path"

import { EXIT_SUCCESS } from "./actions"
import { closestName, UsageError } from "./args"
import type { CommandSpec } from "./commands"
import type { CLIContext } from "./context"
import { proseMeasure, wrap } from "./help"
import { printLong } from "./pager"
import type { Token } from "./theme"

// `essence explain <code>` prints the website's entry for a Diagnostic code. The
// page is the only source: a checkout reads it where it is, and the published
// package carries a copy. See "Explaining a code" in DEVELOPMENT.md.

const DIAGNOSTICS_PAGE = "https://essencelang.org/docs/reference/diagnostics"

const INDENT = "  "

export function entriesFileFor(moduleDirectory: string): string {
	return path.basename(moduleDirectory) === "dist"
		? path.resolve(moduleDirectory, "../diagnostics.mdx")
		: path.resolve(
				moduleDirectory,
				"../../website/src/content/docs/reference/diagnostics.mdx",
			)
}

function addressOf(code: string): string {
	return `${DIAGNOSTICS_PAGE}#${code}`
}

// The page marks a report up for the website and links from its own address. The
// code in fences is kept as it is.
function plainMarkdown(entry: string): string {
	return entry
		.split(/^(```.*\n[\s\S]*?^```)$/m)
		.map((part, index) =>
			index % 2 === 1
				? part
				: part
						.replace(/^<\/?div.*>$/gm, "")
						.replace(
							/\]\(([/#][^)\s]*)\)/g,
							(_, target: string) =>
								`](${new URL(target, DIAGNOSTICS_PAGE).href})`,
						),
		)
		.join("")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
}

// Every entry as Markdown, by its code. An entry ends at the next heading.
export function readEntries(page: string): Map<string, string> {
	return new Map(
		[
			...page.matchAll(/^### `([^`]+)`\n([\s\S]*?)(?=^##|(?![\s\S]))/gm),
		].map(([, code = "", entry = ""]) => [code, plainMarkdown(entry)]),
	)
}

// What an entry's text can hold: a code span, a link, bold or emphasised text, an
// escaped character and an entity.
const INLINE =
	/(`+)(.+?)\1(?!`)|\[((?:`[^`]*`|[^\]`])*)\]\(([^)\s]+)\)|\*\*(.+?)\*\*|\*(.+?)\*|\\([!-/:-@[-`{-~])|&(lt|gt|amp);/gs

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&" }

// The word an entry opens with, in the colour a report gives its severity.
const SEVERITIES: Record<string, Token> = {
	"Error.": "failed",
	"Warning.": "lookHere",
}

type Drawing = {
	context: CLIContext
	isCode: (url: string) => boolean
}

// Styled a word at a time, since `less` ends every style with its line.
function eachWord(text: string, draw: (word: string) => string): string {
	return text.replace(/\S+/g, draw)
}

// Draws one run of text and collects the links in it. Without colour a code span
// keeps its backticks, so that it still stands apart from the prose.
function drawInline(
	text: string,
	drawing: Drawing,
	urls: Set<string>,
	draw: (word: string) => string = (word) => word,
): string {
	let { palette, theme } = drawing.context
	let drawn = ""
	let position = 0

	for (let match of text.matchAll(INLINE)) {
		let [whole, , code, label, url, bold, emphasis, escaped, entity] = match

		drawn += eachWord(text.slice(position, match.index), draw)
		position = match.index + whole.length

		if (code !== undefined) {
			drawn += theme.color
				? eachWord(code.trim(), palette.typeable)
				: whole
		} else if (label !== undefined && url !== undefined) {
			// A code's own name is what `explain` takes, so it needs no address.
			if (!drawing.isCode(url)) {
				urls.add(url)
			}

			drawn += drawInline(label, drawing, urls, draw)
		} else if (bold !== undefined) {
			drawn += drawInline(
				bold,
				drawing,
				urls,
				palette[SEVERITIES[bold] ?? "strong"],
			)
		} else if (emphasis !== undefined) {
			drawn += drawInline(emphasis, drawing, urls, draw)
		} else {
			drawn += draw(escaped ?? ENTITIES[entity ?? ""] ?? whole)
		}
	}

	return drawn + eachWord(text.slice(position), draw)
}

// One paragraph, wrapped, with the address of every page it links to under it.
// `bullet` stands before the first line, and the others line up behind it.
function paragraph(text: string, drawing: Drawing, bullet = ""): Array<string> {
	let { help, palette } = drawing.context
	let indent = INDENT + " ".repeat(bullet.length)
	let urls = new Set<string>()
	let [first = "", ...others] = wrap(
		drawInline(text, drawing, urls),
		proseMeasure(help),
		indent,
	)

	return [
		`${INDENT}${bullet}${first.slice(indent.length)}`,
		...others,
		...[...urls].map((url) => `${indent}${INDENT}${palette.context(url)}`),
	]
}

// A table as one item per row, each cell after the name of its column. Its cells
// are sentences, which do not fit side by side.
function table(lines: Array<string>, drawing: Drawing): Array<string> {
	let bullet = `${drawing.context.theme.symbols.bullet} `
	let [names = [], , ...rows] = lines.map((line) =>
		line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim()),
	)

	return rows.flatMap((row) =>
		row.flatMap((cell, column) =>
			paragraph(
				`${names[column]}: ${cell}`,
				drawing,
				column === 0 ? bullet : " ".repeat(bullet.length),
			),
		),
	)
}

function block(text: string, drawing: Drawing): Array<string> {
	if (text.startsWith("```")) {
		return text
			.split("\n")
			.slice(1, -1)
			.map((line) => `${INDENT}${INDENT}${line}`.trimEnd())
	}

	if (text.startsWith("|")) {
		return table(text.split("\n"), drawing)
	}

	if (text.startsWith("- ")) {
		return text
			.split(/^- /m)
			.slice(1)
			.flatMap((item) =>
				paragraph(
					item,
					drawing,
					`${drawing.context.theme.symbols.bullet} `,
				),
			)
	}

	return paragraph(text, drawing)
}

export function renderEntry(
	code: string,
	entries: Map<string, string>,
	context: CLIContext,
): string {
	let { palette } = context
	let drawing: Drawing = {
		context,
		isCode: (url) =>
			url.startsWith(`${DIAGNOSTICS_PAGE}#`) &&
			entries.has(url.slice(DIAGNOSTICS_PAGE.length + 1)),
	}
	// Blank lines part the blocks, except inside a fence.
	let blocks =
		(entries.get(code) ?? "").match(
			/^```.*\n[\s\S]*?^```$|^.+(?:\n.+)*/gm,
		) ?? []

	return [
		"",
		`${INDENT}${palette.strong(code)}`,
		"",
		...blocks.flatMap((text) => [...block(text, drawing), ""]),
		`${INDENT}${palette.context(addressOf(code))}`,
		"",
	].join("\n")
}

export async function runExplain(
	context: CLIContext,
	command: CommandSpec,
	codes: Array<string>,
): Promise<number> {
	let { options, programName, terminal } = context
	let [requested] = codes

	if (requested === undefined) {
		throw new UsageError(
			`${programName} explain needs the code of a Diagnostic.`,
			command,
			"Every report names its code, such as missing-return.",
		)
	}

	if (codes.length > 1) {
		throw new UsageError(
			`${programName} explain takes a single code.`,
			command,
			null,
			{ places: [{ kind: "extraFiles" }] },
		)
	}

	// Copied from a report, a code can still have its brackets.
	let code = requested.replace(/^\[(.*)\]$/, "$1")
	let entries = readEntries(
		readFileSync(entriesFileFor(import.meta.dirname), "utf8"),
	)
	let markdown = entries.get(code)

	if (markdown === undefined) {
		let closest = closestName(code, [...entries.keys()])

		throw new UsageError(
			`There is no entry for the code "${code}".`,
			command,
			closest?.suggestion ?? `Every entry is at ${DIAGNOSTICS_PAGE}.`,
			{
				places: [{ kind: "file", text: requested }],
				correction: closest?.correction,
			},
		)
	}

	if (options.json) {
		terminal.out(
			JSON.stringify(
				{
					version: context.version,
					command: command.name,
					ok: true,
					code,
					url: addressOf(code),
					markdown,
				},
				null,
				2,
			),
		)
	} else {
		await printLong(
			context,
			`${programName} explain ${code}`,
			renderEntry(code, entries, context),
		)
	}

	return EXIT_SUCCESS
}
