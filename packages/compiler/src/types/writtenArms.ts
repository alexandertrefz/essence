import type { common } from "@essence-lang/interfaces"

// The Records a written Union names, inside the Unions it names too.
// See "Undeclared members" in packages/compiler/src/helpers/DEVELOPMENT.md.
export function writtenRecords(
	written: Array<common.Type | common.GenericUse>,
): Array<common.RecordType> {
	return written.flatMap((arm) =>
		arm.kind === "Union"
			? writtenRecords(arm.types)
			: arm.kind === "Record"
				? [arm]
				: [],
	)
}

// `keeper` with the arms of `taken`, where either came from a written Union.
// An inferred Union collapses by width alone.
export function carryingArms<Kept extends common.Type | common.GenericUse>(
	keeper: Kept,
	taken: common.Type | common.GenericUse,
): Kept {
	return (keeper.kind === "Record" && keeper.writtenArms !== undefined) ||
		(taken.kind === "Record" && taken.writtenArms !== undefined)
		? withArmsOf(keeper, taken)
		: keeper
}

// `keeper` with the arms `taken` declares besides its own.
export function withArmsOf<Kept extends common.Type | common.GenericUse>(
	keeper: Kept,
	taken: common.Type | common.GenericUse,
): Kept {
	if (keeper.kind !== "Record" || taken.kind !== "Record") {
		return keeper
	}

	let arms = new Set([
		...(keeper.writtenArms ?? [keeper]),
		...(taken.writtenArms ?? [taken]),
	])

	return arms.size === 1 ? keeper : { ...keeper, writtenArms: [...arms] }
}
