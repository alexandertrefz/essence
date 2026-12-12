import type { common } from "@essence-lang/interfaces"

// A refinement whose predicate is still unread exists only while the Enricher
// hoists declarations. A copy of one, or a read of its predicate, goes to the
// open hoist, which `enricher/hoisting.ts` installs. Outside one, meeting
// such a refinement is a Compiler bug. See "Pending refinement copies" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export type RefinementHoist = {
	// Registers a copy against its source, so the fill completes it.
	copied(source: common.RefinementType, copy: common.RefinementType): void
	// What a read of the unread predicate throws, so the reader is retried.
	refused(refinement: common.RefinementType, message: string): unknown
}

let openHoist: RefinementHoist | null = null

// Set when the outermost hoist opens and cleared when it closes.
export function installRefinementHoist(hoist: RefinementHoist | null): void {
	openHoist = hoist
}

// During a hoist a predicate still unread asks the rounds to retry its
// reader once the predicate is filled. Outside one nothing is left to fill it,
// so reading it is a Compiler bug.
export function refusePendingPredicate(
	refinement: common.RefinementType,
): never {
	let message = `Internal Compiler Error: the predicate of refinement '${refinement.name}' was read before it resolved`

	throw openHoist === null
		? new Error(message)
		: openHoist.refused(refinement, message)
}

// Every copy of a refinement goes through here. A copy of a pending one is
// registered against its source, so the fill completes it with the Alias.
export function trackedRefinementCopy(
	source: common.RefinementType,
	copy: common.RefinementType,
): common.RefinementType {
	if (source.conjuncts !== null) {
		return copy
	}

	// Outside an open hoist no fill is left to complete the copy, so a
	// pending refinement reaching here is a Compiler bug.
	if (openHoist === null) {
		refusePendingPredicate(source)
	}

	openHoist.copied(source, copy)

	return copy
}

// The applied spelling stamped onto an instantiation, such as
// `NonEmptyList<String>`. A pending copy taken here is registered too.
export function refinementWithTypeArguments(
	refinement: common.RefinementType,
	typeArguments: Array<common.Type>,
): common.RefinementType {
	return trackedRefinementCopy(refinement, { ...refinement, typeArguments })
}
