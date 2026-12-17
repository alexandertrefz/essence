import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { applyGenericBindings } from "../types/substitution"
import { genericNamesMentioned } from "../types/walks"
import { type Enrichment } from "./enrichment"
import { resolveType } from "./resolvers"

// The callee of `emptied<String>()` with the written Type Arguments put in. See
// "Type Arguments written at a call" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function withWrittenTypeArguments(
	calleeType: common.Type,
	node: parser.FunctionInvocationNode,
	enrichment: Enrichment,
): common.Type {
	let written = node.typeArguments ?? []

	if (written.length === 0) {
		return calleeType
	}

	let typeArguments = written.map((argument) =>
		resolveType(argument, enrichment),
	)

	switch (calleeType.kind) {
		case "Function":
		case "SimpleMethod":
		case "StaticMethod": {
			let specialized = specialize(calleeType, typeArguments)

			if (specialized === null) {
				reportCount(
					node,
					[calleeType],
					typeArguments.length,
					enrichment.diagnostics,
				)

				return calleeType
			}

			return { ...calleeType, ...specialized }
		}
		case "OverloadedMethod":
		case "OverloadedStaticMethod": {
			// An Overload that takes another count is kept as it was, so the
			// indices the simplifier mangles by still line up.
			let specialized = calleeType.overloads.map((overload) =>
				specialize(overload, typeArguments),
			)

			if (specialized.every((overload) => overload === null)) {
				reportCount(
					node,
					calleeType.overloads,
					typeArguments.length,
					enrichment.diagnostics,
				)

				return calleeType
			}

			return {
				...calleeType,
				overloads: calleeType.overloads.map(
					(overload, index) => specialized[index] ?? overload,
				),
			}
		}
		default:
			return calleeType
	}
}

// The signature with the first Type Parameters applied, or null where the count
// does not fit. An applied one stays declared, bound to its Argument, so a
// bound is still solved and passes its witness.
function specialize<Signature extends common.BaseFunction>(
	signature: Signature,
	typeArguments: Array<common.Type>,
): Signature | null {
	let { generics } = signature
	let required = generics.filter(
		(generic) => generic.defaultType === null,
	).length

	if (
		typeArguments.length > generics.length ||
		typeArguments.length < required
	) {
		return null
	}

	let bindings = new Map(
		typeArguments.map((type, index) => [generics[index]!.name, type]),
	)
	let written = new Set(
		typeArguments.flatMap((type) => [...genericNamesMentioned(type)]),
	)
	let moved = (name: string): string =>
		bindings.has(name) && written.has(name)
			? `${name}${appliedSuffix}`
			: name

	return {
		...signature,
		parameterTypes: signature.parameterTypes.map((parameter) => ({
			...parameter,
			type: applyGenericBindings(parameter.type, bindings),
		})),
		returnType: applyGenericBindings(signature.returnType, bindings),
		generics: generics.map((generic) => {
			let applied = bindings.get(generic.name)
			// `Box<V>(…)` inside a Namespace for `Box<V>` applies `V` to `V`.
			// Inference renames each declared name, so the applied one moves
			// aside and the caller's `V` keeps its meaning.
			let renamed = {
				...generic,
				name: moved(generic.name),
				...(generic.associatedOf && {
					associatedOf: {
						...generic.associatedOf,
						base: moved(generic.associatedOf.base),
					},
				}),
			}

			if (applied === undefined) {
				return {
					...renamed,
					defaultType:
						generic.defaultType &&
						applyGenericBindings(generic.defaultType, bindings),
				}
			}

			return { ...renamed, infer: false, defaultType: applied }
		}),
	}
}

// Marks a Type Parameter the call applied whose name the call's own Type
// Arguments also use. No written name can contain it.
const appliedSuffix = "$written"

function reportCount(
	node: parser.FunctionInvocationNode,
	signatures: Array<common.BaseFunction>,
	written: number,
	diagnostics: Diagnostics,
): void {
	let typeArguments = node.typeArguments!
	let position = {
		start: typeArguments[0]!.position.start,
		end: typeArguments[typeArguments.length - 1]!.position.end,
	}
	let counts = [
		...new Set(signatures.map((signature) => signature.generics.length)),
	].sort((left, right) => left - right)
	let takes =
		counts.length === 1 && counts[0] === 0
			? "takes no Type Parameters"
			: `takes ${counts.join(" or ")} Type Parameter${counts.at(-1) === 1 ? "" : "s"}`

	let callee =
		node.name.nodeType === "Identifier"
			? `'${node.name.content}'`
			: node.name.nodeType === "Lookup"
				? `'${node.name.member.content}'`
				: "The callee"

	diagnostics.reportError(
		"This call was given the wrong number of Type Arguments",
		position,
		{
			code: "wrong-type-argument-count",
			labels: [
				primary(
					position,
					`${written} Type Argument${written === 1 ? "" : "s"} written here`,
				),
			],
			notes: [
				counts[0] === 0 && counts.length === 1
					? `${callee} ${takes}.`
					: `${callee} ${takes}. Type Arguments are applied in the order they are declared, and only a Type Parameter with a default may be left out.`,
			],
			helps:
				counts[0] === 0
					? ["Remove the Type Arguments."]
					: [
							"Write one Type Argument per Type Parameter, or leave them all out and let the call infer them.",
						],
		},
	)
}
