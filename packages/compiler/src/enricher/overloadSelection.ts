import type { common } from "@essence-lang/interfaces"

import { containsErrors, Diagnostics } from "../diagnostics/index"
import { type MatchableArgument } from "../types/inference"
import { typeContainsRefinement } from "../types/walks"
import { CandidateSelection } from "./contextualParameters"
import type { Enrichment } from "./enrichment"
import {
	type ArgumentTyper,
	probeOverload,
	type SelectedOverload,
} from "./invocations"

// The order candidates are probed in: entries asking for a refinement first,
// then the rest, stably. See "Choosing an Overload" in DEVELOPMENT.md.
function overloadProbeOrder(
	overloads: Array<common.BaseFunction>,
	receiverParameters: number,
): Array<[number, common.BaseFunction]> {
	let candidates = [...overloads.entries()]

	if (candidates.length < 2) {
		return candidates
	}

	let asking: Array<[number, common.BaseFunction]> = []
	let rest: Array<[number, common.BaseFunction]> = []

	for (let candidate of candidates) {
		let [, overload] = candidate

		if (
			overload.parameterTypes
				.slice(receiverParameters)
				.some((parameter) => typeContainsRefinement(parameter.type))
		) {
			asking.push(candidate)
		} else {
			rest.push(candidate)
		}
	}

	return asking.length === 0 ? candidates : [...asking, ...rest]
}

// What choosing among a call's candidates came to: the candidate selected, if
// any, and what the call's literals reported that stands with it.
export type OverloadSelection = {
	selected: SelectedOverload | undefined
	// The caller keeps these where the call's last word is this selection,
	// and drops them where it commits another.
	literalReports: Diagnostics
}

// Selects an Overload, counting bounds and Error Arguments as part of fitting.
// Falls back on the first candidate whose Arguments matched. A literal's report
// against a candidate it does not fit waits for the selection. See "Choosing an
// Overload" in DEVELOPMENT.md.
export function selectOverload(
	overloads: Array<common.BaseFunction>,
	written: Array<MatchableArgument<Enrichment>>,
	enrichment: Enrichment,
	position: common.Position,
	typer: ArgumentTyper,
	// How many leading Parameters the call did not write: one for a Method's
	// receiver, else none. Read only by `overloadProbeOrder`.
	receiverParameters = 0,
	// Handed to every probe for the one Help it decides.
	atPrintingCall = false,
): OverloadSelection {
	// Among several Overloads, each position the Arguments are read at says
	// so. A `::` call Argument that two Namespaces answer picks by its
	// position only where the call has one candidate.
	let matchableArguments =
		overloads.length === 1
			? written
			: written.map((argument) => ({
					...argument,
					amongOverloads: true as const,
				}))
	let selection = new CandidateSelection(typer, overloads, matchableArguments)
	let selected = selectFittingOverload(
		overloads,
		matchableArguments,
		enrichment,
		position,
		selection,
		receiverParameters,
		atPrintingCall,
	)

	let literalReports = new Diagnostics()

	selection.reportStanding(selected?.index, literalReports)

	return { selected, literalReports }
}

function selectFittingOverload(
	overloads: Array<common.BaseFunction>,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	enrichment: Enrichment,
	position: common.Position,
	selection: CandidateSelection,
	receiverParameters = 0,
	atPrintingCall = false,
): SelectedOverload | undefined {
	let { typer } = selection
	let firstArgumentMatch:
		| { selected: SelectedOverload; sawErrorArgument: boolean }
		| undefined

	// The candidates that fit while a literal's answer is read, or after one
	// fit only by converting an Argument. They are chosen among once every
	// candidate is probed.
	let fitting: Array<SelectedOverload> = []
	// Those of them that converted an Argument, by index.
	let converting = new Set<number>()

	for (let [index, overload] of overloadProbeOrder(
		overloads,
		receiverParameters,
	)) {
		// Up to the first candidate whose Arguments match, a probe reports.
		// Later probes are speculative, so their reports are held until one is
		// selected.
		let trial = firstArgumentMatch === undefined ? null : enrichment.trial()
		let probed = probeOverload(
			overload,
			selection.argumentsFor(index, matchableArguments),
			trial ?? enrichment,
			position,
			typer,
			atPrintingCall,
		)

		if (probed === undefined) {
			continue
		}

		let candidate = {
			index,
			inferred: probed.inferred,
			conformances: probed.conformances,
			diagnostics: [
				...(trial?.diagnostics.reported ?? []),
				...probed.diagnostics,
			],
		}

		if (
			!containsErrors(candidate.diagnostics) &&
			!probed.sawErrorArgument
		) {
			let converts = probed.inferred.positions.some(
				(each) => each?.converted === true,
			)

			// The first candidate that takes the Arguments as written takes
			// the call, unless a literal's answer is still to choose.
			if (
				!converts &&
				fitting.every((each) => converting.has(each.index)) &&
				!selection.answeredBy(index)
			) {
				return candidate
			}

			if (converts) {
				converting.add(index)
			}

			fitting.push(candidate)
			selection.noteFitting(index)
		}

		firstArgumentMatch ??= {
			selected: candidate,
			sawErrorArgument: probed.sawErrorArgument,
		}
	}

	// A candidate that converted no Argument beats one that did, whatever
	// order they are written in.
	let exact = fitting.filter((each) => !converting.has(each.index))
	let ranked = exact.length > 0 ? exact : fitting

	if (ranked.length > 0) {
		let chosen = selection.chooseByAnswers(ranked.map((each) => each.index))
		let selected = ranked.find((each) => each.index === chosen.candidate)!

		// A refused call answers the hole, as `holeDecided` makes one answer.
		// Its refusal waits with the candidate's own reports, so a Namespace
		// the call does not commit reports nothing.
		return chosen.refusal === null
			? selected
			: {
					...selected,
					inferred: {
						...selected.inferred,
						returnType: { kind: "Error" },
					},
					diagnostics: [...selected.diagnostics, ...chosen.refusal],
				}
	}

	if (firstArgumentMatch === undefined) {
		return undefined
	}

	// Nothing held up, so the Invocation owns this candidate's Error Argument,
	// which `reportUnboundGenerics` asks about.
	if (firstArgumentMatch.sawErrorArgument) {
		typer.noteErrorArgument()
	}

	return selection.holeDecided(firstArgumentMatch)
}
