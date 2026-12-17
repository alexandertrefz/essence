import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import {
	describeType,
	erasedDispatchEvidence,
	type Spelling,
	spellType,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { typeContainsRefinement } from "../types/walks"
import { reportDispatchApplicationOverlap } from "./applicationOverlap"
import { reportDispatchEmptyContainerOverlap } from "./emptyOverlap"
import {
	acceptsAllAtRuntime,
	crossingApplication,
	type DispatchSite,
	emptyCrossover,
	nestedCrossing,
	overlapsAtRuntime,
	type RefinedOverlap,
	refinedOverlap,
} from "./runtimeOverlap"

// Dispatch branches are picked like Match Cases, so a branch can swallow a
// later one through what the runtime can not see. Two branches are compared at
// the one value they are told apart by. See "Runtime overlap" in
// DEVELOPMENT.md.
export function validateDispatchCases(
	node: common.typed.MethodInvocationNode,
	dispatchCases: Array<common.DispatchCase>,
	// How a report writes a declared name for the Program's reader.
	spell: Spelling,
	diagnostics: Diagnostics,
): void {
	for (let index = 0; index < dispatchCases.length; index++) {
		for (let later = index + 1; later < dispatchCases.length; later++) {
			if (sameBranchCode(dispatchCases[index], dispatchCases[later])) {
				continue
			}

			let apart = tellingPlace(
				node,
				dispatchCases[index],
				dispatchCases[later],
			)

			if (apart === null) {
				continue
			}

			let { site, earlierType, laterType } = apart
			let refined = refinedOverlap(earlierType, laterType)

			if (acceptsAllAtRuntime(earlierType, laterType)) {
				let erased =
					refined === null
						? erasedDispatchEvidence(
								earlierType,
								laterType,
								site.noun,
								spell,
							)
						: refinedDispatchEvidence(
								refined,
								laterType,
								site,
								spell,
							)

				diagnostics.reportError(
					`The branch for ${describeType(laterType)} can never run`,
					node.member.position,
					{
						code: "erased-case-conflict",
						labels: [
							primary(
								node.member.position,
								`${describeType(earlierType)} answers for every value it would take`,
							),
							secondary(
								site.position,
								`this is ${withArticle(describeType(site.type))}`,
							),
						],
						notes: [pickedNote(site), erased.note],
						// A Match would meet the same conflict, so the Help asks
						// for member Types the runtime can tell apart.
						helps: [erased.help],
					},
				)

				return
			}

			let crossing = crossingApplication(earlierType, laterType)
			let nested =
				crossing === null
					? nestedCrossing(earlierType, laterType, laterType)
					: { path: [], crossings: [crossing] }

			if (nested !== null) {
				reportDispatchApplicationOverlap(
					node,
					site,
					{ earlier: earlierType, later: laterType },
					nested,
					apart.members(dispatchCases),
					spell,
					diagnostics,
				)

				return
			}

			let crossover = emptyCrossover(earlierType, laterType, laterType)

			if (crossover !== null) {
				reportDispatchEmptyContainerOverlap(
					node,
					site,
					earlierType,
					laterType,
					crossover,
					diagnostics,
				)

				return
			}

			if (refined?.decided === true) {
				reportRefinedDispatchOverlap(
					node,
					site,
					earlierType,
					laterType,
					refined,
					spell,
					diagnostics,
				)

				return
			}

			if (overlapsAtRuntime(earlierType, laterType)) {
				reportDispatchOverlap(
					node,
					site,
					earlierType,
					laterType,
					refined,
					spell,
					diagnostics,
				)

				return
			}
		}
	}
}

// Where two branches are told apart, when that is one place: the receiver,
// or a split Argument, with the members each branch is for there. A place one
// branch does not test agrees with any member. Branches apart in several
// places are compared through the pairs apart in one. Each place's members
// are tried for every member of the others.
function tellingPlace(
	node: common.typed.MethodInvocationNode,
	earlier: common.DispatchCase,
	later: common.DispatchCase,
): {
	site: DispatchSite
	earlierType: common.Type
	laterType: common.Type
	// Every member of the place, which a Help may list.
	members: (dispatchCases: Array<common.DispatchCase>) => Array<common.Type>
} | null {
	let places: Array<NonNullable<ReturnType<typeof tellingPlace>>> = []

	// The branches of one member share its Type object.
	if (
		earlier.memberType !== null &&
		later.memberType !== null &&
		earlier.memberType !== later.memberType
	) {
		places.push({
			site: {
				position: node.base.position,
				type: node.base.type,
				noun: "receiver",
			},
			earlierType: earlier.memberType,
			laterType: later.memberType,
			members: (dispatchCases) =>
				distinct(
					dispatchCases.flatMap((dispatchCase) =>
						dispatchCase.memberType === null
							? []
							: [dispatchCase.memberType],
					),
				),
		})
	}

	for (let { index, memberType } of earlier.argumentMembers) {
		let laterMember = later.argumentMembers.find(
			(member) => member.index === index,
		)?.memberType

		if (laterMember === undefined || laterMember === memberType) {
			continue
		}

		let argument = node.arguments[index]!.value

		places.push({
			site: {
				position: argument.position,
				type: argument.type,
				noun: "Argument",
			},
			earlierType: memberType,
			laterType: laterMember,
			members: (dispatchCases) =>
				distinct(
					dispatchCases.flatMap((dispatchCase) =>
						dispatchCase.argumentMembers
							.filter((member) => member.index === index)
							.map((member) => member.memberType),
					),
				),
		})
	}

	return places.length === 1 ? places[0]! : null
}

function distinct(members: Array<common.Type>): Array<common.Type> {
	return members.filter((member, index) => members.indexOf(member) === index)
}

function pickedNote(site: DispatchSite): string {
	return `A branch is picked by the ${site.noun}'s Type at runtime, and the first one that fits wins.`
}

// Two branches a refinement's predicate alone would tell apart. The check sees
// only the bases, so a value the later branch is for runs the earlier one.
function reportRefinedDispatchOverlap(
	node: common.typed.MethodInvocationNode,
	site: DispatchSite,
	earlierType: common.Type,
	laterType: common.Type,
	refined: RefinedOverlap,
	spell: Spelling,
	diagnostics: Diagnostics,
): void {
	let erased = refinedDispatchEvidence(refined, laterType, site, spell)

	diagnostics.reportError(
		`The branch for ${describeType(laterType)} never sees some of its values`,
		node.member.position,
		{
			code: "erased-case-conflict",
			labels: [
				primary(
					node.member.position,
					`a value only a refinement's predicate tells apart takes the branch for ${describeType(earlierType)}, which is tried first`,
				),
				secondary(
					site.position,
					`this is ${withArticle(describeType(site.type))}`,
				),
			],
			notes: [pickedNote(site), erased.note],
			helps: [erased.help],
		},
	)
}

// Why a refinement makes two branches one question, and the call that asks
// none: a value of one member Type runs its own Namespace's Method.
function refinedDispatchEvidence(
	refined: RefinedOverlap,
	laterType: common.Type,
	site: DispatchSite,
	spell: Spelling,
): { note: string; help: string } {
	let base = describeType(eraseRefinements(refined.matcher))
	let taken = describeType(refined.member)

	return {
		note: `A refinement's predicate does not survive to runtime, so the check for ${describeType(refined.matcher)} asks only for ${withArticle(base)}, ${taken === base ? `and every ${base} passes it` : `which ${withArticle(taken)} is too`}.`,
		help: oneMemberHelp(laterType, site, spell),
	}
}

function oneMemberHelp(
	laterType: common.Type,
	site: DispatchSite,
	spell: Spelling,
): string {
	let spelled = spellType(laterType, spell)

	return site.noun === "receiver"
		? `Call the Method on a value of one member Type, such as '${spelled}', so its own Namespace answers without a runtime check.`
		: `Pass a value of one member Type, such as '${spelled}', so one overload answers without a runtime check.`
}

// Two branches whose member Types share values, with no erasure to blame.
// The first branch takes them, in an order the reader never wrote, so a Match
// lets the reader write it. Where a refinement may or may not turn the values
// away, the report says only what is known. Where a member Type holds a
// refinement, no Matcher can test it, so the Help asks for one member Type.
function reportDispatchOverlap(
	node: common.typed.MethodInvocationNode,
	site: DispatchSite,
	earlierType: common.Type,
	laterType: common.Type,
	refined: RefinedOverlap | null,
	spell: Spelling,
	diagnostics: Diagnostics,
): void {
	let earlier = describeType(earlierType)
	let later = describeType(laterType)

	diagnostics.reportWarning(
		refined === null
			? `The branch for ${later} never sees the values ${earlier} shares with it`
			: `The branch for ${later} never sees the values the branch for ${earlier} takes too`,
		node.member.position,
		{
			code: "dispatch-overlap",
			labels: [
				primary(
					node.member.position,
					refined === null
						? `a value of both takes the branch for ${earlier}, which is tried first`
						: `a value that passes the check for ${earlier} takes that branch, which is tried first`,
				),
				secondary(
					site.position,
					`this is ${withArticle(describeType(site.type))}`,
				),
			],
			notes: [
				pickedNote(site),
				refined === null
					? `A value can be ${withArticle(earlier)} and ${withArticle(later)} at once, and fits both branches.`
					: `${describeType(refined.matcher)} and ${describeType(refined.member)} are both checked as ${withArticle(describeType(eraseRefinements(refined.matcher)))}, and the compiler does not decide whether every ${describeType(refined.member)} is ${withArticle(describeType(refined.matcher))}.`,
			],
			helps: [
				typeContainsRefinement(earlierType) ||
				typeContainsRefinement(laterType)
					? oneMemberHelp(laterType, site, spell)
					: `Match the ${site.noun} with a Case for each member Type, in the order their shared values should go, and call the Method inside each.`,
			],
		},
	)
}

// Whether two branches emit the same call: one Method, taking no witness, with
// no literal typed for the branch and no derived comparison. Which of them a
// value takes then changes nothing.
function sameBranchCode(
	first: common.DispatchCase,
	second: common.DispatchCase,
): boolean {
	return [first, second].every(
		(branch) =>
			branch.namespaceName === first.namespaceName &&
			branch.overloadedMethodIndex === first.overloadedMethodIndex &&
			branch.providedBy === first.providedBy &&
			branch.omittedParameterIndices.join() ===
				first.omittedParameterIndices.join() &&
			!branch.takesWitnesses &&
			branch.conformances.length === 0 &&
			branch.contextualArguments.length === 0 &&
			branch.widenedArguments === undefined &&
			branch.boxedArguments === undefined &&
			branch.derivedDescriptor === undefined &&
			branch.derivedMembers === undefined,
	)
}
