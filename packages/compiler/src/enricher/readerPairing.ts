import type { common } from "@essence-lang/interfaces"

import {
	type ArgumentMatchResult,
	type ArgumentPositions,
	type MatchableArgument,
	pairArguments,
} from "../types/inference"

// The Parameters and Arguments of a refused call, as a reader pairs them. Each
// Argument meets the Parameter of its label, or the unlabelled one at its place
// among the unlabelled. A label no Parameter carries meets the Parameter its
// place pairs it with, as `argument-label-mismatch` reads it, or else the one
// Parameter left unpaired. One meeting none is left out. The third list holds
// where each kept Argument was written.
export function pairedByPlace<Reading>(
	parameters: common.BaseFunction["parameterTypes"],
	matchableArguments: Array<MatchableArgument<Reading>>,
): [
	common.BaseFunction["parameterTypes"],
	Array<MatchableArgument<Reading>>,
	Array<number>,
] {
	let unlabelled = parameters.filter((parameter) => parameter.name === null)
	let unlabelledSeen = 0
	let met = matchableArguments.map((argument) =>
		argument.name === null
			? unlabelled[unlabelledSeen++]
			: (parameters.find(
					(candidate) => candidate.name === argument.name,
				) ?? null),
	)
	let taken = new Set(met.filter((parameter) => parameter != null))
	let byPlace = pairArguments(parameters, matchableArguments)

	for (let [index, parameter] of met.entries()) {
		if (parameter !== null) {
			continue
		}

		let atPlace = parameters[byPlace?.forParameter.indexOf(index) ?? -1]
		let left = parameters.filter((candidate) => !taken.has(candidate))
		let chosen =
			atPlace !== undefined && !taken.has(atPlace)
				? atPlace
				: left.length === 1
					? left[0]
					: undefined

		if (chosen !== undefined) {
			met[index] = chosen
			taken.add(chosen)
		}
	}

	let paired: common.BaseFunction["parameterTypes"] = []
	let kept: Array<MatchableArgument<Reading>> = []
	let written: Array<number> = []

	for (let [index, parameter] of met.entries()) {
		if (parameter != null && !paired.includes(parameter)) {
			paired.push(parameter)
			kept.push({ ...matchableArguments[index]!, name: parameter.name })
			written.push(index)
		}
	}

	return [paired, kept, written]
}

// Where a match of the kept Arguments read each written one, in written order.
// An Argument meeting no Parameter was read nowhere.
export function placesInWrittenOrder(
	matched: ArgumentMatchResult,
	written: Array<number>,
	count: number,
): ArgumentPositions {
	let places: ArgumentPositions = Array.from({ length: count }, () => null)

	if (matched.type !== "ArityMismatch") {
		for (let [kept, index] of written.entries()) {
			places[index] = matched.positions[kept] ?? null
		}
	}

	return places
}
