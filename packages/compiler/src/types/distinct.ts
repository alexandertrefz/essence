// What a `distinct` Type is to the relations: a refinement that carries its
// own identity. It flows into its base, and nothing flows into it but a value
// carrying that identity. See "Distinct Types" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"

import { trackedRefinementCopy } from "./pendingRefinements"
import { provenConjuncts } from "./predicates"
import { typeWalkFinds } from "./walks"

export type DistinctType = common.RefinementType & {
	distinct: common.DistinctMark
}

export function isDistinct(type: common.Type): type is DistinctType {
	return type.type === "Refinement" && type.distinct !== undefined
}

// The view of a distinct Type that every importer sees where its Module
// exports it `opaque`. It stands over the Type it veils. See "Opaque exports"
// in packages/compiler/src/modules/DEVELOPMENT.md.
export function isOpaque(type: common.Type): type is DistinctType {
	return isDistinct(type) && type.distinct.opaque === true
}

// The name an opaque view was declared under and its Module's file name, read
// off its identity, which is the Choice rule's.
export function opaqueOwnerOf(type: DistinctType): {
	name: string
	fileName: string
} {
	let identity = type.distinct.identity
	let separator = identity.lastIndexOf("#")
	let modulePath = identity.slice(0, separator)

	return {
		name: identity.slice(separator + 1),
		fileName: modulePath.slice(modulePath.lastIndexOf("/") + 1),
	}
}

// The distinct Types a value of `type` is, outermost first: itself, then
// what it was declared distinct from. `type AdminId = distinct UserId` is both.
export function distinctChain(type: common.Type): Array<DistinctType> {
	let chain: Array<DistinctType> = []

	for (
		let current: common.Type = type;
		current.type === "Refinement";
		current = current.base
	) {
		if (isDistinct(current)) {
			chain.push(current)
		}
	}

	return chain
}

// Every conjunct a refinement proves, a distinct Type's base included. A
// `distinct NonZeroInteger` is still not zero.
export function provenAlongChain(
	refinement: common.RefinementType,
): Array<common.PredicateConjunct> {
	let proven = [...provenConjuncts(refinement)]

	for (
		let current = refinement;
		current.distinct !== undefined && current.base.type === "Refinement";
		current = current.base
	) {
		proven.push(...provenConjuncts(current.base))
	}

	return proven
}

// The Record a distinct Type holds, which its members are read off, or null
// where its base is no Record. An opaque view shows none.
export function distinctRecordOf(type: common.Type): common.RecordType | null {
	return isOpaque(type) ? null : heldRecordOf(type)
}

// The Record behind a distinct Type, an opaque view's too. Its values carry
// their identities at run time.
function heldRecordOf(type: common.Type): common.RecordType | null {
	if (!isDistinct(type)) {
		return null
	}

	let base: common.Type = type.base

	while (base.type === "Refinement") {
		base = base.base
	}

	return base.type === "Record" ? base : null
}

// What members are read through: a distinct Record's Record, and any other
// Type itself.
export function memberView(type: common.Type): common.Type {
	return distinctRecordOf(type) ?? type
}

// What a Match sorts a value by. A distinct Type of anything but a Record
// erases to its base, so a distinct Union is matched by the base's members.
// An opaque view hides its base.
export function matchedView(type: common.Type): common.Type {
	let current = type

	while (
		isDistinct(current) &&
		current.distinct.opaque !== true &&
		heldRecordOf(current) === null
	) {
		current = current.base
	}

	return current
}

// The refinement in this Type that the runtime can not test, or null. A
// distinct Record's values carry their identity, so only it is testable.
export function untestableRefinementIn(
	type: common.Type,
): common.RefinementType | null {
	let found: common.RefinementType | null = null

	typeWalkFinds(type, (record) => {
		if (
			record.type === "Refinement" &&
			heldRecordOf(record as common.Type) === null
		) {
			found = record as unknown as common.RefinementType
		}

		return found !== null
	})

	return found
}

// What the constructor takes: the base, with the `where` clause as a plain
// refinement of it. Nobody declared that refinement, so no narrowing names it.
export function constructedFrom(type: DistinctType): common.Type {
	if (type.conjuncts !== null && type.conjuncts.length === 0) {
		return type.base
	}

	let refinement: common.RefinementType = { ...type }

	delete refinement.distinct

	return trackedRefinementCopy(type, refinement)
}
