import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { asFunctionValueType } from "../enricher/functionValues"
import { describeType } from "../helpers/describe"
import { hasLazyParameter } from "../helpers/lazyParameters"
import {
	holdsFunctionRefusedAsValue,
	isBoundFunctionType,
} from "../types/walks"

// The Constants, Variables, static Properties and Parameters whose value is or
// holds a Function refused as a value, each by name with that value's Type. A
// static Property's name is qualified by its Namespace's.
export type RefusedValues = Map<string, common.Type>

// A Program starts from its imported Constants, Variables and static
// Properties, whose values their own Modules validated.
export function importedRefusedValues(
	imports: common.typed.ImportSectionNode | null,
): RefusedValues {
	let refusedValues: RefusedValues = new Map()

	for (let entry of imports?.entries ?? []) {
		let name = entry.alias ?? entry.name

		if (entry.writtenValue && entry.type !== null) {
			rememberRefusedValue(refusedValues, name, entry.type)
		} else if (entry.type?.kind === "Namespace") {
			for (let [property, type] of Object.entries(
				entry.type.properties,
			)) {
				rememberRefusedValue(refusedValues, `${name}.${property}`, type)
			}
		}
	}

	return refusedValues
}

// Called once the value is validated, which reported each such Function where
// it is written.
export function rememberRefusedValue(
	refusedValues: RefusedValues,
	name: string,
	type: common.Type,
): void {
	if (holdsFunctionRefusedAsValue(type)) {
		refusedValues.set(name, type)
	}
}

// Whether a Function refused as a value is reported somewhere other than at
// this Expression. See "Holes" in DEVELOPMENT.md.
function refusedElsewhere(
	node: common.typed.ExpressionNode,
	refusedValues: RefusedValues,
): boolean {
	// A `define` or a `match` answers with what its arms answer. A `start` or a
	// `complete` before no work answers its operand.
	if (["Define", "Match", "Start", "Complete"].includes(node.nodeType)) {
		return true
	}

	return readsRefusedValue(node, refusedValues)
}

// A name, a static Property, or a member read off either. The Type must be the
// remembered one, so another binding of the name is still refused.
function readsRefusedValue(
	node: common.typed.ExpressionNode,
	refusedValues: RefusedValues,
): boolean {
	if (node.nodeType === "Identifier") {
		return refusedValues.get(node.content) === node.type
	}

	if (node.nodeType !== "Lookup") {
		return false
	}

	if (
		node.base.nodeType === "Identifier" &&
		node.base.type.kind === "Namespace"
	) {
		let property = `${node.base.content}.${node.member.content}`

		return refusedValues.get(property) === node.type
	}

	return readsRefusedValue(node.base, refusedValues)
}

// A Function with Protocol-bounded Type Parameters is a value only at a
// Function Type, which the enricher reads it as a literal against. Anywhere
// else its hidden conformance Parameters have no call to be passed at.
export function validateNoBoundFunctionValue(
	node: common.typed.ExpressionNode,
	refusedValues: RefusedValues,
	diagnostics: Diagnostics,
): void {
	if (refusedElsewhere(node, refusedValues)) {
		return
	}

	// An overloaded Function names every overload at once. A Function Type
	// that picks one makes the enricher read it as a literal.
	if (
		node.type.kind === "OverloadedMethod" ||
		node.type.kind === "OverloadedStaticMethod"
	) {
		let count = node.type.overloads.length
		let spelled = blankedSpelling({
			kind: "Function",
			...node.type.overloads[0]!,
		})

		diagnostics.reportError(
			"An overloaded Function is a value only at a Function Type that picks one overload",
			node.position,
			{
				code: "overloaded-function-value",
				labels: [
					primary(
						node.position,
						`this names all ${count} overloads at once`,
					),
				],
				notes: [
					"A call through a value passes no labels, so the Function Type alone says which overload it calls.",
				],
				helps: [
					`Give it a Function Type only one overload takes, such as '${spelled}' for the first${spelled.includes("…") ? " with a Type in place of each '…'" : ""}. Or wrap the overload you mean in a Function literal.`,
				],
			},
		)

		return
	}

	if (isBoundFunctionType(node.type)) {
		diagnostics.reportError(
			"A Function with Protocol-bound Type Parameters is a value only at a Function Type",
			node.position,
			{
				code: "protocol-bound-function-value",
				labels: [
					primary(
						node.position,
						"no Function Type here decides its Type Parameters",
					),
				],
				notes: [
					"A bounded Function carries hidden conformance Parameters, and only a Function Type that decides each Type Parameter says which to pass.",
				],
				helps: [instantiationHelp(node.type)],
			},
		)

		return
	}

	if (hasLazyParameter(node.type)) {
		diagnostics.reportError(
			"A Function with a lazy Parameter is a value only at a Function Type",
			node.position,
			{
				code: "lazy-function-value",
				labels: [
					primary(
						node.position,
						"no Function Type here says how a call through it reads",
					),
				],
				notes: [
					"A call through a value evaluates its Arguments first. At a Function Type, the value calls the Function with what it was handed.",
				],
				helps: [
					`Give it a Function Type, as a Constant annotated '${blankedSpelling(node.type)}' does.`,
				],
			},
		)
	}
}

// Where a Function Type is expected, the name is read as a literal that calls
// it. The Help spells that Type with a blank for each Type Parameter. See
// "Functions as values at a Function Type" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
function instantiationHelp(type: common.Type): string {
	if (type.kind !== "Function" && type.kind !== "StaticMethod") {
		return "Invoke it, or wrap the call in a Function literal written for the Types you mean."
	}

	return `Give it a Function Type, as a Constant annotated '${blankedSpelling(type)}' does, with the Type you mean in place of each '…'.`
}

// A Function's Type as a value, with a `…` for each of its Type Parameters.
function blankedSpelling(type: common.Type): string {
	let spelled = describeType(asFunctionValueType(type))

	for (let generic of "generics" in type ? type.generics : []) {
		spelled = spelled.replaceAll(
			new RegExp(`\\b${generic.name}\\b`, "g"),
			"…",
		)
	}

	return spelled
}
