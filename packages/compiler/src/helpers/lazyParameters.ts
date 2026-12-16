import type { common } from "@essence-lang/interfaces"

import { openArgumentHoles } from "./defaults"

// Which Arguments a call holds back, read off the signature it resolved to.
// See "Lazy Parameters" in packages/compiler/src/parser/DEVELOPMENT.md.

type Signature = { parameterTypes: Array<common.Parameter> }

// The one signature a callee Type and its Overload index name, or null where
// the Type is no callable one.
export function selectedSignature(
	type: common.Type | common.MethodType,
	overloadedMethodIndex: number | null,
): Signature | null {
	if ("overloads" in type) {
		return overloadedMethodIndex === null
			? null
			: (type.overloads[overloadedMethodIndex] ?? null)
	}

	return "parameterTypes" in type ? type : null
}

// The signature a Method call resolved to in its Namespace.
export function methodSignature(
	namespaceType: common.NamespaceType,
	name: string,
	overloadedMethodIndex: number | null,
): Signature | null {
	let method = namespaceType.methods[name]

	return method === undefined
		? null
		: selectedSignature(method, overloadedMethodIndex)
}

// The positions of the lazy Parameters, over the full signature. A Method's
// receiver is its first Parameter.
export function lazyIndices(signature: Signature | null): Set<number> {
	let indices = new Set<number>()

	for (let [index, parameter] of (
		signature?.parameterTypes ?? []
	).entries()) {
		if (parameter.lazy === true) {
			indices.add(index)
		}
	}

	return indices
}

// Whether a callable Type holds any Argument back, which makes it a value no
// call through a Function Type could honour.
export function hasLazyParameter(type: common.Type): boolean {
	if ("overloads" in type) {
		return (type.overloads as Array<Signature>).some((overload) =>
			overload.parameterTypes.some(
				(parameter) => parameter.lazy === true,
			),
		)
	}

	return (
		"parameterTypes" in type &&
		(type.parameterTypes as Array<common.Parameter>).some(
			(parameter) => parameter.lazy === true,
		)
	)
}

// The written Arguments a call that dispatches over a Union holds back, by
// index. Every branch must hold back the same ones, since the Arguments are
// passed once for all of them. Null where branches disagree, which
// `lazy-dispatch` refuses.
export function dispatchedLazyIndices(
	node: common.typed.MethodInvocationNode,
): Set<number> | null {
	let agreed: Set<number> | null = null

	for (let dispatchCase of node.dispatch ?? []) {
		let lazy = lazyIndices(
			methodSignature(
				dispatchCase.namespaceType,
				node.member.name,
				dispatchCase.overloadedMethodIndex,
			),
		)
		let slots = openArgumentHoles<number | null>(
			[null],
			node.arguments.map((_, index) => index),
			dispatchCase.omittedParameterIndices,
			[],
			() => null,
		)
		let held = new Set(
			slots.flatMap((written, index) =>
				written !== null && lazy.has(index) ? [written] : [],
			),
		)

		if (agreed === null) {
			agreed = held
		} else if (
			agreed.size !== held.size ||
			[...held].some((index) => !agreed!.has(index))
		) {
			return null
		}
	}

	return agreed ?? new Set()
}

// The written Arguments a typed call holds back, each at a lazy position of
// the signature it resolved to. A dispatched call holds back those every
// branch agrees on.
export function heldArguments(
	node:
		| common.typed.MethodInvocationNode
		| common.typed.FunctionInvocationNode,
): Array<common.typed.ExpressionNode> {
	let receiver: Array<common.typed.ArgumentNode | null> = []
	let signature: Signature | null

	if (node.nodeType === "MethodInvocation") {
		if (node.dispatch !== null) {
			let held = dispatchedLazyIndices(node) ?? new Set()

			return node.arguments.flatMap((argument, index) =>
				held.has(index) ? [argument.value] : [],
			)
		}

		receiver = [null]
		signature = methodSignature(
			node.namespace.type,
			node.member.name,
			node.overloadedMethodIndex,
		)
	} else {
		signature = selectedSignature(
			node.name.type,
			node.overloadedMethodIndex,
		)
	}

	let lazy = lazyIndices(signature)

	if (lazy.size === 0) {
		return []
	}

	let slots = openArgumentHoles<common.typed.ArgumentNode | null>(
		receiver,
		node.arguments,
		node.omittedParameterIndices,
		[],
		() => null,
	)

	return slots.flatMap((argument, index) =>
		argument !== null && lazy.has(index) ? [argument.value] : [],
	)
}
