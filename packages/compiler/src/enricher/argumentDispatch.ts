import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { countOf, describeType, withArticle } from "../helpers/describe"
import {
	flattenUnionMembers,
	typeContainsError,
	typeContainsUnknown,
} from "../types/walks"
import { reportAmbiguousNamespace } from "./ambiguousNamespaces"
import { discardingLiteralReports, needsContext } from "./contextualParameters"
import { branchNamespaces } from "./dispatchReceivers"
import type { Enrichment } from "./enrichment"
import {
	candidateNamespaceName,
	joinedWithAnd,
	reportUndecidedReceiverType,
} from "./invocationRefusals"
import { type ArgumentTyper, typerSplittingArguments } from "./invocations"
import { silently } from "./probes"
import { partitionInstanceMethodNamespaces } from "./resolvers"
import {
	type ResolvedBranch,
	resolvedBranches,
	type SettledCase,
	settledCase,
} from "./unionDispatch"

// A call dispatching over more combinations of member Types than this is
// refused. The emitted code carries one branch per combination at the call.
// See "Union Arguments" in DEVELOPMENT.md.
const maxDispatchCases = 64

// One Union-typed Argument a call splits by member.
export type SplitArgument = {
	index: number
	unionType: common.UnionType
	members: Array<common.Type>
}

// One member of each split Argument, in the order they are written.
export type ArgumentCombination = common.DispatchCase["argumentMembers"]

// One combination no overload takes, with the receiver's member it was tried
// for, or null for a receiver that is no Union.
type RefusedCombination = {
	member: common.Type | null
	combination: ArgumentCombination
}

// The Arguments a call splits by member: each whose Type, as the typer gives
// it, is a Union without an Error in it. Where one splits, every Argument the
// typer types once is read here, outside the combinations' probes, so its
// reports are never held with theirs.
export function splitArgumentsOf(
	node: parser.MethodInvocationNode,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): Array<SplitArgument> {
	let split: Array<SplitArgument> = []

	for (let [index, argument] of node.arguments.entries()) {
		let value = argument.value

		// A Case construction and a member path read their Type off the
		// Parameter, so they have no member of their own. A Function literal
		// is no Union.
		if (
			value.nodeType === "CaseValue" ||
			value.nodeType === "MemberPath" ||
			value.nodeType === "FunctionValue"
		) {
			continue
		}

		let type = typer.enrichedArgumentValue(value, enrichment).type

		if (type.kind === "Union" && !typeContainsError(type)) {
			split.push({
				index,
				unionType: type,
				members: flattenUnionMembers(type),
			})
		}
	}

	// An annotated literal is typed once too. A call that does not split
	// reads it later, as a refused call's Argument.
	if (split.length > 0) {
		for (let { value } of node.arguments) {
			if (
				value.nodeType === "FunctionValue" &&
				!needsContext(value.value)
			) {
				typer.enrichedArgumentValue(value, enrichment)
			}
		}
	}

	return split
}

// Every combination of the split Arguments' members, the first Argument's
// member changing slowest.
function argumentCombinations(
	split: Array<SplitArgument>,
): Array<ArgumentCombination> {
	let combinations: Array<ArgumentCombination> = [[]]

	for (let argument of split) {
		combinations = combinations.flatMap((combination) =>
			argument.members.map((memberType) => [
				...combination,
				{ index: argument.index, memberType },
			]),
		)
	}

	return combinations
}

// The receiver's members times each split Argument's.
function dispatchCaseCount(
	receiverMembers: number,
	split: Array<SplitArgument>,
): number {
	return split.reduce(
		(count, argument) => count * argument.members.length,
		receiverMembers,
	)
}

// The receiver a call's Union-typed Arguments are split for. It is a receiver
// that is no Union, or one member of a Union receiver.
type SplitReceiver = {
	// The receiver as written, which every candidate is matched against.
	baseType: common.Type
	// The Union receiver and the member this branch is for. Both are null for
	// a receiver that is no Union.
	union: common.UnionType | null
	member: common.Type | null
	// Whether a Namespace covering the whole Union receiver declares the
	// Method. Its refusal of the Arguments then stands for any refused
	// combination, so no Case the author never wrote is named.
	covered?: boolean
	// The Union receiver's members after this one, which a refusal counts.
	later: Array<common.Type>
}

// What splitting a call's Union-typed Arguments made of it. With `none`, the
// caller's own refusal stands: no Argument splits, or no combination resolves.
// `refused` has been reported.
type ArgumentDispatch =
	| { kind: "none" }
	| { kind: "refused" }
	| { kind: "resolved"; cases: Array<SettledCase> }

// One combination's probe, held until the call commits to every combination
// or to none.
type CombinationProbe = {
	combination: ArgumentCombination
	typer: ArgumentTyper
	resolvedMethods: Array<ResolvedBranch>
	diagnostics: Diagnostics
}

// Resolves the call once per combination of its Union-typed Arguments'
// members. The receiver has one member Type, and no candidate takes the
// Arguments for it whole. See "Union Arguments" in DEVELOPMENT.md.
export function resolveArgumentDispatch(
	node: parser.MethodInvocationNode,
	receiver: SplitReceiver,
	namespaces: Map<string, common.NamespaceType>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	split: Array<SplitArgument>,
): ArgumentDispatch {
	if (split.length === 0) {
		return { kind: "none" }
	}

	let count = dispatchCaseCount(
		receiver.union === null
			? 1
			: flattenUnionMembers(receiver.union).length,
		split,
	)

	if (count > maxDispatchCases) {
		// A call no combination could resolve is refused for its Arguments,
		// not for their count.
		if (
			!eachArgumentFits(
				node,
				receiver,
				namespaces,
				enrichment,
				typer,
				split,
			)
		) {
			return { kind: "none" }
		}

		return refusal(receiver, () =>
			reportTooManyDispatchCases(
				node,
				receiver.union,
				split,
				count,
				enrichment.diagnostics,
			),
		)
	}

	// Every combination is probed before any commits, since one that no
	// candidate takes refuses the call.
	let probes = argumentCombinations(split).map((combination) =>
		probeCombination(
			node,
			receiver,
			namespaces,
			enrichment,
			typer,
			combination,
		),
	)

	// Splitting answers nothing, so the call's refusal of the whole Union is
	// the one to read.
	if (probes.every((probe) => probe.resolvedMethods.length === 0)) {
		return { kind: "none" }
	}

	let unsettled = probes.find((probe) => probe.resolvedMethods.length !== 1)

	if (unsettled === undefined) {
		return {
			kind: "resolved",
			cases: probes.map((probe) => {
				// What the probe reported, now that its combination stands.
				enrichment.diagnostics.keep(probe.diagnostics)

				return settledCase(
					node,
					enrichment,
					probe.typer,
					probe.resolvedMethods[0]!,
					{
						memberType: receiver.member,
						argumentMembers: probe.combination,
						receiverType: receiver.member ?? receiver.baseType,
					},
				)
			}),
		}
	}

	if (unsettled.resolvedMethods.length > 1) {
		return refusal(receiver, () =>
			reportUnsettledCombination(
				node,
				receiver,
				unsettled,
				split,
				enrichment,
				typer,
			),
		)
	}

	return refusal(receiver, () =>
		reportRefusedCombination(
			node,
			receiver,
			split,
			unsettled.combination,
			probes
				.filter((probe) => probe.resolvedMethods.length > 0)
				.map((probe) => probe.combination),
			[
				...probes
					.filter(
						(probe) =>
							probe !== unsettled &&
							probe.resolvedMethods.length === 0,
					)
					.map((probe) => ({
						member: receiver.member,
						combination: probe.combination,
					})),
				...receiver.later.flatMap((member) =>
					refusedCombinationsFor(
						node,
						receiver,
						member,
						enrichment,
						typer,
						split,
					),
				),
			],
			enrichment.diagnostics,
		),
	)
}

// A refusal reported here names the receiver's member. Where a Namespace
// covering the whole receiver declares the Method, the caller reports its
// refusal instead, against the receiver as written.
function refusal(
	receiver: SplitReceiver,
	report: () => void,
): ArgumentDispatch {
	if (receiver.covered === true) {
		return { kind: "none" }
	}

	report()

	return { kind: "refused" }
}

// One combination resolved under a typer reading each split Argument as its
// member there. What the probe reports is held with it.
function probeCombination(
	node: parser.MethodInvocationNode,
	receiver: SplitReceiver,
	namespaces: Map<string, common.NamespaceType>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	combination: ArgumentCombination,
): CombinationProbe {
	let combinationTyper = typerSplittingArguments(node, typer, combination)
	let trial = enrichment.trial()
	let resolvedMethods = resolvedBranches(
		node,
		receiver,
		namespaces,
		trial,
		combinationTyper,
	)

	return {
		combination,
		typer: combinationTyper,
		resolvedMethods,
		diagnostics: trial.diagnostics,
	}
}

// The combinations a later member of the Union receiver refuses, asked
// silently, so that a refusal can count them. A member that takes the
// Arguments whole refuses none.
function refusedCombinationsFor(
	node: parser.MethodInvocationNode,
	receiver: SplitReceiver,
	member: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	split: Array<SplitArgument>,
): Array<RefusedCombination> {
	let { instanceNamespaces } = partitionInstanceMethodNamespaces(
		node.member.content,
		branchNamespaces(node, member, enrichment),
	)

	// A member without the Method is refused for that, not for an overload.
	if (instanceNamespaces.size === 0) {
		return []
	}

	let refuses = (combinationTyper: ArgumentTyper, trial: Enrichment) =>
		resolvedBranches(
			node,
			{ baseType: receiver.baseType, member },
			instanceNamespaces,
			trial,
			combinationTyper,
		).length === 0

	let refused = silentlyWithoutLiterals(
		(trial) =>
			refuses(typer, trial)
				? argumentCombinations(split).filter((combination) =>
						refuses(
							typerSplittingArguments(node, typer, combination),
							trial,
						),
					)
				: [],
		enrichment,
	)

	return refused.map((combination) => ({ member, combination }))
}

// Whether each split Argument has a member some candidate takes, with every
// other split Argument read as an Error, which every Parameter takes. Without
// one, no combination resolves. It asks one probe per member rather than one
// per combination.
function eachArgumentFits(
	node: parser.MethodInvocationNode,
	receiver: SplitReceiver,
	namespaces: Map<string, common.NamespaceType>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	split: Array<SplitArgument>,
): boolean {
	let anything: common.Type = { kind: "Error" }

	// The Errors stand in for other Arguments only here, so the call keeps no
	// Error Argument from them.
	return typer.probeErrorArguments(() =>
		silentlyWithoutLiterals(
			(trial) =>
				split.every((argument) =>
					argument.members.some((memberType) => {
						let combination = split.map((other) => ({
							index: other.index,
							memberType:
								other === argument ? memberType : anything,
						}))

						return (
							resolvedBranches(
								node,
								receiver,
								namespaces,
								trial,
								typerSplittingArguments(
									node,
									typer,
									combination,
								),
							).length > 0
						)
					}),
				),
			enrichment,
		),
	).result
}

// Runs probes as questions only, their literal reports dropped too.
function silentlyWithoutLiterals<Result>(
	probe: (trial: Enrichment) => Result,
	enrichment: Enrichment,
): Result {
	return silently(enrichment, (trial) =>
		discardingLiteralReports(() => probe(trial), trial.diagnostics),
	)
}

// A combination more Namespaces than one answer, refused as a call with those
// member Types would be. `typer` is the call's own, which a specifier the
// Help offers is tried with.
function reportUnsettledCombination(
	node: parser.MethodInvocationNode,
	receiver: SplitReceiver,
	probe: CombinationProbe,
	split: Array<SplitArgument>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): void {
	if (typeContainsUnknown(receiver.member ?? receiver.baseType)) {
		reportUndecidedReceiverType(
			node,
			receiver.baseType,
			receiver.member,
			probe.resolvedMethods.map((method) =>
				candidateNamespaceName(
					method.namespaceName,
					method.namespaceType,
				),
			),
			enrichment.diagnostics,
		)

		return
	}

	reportAmbiguousNamespace(
		node,
		probe.resolvedMethods.map((method) => ({
			key: method.namespaceName,
			namespaceType: method.namespaceType,
		})),
		enrichment,
		{
			type: receiver.baseType,
			member: receiver.member,
			arguments: probe.combination.map((argument) => ({
				...argument,
				unionType: split.find((each) => each.index === argument.index)!
					.unionType,
			})),
			typer,
		},
	)
}

function reportTooManyDispatchCases(
	node: parser.MethodInvocationNode,
	receiverUnion: common.UnionType | null,
	split: Array<SplitArgument>,
	count: number,
	diagnostics: Diagnostics,
): void {
	let methodName = node.member.content

	diagnostics.reportError(
		`'${methodName}' would be dispatched over ${count} combinations of member Types`,
		node.position,
		{
			code: "too-many-dispatch-cases",
			labels: [
				primary(
					node.member.position,
					`a call is dispatched over at most ${maxDispatchCases} combinations`,
				),
				...(receiverUnion === null
					? []
					: [
							secondary(
								node.base.position,
								`this is ${withArticle(describeType(receiverUnion))}, with ${countOf(flattenUnionMembers(receiverUnion).length, "member")}`,
							),
						]),
				...split.map((argument) =>
					secondary(
						argumentPosition(node, argument.index),
						`this is ${withArticle(describeType(argument.unionType))}, with ${countOf(argument.members.length, "member")}`,
					),
				),
			],
			notes: [
				"No overload takes these Arguments as they are, so the call would be resolved once for each combination of the Union-typed values' members.",
			],
			helps: [
				"Match on one of the Union-typed values first, so that each Case makes a call over fewer combinations.",
			],
		},
	)
}

// The first combination no overload takes, where others resolve. See "Union
// Arguments" in DEVELOPMENT.md.
function reportRefusedCombination(
	node: parser.MethodInvocationNode,
	receiver: { union: common.UnionType | null; member: common.Type | null },
	split: Array<SplitArgument>,
	refused: ArgumentCombination,
	// The combinations that do resolve for this receiver member.
	resolving: Array<ArgumentCombination>,
	// Every other combination of the call that no overload takes.
	others: Array<RefusedCombination>,
	diagnostics: Diagnostics,
): void {
	let methodName = node.member.content
	let blamed = blamedArgument(refused, resolving)
	let unionAt = (index: number) =>
		describeType(
			split.find((argument) => argument.index === index)!.unionType,
		)
	let receiverClause =
		receiver.member === null
			? ""
			: ` on ${withArticle(describeType(receiver.member))}`

	diagnostics.reportError(
		`No overload of '${methodName}' accepts ${describeArguments(refused)}${receiver.member === null ? "" : ` for ${describeType(receiver.member)}`}`,
		node.position,
		{
			code: "no-matching-overload",
			labels: [
				blamed === null
					? primary(
							node.member.position,
							`no '${methodName}' takes this combination of members`,
						)
					: primary(
							argumentPosition(node, blamed.index),
							`this is ${withArticle(unionAt(blamed.index))}; no '${methodName}' takes its ${describeType(blamed.memberType)} member here`,
						),
				...refused
					.filter((argument) => argument !== blamed)
					.map((argument) =>
						secondary(
							argumentPosition(node, argument.index),
							`when this ${unionAt(argument.index)} is ${withArticle(describeType(argument.memberType))}`,
						),
					),
				...(receiver.union === null || receiver.member === null
					? []
					: [
							secondary(
								node.base.position,
								`when this ${describeType(receiver.union)} is ${withArticle(describeType(receiver.member))}`,
							),
						]),
			],
			notes: [
				`'${methodName}'${receiverClause} takes ${listedWithOr(resolving.map(describeArguments), "combination")}.`,
				...(others.length === 0
					? []
					: [
							`${countOf(others.length, "other combination")} of members ${others.length === 1 ? "has" : "have"} no overload either: ${listedWithAnd(
								others.map((other) =>
									describeRefusedCombination(
										other,
										receiver.union,
									),
								),
								"more",
							)}.`,
						]),
			],
			helps: [
				blamed === null
					? `Match on ${joinedWithAnd(refused.map(({ index }) => argumentName(node, index)))} in turn, with a Case for each member Type, and call '${methodName}' only in the Cases an overload takes.`
					: `Match on ${argumentName(node, blamed.index)} with a Case for each member Type, and call '${methodName}' only in the Cases an overload takes.`,
			],
		},
	)
}

// The first split Argument whose member no resolving combination holds, so
// no overload takes that member whatever the other Arguments are. Null where
// each member is taken beside some others, and only this combination fails.
function blamedArgument(
	refused: ArgumentCombination,
	resolving: Array<ArgumentCombination>,
): ArgumentCombination[number] | null {
	return (
		refused.find(
			(argument) =>
				!resolving.some((combination) =>
					combination.some(
						(member) =>
							member.index === argument.index &&
							member.memberType === argument.memberType,
					),
				),
		) ?? null
	)
}

// "an Integer" for one split Argument, or "(Integer, String)" for several, in
// the order they are written.
export function describeArguments(combination: ArgumentCombination): string {
	let [only, ...rest] = combination

	return rest.length === 0
		? withArticle(describeType(only.memberType))
		: `(${combination.map((argument) => describeType(argument.memberType)).join(", ")})`
}

// A refused combination of another receiver member names that member first.
function describeRefusedCombination(
	refused: RefusedCombination,
	receiverUnion: common.UnionType | null,
): string {
	let described = describeArguments(refused.combination)

	return receiverUnion === null || refused.member === null
		? described
		: `${withArticle(describeType(refused.member))} with ${described}`
}

// At most this many are listed in a Note, then the rest are counted.
const listedCombinations = 6

function listedWithOr(described: Array<string>, noun: string): string {
	let listed = described.slice(0, listedCombinations)
	let unlisted = described.length - listed.length

	if (unlisted > 0) {
		listed.push(`${countOf(unlisted, `other ${noun}`)}`)
	}

	if (listed.length < 2) {
		return listed.join("")
	}

	return `${listed.slice(0, -1).join(", ")} or ${listed[listed.length - 1]}`
}

function listedWithAnd(described: Array<string>, rest: string): string {
	let listed = described.slice(0, listedCombinations)
	let unlisted = described.length - listed.length

	return unlisted > 0
		? `${listed.join(", ")} and ${unlisted} ${rest}`
		: joinedWithAnd(listed)
}

function argumentPosition(
	node: parser.MethodInvocationNode,
	index: number,
): common.Position {
	return node.arguments[index]!.value.position
}

// A name the reader wrote is named. Anything else is "the Argument", or its
// position where the call passes several, counted as Parameters are.
export function argumentName(
	node: parser.MethodInvocationNode,
	index: number,
): string {
	let value = node.arguments[index]!.value

	if (value.nodeType === "Identifier") {
		return `'${value.content}'`
	}

	return node.arguments.length === 1
		? "the Argument"
		: `Argument ${index + 1}`
}
