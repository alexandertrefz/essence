import type { common, parser } from "@essence-lang/interfaces"

import type { SectionSpan } from "./trivia"

// By code unit rather than by locale, so that every machine agrees.
// See "Module sections" in DEVELOPMENT.md.
function compareStrings(left: string, right: string): number {
	if (left === right) {
		return 0
	}

	return left < right ? -1 : 1
}

function compareKeys(left: Array<string>, right: Array<string>): number {
	for (let index = 0; index < left.length; index++) {
		let order = compareStrings(
			left[index] as string,
			right[index] as string,
		)

		if (order !== 0) {
			return order
		}
	}

	return 0
}

// Tells apart two entries that name one thing from one file, which only `as`
// can write. They still have to come out in the same order every time.
type SectionEntryNode =
	| parser.ImportNode
	| parser.ExportNode
	| parser.HostImportNode
	| parser.JavaScriptImportNode

function localName(entry: SectionEntryNode): string {
	return !("alias" in entry) || entry.alias === null
		? ""
		: entry.alias.content
}

// The order of the names in a group, and of the bare names of an export
// block.
export function compareEntries(
	left: SectionEntryNode,
	right: SectionEntryNode,
): number {
	return compareKeys(
		[left.name.content, localName(left)],
		[right.name.content, localName(right)],
	)
}

// A group node, or what the Printer holds while it lays one out. A null
// `source` is `from host`, which goes first, and `from javascript` groups
// follow it.
type GroupHead = {
	source: parser.ModuleSpecifierNode | null
	entries: Array<{ name: parser.IdentifierNode }>
	javascript?: boolean
}

function groupRank(group: GroupHead): string {
	if (group.source === null) {
		return "0"
	}

	return group.javascript === true ? "1" : "2"
}

// Two groups for one file stay two, ordered by their first names, so their
// entries have to be sorted first.
export function compareGroups(left: GroupHead, right: GroupHead): number {
	return compareKeys(
		[
			groupRank(left),
			left.source?.path ?? "",
			left.entries[0]?.name.content ?? "",
		],
		[
			groupRank(right),
			right.source?.path ?? "",
			right.entries[0]?.name.content ?? "",
		],
	)
}

export function sortedGroups<
	Group extends parser.ImportGroupNode | parser.ExportGroupNode,
>(groups: Array<Group>): Array<Group> {
	return groups
		.map(
			(group): Group => ({
				...group,
				entries: [...group.entries].sort(compareEntries),
			}),
		)
		.sort(compareGroups)
}

// Rebuilds the flat `entries` list too, which is in written order. An export
// block lists what the Module declares before what it forwards.
export function canonicalSections(program: parser.Program): parser.Program {
	let imports = program.imports
	let exports = program.exports

	if (imports !== null) {
		let groups = sortedGroups(imports.groups)

		imports = {
			...imports,
			groups,
			entries: groups.flatMap((group) => group.entries),
			host: imports.host.map((group) => ({
				...group,
				entries: [...group.entries].sort(compareEntries),
			})),
			javascript: imports.javascript
				.map((group) => ({
					...group,
					entries: [...group.entries].sort(compareEntries),
				}))
				.sort((left, right) =>
					compareGroups(
						{ ...left, javascript: true },
						{ ...right, javascript: true },
					),
				),
		}
	}

	if (exports !== null) {
		let groups = sortedGroups(exports.groups)
		let bare = exports.entries
			.filter((entry) => entry.source === null)
			.sort(compareEntries)

		exports = {
			...exports,
			groups,
			entries: [...bare, ...groups.flatMap((group) => group.entries)],
		}
	}

	return { ...program, imports, exports }
}

// Read off the Program as written, never off a sorted copy. The key tells an
// entry from its namesake in another group. See "Comment anchors" in
// DEVELOPMENT.md.
export function sectionSpans(program: parser.Program): Array<SectionSpan> {
	let spans: Array<SectionSpan> = []

	for (let section of [program.imports, program.exports]) {
		if (section === null) {
			continue
		}

		let entries = section.entries.map((entry) => ({
			position: entry.position,
			key: entry.source === null ? "" : entry.source.path,
		}))
		let groups = section.groups.map((group) => group.position)

		// A host group moves like any other, so it is a chunk too. Its
		// entries have no specifier, so they take the key `host`.
		if (section.nodeType === "ImportSection") {
			for (let group of section.host) {
				groups.push(group.position)
				entries.push(
					...group.entries.map((entry) => ({
						position: entry.position,
						key: "host",
					})),
				)
			}

			for (let group of section.javascript) {
				groups.push(group.position)
				entries.push(
					...group.entries.map((entry) => ({
						position: entry.position,
						key: `javascript ${group.source.path}`,
					})),
				)
			}
		}

		spans.push({
			position: section.position,
			groups: groups.sort(comparePositions),
			entries: entries.sort((left, right) =>
				comparePositions(left.position, right.position),
			),
		})
	}

	return spans
}

function comparePositions(
	left: common.Position,
	right: common.Position,
): number {
	return (
		left.start.line - right.start.line ||
		left.start.column - right.start.column
	)
}
