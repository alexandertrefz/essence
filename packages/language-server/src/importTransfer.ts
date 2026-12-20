import type { common, parser } from "@essence-lang/interfaces"

import {
	type ImportEdit,
	insertHostImportEdit,
	insertImportEdit,
	relativeSpecifier,
} from "./autoImport"
import { containsRange } from "./codeActions/geometry"
import { implicitUses } from "./codeActions/moveModule"
import { parseDocument } from "./compilation"
import type { CopiedImport } from "./importTransferProtocol"
import { samePosition } from "./positions"
import { topLevelNames } from "./rename"
import type { Workspace } from "./workspace"

// The imports that come along with pasted code, and those a dropped file
// brings. See "Imports on paste and on drop" in DEVELOPMENT.md.

const LIBRARY_PREFIX = "essence:"

// What the text in `ranges` reads from outside itself: the names this file
// imports, the capabilities it names, and what it declares and publishes. A
// name it keeps private can not be imported, so it is left out.
export function copiedImports(
	filePath: string,
	ranges: Array<common.Position>,
	workspace: Workspace,
): Array<CopiedImport> {
	let program = workspace.programOf(filePath)
	let index = workspace.indexOf(filePath)

	if (program === null || index === null) {
		return []
	}

	let isCopied = (position: common.Position) =>
		ranges.some((range) => containsRange(range, position))
	let read = index.index.filter(({ position }) => isCopied(position))
	let reads = (name: common.Position) =>
		read.some(
			({ declaration, position }) =>
				declaration.definition !== null &&
				samePosition(declaration.definition, name) &&
				!samePosition(position, name),
		)
	let typed = workspace.enrichedOf(filePath)
	// A Method is called through a Namespace the call does not name, which the
	// text needs all the same.
	let dispatched = new Set(
		(typed === null ? [] : implicitUses(typed)).flatMap((use) =>
			use.local !== null && isCopied(use.position) ? [use.local] : [],
		),
	)
	let resolutions = workspace.dependenciesOf(filePath)
	let copied: Array<CopiedImport> = []

	for (let group of program.imports?.host ?? []) {
		for (let { name } of group.entries) {
			if (reads(name.position)) {
				copied.push({ local: name.content, from: { kind: "host" } })
			}
		}
	}

	for (let entry of program.imports?.entries ?? []) {
		let local = entry.alias ?? entry.name

		if (!reads(local.position) && !dispatched.has(local.content)) {
			continue
		}

		let specifier = entry.source.path
		let resolved = resolutions.get(specifier)
		let name = entry.name.content

		if (specifier.startsWith(LIBRARY_PREFIX)) {
			copied.push({
				local: local.content,
				from: { kind: "library", specifier, name },
			})
		} else if (resolved !== undefined) {
			copied.push({
				local: local.content,
				from: { kind: "module", filePath: resolved, name },
			})
		}
	}

	let published = publishedNames(program)

	for (let { declaration, name } of read) {
		let as = published.get(name)

		if (
			as === undefined ||
			declaration.kind === "import" ||
			declaration.definition === null ||
			isCopied(declaration.definition) ||
			!isTopLevel(program, declaration.definition) ||
			copied.some(({ local }) => local === name)
		) {
			continue
		}

		copied.push({
			local: name,
			from: { kind: "module", filePath, name: as },
		})
	}

	return copied
}

// By the name this file declares, the name it publishes it under.
function publishedNames(program: parser.Program): Map<string, string> {
	return new Map(
		(program.exports?.entries ?? []).flatMap((entry) =>
			entry.source === null
				? [
						[
							entry.name.content,
							(entry.alias ?? entry.name).content,
						] as const,
					]
				: [],
		),
	)
}

// Whether a name is one of the implementation's own declarations, rather than
// one of its name inside a body.
function isTopLevel(
	program: parser.Program,
	definition: common.Position,
): boolean {
	return program.implementation.nodes.some(
		(node) =>
			"name" in node &&
			node.name !== null &&
			"position" in node.name &&
			samePosition(node.name.position, definition),
	)
}

// The edits that make the names resolve in the file they were pasted into. A
// name the file binds already is left alone, whatever it binds. A second one
// would be an error, and the reader sees which is meant.
export function pastedImportEdits(
	filePath: string,
	imports: Array<CopiedImport>,
	workspace: Workspace,
): Array<ImportEdit> {
	let program = workspace.programOf(filePath)
	let sourceText = workspace.sourceOf(filePath)

	if (program === null || sourceText === null) {
		return []
	}

	let bound = boundNames(program)

	return combinedEdit(
		sourceText,
		filePath,
		imports.flatMap(({ local, from }) => {
			if (
				bound.has(local) ||
				(from.kind === "module" && from.filePath === filePath)
			) {
				return []
			}

			return [
				(text: string, parsed: parser.Program) =>
					from.kind === "host"
						? insertHostImportEdit(text, parsed, local)
						: insertImportEdit(text, parsed, {
								name: from.name,
								alias: from.name === local ? null : local,
								specifier:
									from.kind === "library"
										? from.specifier
										: relativeSpecifier(
												filePath,
												from.filePath,
											),
							}),
			]
		}),
	)
}

// The entries of files dropped into a document: every name each publishes that
// the document does not bind yet.
export function droppedFileEdits(
	filePath: string,
	files: Array<string>,
	workspace: Workspace,
): Array<ImportEdit> {
	let seen = new Set<string>()

	return pastedImportEdits(
		filePath,
		files.flatMap((file) =>
			workspace
				.exportsOf(file)
				.flatMap(({ name }): Array<CopiedImport> => {
					// Two files may publish one name, and the first one dropped has it.
					if (seen.has(name)) {
						return []
					}

					seen.add(name)

					return [
						{
							local: name,
							from: { kind: "module", filePath: file, name },
						},
					]
				}),
		),
		workspace,
	)
}

function boundNames(program: parser.Program): Set<string> {
	return new Set([
		...topLevelNames(program),
		...(program.imports?.entries ?? []).map(
			(entry) => (entry.alias ?? entry.name).content,
		),
		...(program.imports?.host ?? []).flatMap((group) =>
			group.entries.map((entry) => entry.name.content),
		),
	])
}

type Insertion = (text: string, program: parser.Program) => ImportEdit | null

// Each insertion is worked out against the text the ones before it left. Two of
// them may open the same block or join the same group. What they come to is one
// edit, over the lines that differ.
function combinedEdit(
	sourceText: string,
	filePath: string,
	insertions: Array<Insertion>,
): Array<ImportEdit> {
	let text = insertions.reduce((current, insertion) => {
		let edit = insertion(current, parseDocument(current, filePath).program)

		return edit === null ? current : withEdit(current, edit)
	}, sourceText)

	if (text === sourceText) {
		return []
	}

	let before = sourceText.split("\n")
	let after = text.split("\n")
	let start = 0

	while (before[start] === after[start]) {
		start++
	}

	let end = 0

	while (
		end < before.length - start &&
		end < after.length - start &&
		before[before.length - 1 - end] === after[after.length - 1 - end]
	) {
		end++
	}

	let inserted = after.slice(start, after.length - end)

	return [
		{
			range: {
				start: { line: start + 1, column: 1 },
				end: { line: before.length - end + 1, column: 1 },
			},
			newText: inserted.map((line) => `${line}\n`).join(""),
		},
	]
}

function withEdit(text: string, { range, newText }: ImportEdit): string {
	let lines = text.split("\n")
	let offsetOf = ({ line, column }: common.Cursor) =>
		lines
			.slice(0, line - 1)
			.reduce((sum, each) => sum + each.length + 1, 0) +
		column -
		1

	return (
		text.slice(0, offsetOf(range.start)) +
		newText +
		text.slice(offsetOf(range.end))
	)
}
