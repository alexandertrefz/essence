import type { AnyType } from "./type"

// Where a module that owns a container says how its values render and compare.
// This module imports nothing at run time. See "The kind registry" in
// DEVELOPMENT.md.
const kinds = new Map<string, RegisteredKind>()

// The width a single-line rendering may reach before it breaks over lines,
// shared so a registered renderer breaks where the printer around it does.
export const singleLineMaxLength = 60

// The Choice and Case of a tag, without the Module a user Choice's tag starts
// with. See "Case text" in DEVELOPMENT.md. The `-1` guard is for the reader:
// slicing would answer a tag with no `#` whole anyway.
export function caseText(tag: string): string {
	let separator = tag.lastIndexOf("#")

	return separator === -1
		? tag
		: tag.slice(tag.lastIndexOf("#", separator - 1) + 1)
}

export type RegisteredKind = {
	// The brackets the printer and the difference in `Testing.ts` write around
	// the parts.
	open: string
	close: string
	// What the value holds, each value under its key in the kind's order. The
	// printer and a Choice's derived equality walk them from stacks of their own.
	// `null` for a kind that shows nothing of what it holds.
	entries: (value: AnyType) => Array<[AnyType, AnyType]> | null
	// The rendering where there are no entries to show.
	bare: string
	// The parts the difference pairs two values up by, each under the name a
	// reader reads it by. Naming a part renders it, so the renderer comes in.
	parts: (
		value: AnyType,
		render: (value: AnyType) => string,
	) => Array<[string, AnyType]>
	// The universal comparison's pairs: what the two values hold, paired up
	// flat, for the comparison to walk from its own stack. `null` where the two
	// already differ. `sameKey` finds a key, and the kind may use an index of
	// its own for that.
	equalParts: (
		first: AnyType,
		second: AnyType,
		sameKey: (first: AnyType, second: AnyType) => boolean,
	) => Array<AnyType> | null
}

// Called by the owning module under the tag its values carry. Registering the
// same module twice replaces the kind with itself.
export function registerKind(tag: string, kind: RegisteredKind): void {
	kinds.set(tag, kind)
}

// `undefined` for a tag no loaded module registered, where each walk keeps its
// own answer for an unknown value.
export function kindOf(tag: string): RegisteredKind | undefined {
	return kinds.get(tag)
}
