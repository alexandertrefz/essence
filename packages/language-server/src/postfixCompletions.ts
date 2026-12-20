import { findTypedChild, type TypedNode } from "@essence-lang/compiler/visitor"
import type { common } from "@essence-lang/interfaces"

import { escapeSnippet } from "./callSnippets"
import { indentationOf, sliceOf } from "./codeActions/geometry"
import { type MatchScaffold, matchScaffoldAt } from "./codeActions/matchOnValue"
import { samePosition } from "./positions"

// What a `.` after a value writes around it, such as `light.match`. See
// "Postfix completions" in DEVELOPMENT.md.

export type PostfixCompletion = {
	label: "match" | "define" | "constant"
	description: string
	// In LSP snippet syntax. It holds the value's text again, since a name
	// to fill in may stand before it.
	insertText: string
	// The value and the `.` after it, which accepting the entry removes.
	removes: common.Position
}

// The value written before the `.`, off a probe whose made-up member it holds.
// Null where a Type, a Namespace or a key of an update stands there.
export function postfixValueOf(
	nodes: Array<TypedNode>,
	probeMember: string,
): common.typed.ExpressionNode | null {
	for (let node of nodes) {
		let found = valueIn(node, probeMember)

		if (found !== undefined) {
			return found
		}
	}

	return null
}

function valueIn(
	node: TypedNode,
	probeMember: string,
): common.typed.ExpressionNode | undefined {
	// A refinement's predicate takes neither a `match` nor a `define`.
	if (node.nodeType === "TypeAliasStatement") {
		return undefined
	}

	return node.nodeType === "Lookup" && node.member.content === probeMember
		? node.base
		: findTypedChild(node, (child) => valueIn(child, probeMember))
}

export function postfixCompletions({
	value,
	lines,
	dot,
	atStatementStart,
	readings,
}: {
	value: common.typed.ExpressionNode
	lines: Array<string>
	dot: common.Cursor
	// Whether the value starts a Statement, so a declaration may stand there.
	atStatementStart: boolean
	// The Program with the value and no `.` behind it, so its place says what
	// Type it asks for. Asked in turn, and only for a value a Match can take
	// apart.
	readings: Array<() => common.typed.Program | null>
}): Array<PostfixCompletion> {
	// `4.` is a decimal being typed, and a list popping up there would take the
	// next Enter.
	if (
		value.type.kind === "Error" ||
		value.type.kind === "Namespace" ||
		value.nodeType === "IntegerValue" ||
		value.nodeType === "RationalValue"
	) {
		return []
	}

	let { start } = value.position
	let removes = { start, end: { line: dot.line, column: dot.column + 1 } }
	// An Editor indents a snippet's lines by the line it starts on.
	let indentation = indentationOf(lines, start.line)
	let written = escapeSnippet(
		sliceOf(lines, value.position).replaceAll(`\n${indentation}`, "\n"),
	)
	let entries: Array<PostfixCompletion> = []
	let scaffold =
		value.type.kind === "Union"
			? matchScaffoldIn(readings, value.position)
			: null

	if (scaffold !== null) {
		entries.push({
			label: "match",
			description: "A match on the value, with every case.",
			insertText: [
				`match ${written} -> \${1:${escapeSnippet(scaffold.answerType)}} {`,
				...scaffold.arms.map(
					(arm, index) =>
						`\tcase ${escapeSnippet(arm)} { <- $${index + 2} \\}`,
				),
				"\\}",
			].join("\n"),
			removes,
		})
	}

	// Its further lines stand in an arm, one level down.
	let inArm = written.replaceAll("\n", "\n\t")

	entries.push({
		label: "define",
		description:
			value.type.kind === "Boolean"
				? "A definition by cases, with the value as its first condition."
				: "A definition by cases, with the value as its first answer.",
		insertText: [
			"define {",
			value.type.kind === "Boolean"
				? `\tas \${1:value} if ${inArm}`
				: `\tas ${inArm} if \${1:condition}`,
			"\tas ${2:value} otherwise",
			"\\}",
		].join("\n"),
		removes,
	})

	if (atStatementStart) {
		entries.push({
			label: "constant",
			description: "A constant that holds the value.",
			insertText: `constant \${1:name} = ${written}`,
			removes,
		})
	}

	return entries
}

// The scaffold over this very value. Without it, a call around the value would
// answer for it.
function matchScaffoldIn(
	readings: Array<() => common.typed.Program | null>,
	position: common.Position,
): MatchScaffold | null {
	for (let read of readings) {
		let program = read()
		let scaffold =
			program === null ? null : matchScaffoldAt(program, position)

		if (
			scaffold !== null &&
			samePosition(scaffold.value.position, position)
		) {
			return scaffold
		}
	}

	return null
}
