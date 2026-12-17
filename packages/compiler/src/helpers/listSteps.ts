import type { common, parser } from "@essence-lang/interfaces"

// A List Pattern reads its items as steps of a binding's path, beside member
// names, spelled so no member name can be mistaken for one. `[0]` is the
// first item, `[-1]` the last, and `[1:-1]` the items between them.
// See "List Patterns" in packages/compiler/src/enricher/DEVELOPMENT.md.

export type ListStep = common.ListStep

export type ListLength = common.ListLength

type ListItem = parser.ListPatternNode["items"][number]

export function itemStep(index: number): string {
	return `[${index}]`
}

export function restStep(from: number, to: number): string {
	return `[${from}:${to}]`
}

// The step a path segment spells, or null for a member name.
export function listStepOf(step: string): ListStep | null {
	if (!step.startsWith("[") || !step.endsWith("]")) {
		return null
	}

	let inside = step.slice(1, -1)
	let colon = inside.indexOf(":")

	if (colon === -1) {
		return { kind: "item", index: Number(inside) }
	}

	return {
		kind: "rest",
		from: Number(inside.slice(0, colon)),
		to: Number(inside.slice(colon + 1)),
	}
}

// The Type a step reaches from a List's: an item's Type for an item, and the
// List itself for a rest. Null where the Type holds no List.
export function listStepType(
	listType: common.Type,
	step: ListStep,
): common.Type | null {
	let items = listItemType(listType)

	if (items === null) {
		return null
	}

	return step.kind === "item" ? items : { kind: "List", itemType: items }
}

// The item Type of a List, through refinements. Null for any other Type.
export function listItemType(type: common.Type): common.Type | null {
	let erased = type

	while (erased.kind === "Refinement") {
		erased = erased.base
	}

	return erased.kind === "List" ? erased.itemType : null
}

// Each item of a List Pattern with the step that reads it. The items before
// a rest count from the front, and those after it from the back.
export function listPatternSteps(
	node: parser.ListPatternNode,
): Array<{ step: string; item: ListItem }> {
	let rest = node.items.findIndex((item) => item.nodeType === "ListRest")

	if (rest === -1) {
		return node.items.map((item, index) => ({
			step: itemStep(index),
			item,
		}))
	}

	let after = node.items.length - rest - 1

	return node.items.map((item, index) => ({
		step:
			index < rest
				? itemStep(index)
				: index === rest
					? restStep(rest, -after)
					: itemStep(index - node.items.length),
		item,
	}))
}

export function listPatternLength(node: parser.ListPatternNode): ListLength {
	let open = node.items.some((item) => item.nodeType === "ListRest")

	return {
		count: open ? node.items.length - 1 : node.items.length,
		open,
	}
}

// Whether a List Pattern takes every List: a lone rest, as in `[...items]`.
export function takesEveryList(node: parser.ListPatternNode): boolean {
	return node.items.length === 1 && node.items[0]!.nodeType === "ListRest"
}
