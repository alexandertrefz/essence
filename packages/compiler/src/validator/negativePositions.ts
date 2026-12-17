import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// A position counts from zero and never back from the end, so a written
// negative one names nothing. See "Negative positions" in DEVELOPMENT.md.

// The Library Methods that take a position, by Namespace, with the labels
// that carry one.
export const positionLabels: Record<string, Record<string, Array<string>>> = {
	List: {
		item: ["at", "fromEnd"],
		remove: ["at"],
		replace: ["at"],
		insert: ["at"],
		slice: ["from", "to"],
		partition: ["at"],
	},
	NonEmptyList: { replace: ["at"] },
	String: { character: ["at", "fromEnd"], slice: ["from", "to"] },
}

// The Methods that read one item, which `fromEnd` reaches from the end.
const readers: Record<string, string> = { List: "item", String: "character" }

function isNegativeLiteral(
	node: common.typed.ExpressionNode,
): node is common.typed.IntegerValueNode {
	return node.nodeType === "IntegerValue" && node.value.startsWith("-")
}

// The Namespaces a call may reach, with the Method it names.
function namespacesOf(node: common.typed.MethodInvocationNode): Array<string> {
	return node.dispatch === null
		? [node.namespace.name]
		: node.dispatch.map((entry) => entry.namespaceName)
}

// `at -1` reads the same item as `fromEnd 0`. The span runs from the label,
// which the formatter writes one space before its value.
function fromEndSpelling(
	namespace: string,
	member: string,
	argument: common.typed.ArgumentNode & {
		value: common.typed.IntegerValueNode
	},
): { position: common.Position; spelling: string } | null {
	if (readers[namespace] !== member || argument.name !== "at") {
		return null
	}

	let start = argument.value.position.start
	let column = start.column - argument.name.length - 1

	if (column < 1) {
		return null
	}

	return {
		position: {
			start: { line: start.line, column },
			end: argument.value.position.end,
		},
		spelling: `fromEnd ${BigInt(argument.value.value.slice(1)) - 1n}`,
	}
}

function report(
	namespace: string,
	member: string,
	argument: common.typed.ArgumentNode & {
		value: common.typed.IntegerValueNode
	},
	diagnostics: Diagnostics,
): void {
	let position = argument.value.position
	let thing = namespace === "String" ? "character" : "item"
	let rewrite = fromEndSpelling(namespace, member, argument)
	let helps =
		rewrite !== null
			? [
					`Write '${member}(${rewrite.spelling})' to count back from the end.`,
				]
			: argument.name === "fromEnd"
				? [`Count from zero: 'fromEnd 0' is the last ${thing}.`]
				: [
						`Count from zero. 'length()' says where the end is, and 'lastItem()', 'lastItems(_:)' and 'removeLast(_:)' work from the end of a List.`,
					]

	diagnostics.reportError(
		"A position never counts back from the end",
		position,
		{
			code: "negative-position",
			labels: [
				primary(
					position,
					`no ${thing} stands at ${argument.value.value}`,
				),
			],
			notes: [
				`A negative position is outside every ${namespace === "String" ? "String" : "List"}, so '${member}' answers as it does for any position outside it.`,
			],
			helps,
			...(rewrite === null
				? {}
				: { data: { kind: "essence-spelling" as const, ...rewrite } }),
		},
	)
}

export function reportNegativePositions(
	program: common.typed.Program,
	diagnostics: Diagnostics,
): void {
	let declared = new Map<string, Set<string>>()

	let visit = (node: TypedNode): void => {
		if (node.nodeType === "NamespaceDefinitionStatement") {
			declared.set(node.name.content, new Set(Object.keys(node.methods)))
		}

		forEachTypedChild(node, visit)
	}

	visit(program)

	let check = (node: TypedNode): void => {
		if (node.nodeType === "MethodInvocation") {
			let member = node.member.name
			let namespace = namespacesOf(node).find(
				(name) =>
					positionLabels[name]?.[member] !== undefined &&
					declared.get(name)?.has(member) !== true,
			)
			let labels =
				namespace === undefined
					? []
					: positionLabels[namespace]![member]!

			for (let argument of node.arguments) {
				if (
					argument.name !== null &&
					labels.includes(argument.name) &&
					isNegativeLiteral(argument.value)
				) {
					report(
						namespace!,
						member,
						{
							...argument,
							value: argument.value,
						},
						diagnostics,
					)
				}
			}
		}

		forEachTypedChild(node, check)
	}

	check(program)
}
