import type { common } from "@essence-lang/interfaces"

import { matchesType } from "./algebra"
import { exposed } from "./recursive"
import { typeWalkFinds } from "./walks"

// A value of a recursive Type is held at its unfolding. Folding it back to
// the edge lets a reader name the whole Type at the outermost level too. Kept
// apart from `recursive.ts`, which `algebra.ts` imports.

// The back edge inside a Type that unfolds to that Type itself, if any.
export function foldedEdge(type: common.Type): common.RecursiveType | null {
	if (type.type !== "Union" && type.type !== "Record") {
		return null
	}

	let found: common.RecursiveType | null = null

	typeWalkFinds(type, (record) => {
		if (record.type !== "Recursive") {
			return false
		}

		let edge = record as unknown as common.RecursiveType
		let unfolded = exposed(edge)

		if (
			unfolded === type ||
			(matchesType(unfolded, type) && matchesType(type, unfolded))
		) {
			found = edge
		}

		return found !== null
	})

	return found
}
