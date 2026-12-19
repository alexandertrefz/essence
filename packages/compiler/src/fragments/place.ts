import type { common, parser } from "@essence-lang/interfaces"

import { forEachParserChild, type ParserNode } from "../visitor/index"

// Where in a source an expression goes that is read as if it stood in front of
// the Statement at a place.

export type Slot = {
	offset: number
	// The Namespaces declared in the blocks around it.
	namespaces: Set<string>
}

// The fields that hold a block's Statements, over every kind of node.
const STATEMENT_LISTS = [
	"nodes",
	"body",
	"trueBody",
	"falseBody",
	"otherwise",
] as const

export function isBefore(left: common.Cursor, right: common.Cursor): boolean {
	return (
		left.line < right.line ||
		(left.line === right.line && left.column < right.column)
	)
}

// Lines and columns both count from 1.
export function offsetOf(text: string, cursor: common.Cursor): number {
	let lineStart = 0

	for (let line = 1; line < cursor.line; line++) {
		lineStart = text.indexOf("\n", lineStart) + 1
	}

	return lineStart + cursor.column - 1
}

// The Statement the place stands in, or else the last one that starts before it,
// which a Function's end is mapped to. Null where the file has none.
export function slotAt(
	text: string,
	program: parser.Program,
	place: common.Cursor,
): Slot | null {
	let found: { start: common.Cursor; namespaces: Set<string> } | null = null

	let visit = (node: ParserNode, outer: Set<string>) => {
		let namespaces = outer

		for (let statements of statementListsOf(node)) {
			namespaces = new Set([
				...namespaces,
				...statements.flatMap((statement) =>
					statement.nodeType === "NamespaceDefinitionStatement"
						? [statement.name.content]
						: [],
				),
			])

			for (let { position } of statements) {
				if (
					!isBefore(place, position.start) &&
					(found === null || isBefore(found.start, position.start))
				) {
					found = { start: position.start, namespaces }
				}
			}
		}

		forEachParserChild(node, (child) => {
			// What ends before the place holds no Statement around it. An Argument
			// has no Position of its own.
			if (
				!("position" in child) ||
				!isBefore(child.position.end, place)
			) {
				visit(child, namespaces)
			}
		})
	}

	visit(program, new Set())

	// TypeScript does not see the assignment in `visit`.
	let slot = found as { start: common.Cursor; namespaces: Set<string> } | null

	return slot === null
		? null
		: {
				offset: offsetOf(text, slot.start),
				namespaces: slot.namespaces,
			}
}

function statementListsOf(
	node: ParserNode,
): Array<Array<parser.ImplementationNode | parser.TestsNode>> {
	return STATEMENT_LISTS.flatMap((field) => {
		let value = (node as Partial<Record<typeof field, unknown>>)[field]

		return Array.isArray(value) ? [value] : []
	})
}
