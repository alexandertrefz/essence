import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError, secondary } from "../diagnostics/index"
import {
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
} from "../helpers/conformance"
import {
	asynchronyState,
	barredCompletion,
	countOf,
	describeParameter,
	describeArity,
	describeType,
	displayProtocolName,
	receiverAnnotationHelp,
	specifierTo,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { closestMatch, editDistance } from "../helpers/suggest"
import { matchesType } from "../types/algebra"
import {
	type ArgumentMismatchDetail,
	createFreshenedInference,
	type MatchableArgument,
	matchArguments,
} from "../types/inference"
import {
	flattenUnionMembers,
	holdsFunctionRefusedAsValue,
	typeContainsError,
} from "../types/walks"
import { argumentTypeRefusal } from "./argumentRefusals"
import { protocolImport } from "./conformanceChecks"
import { readLiteralsByPlace } from "./contextualParameters"
import {
	derivedEquatableNamespace,
	derivedPrintableNamespace,
} from "./derivedConformances"
import {
	ArgumentTyper,
	methodArgumentPositions,
	methodMatchableArguments,
	writtenArgumentTypes,
} from "./invocations"
import { namespacesTargeting } from "./namespacesInScope"
import { silently } from "./probes"
import { holdsOnlyHoles, typerAroundRefusedFunctions } from "./refusedArguments"
import {
	describeProtocol,
	namespacesDeclaringMethod,
	partitionInstanceMethodNamespaces,
	protocolNameTaken,
	protocolOf,
	protocolsDeclaringMethod,
	protocolSpelling,
	resolveMethodLookupNamespacesForReceiverType,
	specializedNamespacesFor,
} from "./resolvers"
import {
	bodyCanWait,
	completionBarrierIn,
	memberDeclarationWasAbandoned,
	modulePathOf,
	unimportedNamespacesOf,
} from "./scope"
import { suggestionData } from "./spelling"

// A Namespace in a Module this one depends on but did not import, found by the
// rule dispatch uses. The Help names the Namespace and its Module for the
// auto-import Quick Fix. Empty outside a Module.
export function unimportedNamespaceHelps(
	memberName: string,
	baseType: common.Type,
	scope: enricher.Scope,
): Array<string> {
	// `Object.hasOwn`, so `valueOf` and `toString` are not read off the
	// prototype.
	let candidates = unimportedNamespacesOf(scope).filter((candidate) =>
		Object.hasOwn(candidate.namespace.methods, memberName),
	)

	if (candidates.length === 0) {
		return []
	}

	let targeting = namespacesTargeting(
		new Map(
			candidates.map((candidate) => [
				candidate.name,
				candidate.namespace,
			]),
		),
		baseType,
	)

	return candidates
		.filter((candidate) => targeting.has(candidate.name))
		.map(
			(candidate) =>
				`'${candidate.name}' in ${candidate.specifier} declares '${memberName}' for ${describeType(baseType)} — import it.`,
		)
}

// Every Method name a set of Namespaces declares, for near-miss suggestions.
function methodNamesOf(
	namespaces: Map<string, common.NamespaceType>,
): Array<string> {
	let methodNames = new Set<string>()

	for (let namespace of namespaces.values()) {
		for (let methodName of Object.keys(namespace.methods)) {
			methodNames.add(methodName)
		}
	}

	return [...methodNames]
}

// What a receiver holds, since a Method missing on the receiver may exist one
// level in: `first::add(1)` on a `List<Integer>`. A Future, a Started, a List,
// a Dictionary and a Case hold something; a Record's members are reached with
// `.`.
type HeldValue = {
	type: common.Type
	kind: "future" | "started" | "list" | "dictionary" | "case"
	// Which Case carries it, as a report spells it. Set only for a Case.
	carrier?: string
}

export function heldValuesOf(receiverType: common.Type): Array<HeldValue> {
	// Refinements erased first, so a `NonEmptyList<Integer>` holds what its
	// List does.
	let type = eraseRefinements(receiverType)

	switch (type.type) {
		case "Future":
			return [{ type: type.valueType, kind: "future" }]
		case "Started":
			return [{ type: type.valueType, kind: "started" }]
		case "List":
			return [{ type: type.itemType, kind: "list" }]
		case "Dictionary":
			return [{ type: type.valueType, kind: "dictionary" }]
		case "Case":
			return payloadsOf(type)
		case "Union":
			return flattenUnionMembers(type).flatMap((member) =>
				member.type === "Case" ? payloadsOf(member) : [],
			)
		default:
			return []
	}
}

function payloadsOf(caseType: common.CaseType): Array<HeldValue> {
	return Object.values(caseType.members).map((payload) => ({
		type: payload,
		kind: "case" as const,
		carrier: describeType(caseType),
	}))
}

// Whether a `::` call of this name resolves for this Type, by the lookup a call
// uses, so unimported Namespaces do not count. Asked only after the call failed
// on the receiver itself.

export function methodAnswersFor(
	methodName: string,
	receiverType: common.Type,
	scope: enricher.Scope,
	position: common.Position,
): boolean {
	let namespaces = resolveMethodLookupNamespacesForReceiverType(
		receiverType,
		null,
		scope,
	)

	return (
		partitionInstanceMethodNamespaces(
			methodName,
			namespacesDeclaringMethod(
				methodName,
				namespaces,
				receiverType,
				scope,
				position,
			),
		).instanceNamespaces.size > 0
	)
}

// The ways a value is read out of its holder, tried in order. Each must be
// declared with these labels and answer the held value itself:
// `List::firstItem()` answers an Optional, while `NonEmptyList::firstItem()`
// does not.
const readingSpellings: Array<{ name: string; labels: Array<string> }> = [
	{ name: "firstItem", labels: [] },
	{ name: "value", labels: ["defaultingTo"] },
	{ name: "value", labels: ["at", "defaultingTo"] },
	{ name: "item", labels: ["at", "defaultingTo"] },
]
function readingSpellingFor(
	namespaces: Map<string, common.NamespaceType>,
	receiverType: common.Type,
	held: common.Type,
): string | null {
	// Specialized against the receiver, so the answer is the Type the reader
	// gets.
	let specialized = specializedNamespacesFor(namespaces, receiverType)

	for (let spelling of readingSpellings) {
		for (let namespace of specialized.values()) {
			let { signatures, receiverParameters } = methodOverloadSignatures(
				namespace.methods[spelling.name],
			)

			for (let signature of signatures) {
				let parameters =
					signature.parameterTypes.slice(receiverParameters)

				if (
					parameters.length === spelling.labels.length &&
					parameters.every(
						(parameter, index) =>
							parameter.name === spelling.labels[index],
					) &&
					matchesType(held, signature.returnType)
				) {
					return `::${spelling.name}(${spelling.labels
						.map((label) => `${label} …`)
						.join(", ")})`
				}
			}
		}
	}

	return null
}

// Whether `::map` hands the held value straight to the reader's Function. Asked
// about the transform, since `Dictionary::map` passes a `{ key, value }`.
function mapsOverHeldValue(
	namespaces: Map<string, common.NamespaceType>,
	receiverType: common.Type,
	held: common.Type,
): boolean {
	for (let namespace of specializedNamespacesFor(
		namespaces,
		receiverType,
	).values()) {
		let { signatures, receiverParameters } = methodOverloadSignatures(
			namespace.methods["map"],
		)

		for (let signature of signatures) {
			let parameter = signature.parameterTypes[receiverParameters]

			if (
				signature.parameterTypes.length === receiverParameters + 1 &&
				parameter?.name == null &&
				parameter?.type.type === "Function" &&
				parameter.type.parameterTypes.length === 1 &&
				matchesType(
					held,
					parameter.type.parameterTypes[0]?.type as common.Type,
				)
			) {
				return true
			}
		}
	}

	return false
}

// What `unknown-method` says when the receiver holds something that answers the
// Method, in place of a near miss. Null where nothing held answers it.
export function heldValueEvidence(
	node: parser.MethodInvocationNode,
	receiverType: common.Type,
	namespaces: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): { notes: Array<string>; helps: Array<string> } | null {
	let methodName = node.member.content
	let held = heldValuesOf(receiverType).find((candidate) =>
		methodAnswersFor(methodName, candidate.type, scope, node.position),
	)

	if (held === undefined) {
		return null
	}

	// The Arguments are not invented: an ellipsis stands for them, and a call
	// without Arguments keeps its empty parentheses.
	let call = `::${methodName}${node.arguments.length === 0 ? "()" : "(…)"}`
	let inner = describeType(held.type)
	let binder =
		held.kind === "list" || held.kind === "dictionary" ? "item" : "value"
	let through = mapsOverHeldValue(namespaces, receiverType, held.type)
		? `::map((${binder}) { <- ${binder}${call} })`
		: null

	if (held.kind === "future" || held.kind === "started") {
		return asynchronyEvidence(node, receiverType, held, scope, {
			inner,
			call,
			through,
		})
	}

	let reading = readingSpellingFor(namespaces, receiverType, held.type)

	if (held.kind === "case") {
		// Two Helps: the spellings that reach the value, where the Choice's
		// Namespaces have them, and a `match`, which always works.
		let reaching =
			reading === null && through === null
				? []
				: [
						reading === null
							? `Reach through it with '${through}'.`
							: through === null
								? `Read the value out with '${reading}' and call '${call}' on it.`
								: `Read the value out with '${reading}' and call '${call}' on it, or reach through it with '${through}'.`,
					]

		return {
			notes: [
				`'${methodName}' is a Method of ${inner}, and '${held.carrier}' carries one.`,
			],
			helps: [
				...reaching,
				`${reaching.length === 0 ? "Take" : "Or take"} it apart with a 'match', and call '${call}' on the payload.`,
			],
		}
	}

	return {
		notes: [
			`'${methodName}' is a Method of ${inner}, which is what ${withArticle(
				describeType(receiverType),
			)} holds — a Method of its ${held.kind === "list" ? "items" : "values"} rather than of the ${held.kind === "list" ? "List" : "Dictionary"} itself.`,
		],
		helps: [
			...(through === null
				? []
				: [`Call '${call}' on each ${binder} — '${through}'.`]),
			...(reading === null
				? []
				: [
						`${through === null ? "Read" : "Or read"} one out with '${reading}' and call '${call}' on it.`,
					]),
		],
	}
}

// A Future or a Started needs a wait rather than a reach. A `complete` is
// offered only where it may stand, and the note warns that it takes the whole
// chain behind it. `::map` is offered beside it, answering another Future.
function asynchronyEvidence(
	node: parser.MethodInvocationNode,
	receiverType: common.Type,
	held: HeldValue,
	scope: enricher.Scope,
	spelling: { inner: string; call: string; through: string | null },
): { notes: Array<string>; helps: Array<string> } {
	let waits = bodyCanWait(scope)
	let barrier = completionBarrierIn(scope)
	let barred = barredCompletion(barrier)
	let state = asynchronyState(
		held.kind === "future" ? "unstarted" : "in-flight",
	)
	let reaching =
		spelling.through === null
			? []
			: [
					`${waits ? "Or reach" : "Reach"} through it with '${spelling.through}', which answers another ${held.kind === "future" ? "Future" : "Started"}.`,
				]

	return {
		notes: [
			`'${node.member.content}' is a Method of ${spelling.inner}. ${state} — the ${spelling.inner} is what ${withArticle(
				describeType(receiverType),
			)} answers with, once something waits for it.`,
			...(waits
				? [
						"'complete' takes the whole chain behind it, so a 'complete' written in front of this call would wait for the call rather than for the receiver.",
					]
				: [
						barrier === null
							? "'complete' only stands in a body that answers a Future, and this position is not one."
							: barred.note,
					]),
		],
		helps: waits
			? [
					`Wait for it on a line of its own — 'constant answered = complete …' — and call '${spelling.call}' on 'answered'.`,
					...reaching,
				]
			: [
					...reaching,
					// The edit the barrier admits. A property body has no
					// Function to declare, and a default is filled in before
					// its Function's asynchrony begins.
					...(barred.helps.length > 0
						? barred.helps
						: [
								"Or declare the enclosing Function '-> Future<…>', which is what lets its body wait.",
							]),
				],
	}
}

// Names the Namespaces searched, so the reader can tell a misspelling from a
// wrong Type. The near miss comes from the same set, so it would resolve.
export function reportUnknownMethod(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	namespaces: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): void {
	// A Method the Parser dropped from its Namespace is declared, so a call of
	// it is no misspelling; see `memberDeclarationWasAbandoned`.
	if (memberDeclarationWasAbandoned(scope, node.member.content)) {
		return
	}

	let held = heldValueEvidence(node, baseType, namespaces, scope)
	// The near miss is tried last, and not where the value holds the answer.
	// Its Quick Fix would rewrite the name rather than the call.
	let suggestion = held === null ? closestMethodName(node, namespaces) : null
	let namespaceNames = [...namespaces.keys()]

	// A receiver known only by its Protocol bound, such as `@` in a provided
	// Method, is told the Protocol's surface.
	if (baseType.type === "GenericUse" && baseType.constraint !== undefined) {
		let surface = Object.keys(
			protocolOf(baseType.constraint, scope).methods,
		).sort()
		let bound = describeProtocol(baseType.constraint, scope)

		reportError(
			`'${bound}' has no Method named '${node.member.content}'`,
			node.member.position,
			{
				code: "method-not-on-protocol",
				labels: [
					primary(
						node.member.position,
						`'${bound}' does not declare this Method`,
					),
					secondary(
						node.base.position,
						`'${baseType.name}' is only known to conform to '${bound}'`,
					),
				],
				notes:
					surface.length === 0
						? [`'${bound}' declares no Methods.`]
						: [
								`'${bound}' declares ${surface
									.map((name) => `'${name}'`)
									.join(", ")}.`,
							],
				helps: [
					...(suggestion === null
						? []
						: [`Did you mean '${suggestion}'?`]),
					`Declare '${node.member.content}' on '${bound}', or bound '${baseType.name}' by a Protocol that has it.`,
				],
				...suggestionData(suggestion),
			},
		)

		return
	}

	reportError(
		`No Method named '${node.member.content}' for this value`,
		node.member.position,
		{
			code: "unknown-method",
			labels: [
				primary(node.member.position, "no Method of this name"),
				secondary(
					node.base.position,
					`this is ${withArticle(describeType(baseType))}`,
				),
			],
			notes: [
				...(held?.notes ?? []),
				...(namespaceNames.length === 0
					? []
					: [
							`Searched ${namespaceNames.length === 1 ? "Namespace" : "Namespaces"} ${namespaceNames
								.map((name) => `'${name}'`)
								.join(", ")}.`,
						]),
			],
			helps: [
				...(held?.helps ?? []),
				...(suggestion === null
					? []
					: [`Did you mean '${suggestion}'?`]),
				...unimportedNamespaceHelps(
					node.member.content,
					baseType,
					scope,
				),
				...undeclaredProtocolHelps(namespaces, scope),
			],
			...suggestionData(suggestion),
		},
	)
}

// The near miss for a Method name, first from the names whose shape fits the
// call. Where none is close, any declared name one edit away counts, but only
// for a call that wrote a label: `primes::lenght(of 1)` suggests `length`.
export function closestMethodName(
	node: parser.MethodInvocationNode,
	namespaces: Map<string, common.NamespaceType>,
): string | null {
	let written = node.member.content
	let fitting = closestMatch(
		written,
		methodNamesFittingCall(node, namespaces),
	)

	if (
		fitting !== null ||
		!node.arguments.some((argument) => argument.name !== null)
	) {
		return fitting
	}

	let anyName = closestMatch(written, methodNamesOf(namespaces))

	return anyName !== null && editDistance(written, anyName) <= 1
		? anyName
		: null
}

// Measured on the shape alone, since no candidate was selected to enrich the
// Arguments against.
function methodNamesFittingCall(
	node: parser.MethodInvocationNode,
	namespaces: Map<string, common.NamespaceType>,
): Array<string> {
	let written = node.arguments.map(
		(argument) => argument.name?.content ?? null,
	)

	return methodNamesOf(namespaces).filter((name) =>
		[...namespaces.values()].some((namespace) => {
			let { signatures, receiverParameters } = methodOverloadSignatures(
				namespace.methods[name],
			)

			return signatures.some((signature) =>
				callShapeFits(
					signature.parameterTypes.slice(receiverParameters),
					written,
				),
			)
		}),
	)
}

// Whether these Arguments could pair with these Parameters, by the walk
// `pairArguments` makes, read without Types.
function callShapeFits(
	parameters: common.BaseFunction["parameterTypes"],
	written: Array<string | null>,
): boolean {
	let next = 0

	for (let parameter of parameters) {
		if (next < written.length && written[next] === parameter.name) {
			next += 1
		} else if (!parameter.hasDefault) {
			return false
		}
	}

	return next === written.length
}

// A Protocol's provided Methods are reached through the Protocol, so a Module
// that did not import it sees only the written Methods. Named once per Protocol
// the searched Namespaces declare.
function undeclaredProtocolHelps(
	namespaces: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): Array<string> {
	let missing = new Map<string, string>()

	for (let namespace of namespaces.values()) {
		for (let identity of namespace.conformsTo ?? []) {
			let name = displayProtocolName(identity)

			if (protocolSpelling(identity, scope) !== null) {
				continue
			}

			// Under the name its Module exports it as. Where this file holds
			// that name, the import needs a name of its own.
			let importing = protocolImport(identity, scope)
			let imported = importing?.exportedAs ?? name
			let taken =
				importing === null
					? protocolNameTaken(identity, scope)
					: importing.taken
			let holder =
				taken === "protocol"
					? `the '${imported}' named here is a different Protocol`
					: `this file binds '${imported}' already`
			let importerPath = modulePathOf(scope)
			let from =
				importing === null || importerPath === null
					? ""
					: ` from ${specifierTo(importerPath, importing.modulePath)}`

			if (importing !== null && importing.exportedAs === null) {
				let { modulePath } = importing
				let fileName = modulePath.slice(modulePath.lastIndexOf("/") + 1)

				missing.set(
					name,
					taken === null
						? `'${name}' is declared in ${fileName}, which does not export it — export it there and import it here, since this value conforms to it and a Protocol's provided Methods are only reachable where the Protocol is.`
						: `'${name}' is declared in ${fileName}, which does not export it — export it there and import it under a name of its own, '${name} as …', since this value conforms to it and ${holder}.`,
				)

				continue
			}

			missing.set(
				name,
				taken === null
					? `Import '${imported}'${from} — this value conforms to it, and a Protocol's provided Methods are only reachable where the Protocol is.`
					: `Import '${imported}'${from} under a name of its own, '${imported} as …' — this value conforms to it, and ${holder}.`,
			)
		}
	}

	return [...missing.keys()].sort().map((name) => missing.get(name)!)
}

// One entry a refused call was measured against. `receiverParameters` is how
// many leading Parameters the call wrote left of the parentheses, so the report
// leaves them out and counts `Parameter 1` after them.
type OverloadCandidate = {
	// Spelled as a report writes it, quotes included, or "This callee" for a
	// callee that is no name.
	name: string
	// For a provided Method: the Protocol that wrote it, beside the Namespace
	// that reached it. Empty for a written Method.
	qualifier: string
	signature: common.BaseFunction
	receiverParameters: number
}

// Why one candidate refused the call: the first Parameter it could not answer,
// or null where the Arguments could not be paired at all.
type CandidateRefusal = {
	candidate: OverloadCandidate
	detail: ArgumentMismatchDetail | null
}

// The signatures one Method declares, receiver still in front. None for a name
// no Namespace declares.
function methodOverloadSignatures(methodType: common.Type | undefined): {
	signatures: Array<common.BaseFunction>
	receiverParameters: number
} {
	switch (methodType?.type) {
		case "SimpleMethod":
			return { signatures: [methodType], receiverParameters: 1 }
		case "StaticMethod":
			return { signatures: [methodType], receiverParameters: 0 }
		case "OverloadedMethod":
			return { signatures: methodType.overloads, receiverParameters: 1 }
		case "OverloadedStaticMethod":
			return { signatures: methodType.overloads, receiverParameters: 0 }
		default:
			return { signatures: [], receiverParameters: 0 }
	}
}

// The candidates a `::` call reached, read off Namespaces specialized against
// the receiver, so a `List<Integer>` is told `prepend` takes an `Integer`. A
// provided Method also names the Protocol that wrote it.
function methodCandidates(
	node: parser.MethodInvocationNode,
	namespaces: Map<string, common.NamespaceType>,
	baseType: common.Type,
	scope: enricher.Scope,
): Array<OverloadCandidate> {
	return [...specializedNamespacesFor(namespaces, baseType)].flatMap(
		([namespaceName, namespaceType]) => {
			let { signatures, receiverParameters } = methodOverloadSignatures(
				namespaceType.methods[node.member.content],
			)

			return signatures.map((signature) => ({
				name: `'${candidateNamespaceName(namespaceName, namespaceType)}::${node.member.content}'`,
				qualifier:
					namespaceType.providedBy === undefined
						? ""
						: ` (provided by ${describeProtocol(namespaceType.providedBy, scope)})`,
				signature,
				receiverParameters,
			}))
		},
	)
}

// What the call would have had to write at one Parameter of one candidate. The
// receiver is written left of the `::`, so it is named rather than counted.
function describeCandidateParameter(
	candidate: OverloadCandidate,
	parameterIndex: number,
): string {
	let written = parameterIndex - candidate.receiverParameters

	return written < 0
		? "its receiver"
		: describeParameter(
				candidate.signature.parameterTypes[parameterIndex],
				written,
			)
}

// Every candidate matched once more for the report, under silenced Diagnostics
// and dropped recordings. See "The no-matching-overload report" in
// DEVELOPMENT.md.
export function refusedCandidates(
	candidates: Array<OverloadCandidate>,
	matchableArguments: Array<MatchableArgument>,
): Array<CandidateRefusal> {
	return silently(() =>
		candidates.map((candidate) => ({
			candidate,
			detail: candidateRefusal(candidate, matchableArguments),
		})),
	)
}

// One candidate's first refusal, or null where the Arguments could not be
// paired. A generic signature is matched under a fresh inference, as
// `inferInvocation` matches it.
function candidateRefusal(
	candidate: OverloadCandidate,
	matchableArguments: Array<MatchableArgument>,
): ArgumentMismatchDetail | null {
	let explain: Array<ArgumentMismatchDetail> = []
	let { signature } = candidate

	if (signature.generics.length === 0) {
		matchArguments(signature.parameterTypes, matchableArguments, {
			explain,
		})
	} else {
		let { parameterTypes, context } = createFreshenedInference(signature)

		matchArguments(parameterTypes, matchableArguments, {
			explain,
			inference: context,
		})
	}

	return explain[0] ?? null
}

// Whether a candidate accepts these Arguments, asked only of rearranged
// Arguments after the call was refused. Probed silently, as `refusedCandidates`
// does.
export function candidateAccepts(
	candidate: OverloadCandidate,
	matchableArguments: Array<MatchableArgument>,
): boolean {
	return silently(() => {
		let { signature } = candidate

		if (signature.generics.length === 0) {
			return (
				matchArguments(signature.parameterTypes, matchableArguments)
					.type === "Match"
			)
		}

		let { parameterTypes, context } = createFreshenedInference(signature)

		return (
			matchArguments(parameterTypes, matchableArguments, {
				inference: context,
			}).type === "Match"
		)
	})
}

// The Arguments after one edit: two exchanged where `swap` says so, each taking
// the label its new Parameter declares, as a reader would write it.
function rearrangedArguments(
	candidate: OverloadCandidate,
	matchableArguments: Array<MatchableArgument>,
	first: number,
	second: number,
	swap: boolean,
): Array<MatchableArgument> {
	let rearranged = [...matchableArguments]
	let labelled = (argument: MatchableArgument, at: number) => ({
		...argument,
		name: candidate.signature.parameterTypes[at]?.name ?? null,
	})

	if (swap) {
		rearranged[first] = labelled(
			matchableArguments[second] as MatchableArgument,
			first,
		)
		rearranged[second] = labelled(
			matchableArguments[first] as MatchableArgument,
			second,
		)
	} else {
		rearranged[first] = labelled(
			matchableArguments[first] as MatchableArgument,
			first,
		)
		rearranged[second] = labelled(
			matchableArguments[second] as MatchableArgument,
			second,
		)
	}

	return rearranged
}

// The two Arguments a call wrote the other way round, as in
// `[1, 2, 3]::reduce((total, item) { … }, 0)`, or null. See "The
// no-matching-overload report" in DEVELOPMENT.md.
function argumentsInOtherOrder(
	candidate: OverloadCandidate,
	matchableArguments: Array<MatchableArgument>,
): { first: number; second: number } | null {
	let found: { first: number; second: number } | null = null

	for (
		let first = candidate.receiverParameters;
		first < matchableArguments.length;
		first++
	) {
		for (
			let second = first + 1;
			second < matchableArguments.length;
			second++
		) {
			if (
				!candidateAccepts(
					candidate,
					rearrangedArguments(
						candidate,
						matchableArguments,
						first,
						second,
						true,
					),
				) ||
				candidateAccepts(
					candidate,
					rearrangedArguments(
						candidate,
						matchableArguments,
						first,
						second,
						false,
					),
				)
			) {
				continue
			}

			if (found !== null) {
				return null
			}

			found = { first, second }
		}
	}

	return found
}

// The report for a call that wrote two Arguments the other way round.
function swappedOrderReport(
	candidate: OverloadCandidate,
	swapped: { first: number; second: number },
	positions: Array<common.Position>,
	call: { position: common.Position; callee: common.Position },
	notes: Array<string>,
): {
	labels: [common.DiagnosticLabel, ...Array<common.DiagnosticLabel>]
	notes: Array<string>
	helps: Array<string>
} {
	let firstName = describeCandidateParameter(candidate, swapped.second)
	let secondName = describeCandidateParameter(candidate, swapped.first)
	let swapHelp = swappedOrderHelp(candidate, swapped)
	let written = (at: number) => positions[at] ?? call.position

	return {
		labels: [
			primary(
				written(swapped.first),
				`this Argument is what ${firstName} takes`,
			),
			secondary(
				written(swapped.second),
				`and this one is what ${secondName} takes`,
			),
		],
		notes: ["This call passes the Arguments in the other order.", ...notes],
		helps: [swapHelp],
	}
}

// The one edit, labels and all, since a moved Argument takes its label along.
function swappedOrderHelp(
	candidate: OverloadCandidate,
	swapped: { first: number; second: number },
): string {
	let names = [swapped.first, swapped.second]
		.map((at) => candidate.signature.parameterTypes[at]?.name)
		.filter((name) => name != null)
		.map((name) => `'${name}'`)

	if (names.length === 0) {
		return "Write them the other way round."
	}

	return `Write them the other way round, with ${joinedWithAnd(names)} before the ${names.length === 1 ? "value it labels" : "values they label"}.`
}

// The candidate a report leads with. See "The no-matching-overload report" in
// DEVELOPMENT.md.
function closestRefusal(
	refusals: Array<CandidateRefusal>,
): { candidate: OverloadCandidate; detail: ArgumentMismatchDetail } | null {
	let closest: {
		candidate: OverloadCandidate
		detail: ArgumentMismatchDetail
	} | null = null

	for (let { candidate, detail } of refusals) {
		if (detail === null) {
			continue
		}

		if (
			closest === null ||
			detail.matchedParameters > closest.detail.matchedParameters ||
			(detail.matchedParameters === closest.detail.matchedParameters &&
				detail.argumentType !== null &&
				closest.detail.argumentType === null)
		) {
			closest = { candidate, detail }
		}
	}

	return closest
}

// How many candidates a report lists. `Number.highest(1)` reaches fourteen
// entries, too many to read.
const listedCandidateNotes = 5
// The first five in declaration order and a count of the rest. The closest
// candidate's note moves to the front if it would fall outside.
function cappedNotes(notes: Array<string>, closest: number): Array<string> {
	if (notes.length <= listedCandidateNotes) {
		return notes
	}

	let listed =
		closest < listedCandidateNotes
			? notes.slice(0, listedCandidateNotes)
			: [
					notes[closest] as string,
					...notes.slice(0, listedCandidateNotes - 1),
				]

	return [
		...listed,
		`And ${countOf(notes.length - listed.length, "more Overload")} of this name, not listed.`,
	]
}

// One note per candidate: what it takes, and how this call disagreed with it
// where the labels do not already say so.
function candidateNote(
	{ candidate, detail }: CandidateRefusal,
	matchableArguments: Array<MatchableArgument>,
	lead: ArgumentMismatchDetail | null,
): string {
	let written = candidate.signature.parameterTypes.slice(
		candidate.receiverParameters,
	)

	return `${candidate.name}${candidate.qualifier} ${describeArity(written)}${
		detail === null || refusedAlike(detail, lead)
			? ""
			: ` — ${refusalClause(candidate, detail, matchableArguments)}`
	}.`
}

// Whether two candidates were refused over the same Argument the same way,
// Types compared as spelled, since an Argument may type differently per
// candidate.
function refusedAlike(
	detail: ArgumentMismatchDetail,
	lead: ArgumentMismatchDetail | null,
): boolean {
	if (lead === null || detail.argumentIndex !== lead.argumentIndex) {
		return false
	}

	return detail.argumentType === null || lead.argumentType === null
		? detail.argumentType === lead.argumentType
		: describeType(detail.argumentType) === describeType(lead.argumentType)
}

// What this call did at the refused Parameter, said from the call's side.
function refusalClause(
	candidate: OverloadCandidate,
	detail: ArgumentMismatchDetail,
	matchableArguments: Array<MatchableArgument>,
): string {
	let parameter = candidate.signature.parameterTypes[detail.parameterIndex]
	let name = describeCandidateParameter(candidate, detail.parameterIndex)

	if (detail.argumentType === null) {
		let label = matchableArguments[detail.argumentIndex]?.name ?? null

		if (parameter?.name == null) {
			return `this call writes '${label}' where ${name} takes no label`
		}

		return label === null
			? `this call writes no label where ${name} is expected`
			: `this call writes '${label}' where ${name} is expected`
	}

	return `this call passes ${describeWrittenArgument(detail.argumentType)} as ${name}`
}

// An Argument as a report names it. An Error already has its own Diagnostic, so
// the report does not print it as a Type.
function describeWrittenArgument(type: common.Type): string {
	return typeContainsError(type)
		? "an Argument whose Type could not be read"
		: withArticle(describeType(type))
}

// An English list, for naming several Types in a row.

export function joinedWithAnd(described: Array<string>): string {
	if (described.length < 2) {
		return described.join("")
	}

	return `${described.slice(0, -1).join(", ")} and ${described[described.length - 1]}`
}

// A label no candidate declares, for the report about the call's shape. Such a
// label takes an Argument from the Parameter that needed it, so the count looks
// wrong: `numbers::slice(at 1)`.
function unknownLabelEvidence(
	refusals: Array<CandidateRefusal>,
	matchableArguments: Array<MatchableArgument>,
	callee: string,
): { notes: Array<string>; helps: Array<string> } {
	let declared = new Set<string>()

	for (let { candidate } of refusals) {
		for (let parameter of candidate.signature.parameterTypes) {
			if (parameter.name != null) {
				declared.add(parameter.name)
			}
		}
	}

	let notes: Array<string> = []
	let helps: Array<string> = []

	for (let { name } of matchableArguments) {
		if (name === null || declared.has(name)) {
			continue
		}

		let suggestion = closestMatch(name, [...declared])

		notes.push(`No Parameter of ${callee} is labelled '${name}'.`)

		if (suggestion !== null) {
			helps.push(`Did you mean '${suggestion}'?`)
		}
	}

	return { notes, helps }
}

// What a call whose shape no candidate takes passed: the count and each
// Argument's Type. The Types are left out when one could not be read.
function passedArgumentsLabel(passed: Array<common.Type>): string {
	let counted = `this call passes ${countOf(passed.length, "Argument")}`

	return passed.length === 0 || passed.some(typeContainsError)
		? counted
		: `${counted}: ${joinedWithAnd(passed.map((type) => withArticle(describeType(type))))}`
}

// The labels, notes and helps of every `no-matching-overload` report. See "The
// no-matching-overload report" in DEVELOPMENT.md.
export function overloadRefusalReport(
	refusals: Array<CandidateRefusal>,
	matchableArguments: Array<MatchableArgument>,
	// Where each matchable Argument is written, receiver included, parallel to
	// `matchableArguments`.
	positions: Array<common.Position>,
	call: {
		position: common.Position
		// Where the callee is named, for the label saying what it takes.
		callee: common.Position
		// The callee's name, as a report writes it, quotes included.
		name: string
		// Asked only for the report about the call's shape, and lazily, since
		// reading the Types enriches.
		passed: () => Array<common.Type>
		// Whether the enclosing body may write `complete`; see `bodyCanWait`.
		// Decides how a Future Argument is answered.
		canWait?: boolean
		// Which barrier refused `complete`, since each leaves a different edit;
		// see `barredCompletion`.
		barrier?: enricher.CompletionBarrier | null
		// Whether the only Errors in an Argument's Type are holes for the
		// Functions refused as values it holds. Each is reported where it
		// stands, so the Type is described.
		holesOnly?: (argumentIndex: number) => boolean
	},
): {
	labels: [common.DiagnosticLabel, ...Array<common.DiagnosticLabel>]
	notes: Array<string>
	helps: Array<string>
	// The data for the Quick Fix that writes `complete`, which the validator's
	// `argument-type-mismatch` carries too.
	data?: common.DiagnosticData
} {
	let closest = closestRefusal(refusals)
	let notes = cappedNotes(
		refusals.map((refusal) =>
			candidateNote(refusal, matchableArguments, closest?.detail ?? null),
		),
		closest === null
			? -1
			: refusals.findIndex(
					(refusal) => refusal.candidate === closest.candidate,
				),
	)

	if (closest === null) {
		let unknownLabels = unknownLabelEvidence(
			refusals,
			matchableArguments,
			call.name,
		)

		return {
			labels: [
				primary(call.position, passedArgumentsLabel(call.passed())),
			],
			notes: [...unknownLabels.notes, ...notes],
			helps: unknownLabels.helps,
		}
	}

	let { candidate, detail } = closest

	// Asked first, since a swap is a mistake about two Arguments, not one.
	let swapped = argumentsInOtherOrder(candidate, matchableArguments)

	if (swapped !== null) {
		return swappedOrderReport(candidate, swapped, positions, call, notes)
	}

	let parameter = candidate.signature.parameterTypes[detail.parameterIndex]
	let parameterName = describeCandidateParameter(
		candidate,
		detail.parameterIndex,
	)
	let position = positions[detail.argumentIndex] ?? call.position

	// A label mismatch: the Argument's Type was never read, so it is not
	// enriched now. The Help is the validator's own.
	if (detail.argumentType === null) {
		let label = matchableArguments[detail.argumentIndex]?.name ?? null

		return {
			labels: [
				primary(
					position,
					label === null
						? "this Argument carries no label"
						: `this is labelled '${label}'`,
				),
				secondary(
					call.callee,
					parameter?.name == null
						? `${candidate.name} takes no label on ${parameterName}`
						: `${candidate.name} takes ${parameterName} here`,
				),
			],
			notes,
			helps: [
				parameter?.name == null
					? "Pass the value with no label."
					: `Write '${parameter.name}' before the value.`,
			],
		}
	}

	return argumentTypeRefusal(
		{ ...detail, argumentType: detail.argumentType },
		candidate,
		parameterName,
		position,
		call,
		notes,
		matchableArguments[detail.argumentIndex]?.mergedValue?.(
			detail.expectedType,
		),
	)
}

// What a candidate is called in a report. A provided Method's pseudo Namespace
// is keyed by its conformance source; the reader sees the Namespace's own name.
export function candidateNamespaceName(
	key: string,
	namespaceType: common.NamespaceType,
): string {
	return namespaceType.providedBy === undefined ? key : namespaceType.name
}

// A derived Method answers only where no written Namespace declares the name.
// When one replaced it, a note says so. The receiver's Namespaces are looked up
// again, since a Printable derive reads the whole set.
function replacedFallbackNotes(
	methodName: string,
	answered: Map<string, common.NamespaceType>,
	baseType: common.Type,
	scope: enricher.Scope,
): Array<string> {
	let namespaces = resolveMethodLookupNamespacesForReceiverType(
		baseType,
		null,
		scope,
	)
	let derived = derivedEquatableNamespace(baseType, scope)
	let printable = derivedPrintableNamespace(
		baseType,
		namespaces.values(),
		scope,
	)

	if (
		(derived === null || !Object.hasOwn(derived.methods, methodName)) &&
		(printable === null || !Object.hasOwn(printable.methods, methodName))
	) {
		return []
	}

	return answered.has(derivedEquatableNamespaceName) ||
		answered.has(derivedPrintableNamespaceName)
		? []
		: [
				`${describeType(baseType)} derives '${methodName}', and a Namespace declaring the name replaces it.`,
			]
}

// `memberType` is set only for one member of a Union receiver's dispatch, the
// receiver every candidate is measured against.
export function reportNoMatchingOverload(
	node: parser.MethodInvocationNode,
	namespaces: Map<string, common.NamespaceType>,
	baseType: common.Type,
	scope: enricher.Scope,
	typer: ArgumentTyper,
	memberType: common.Type | null = null,
): void {
	let receiverType = memberType ?? baseType

	if (holdsFunctionRefusedAsValue(receiverType)) {
		return
	}

	let measured = typerAroundRefusedFunctions(node.arguments, typer)
	let matchableArguments = methodMatchableArguments(
		node,
		baseType,
		measured ?? typer,
		memberType,
	)
	let candidates = methodCandidates(node, namespaces, receiverType, scope)

	// Refused only for a Function the validator reports where it stands.
	if (
		measured !== null &&
		candidates.some((candidate) =>
			candidateAccepts(candidate, matchableArguments),
		)
	) {
		return
	}

	readLiteralsByPlace(
		candidates.map((candidate) => candidate.signature),
		matchableArguments,
	)

	let { labels, notes, helps, data } = overloadRefusalReport(
		refusedCandidates(candidates, matchableArguments),
		matchableArguments,
		methodArgumentPositions(node),
		{
			position: node.position,
			callee: node.member.position,
			name: `'${node.member.content}'`,
			passed: () =>
				writtenArgumentTypes(node.arguments, measured ?? typer),
			canWait: bodyCanWait(scope),
			barrier: completionBarrierIn(scope),
			// The receiver stands first among the matched Arguments.
			holesOnly: (index) =>
				holdsOnlyHoles(node.arguments[index - 1], typer),
		},
	)

	reportError(
		memberType === null
			? `No overload of '${node.member.content}' accepts these Arguments`
			: `No overload of '${node.member.content}' accepts these Arguments for ${describeType(memberType)}`,
		node.position,
		{
			code: "no-matching-overload",
			labels:
				memberType === null
					? labels
					: [
							...labels,
							secondary(
								node.base.position,
								`${describeType(memberType)} is a member of this Union`,
							),
						],
			notes: [
				...notes,
				...replacedFallbackNotes(
					node.member.content,
					namespaces,
					receiverType,
					scope,
				),
			],
			helps,
			...(data === undefined ? {} : { data }),
		},
	)
}

// A receiver with an undecided slot, such as `[]`'s `List<Unknown>`, matches
// every List Namespace both ways, so specificity would pick by a Type nothing
// decided. More than one match is refused; exactly one is left alone.
export function reportUndecidedReceiverType(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	memberType: common.Type | null,
	namespaceNames: Array<string>,
): void {
	let undecidedType = memberType ?? baseType

	reportError(
		`'${node.member.content}' is called on a value whose Type is not fully known here`,
		node.base.position,
		{
			code: "undecided-receiver-type",
			labels: [
				primary(
					node.base.position,
					`this is ${withArticle(describeType(baseType))}`,
				),
				secondary(
					node.member.position,
					`'${node.member.content}' is looked up in its Namespaces`,
				),
			],
			notes: [
				...(memberType === null
					? []
					: [
							`${describeType(memberType)} is a member of this Union.`,
						]),
				...namespaceNames.map(
					(name) => `'${name}' declares '${node.member.content}'.`,
				),
				`${describeType(undecidedType)} is matched by all of them, so which one runs would be decided by a Type nothing has decided.`,
			],
			helps: [receiverAnnotationHelp(baseType)],
		},
	)
}

// A Type Parameter without a bound reaches no Namespace. The Helps offer each
// Protocol in scope that declares the Method as the bound. Empty for any other
// receiver, or where nothing declares the name.
export function unboundedParameterHelps(
	baseType: common.Type,
	methodName: string,
	scope: enricher.Scope,
): Array<string> {
	if (baseType.type !== "GenericUse" || baseType.constraint !== undefined) {
		return []
	}

	return protocolsDeclaringMethod(methodName, scope).map(
		(protocolName) =>
			`Bound the Type Parameter by a Protocol that declares '${methodName}' — '<infer ${baseType.name} is ${protocolName}>' at the Declaration that introduces it.`,
	)
}
