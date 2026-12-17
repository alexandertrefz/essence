import type { common } from "@essence-lang/interfaces"

import { matchesType } from "../types/algebra"
import { genericNamesMentioned } from "../types/walks"
import { listItemTypeOf } from "./resolvers"

// A literal checked against a Type is that Type. See "Expected Types reach
// every literal" in packages/compiler/src/enricher/DEVELOPMENT.md.

// A List literal's Type from its items. Read against a single List, it takes
// the item Type where every item fits.
export function checkedListType(
	expectedType: common.Type | null,
	values: Array<common.typed.ExpressionNode>,
): common.ListType {
	let itemType = listItemTypeOf(values.map((value) => value.type))

	return {
		kind: "List",
		itemType:
			expectedType?.kind === "List"
				? checkedSlotType(expectedType.itemType, itemType)
				: itemType,
	}
}

// The same for a Dictionary literal's two slots.
export function checkedDictionaryType(
	expectedType: common.Type | null,
	entries: Array<common.typed.DictionaryEntryNode>,
): common.DictionaryType {
	let keyType = listItemTypeOf(entries.map((entry) => entry.key.type))
	let valueType = listItemTypeOf(entries.map((entry) => entry.value.type))

	if (expectedType?.kind !== "Dictionary") {
		return { kind: "Dictionary", keyType, valueType }
	}

	return {
		kind: "Dictionary",
		keyType: checkedSlotType(expectedType.keyType, keyType),
		valueType: checkedSlotType(expectedType.valueType, valueType),
	}
}

// A slot whose values all fit the expected one takes it, so a List of Tasks
// written out is a `List<Task>`. A slot whose expected Type is open or needs
// admission keeps what its values say.
function checkedSlotType(
	expected: common.Type,
	written: common.Type,
): common.Type {
	return written.kind === "Unknown" ||
		expected.kind === "Unknown" ||
		genericNamesMentioned(expected).size > 0 ||
		!matchesType(expected, written)
		? written
		: expected
}
