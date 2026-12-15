import type { common } from "@essence-lang/interfaces"

import { matchesType } from "./algebra"

// A value of a Type that conforms to `P` is admitted where `any P` is
// declared, and boxed there with its witness. Conformance is a question for
// the Module's Scope, which this layer does not hold, so the enricher hands
// it in for the time it runs. Outside that, nothing is admitted, so a value
// left unboxed is a mismatch. See "Existentials" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

type ConformanceOracle = (type: common.Type, protocol: string) => boolean

let oracles: Array<ConformanceOracle> = []

export function underConformanceOracle<Result>(
	oracle: ConformanceOracle,
	work: () => Result,
): Result {
	oracles.push(oracle)

	try {
		return work()
	} finally {
		oracles.pop()
	}
}

// Whether a Type conforms to a Protocol, where an enrichment can say so.
export function conformsNow(type: common.Type, protocol: string): boolean {
	return oracles.at(-1)?.(type, protocol) === true
}

// The `any P` a value of this Type is boxed as where `expected` is declared.
// That is `expected` itself, or the Union member that takes the value. A Union
// boxes only where no other member takes the value as it is. Null where no box
// is wanted.
export function boxedExistentialType(
	expected: common.Type,
	actual: common.Type,
): common.ExistentialType | null {
	let candidates =
		expected.type === "Existential"
			? [expected]
			: expected.type === "Union"
				? expected.types.filter(
						(member): member is common.ExistentialType =>
							member.type === "Existential",
					)
				: []

	// A box of the declared Protocol stays as it is, and so does a value
	// another member takes. A box of a Protocol that extends it is boxed
	// again, which the runtime folds into the box it already is.
	if (
		candidates.length === 0 ||
		actual.type === "Error" ||
		(actual.type === "Existential"
			? candidates.some(
					(candidate) => candidate.constraint === actual.constraint,
				)
			: matchesType(expected, actual))
	) {
		return null
	}

	return (
		candidates.find((candidate) =>
			conformsNow(actual, candidate.constraint),
		) ?? null
	)
}

// Whether a position could box a part of what is written into it. That is an
// `any P`, a Union holding one, or a List, Dictionary or Record holding one.
export function existentialInside(type: common.Type): boolean {
	switch (type.type) {
		case "Existential":
			return true
		case "Union":
			return type.types.some((member) => member.type === "Existential")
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
