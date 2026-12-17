import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { describeType } from "../helpers/describe"
import {
	listItemType,
	listPatternLength,
	listPatternSteps,
	takesEveryList,
} from "../helpers/listSteps"
import { listPatternBindings } from "../helpers/patterns"
import { buildUnion, matchesType } from "../types/algebra"
import { typeContainsError } from "../types/walks"
import {
	bindingsOf,
	caseBindingsOf,
	type MatcherBinding,
	type PatternTests,
	provenPatternType,
	resolvePatternMatcherType,
	resolveValuePattern,
	type ResolvedPattern,
	unionArmsOf,
	type WrittenStep,
} from "./caseValues"
import { type Enrichment } from "./enrichment"

// A List Pattern in a Matcher. It establishes the List arms of its value's
// Type, and asks for its number of items as a test of its own. Each item is
// read by a step of its own, which binds and tests like a member.
// See "List Patterns" in DEVELOPMENT.md.

type ListTree = Extract<common.typed.MatcherPattern, { kind: "list" }>

// What each item of a List Pattern proved, in written order, the rest
// included. Recorded as the Pattern resolves, and read back by its bindings.
const listReadings = new WeakMap<parser.ListPatternNode, Array<common.Type>>()

export function resolveListPattern(
	node: parser.ListPatternNode,
	valueType: common.Type,
	enrichment: Enrichment,
	tests: PatternTests,
	path: Array<string>,
	oneShape: boolean,
): { type: common.Type; tree: ListTree } {
	let listType = listArmsOf(node, valueType, enrichment.diagnostics)
	let itemType = listItemType(listType) ?? { kind: "Error" }
	let rest = node.items.findIndex((item) => item.nodeType === "ListRest")
	let front: Array<common.typed.MatcherPattern> = []
	let back: Array<common.typed.MatcherPattern> = []
	let proven: Array<common.Type> = []

	if (!takesEveryList(node)) {
		tests.lengths[path.join(".")] = listPatternLength(node)
	}

	for (let [index, { step, item }] of listPatternSteps(node).entries()) {
		let itemPath = [...path, step]
		let resolved = resolveListItem(
			item,
			itemType,
			enrichment,
			tests,
			itemPath,
			oneShape,
		)

		proven.push(resolved.type)

		if (item.nodeType === "ListRest") {
			continue
		}

		;(rest !== -1 && index > rest ? back : front).push(resolved.tree)

		// An item a written value checks is compared through `literals`. Any
		// other requirement the item Type leaves open is a test of its own.
		if (
			!isWrittenValue(item) &&
			!typeContainsError(resolved.type) &&
			!matchesType(resolved.type, itemType)
		) {
			tests.items[itemPath.join(".")] = resolved.type
		}
	}

	listReadings.set(node, proven)

	return {
		type: listType,
		tree: { kind: "list", front, back, open: rest !== -1, within: null },
	}
}

function resolveListItem(
	item: parser.ListPatternNode["items"][number],
	itemType: common.Type,
	enrichment: Enrichment,
	tests: PatternTests,
	path: Array<string>,
	oneShape: boolean,
): ResolvedPattern {
	switch (item.nodeType) {
		case "ListRest":
			return {
				type: { kind: "List", itemType },
				tree: { kind: "any" },
			}
		case "Identifier":
		case "WildcardMatcher":
			return { type: itemType, tree: { kind: "any" } }
		case "Pattern": {
			let nested = resolvePatternMatcherType(
				item,
				itemType,
				enrichment,
				tests,
				path,
				oneShape,
			)

			return {
				type: provenPatternType(itemType, nested.type),
				tree: nested.tree,
			}
		}
		case "ListPattern":
			return resolveListPattern(
				item,
				itemType,
				enrichment,
				tests,
				path,
				oneShape,
			)
		default:
			return resolveValuePattern(item, itemType, enrichment, tests, path)
	}
}

function isWrittenValue(
	item: parser.ListPatternNode["items"][number],
): boolean {
	return (
		item.nodeType === "StringValue" ||
		item.nodeType === "IntegerValue" ||
		item.nodeType === "RationalValue" ||
		item.nodeType === "BooleanValue"
	)
}

// The arms of a value's Type a List Pattern can take apart. A value with no
// List arm is refused, and the Pattern is a hole whose items are holes too.
// A bare hole leaves the Match to this refusal alone.
function listArmsOf(
	node: parser.ListPatternNode,
	valueType: common.Type,
	diagnostics: Diagnostics,
): common.Type {
	let lists = unionArmsOf(valueType).filter(
		(arm) => listItemType(arm) !== null,
	)

	if (lists.length > 0) {
		return buildUnion(lists)
	}

	if (!typeContainsError(valueType)) {
		reportNotAList(node.position, valueType, diagnostics)
	}

	return { kind: "Error" }
}

// A List Pattern against a value that is no List, or in a Declaration or a
// Parameter, one that may be something else. The title names the arms that
// are no List.
export function reportNotAList(
	position: common.Position,
	valueType: common.Type,
	diagnostics: Diagnostics,
): void {
	let arms = unionArmsOf(valueType)
	let others = arms.filter((arm) => listItemType(arm) === null)
	let verb = others.length < arms.length ? "may be" : "is"

	diagnostics.reportError(
		`A List Pattern takes apart a List, but this value ${verb} '${describeType(buildUnion(others))}'`,
		position,
		{
			code: "list-pattern-on-non-list",
			labels: [primary(position, "this reads items by position")],
			notes: [
				`Only a List has items to read by position, and '${describeType(valueType)}' ${verb === "is" ? "is none" : "need not be one"}.`,
			],
			helps: [
				verb === "is"
					? "Take the value apart with a Pattern that fits its Type, or bind it to one name."
					: "Bind the value to one name, and take it apart with 'match', which can tell its kinds apart.",
			],
		},
	)
}

// The names a List Pattern binds, each at what its item proved.
export function listBindingsOf(
	node: parser.ListPatternNode,
	prefix: Array<WrittenStep>,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	let proven = listReadings.get(node)

	if (proven === undefined) {
		return listPatternBindings(node).map((binding) => ({
			name: binding.name,
			member: null,
			path: binding.path,
			stepPositions: binding.steps.map((step) => step.name.position),
			type: { kind: "Error" },
		}))
	}

	return listPatternSteps(node).flatMap(({ step, item }, index) => {
		let steps = [...prefix, { content: step, position: item.position }]
		let type = proven[index]!
		let bind = (name: parser.IdentifierNode): Array<MatcherBinding> => [
			{
				name,
				member: null,
				path: steps.map((part) => part.content),
				stepPositions: steps.map((part) => part.position),
				type,
			},
		]

		switch (item.nodeType) {
			case "Identifier":
				return bind(item)
			case "ListRest":
				return item.name === null ? [] : bind(item.name)
			case "Pattern":
				return bindingsOf(item, type, steps, diagnostics)
			case "ListPattern":
				return listBindingsOf(item, steps, diagnostics)
			case "CaseMatcher":
				return caseBindingsOf(item, steps, diagnostics)
			// A written value or `_` binds nothing, and alternatives are written out
			// before a Matcher's bindings are read.
			default:
				return []
		}
	})
}
