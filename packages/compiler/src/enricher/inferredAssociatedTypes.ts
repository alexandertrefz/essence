import type { common, enricher } from "@essence-lang/interfaces"

import { projectionName } from "../helpers/conformance"
import {
	createInferenceContext,
	matchesTypeWithBindings,
} from "../types/algebra"
import { applyGenericBindings } from "../types/substitution"
import { protocolOf } from "./resolvers"

// An associated Type a conformance leaves unfixed, read off the Methods that
// fulfil the Protocol: `first() -> Optional<Integer>` against
// `first() -> Optional<Item>` fixes `Item` as Integer. Filled into the
// Namespace's `associatedTypes` in place. Where no Method says, or two
// disagree, it stays unfixed for `missing-associated-type`. See "Associated
// Types" in packages/compiler/src/enricher/DEVELOPMENT.md.
export function inferAssociatedTypes(
	type: common.NamespaceType,
	scope: enricher.Scope,
): void {
	if (type.targetType === null) {
		return
	}

	let fixed = type.associatedTypes ?? {}
	let inferred: Record<string, common.Type> = {}

	for (let identity of type.conformsTo ?? []) {
		let protocol = protocolOf(identity, scope)
		let open = Object.keys(protocol.associatedTypes ?? {}).filter(
			(member) =>
				fixed[member] === undefined && inferred[member] === undefined,
		)

		if (open.length === 0) {
			continue
		}

		let found = readOffMethods(protocol, open, type, type.targetType)

		for (let [member, answers] of found) {
			if (answers.length === 1 || agree(answers)) {
				inferred[member] = answers[0]!.answer
			} else {
				disagreements.set(type, {
					...disagreements.get(type),
					[member]: answers,
				})
			}
		}
	}

	if (Object.keys(inferred).length > 0) {
		type.associatedTypes = { ...fixed, ...inferred }
	}
}

// What one Method binds an associated Type to.
type MethodAnswer = { methodName: string; answer: common.Type }

// The Methods that fix one associated Type differently, by Namespace, for
// the `missing-associated-type` report.
const disagreements = new WeakMap<
	common.NamespaceType,
	Record<string, Array<MethodAnswer>>
>()

// Which Methods fixed an associated Type, and as what, where they disagree.
// Empty where they did not.
export function disagreeingMethods(
	type: common.NamespaceType,
	member: string,
): Array<MethodAnswer> {
	return disagreements.get(type)?.[member] ?? []
}

// Whether every Method fixed the associated Type as one Type.
function agree(answers: Array<MethodAnswer>): boolean {
	let [first] = answers

	return answers.every(
		({ answer }) =>
			matchesTypeWithBindings(
				first!.answer,
				answer,
				createInferenceContext([]),
			) &&
			matchesTypeWithBindings(
				answer,
				first!.answer,
				createInferenceContext([]),
			),
	)
}

// What each of the Namespace's own Methods binds each open associated Type
// to.
function readOffMethods(
	protocol: common.ProtocolType,
	open: Array<string>,
	namespace: common.NamespaceType,
	target: common.Type,
): Map<string, Array<MethodAnswer>> {
	let projections = open.map((member) => projectionName("Self", member))
	let answers = new Map<string, Array<MethodAnswer>>()

	for (let [name, requirement] of Object.entries(protocol.methods)) {
		let written = namespace.methods[name]

		if (
			written === undefined ||
			requirement.kind !== written.kind ||
			(requirement.kind !== "SimpleMethod" &&
				requirement.kind !== "StaticMethod")
		) {
			continue
		}

		let wanted = applyGenericBindings(
			requirement,
			new Map([["Self", target]]),
		) as common.SimpleMethodType | common.StaticMethodType
		let context = createInferenceContext(
			projections.map((projection) => ({
				name: projection,
				infer: true,
				defaultType: null,
			})),
		)

		if (
			!signatureBinds(
				wanted,
				written as common.SimpleMethodType | common.StaticMethodType,
				context,
			)
		) {
			continue
		}

		for (let [projection, answer] of context.bindings) {
			let member = open[projections.indexOf(projection)]!

			answers.set(member, [
				...(answers.get(member) ?? []),
				{ methodName: name, answer },
			])
		}
	}

	return answers
}

// Whether a written Method's signature fits a requirement's, binding the
// associated Types the requirement names on the way.
function signatureBinds(
	wanted: common.BaseFunction,
	written: common.BaseFunction,
	context: ReturnType<typeof createInferenceContext>,
): boolean {
	if (wanted.parameterTypes.length !== written.parameterTypes.length) {
		return false
	}

	for (let [index, parameter] of wanted.parameterTypes.entries()) {
		if (
			!matchesTypeWithBindings(
				parameter.type,
				written.parameterTypes[index]!.type,
				context,
			)
		) {
			return false
		}
	}

	return matchesTypeWithBindings(
		wanted.returnType,
		written.returnType,
		context,
	)
}
