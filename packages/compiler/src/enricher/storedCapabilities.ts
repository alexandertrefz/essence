import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { distinctChain } from "../types/distinct"
import { capabilityTypeNames } from "./capabilities"
import { type Enrichment } from "./enrichment"
import { findTypeInScope } from "./resolvers"

// A capability travels as a Parameter or a top-level Constant, never inside a
// value. See "Capabilities" in DEVELOPMENT.md.

// Whether a value of `type` holds a capability inside a List, Dictionary,
// Record or Case. A Function Type's Parameters hold no value, so they do not
// count.
export function storesCapability(type: common.Type): boolean {
	return heldCapability(type, false) !== null
}

// The Types a walk has seen, apart for each value of `inside`. A Type shares
// its parts, so each is walked once.
type Walked = { inside: Set<object>; outside: Set<object> }

// The capability a value of `type` holds, by name. `inside` says the walk is
// already within a container, where a capability itself is held.
function heldCapability(
	type: common.Type | common.GenericUse,
	inside: boolean,
	walked: Walked = { inside: new Set(), outside: new Set() },
): string | null {
	let seen = inside ? walked.inside : walked.outside

	if (seen.has(type)) {
		return null
	}

	seen.add(type)

	let own = ownCapability(type)

	if (own !== null) {
		return inside ? own : null
	}

	let first = (
		parts: Array<common.Type | common.GenericUse>,
		within: boolean,
	): string | null => {
		for (let part of parts) {
			let found = heldCapability(part, within, walked)

			if (found !== null) {
				return found
			}
		}

		return null
	}

	switch (type.kind) {
		case "Refinement":
			return first([type.base], inside)
		case "List":
			return first([type.itemType], true)
		case "Dictionary":
			return first([type.keyType, type.valueType], true)
		case "Record":
		case "Case":
			return first(Object.values(type.members), true)
		case "Union":
			return first(type.types, inside)
		case "Recursive":
			return first(type.typeArguments, true)
		default:
			return null
	}
}

// Whether a value of `type` is itself a capability, such as a `Terminal` a
// Function takes. A Randomness is not: a seed builds one that has no effect.
export function isCapabilityType(type: common.Type): boolean {
	return ownCapability(type) !== null
}

// The capability `type` is, by name. A standard library Type's identity is its
// bare name, which no Module's own Type can carry.
function ownCapability(type: common.Type | common.GenericUse): string | null {
	if (type.kind === "GenericUse") {
		return null
	}

	let named = distinctChain(type).find((each) =>
		capabilityTypeNames.has(each.distinct.identity),
	)

	return named?.distinct.identity ?? null
}

// The capability `type` is, or that a Union offers among its members.
function capabilityIn(type: common.Type | common.GenericUse): string | null {
	let own = ownCapability(type)

	if (own !== null || type.kind !== "Union") {
		return own
	}

	return type.types.map(capabilityIn).find((name) => name !== null) ?? null
}

// Where a stored capability was found, which the report names.
type Holder =
	| { kind: "value"; name: "List" | "Dictionary" | "Record" | "Case" }
	| { kind: "argument"; name: string }

// Refuses a literal or Case with a capability among its own parts. A part that
// is itself a container was refused where it was built. A call is refused
// where its answer holds a capability that none of its inputs held.
export function refuseStoredCapability(
	node: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): common.typed.ExpressionNode {
	let holder = valueHolderOf(node)

	for (let part of storingParts(node)) {
		let capability = capabilityIn(part.type)

		if (holder !== null && capability !== null) {
			reportStoredPart(part.position, capability, holder, diagnostics)
		}
	}

	if (
		node.nodeType === "FunctionInvocation" ||
		node.nodeType === "MethodInvocation"
	) {
		let capability = heldCapability(node.type, false)

		if (
			capability !== null &&
			!callInputs(node).some((input) => storesCapability(input.type))
		) {
			reportStoringCall(node.position, capability, diagnostics)
		}
	}

	return node
}

function valueHolderOf(node: common.typed.ExpressionNode): Holder | null {
	switch (node.nodeType) {
		case "ListValue":
			return { kind: "value", name: "List" }
		case "RecordValue":
			return { kind: "value", name: "Record" }
		case "DictionaryValue":
			return { kind: "value", name: "Dictionary" }
		case "CaseValue":
			return { kind: "value", name: "Case" }
		default:
			return null
	}
}
function storingParts(
	node: common.typed.ExpressionNode,
): Array<common.typed.ExpressionNode> {
	switch (node.nodeType) {
		case "ListValue":
			return node.values
		case "RecordValue":
			return Object.values(node.members)
		case "DictionaryValue":
			return node.entries.flatMap((entry) => [entry.key, entry.value])
		case "CaseValue":
			return node.value === null ? [] : [node.value]
		default:
			return []
	}
}

function callInputs(
	node:
		| common.typed.FunctionInvocationNode
		| common.typed.MethodInvocationNode,
): Array<common.typed.ExpressionNode> {
	let values = node.arguments.map((argument) => argument.value)

	return node.nodeType === "MethodInvocation"
		? [node.base, ...values]
		: values
}

// Refuses a written Type that holds a capability as one of its own parts: a
// Record member, a Case payload member or a Type Argument. A Function Type
// may still take one as a Parameter.
export function refuseStoredCapabilityType(
	node: parser.TypeDeclarationNode,
	type: common.Type,
	enrichment: Enrichment,
	recordHolder: "Record" | "Case" = "Record",
): void {
	if (!storesCapability(type)) {
		return
	}

	let holder: Holder | null =
		node.nodeType === "RecordTypeDeclaration"
			? { kind: "value", name: recordHolder }
			: node.nodeType === "GenericTypeDeclaration"
				? { kind: "argument", name: writtenBaseName(node) }
				: null
	let parts =
		node.nodeType === "RecordTypeDeclaration"
			? Object.values(node.members).map((member) => member.type)
			: node.nodeType === "GenericTypeDeclaration"
				? node.generics
				: []

	for (let part of parts) {
		let capability = capabilityNamedBy(part, enrichment.scope)

		if (holder !== null && capability !== null) {
			reportStoredPart(
				part.position,
				capability,
				holder,
				enrichment.diagnostics,
			)
		}
	}
}

// Only a name takes Type Arguments, so another base is not met here.
function writtenBaseName(node: parser.GenericTypeDeclarationNode): string {
	let base = node.baseType

	switch (base.nodeType) {
		case "IdentifierTypeDeclaration":
			return base.type.content
		case "MemberTypeDeclaration":
			return `${base.base.content}.${base.member.content}`
		default:
			return "this Type"
	}
}

// A Case's payload is resolved apart from `resolveType`, so it asks here.
export function refuseStoredCasePayload(
	choiceCase: parser.ChoiceCaseNode,
	members: Record<string, common.Type>,
	enrichment: Enrichment,
): void {
	if (choiceCase.type !== null) {
		refuseStoredCapabilityType(
			choiceCase.type,
			{ kind: "Record", members },
			enrichment,
			"Case",
		)
	}
}

// The capability a written Type names, alone or as a Union member.
function capabilityNamedBy(
	node: parser.TypeDeclarationNode,
	scope: enricher.Scope,
): string | null {
	switch (node.nodeType) {
		case "IdentifierTypeDeclaration": {
			let named = findTypeInScope(node.type.content, scope)

			return named === null ? null : capabilityIn(named)
		}
		case "UnionTypeDeclaration":
			return (
				node.types
					.map((member) => capabilityNamedBy(member, scope))
					.find((name) => name !== null) ?? null
			)
		default:
			return null
	}
}

const storedCapabilityNote =
	"A capability travels only as a Parameter or a top-level Constant, so a Function's signature shows what it can reach."

function storedCapabilityHelp(capability: string): string {
	return `Pass the ${capability} as a Parameter to each Function that needs it.`
}

function reportStoredPart(
	position: common.Position,
	capability: string,
	holder: Holder,
	diagnostics: Diagnostics,
): void {
	let message =
		holder.kind === "value"
			? `A ${holder.name} can not hold a capability`
			: `A capability can not be a Type Argument of '${holder.name}'`

	diagnostics.reportError(message, position, {
		code: "stored-capability",
		labels: [primary(position, `this is a ${capability}`)],
		notes: [storedCapabilityNote],
		helps: [storedCapabilityHelp(capability)],
	})
}

function reportStoringCall(
	position: common.Position,
	capability: string,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"This call answers a value that holds a capability",
		position,
		{
			code: "stored-capability",
			labels: [primary(position, `its answer holds a ${capability}`)],
			notes: [storedCapabilityNote],
			helps: [storedCapabilityHelp(capability)],
		},
	)
}
