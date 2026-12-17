import type { common, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { derivedEquatableNamespaceName } from "../helpers/conformance"
import {
	countOf,
	describeType,
	undispatchableHelps,
	withArticle,
} from "../helpers/describe"
import { buildUnion, matchesType, mergeUnionMembers } from "../types/algebra"
import {
	type ArgumentPositions,
	filterMostSpecificByTarget,
} from "../types/inference"
import { flattenUnionMembers, typeContainsUnknown } from "../types/walks"
import { reportAmbiguousNamespace } from "./ambiguousNamespaces"
import {
	resolveArgumentDispatch,
	type SplitArgument,
	splitArgumentsOf,
} from "./argumentDispatch"
import { routedRecordCall } from "./conformanceSolving"
import { derivedEquatableDescriptorFor } from "./derivedConformances"
import {
	answersFor,
	branchNamespaces,
	takesWitnesses,
	type UnboundGeneric,
	unboundGenericsOf,
	unboundToReport,
} from "./dispatchReceivers"
import { type Enrichment } from "./enrichment"
import {
	candidateNamespaceName,
	closestMethodName,
	heldValueEvidence,
	joinedWithAnd,
	reportNoMatchingOverload,
	reportUndecidedReceiverType,
	reportUnknownMethod,
} from "./invocationRefusals"
import {
	type ArgumentTyper,
	contextualArgumentsForBranch,
	placeholderNamespace,
	reportUnboundGenerics,
	failedMethodInvocation,
	type ResolvedMethodInvocation,
	resolveInvokedMethodInNamespace,
	widensAnArgument,
} from "./invocations"
import { otherApplicationNotes } from "./otherApplications"
import {
	CandidateProbes,
	commitRecording,
	type ProbeRecording,
	speculatively,
} from "./probes"
import { compilesWithoutPick } from "./protocolPicks"
import {
	describeProtocol,
	partitionInstanceMethodNamespaces,
	resolveMethodLookupNamespacesForReceiverType,
} from "./resolvers"
import { memberDeclarationWasAbandoned } from "./scope"
import { reportEmptyLookup } from "./specifiers"
import { suggestionData } from "./spelling"
import { reportStaticMethodOnValue } from "./staticMethods"

// Which members of the Union answer the name and which do not, so the reader
// sees how far off the call is. Said where both lists have a member. Then the
// Namespaces a lacking member's Type Arguments turned away.
export function dividedUnionNotes(
	node: parser.MethodInvocationNode,
	unionType: common.UnionType,
	enrichment: Enrichment,
): Array<string> {
	let providing: Array<string> = []
	let lacking: Array<common.Type> = []

	for (let member of flattenUnionMembers(unionType)) {
		if (answersFor(node, member, enrichment)) {
			providing.push(describeType(member))
		} else {
			lacking.push(member)
		}
	}

	return [
		...(providing.length === 0 || lacking.length === 0
			? []
			: [
					`'${node.member.content}' answers for ${joinedWithAnd(providing)}, and not for ${joinedWithAnd(lacking.map((member) => describeType(member)))}.`,
				]),
		...otherApplicationNotes(node.member.content, lacking, enrichment),
	]
}

// A Union member a `::<Name>` specifier leaves without the Method, as
// `x::<Orderable>isLessThan(3)` leaves a String. The member may answer the
// name without the specifier, so the report is about the specifier.
export function reportNarrowedUnionMember(
	node: parser.MethodInvocationNode,
	unionType: common.UnionType,
	memberType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): void {
	let methodName = node.member.content

	reportEmptyLookup(
		node,
		unionType,
		enrichment,
		new Map(),
		[
			compilesWithoutPick(node, unionType, enrichment, typer)
				? "Drop the Namespace specifier."
				: `Match on the value, and call '${methodName}' on '@' in each arm, with Arguments of that arm's Type.`,
		],
		{ member: memberType },
	)
}

// Per-member dispatch for a Union receiver: the Method resolves for each
// member, and the Type is the Union of the branches' return Types. A member no
// candidate takes the Arguments for may dispatch on its Union-typed Arguments'
// members too. More specific members come first, so an open Record member does
// not swallow the others at runtime.
export function resolveUnionMethodDispatch(
	node: parser.MethodInvocationNode,
	unionType: common.UnionType,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	// The Namespaces covering the whole Union that declare the Method, when
	// dispatch is a second chance after their Overloads refused. With them, a
	// failure reports the receiver as written rather than one member.
	coveringNamespaces: Map<string, common.NamespaceType> = new Map(),
): ResolvedMethodInvocation {
	let members = flattenUnionMembers(unionType)
	let settledCases: Array<SettledCase> = []
	// Read once, by the first member no candidate takes the Arguments for, so
	// every branch tests the same members.
	let split: Array<SplitArgument> | undefined

	for (let memberType of members) {
		let { instanceNamespaces: matchingNamespaces, staticNamespaces } =
			partitionInstanceMethodNamespaces(
				node.member.content,
				branchNamespaces(node, memberType, enrichment),
			)

		if (matchingNamespaces.size === 0) {
			// As for a plain receiver: the member's Method exists but is
			// static.
			if (staticNamespaces.size > 0) {
				reportStaticMethodOnValue(
					node,
					unionType,
					memberType,
					staticNamespaces,
					enrichment,
				)

				return failedMethodInvocation()
			}

			// A specifier narrowed this member's lookup, not its Methods.
			if (node.namespaceSpecifier !== null) {
				reportNarrowedUnionMember(
					node,
					unionType,
					memberType,
					enrichment,
					typer,
				)

				return failedMethodInvocation()
			}

			// A covering Namespace declares the Method, so the Arguments are
			// what went wrong, reported against the Union as written.
			if (coveringNamespaces.size > 0) {
				reportNoMatchingOverload(
					node,
					coveringNamespaces,
					unionType,
					enrichment,
					typer,
				)

				return failedMethodInvocation()
			}

			// The near miss and the evidence come from the Namespaces over the
			// whole Union, the likeliest meaning: `firstItem()::hasValu()`.
			// Silent for a Method the Parser dropped, as in
			// `reportUnknownMethod`.
			if (
				memberDeclarationWasAbandoned(
					enrichment.scope,
					node.member.content,
				)
			) {
				return failedMethodInvocation()
			}

			let coveringLookup = resolveMethodLookupNamespacesForReceiverType(
				unionType,
				node.namespaceSpecifier,
				enrichment,
			)

			// No member answers the name, so naming one member would mislead:
			// the Union as written is told, as a plain receiver would be.
			if (
				members.every((member) => !answersFor(node, member, enrichment))
			) {
				reportUnknownMethod(
					node,
					unionType,
					coveringLookup,
					enrichment,
					dividedUnionNotes(node, unionType, enrichment),
				)

				return failedMethodInvocation()
			}

			// What the reader holds is the whole Union, such as an Optional, so
			// the evidence is read off it.
			let held = heldValueEvidence(
				node,
				unionType,
				coveringLookup,
				enrichment,
			)
			let suggestion =
				held === null ? closestMethodName(node, coveringLookup) : null

			enrichment.diagnostics.reportError(
				`No Method named '${node.member.content}' for ${describeType(memberType)}`,
				node.member.position,
				{
					code: "unknown-method",
					labels: [
						primary(
							node.member.position,
							`${describeType(memberType)} has no Method of this name`,
						),
						secondary(
							node.base.position,
							`this is ${withArticle(describeType(unionType))}`,
						),
					],
					notes: [
						...(held?.notes ?? []),
						`Every member of the Union must provide '${node.member.content}' — the receiver's Type is only known at runtime.`,
						...dividedUnionNotes(node, unionType, enrichment),
					],
					helps: [
						...(held?.helps ?? []),
						...(suggestion === null
							? []
							: [`Did you mean '${suggestion}'?`]),
					],
					...suggestionData(suggestion),
				},
			)

			return failedMethodInvocation()
		}

		let resolvedMethods = []
		// As in `resolveMethodInvocation`, each probe's recordings are held
		// until this member's branch picks its Namespace. Its literals report
		// as they read.
		let probes = new CandidateProbes(null)

		for (let [namespaceName, namespaceType] of matchingNamespaces) {
			let { result: resolvedMethod, recording } = probes.probe(() =>
				resolveInvokedMethodInNamespace(
					node,
					namespaceType,
					unionType,
					enrichment,
					typer,
					memberType,
				),
			)

			if (resolvedMethod) {
				resolvedMethods.push({
					namespaceName,
					namespaceType,
					recording,
					...resolvedMethod,
				})
			}
		}

		if (resolvedMethods.length > 1) {
			// As in `resolveMethodInvocation`, an undecided member Type does
			// not let the order pick its Namespace.
			if (typeContainsUnknown(memberType)) {
				probes.settle(null)

				reportUndecidedReceiverType(
					node,
					unionType,
					memberType,
					resolvedMethods.map((method) =>
						candidateNamespaceName(
							method.namespaceName,
							method.namespaceType,
						),
					),
					enrichment.diagnostics,
				)

				return failedMethodInvocation()
			}

			resolvedMethods = filterMostSpecificByTarget(
				keepingExact(node, resolvedMethods, typer, enrichment),
				(candidate) => candidate.namespaceType,
			)
		}

		if (resolvedMethods.length === 0) {
			// No candidate takes a Union-typed Argument whole, so this member
			// may dispatch on the Arguments' members too.
			split ??= splitArgumentsOf(node, typer, enrichment)

			let dispatched = resolveArgumentDispatch(
				node,
				{
					baseType: unionType,
					union: unionType,
					member: memberType,
					covered: coveringNamespaces.size > 0,
					later: members.slice(members.indexOf(memberType) + 1),
				},
				matchingNamespaces,
				enrichment,
				typer,
				split,
			)

			if (dispatched.kind === "resolved") {
				settledCases.push(...dispatched.cases)

				continue
			}

			probes.settle(null)

			if (dispatched.kind === "refused") {
				return failedMethodInvocation()
			}

			// A covering Namespace's refusal is the one reported, against the
			// receiver as written.
			reportNoMatchingOverload(
				node,
				coveringNamespaces.size > 0
					? coveringNamespaces
					: matchingNamespaces,
				unionType,
				enrichment,
				typer,
				coveringNamespaces.size > 0 ? null : memberType,
			)

			return failedMethodInvocation()
		}

		if (resolvedMethods.length > 1) {
			probes.settle(null)

			reportAmbiguousNamespace(
				node,
				resolvedMethods.map((method) => ({
					key: method.namespaceName,
					namespaceType: method.namespaceType,
				})),
				enrichment,
				{ type: unionType, member: memberType, arguments: [], typer },
			)

			return failedMethodInvocation()
		}

		settledCases.push(
			settledCase(node, enrichment, typer, resolvedMethods[0], {
				memberType,
				argumentMembers: [],
				receiverType: memberType,
			}),
		)
	}

	return dispatchedInvocation(
		node,
		settledCases,
		unionType,
		split ?? [],
		enrichment,
	)
}

// One resolved branch of a dispatch, with what it answers. The Type
// Parameters it leaves unbound are reported once every branch has settled.
export type SettledCase = {
	dispatchCase: common.DispatchCase
	returnType: common.Type
	unbound: Array<UnboundGeneric>
	typer: ArgumentTyper
	// Where the branch read each written Argument.
	positions: ArgumentPositions
}

// A Namespace a branch's probe resolved the Method in, with the recording the
// probe made.
export type ResolvedBranch = NonNullable<
	ReturnType<typeof resolveInvokedMethodInNamespace>
> & {
	namespaceName: string
	namespaceType: common.NamespaceType
	recording: ProbeRecording
}

// The Namespaces among `namespaces` that resolve the Method for one receiver
// member, the most specific kept. `member` is null for a receiver that is no
// Union. Each probe's recording is kept with its Namespace, for the caller to
// commit.
export function resolvedBranches(
	node: parser.MethodInvocationNode,
	receiver: { baseType: common.Type; member: common.Type | null },
	namespaces: Map<string, common.NamespaceType>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): Array<ResolvedBranch> {
	let resolvedMethods: Array<ResolvedBranch> = []

	for (let [namespaceName, namespaceType] of namespaces) {
		let { result: resolvedMethod, recording } = speculatively(() =>
			resolveInvokedMethodInNamespace(
				node,
				namespaceType,
				receiver.baseType,
				enrichment,
				typer,
				receiver.member,
			),
		)

		if (resolvedMethod) {
			resolvedMethods.push({
				namespaceName,
				namespaceType,
				recording,
				...resolvedMethod,
			})
		}
	}

	resolvedMethods = keepingExact(node, resolvedMethods, typer, enrichment)

	// As in `resolveMethodInvocation`, an undecided receiver does not let the
	// order pick its Namespace.
	if (
		resolvedMethods.length > 1 &&
		!typeContainsUnknown(receiver.member ?? receiver.baseType)
	) {
		return filterMostSpecificByTarget(
			resolvedMethods,
			(candidate) => candidate.namespaceType,
		)
	}

	return resolvedMethods
}

// As in `resolveMethodInvocation`, a Namespace that takes a branch's Arguments
// as written beats one that widens an Integer, however specific its target.
function keepingExact<
	Candidate extends {
		namespaceType: common.NamespaceType
		overloadedMethodIndex: number | null
		omittedParameterIndices: Array<number>
	},
>(
	node: parser.MethodInvocationNode,
	candidates: Array<Candidate>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): Array<Candidate> {
	if (candidates.length < 2) {
		return candidates
	}

	let exact = candidates.filter(
		(candidate) =>
			!widensAnArgument(
				node,
				candidate.namespaceType.methods[node.member.content],
				candidate.overloadedMethodIndex,
				candidate.omittedParameterIndices,
				typer,
				enrichment,
			),
	)

	return exact.length > 0 ? exact : candidates
}

// Commits one resolved branch and builds its case. Each branch commits its
// recording as it settles, so the shared Argument Nodes are typed by the last
// branch. Each keeps its own copy of the Arguments that read their position.
// See "Union receivers" in DEVELOPMENT.md.
export function settledCase(
	node: parser.MethodInvocationNode,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	resolvedMethod: ResolvedBranch,
	branch: {
		memberType: common.Type | null
		argumentMembers: common.DispatchCase["argumentMembers"]
		// What the branch's Method takes as its receiver, which a derived
		// `is` reads its descriptor off and a Record its routed members.
		receiverType: common.Type
	},
): SettledCase {
	commitRecording(resolvedMethod.recording)

	// The branch's selection Diagnostics, replayed now that its Namespace is
	// settled. A failure every branch shares deduplicates.
	for (let diagnostic of resolvedMethod.selectionDiagnostics) {
		enrichment.diagnostics.report(diagnostic)
	}

	// A branch resolving to the Record Namespace's `is` or `toString` routes
	// the members of what it takes as its receiver, as a direct call does.
	// See "Records that route their members" in DEVELOPMENT.md.
	let routedRecord = routedRecordCall(
		resolvedMethod.namespaceName,
		resolvedMethod.namespaceType,
		node.member.content,
		branch.receiverType,
		enrichment,
		node.position,
	)

	return {
		dispatchCase: {
			memberType: branch.memberType,
			argumentMembers: branch.argumentMembers,
			namespaceName: resolvedMethod.namespaceName,
			namespaceType: resolvedMethod.namespaceType,
			// Read off the resolved Namespace, as the single-receiver path
			// does. The name alone can not tell a Protocol's pseudo Namespace
			// from a real one of the same name.
			providedBy: resolvedMethod.namespaceType.providedBy,
			overloadedMethodIndex: resolvedMethod.overloadedMethodIndex,
			conformances:
				routedRecord === null
					? resolvedMethod.conformances
					: routedRecord.conformances,
			...(routedRecord === null
				? {}
				: { derivedMembers: routedRecord.members }),
			takesWitnesses: takesWitnesses(resolvedMethod, node),
			omittedParameterIndices: resolvedMethod.omittedParameterIndices,
			...(resolvedMethod.bindings.size === 0
				? {}
				: { bindings: Object.fromEntries(resolvedMethod.bindings) }),
			contextualArguments: contextualArgumentsForBranch(
				node,
				enrichment,
				resolvedMethod.recording,
				resolvedMethod.positions,
			),
			// A branch resolving to a generic Choice's derived `is` or `isNot`
			// widens as a direct call does.
			derivedDescriptor:
				routedRecord?.descriptor ??
				(resolvedMethod.namespaceName === derivedEquatableNamespaceName
					? (derivedEquatableDescriptorFor(
							branch.receiverType,
							enrichment,
							node.position,
						) ?? undefined)
					: undefined),
		},
		returnType: resolvedMethod.returnType,
		unbound: unboundGenericsOf(resolvedMethod, node),
		typer,
		positions: resolvedMethod.positions,
	}
}

// What a dispatched call answers: the Union of its branches' return Types. It
// is refused where one Union holds two members nothing tells apart at run
// time.
export function dispatchedInvocation(
	node: parser.MethodInvocationNode,
	settledCases: Array<SettledCase>,
	receiverUnion: common.UnionType | null,
	split: Array<SplitArgument>,
	enrichment: Enrichment,
): ResolvedMethodInvocation {
	let dispatchCases = settledCases.map((settled) => settled.dispatchCase)

	// Whether a branch reports one depends on what the other branches bind.
	for (let [index, names] of unboundToReport(settledCases).entries()) {
		let settled = settledCases[index]!

		reportUnboundGenerics(
			names,
			settled.returnType,
			node.position,
			settled.typer,
			enrichment.diagnostics,
			{ receiver: node.base, writtenArguments: node.arguments },
		)
	}

	if (
		refusesIndistinguishableMembers(
			node,
			dispatchCases,
			receiverUnion,
			split,
			enrichment,
		)
	) {
		return failedMethodInvocation()
	}

	return {
		namespace: placeholderNamespace(),
		type: buildUnion(
			mergeUnionMembers(
				settledCases.map((settled) => settled.returnType),
			),
		),
		overloadedMethodIndex: null,
		conformances: [],
		// Held per branch, since each resolves to a different Method.
		omittedParameterIndices: [],
		dispatch: orderDispatchCasesBySpecificity(dispatchCases),
		// The last branch committed types the shared Arguments.
		positions: settledCases.at(-1)?.positions,
	}
}

// `isValueOfType` accepts every value for a runtime catch-all, so each Union a
// dispatch tests, the receiver's or a split Argument's, may hold one at most.
function refusesIndistinguishableMembers(
	node: parser.MethodInvocationNode,
	dispatchCases: Array<common.DispatchCase>,
	receiverUnion: common.UnionType | null,
	split: Array<SplitArgument>,
	enrichment: Enrichment,
): boolean {
	let receiverCatchAlls = distinctCatchAlls(
		dispatchCases.map((dispatchCase) => dispatchCase.memberType),
	)

	if (receiverUnion !== null && receiverCatchAlls.length > 1) {
		reportUndispatchable(
			node,
			node.base,
			receiverUnion,
			receiverCatchAlls,
			enrichment,
		)

		return true
	}

	for (let argument of split) {
		let catchAlls = distinctCatchAlls(
			dispatchCases.flatMap((dispatchCase) =>
				dispatchCase.argumentMembers
					.filter((member) => member.index === argument.index)
					.map((member) => member.memberType),
			),
		)

		if (catchAlls.length > 1) {
			reportUndispatchable(
				node,
				node.arguments[argument.index]!.value,
				argument.unionType,
				catchAlls,
				enrichment,
			)

			return true
		}
	}

	return false
}

// The catch-all members among a Union's, each once, though the branches of
// several combinations test one.
function distinctCatchAlls(
	members: Array<common.Type | null>,
): Array<common.Type> {
	let distinct: Array<common.Type> = []

	for (let member of members) {
		if (
			member !== null &&
			isRuntimeCatchAllType(member) &&
			!distinct.includes(member)
		) {
			distinct.push(member)
		}
	}

	return distinct
}

// Labelled on the value whose Union holds the catch-alls: the receiver, or a
// split Argument.
function reportUndispatchable(
	node: parser.MethodInvocationNode,
	value: parser.ExpressionNode,
	unionType: common.UnionType,
	catchAlls: Array<common.Type>,
	enrichment: Enrichment,
): void {
	enrichment.diagnostics.reportError(
		value === node.base
			? `'${node.member.content}' can not be dispatched on this value`
			: `'${node.member.content}' can not be dispatched on this Argument`,
		node.position,
		{
			code: "undispatchable-method",
			labels: [
				primary(
					value.position,
					`this is ${withArticle(describeType(unionType))}`,
				),
			],
			notes: [
				`${countOf(catchAlls.length, "member Type")} of the Union are indistinguishable at runtime: ${catchAlls
					.map((member) => describeType(member))
					.join(", ")}.`,
			],
			// An Argument's Union is often written elsewhere, so the Help asks
			// for the value rather than for a Parameter to retype.
			helps:
				value === node.base
					? undispatchableHelps(
							catchAlls,
							value.nodeType === "Identifier"
								? value.content
								: null,
							(parameter) =>
								describeProtocol(
									parameter.constraint,
									enrichment.scope,
								),
						)
					: [
							`Pass '${node.member.content}' a value of one member Type, since Types erase before a Match runs, and a Match is the only thing that narrows.`,
						],
		},
	)
}

// Whether `dispatchCase` must be tried before `other`. The receiver's member
// decides first, since the branches of one member cover every member of each
// split Argument. Within one receiver member, each Argument's member must be
// at least as specific and one strictly. See "Union Arguments" in
// DEVELOPMENT.md.
function dispatchCaseIsMoreSpecific(
	dispatchCase: common.DispatchCase,
	other: common.DispatchCase,
): boolean {
	// The branches of one member share its Type object.
	if (dispatchCase.memberType !== other.memberType) {
		return memberIsMoreSpecific(dispatchCase.memberType, other.memberType)
	}

	let strictly = false

	for (let { index, memberType } of dispatchCase.argumentMembers) {
		let otherMember =
			other.argumentMembers.find((member) => member.index === index)
				?.memberType ?? null

		if (memberType === otherMember) {
			continue
		}

		if (!memberIsMoreSpecific(memberType, otherMember)) {
			return false
		}

		strictly = true
	}

	return strictly
}

// Whether a member is tested before another. A runtime catch-all accepts every
// value, so anything else outranks it. Null, a place a branch does not test,
// accepts every value too.
function memberIsMoreSpecific(
	member: common.Type | null,
	other: common.Type | null,
): boolean {
	if (member === null || other === null) {
		return member !== null
	}

	let memberIsCatchAll = isRuntimeCatchAllType(member)
	let otherIsCatchAll = isRuntimeCatchAllType(other)

	if (memberIsCatchAll !== otherIsCatchAll) {
		return otherIsCatchAll
	}

	return matchesType(other, member) && !matchesType(member, other)
}

// Orders the branches so each stands after every branch strictly more specific
// than it, since `dispatchMethod` takes the first open match. See "Union
// receivers" in DEVELOPMENT.md.
function orderDispatchCasesBySpecificity(
	dispatchCases: Array<common.DispatchCase>,
): Array<common.DispatchCase> {
	let ordered: Array<common.DispatchCase> = []
	let placed = new Set<common.DispatchCase>()

	function place(dispatchCase: common.DispatchCase): void {
		if (placed.has(dispatchCase)) {
			return
		}

		// Marked before the recursion, so a cycle would terminate. None can
		// arise, since it takes two Types each strictly more specific than the
		// other.
		placed.add(dispatchCase)

		for (let other of dispatchCases) {
			if (
				other !== dispatchCase &&
				dispatchCaseIsMoreSpecific(other, dispatchCase)
			) {
				place(other)
			}
		}

		ordered.push(dispatchCase)
	}

	for (let dispatchCase of dispatchCases) {
		place(dispatchCase)
	}

	return ordered
}

// `isValueOfType` is true for every value on these, so such a member is the
// last branch, and two can not share one dispatched Union.
function isRuntimeCatchAllType(type: common.Type): boolean {
	return type.kind === "GenericUse" || type.kind === "Unknown"
}
