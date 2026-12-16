// A recursive Type's Descriptor is a `recursive` node, with a `back` node
// wherever the Type names itself again. A `back` stands inside its
// `recursive` node, so each is linked to the nearest one of its name. Nothing
// here may lead to the compiler. See "Recursive Types" in
// packages/client/DEVELOPMENT.md.

import type { Descriptor } from "./descriptor"

export type RecursiveDescriptor = Extract<Descriptor, { kind: "recursive" }>
export type BackDescriptor = Extract<Descriptor, { kind: "back" }>

// Keyed by node, so a Module described again never meets an old body.
const binders = new WeakMap<BackDescriptor, RecursiveDescriptor>()
const linked = new WeakSet<RecursiveDescriptor>()

// The body a `back` node stands for. Its `recursive` node is linked first,
// since every walk reaches a `back` through it.
export function bodyOf(back: BackDescriptor): Descriptor {
	let binder = binders.get(back)

	if (binder === undefined) {
		throw new Error(
			`'${back.name}' was reached outside the recursive Type it names.`,
		)
	}

	return binder.body
}

// Links the `back` nodes of one name inside a `recursive` node to it.
export function linkRecursion(binder: RecursiveDescriptor): void {
	if (linked.has(binder)) {
		return
	}

	linked.add(binder)

	let pending: Array<Descriptor> = [binder.body]

	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		if (next.kind === "back" && next.name === binder.name) {
			binders.set(next, binder)
		}

		pending.push(...partsOf(next))
	}
}

// What a value of a Descriptor holds at its outermost level: a recursive
// Type's body, and any other Descriptor as it is.
export function unfolded(descriptor: Descriptor): Descriptor {
	switch (descriptor.kind) {
		case "recursive":
			linkRecursion(descriptor)

			return descriptor.body
		case "back":
			return bodyOf(descriptor)
		default:
			return descriptor
	}
}

// The Descriptors one level inside another.
export function partsOf(descriptor: Descriptor): Array<Descriptor> {
	switch (descriptor.kind) {
		case "list":
		case "optional":
		case "future":
		case "started":
			return [descriptor.of]
		case "dictionary":
			return [descriptor.key, descriptor.value]
		case "record":
			return Object.values(descriptor.members).map((member) => member.of)
		case "case":
			return Object.values(descriptor.payload).map((member) => member.of)
		case "union":
			return descriptor.arms
		case "function":
			return [
				...descriptor.parameters.map((parameter) => parameter.of),
				descriptor.returns,
			]
		case "recursive":
			return [descriptor.body]
		default:
			return []
	}
}
