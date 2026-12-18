// Type descriptors and derived-equality descriptors as the literals the
// emitted code holds. See "Type descriptors" in DEVELOPMENT.md.
import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { typeContainsRefinement } from "../types"
import { finiteDescriptor } from "../types/recursive"
import { withoutRecordNames } from "../types/walks"
import { memberKey } from "./rewrite"
import { renderIdentity, type Rewriting } from "./rewriting"

// Arrays first, since they are objects too and must stay Arrays.
function convertValueToExpression(
	value: unknown,
	rewriting: Rewriting,
): estree.Expression {
	if (Array.isArray(value)) {
		return {
			type: "ArrayExpression",
			elements: value.map((value) =>
				convertValueToExpression(value, rewriting),
			),
		}
	}

	if (value !== null && typeof value === "object") {
		return convertObjectToObjectExpression(value, rewriting)
	}

	return {
		type: "Literal",
		value:
			typeof value === "string"
				? renderIdentity(value, rewriting)
				: value,
	} as estree.Literal
}
// A derived-equality descriptor as a JSON-shaped literal. Its keys are Case
// tags and member names, so every key is a string Literal.
export function jsonExpression(
	value: unknown,
	rewriting: Rewriting,
): estree.Expression {
	if (Array.isArray(value)) {
		return {
			type: "ArrayExpression",
			elements: value.map((value) => jsonExpression(value, rewriting)),
		}
	}

	if (value !== null && typeof value === "object") {
		return {
			type: "ObjectExpression",
			properties: Object.entries(value).map<estree.Property>(
				([key, entry]) => ({
					type: "Property",
					key: {
						type: "Literal",
						value: renderIdentity(key, rewriting),
					},
					value: jsonExpression(entry, rewriting),
					kind: "init",
					computed: false,
					method: false,
					shorthand: false,
				}),
			),
		}
	}

	return {
		type: "Literal",
		value:
			typeof value === "string"
				? renderIdentity(value, rewriting)
				: value,
	} as estree.Literal
}
// A Type serialized for the runtime, without a Record's display name. A
// refinement here means the optimiser's erasure missed one, so it throws.
// See "Type descriptors" in DEVELOPMENT.md.

export function typeDescriptorExpression(
	type: common.Type,
	where: string,
	rewriting: Rewriting,
): estree.ObjectExpression {
	let descriptor = finiteDescriptor(type, withoutRecordNames)

	if (typeContainsRefinement(descriptor)) {
		throw new Error(
			`Internal Compiler Error: a checked refinement reached ${where} — refinements are erased in the Optimiser stage and can not be emitted.`,
		)
	}

	return convertObjectToObjectExpression(descriptor, rewriting)
}

// A Type descriptor as the object literal the runtime's Type check reads.
// Keys go through `memberKey`, since a Record's members may be named `ok?`.
function convertObjectToObjectExpression(
	object: object,
	rewriting: Rewriting,
): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: Object.entries(object).map<estree.Property>(
			([key, value]) => {
				return {
					type: "Property",
					key: memberKey(key),
					value: convertValueToExpression(value, rewriting),
					kind: "init",
					computed: false,
					method: false,
					shorthand: false,
				}
			},
		),
	}
}
