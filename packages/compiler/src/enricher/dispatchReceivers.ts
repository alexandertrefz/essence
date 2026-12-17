import type { common, parser } from "@essence-lang/interfaces"

import { displayGenericName } from "../helpers/describe"
import { type Enrichment } from "./enrichment"
import {
	namespacesDeclaringMethod,
	partitionInstanceMethodNamespaces,
	resolveMethodLookupNamespacesForReceiverType,
} from "./resolvers"

// A dispatch branch's Namespaces, looked up for the member under the call's
// specifier. See "Union receivers" in DEVELOPMENT.md.
export function branchNamespaces(
	node: parser.MethodInvocationNode,
	memberType: common.Type,
	enrichment: Enrichment,
): Map<string, common.NamespaceType> {
	return namespacesDeclaringMethod(
		node.member.content,
		resolveMethodLookupNamespacesForReceiverType(
			memberType,
			node.namespaceSpecifier,
			enrichment,
		),
		memberType,
		enrichment,
		node.position,
		node.namespaceSpecifier,
	)
}

// Whether a member answers the call, read as the dispatch reads it, for the
// Notes of a member that does not.
export function answersFor(
	node: parser.MethodInvocationNode,
	memberType: common.Type,
	enrichment: Enrichment,
): boolean {
	let namespaces = namespacesDeclaringMethod(
		node.member.content,
		resolveMethodLookupNamespacesForReceiverType(
			memberType,
			null,
			enrichment,
		),
		memberType,
		enrichment,
		node.position,
	)

	return (
		partitionInstanceMethodNamespaces(node.member.content, namespaces)
			.instanceNamespaces.size > 0
	)
}

// A Type Parameter a branch's Method leaves unbound, and whether that Method
// takes a witness for it.
export type UnboundGeneric = { name: string; witnessed: boolean }

export function unboundGenericsOf(
	resolved: Resolution & { unboundGenerics: Array<string> },
	node: parser.MethodInvocationNode,
): Array<UnboundGeneric> {
	let witnessed = witnessedGenerics(resolved, node)

	return resolved.unboundGenerics.map((name) => ({
		name,
		witnessed: witnessed.includes(name),
	}))
}

// The Type Parameters each branch of a call reports unbound, each name once
// per call, whatever order the branches stand in. One a branch's Method takes
// a witness for is reported, since the branch would run without one. Any
// other is decided where a branch calling the same Method binds it. See
// "Union receivers" in DEVELOPMENT.md.
export function unboundToReport(
	branches: Array<{
		dispatchCase: common.DispatchCase
		unbound: Array<UnboundGeneric>
	}>,
): Array<Array<string>> {
	let reported = new Set<string>()
	// By the name as shown, which a branch's Method may share with another's.
	let leaves = (
		branch: { unbound: Array<UnboundGeneric> },
		name: string,
	): boolean =>
		branch.unbound.some(
			(unbound) =>
				displayGenericName(unbound.name) === displayGenericName(name),
		)

	return branches.map((branch) => {
		let fresh = branch.unbound
			.filter(
				({ name, witnessed }) =>
					!reported.has(displayGenericName(name)) &&
					(witnessed ||
						!branches.some(
							(other) =>
								callsSameMethod(
									other.dispatchCase,
									branch.dispatchCase,
								) && !leaves(other, name),
						)),
			)
			.map(({ name }) => name)

		for (let name of fresh) {
			reported.add(displayGenericName(name))
		}

		return fresh
	})
}

function callsSameMethod(
	dispatchCase: common.DispatchCase,
	other: common.DispatchCase,
): boolean {
	return (
		dispatchCase.namespaceName === other.namespaceName &&
		dispatchCase.overloadedMethodIndex === other.overloadedMethodIndex &&
		dispatchCase.providedBy === other.providedBy
	)
}

type Resolution = {
	namespaceType: common.NamespaceType
	overloadedMethodIndex: number | null
}

// Whether the Method a branch resolved to takes a witness Parameter: a bounded
// Type Parameter of its own, or a Protocol's conformance that provides it.
export function takesWitnesses(
	resolved: Resolution,
	node: parser.MethodInvocationNode,
): boolean {
	return (
		resolved.namespaceType.providedBy !== undefined ||
		signatureOf(resolved, node) === undefined ||
		witnessedGenerics(resolved, node).length > 0
	)
}

function witnessedGenerics(
	resolved: Resolution,
	node: parser.MethodInvocationNode,
): Array<string> {
	return (signatureOf(resolved, node)?.generics ?? [])
		.filter((generic) => (generic.constraint ?? null) !== null)
		.map((generic) => generic.name)
}

function signatureOf(
	resolved: Resolution,
	node: parser.MethodInvocationNode,
): common.BaseFunction | undefined {
	let method = resolved.namespaceType.methods[node.member.content]
	let index = resolved.overloadedMethodIndex

	if (method?.kind === "SimpleMethod") {
		return method
	}

	return method?.kind === "OverloadedMethod" && index !== null
		? method.overloads[index]
		: undefined
}
