import type { common } from "@essence-lang/interfaces"

import { matchesType } from "./algebra"
import type { Widening } from "./widening"

// A value of a Type that conforms to `P` is admitted where `any P` is
// declared, and boxed there with its witness. Conformance is a question for a
// Scope, which this layer does not hold, so each admission is handed one. See
// "Existentials" in packages/compiler/src/enricher/DEVELOPMENT.md.

// Whether a Type conforms to a Protocol, by its identity.
export type Conforms = (type: common.Type, protocol: string) => boolean

// How a position admits a value of a Type it does not declare. It says which
// Integers widen to a Rational, and which Types go in a box at an `any P`.
export type Admission = {
	widening: Widening
	conforms: Conforms
}

const conformsNowhere: Conforms = () => false

// Every widening and no box, for a reader with no Scope to ask. The validator
// is one, and it admits no box the enricher did not make.
export const unboxedAdmission: Admission = {
	widening: "all",
	conforms: conformsNowhere,
}

// A receiver's, which is no admission: nothing widens and nothing is boxed.
export const noAdmission: Admission = {
	widening: "none",
	conforms: conformsNowhere,
}

// The `any P` a value of this Type is boxed as where `expected` is declared.
// That is `expected` itself, or the Union member that takes the value. A Union
// boxes only where no other member takes the value as it is. Null where no box
// is wanted.
export function boxedExistentialType(
	expected: common.Type,
	actual: common.Type,
	conforms: Conforms,
): common.ExistentialType | null {
	let candidates =
		expected.kind === "Existential"
			? [expected]
			: expected.kind === "Union"
				? expected.types.filter(
						(member): member is common.ExistentialType =>
							member.kind === "Existential",
					)
				: []

	// A box of the declared Protocol stays as it is, and so does a value
	// another member takes. A box of a Protocol that extends it is boxed
	// again, which the runtime folds into the box it already is.
	if (
		candidates.length === 0 ||
		actual.kind === "Error" ||
		(actual.kind === "Existential"
			? candidates.some(
					(candidate) => candidate.constraint === actual.constraint,
				)
			: matchesType(expected, actual))
	) {
		return null
	}

	return (
		candidates.find((candidate) =>
			conforms(actual, candidate.constraint),
		) ?? null
	)
}

// A whole List or Dictionary admitted with its parts boxed. It holds the
// levels down to them, the box, and the Type each part has. A written one is
// boxed part by part instead.
export type BoxedItems = {
	each: Array<common.typed.BoxedStep>
	existential: common.ExistentialType
	itemType: common.Type
}

// A List of conforming values where `List<any P>` is declared, a Dictionary
// whose values conform where `Dictionary<K, any P>` is, or a nesting of them.
// Every part goes in a box, so a part that fits as it is admits nothing.
export function boxedItemsOf(
	expected: common.Type,
	actual: common.Type,
	conforms: Conforms,
): BoxedItems | null {
	let each: Array<common.typed.BoxedStep> = []
	let wanted = expected
	let given = containerOf(actual)

	while (true) {
		if (wanted.kind === "List" && given.kind === "List") {
			each.push("items")
			wanted = wanted.itemType
			given = containerOf(given.itemType)
		} else if (
			wanted.kind === "Dictionary" &&
			given.kind === "Dictionary" &&
			matchesType(wanted.keyType, given.keyType)
		) {
			each.push("values")
			wanted = wanted.valueType
			given = containerOf(given.valueType)
		} else {
			break
		}
	}

	if (each.length === 0 || given.kind === "Unknown") {
		return null
	}

	let existential = boxedExistentialType(wanted, given, conforms)

	return existential === null ? null : { each, existential, itemType: given }
}

// A refined List or Dictionary holds its base's parts, so `NonEmptyList<Square>`
// boxes as a List does. Any other Type is kept, so a distinct item keeps the
// witness of its own conformance.
function containerOf(type: common.Type): common.Type {
	let base = type

	while (base.kind === "Refinement" && base.distinct === undefined) {
		base = base.base
	}

	return base.kind === "List" || base.kind === "Dictionary" ? base : type
}

// Whether a position could box a part of what is written into it. That is an
// `any P`, a Union holding one, or a List, Dictionary or Record holding one.
export function existentialInside(type: common.Type): boolean {
	switch (type.kind) {
		case "Existential":
			return true
		case "Union":
			return type.types.some((member) => member.kind === "Existential")
		case "List":
			return existentialInside(type.itemType)
		case "Dictionary":
			return (
				existentialInside(type.keyType) ||
				existentialInside(type.valueType)
			)
		case "Record":
			return Object.values(type.members).some(existentialInside)
		default:
			return false
	}
}
