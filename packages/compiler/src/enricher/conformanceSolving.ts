import { isDeepStrictEqual } from "util"

import type { common, enricher } from "@essence-lang/interfaces"

import { primary } from "../diagnostics/index"
import {
	applicationOf,
	mayDeclare,
	substituteProtocolIdentity,
	unfixedIdentity,
} from "../helpers/appliedProtocols"
import { composedParts } from "../helpers/composedIdentity"
import {
	computeConformanceMethodMap,
	type ConformanceCheckResult,
	conformanceKey,
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
	enumerableProtocolName,
	equatableProtocolName,
	printableProtocolName,
	protocolSelfBindings,
	providedBodyFulfils,
	providedMethodProtocol,
	type ConformanceMethodMap,
} from "../helpers/conformance"
import {
	describeParameter,
	describeType,
	displayGenericName,
	shownNamespaceName,
	withArticle,
} from "../helpers/describe"
import { conformanceParameterName } from "../helpers/names"
import { matchesType } from "../types/algebra"
import {
	bindNamespaceTarget,
	disagreeingTypeArguments,
	filterMostSpecificByTarget,
	type NamespaceTarget,
} from "../types/inference"
import { exposed } from "../types/recursive"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import {
	borrowedGenericName,
	isReportedValue,
	typeContainsError,
	typeMentionsGeneric,
} from "../types/walks"
import { missingConformance } from "./conformanceChecks"
import {
	choiceRouting,
	derivedCaseTags,
	derivedEnumerableNamespaceForChoice,
	derivedEquatableNamespaceForChoice,
	derivedPrintableNamespaceForChoice,
	derivesPrinting,
	recursiveRecordDescriptor,
} from "./derivedConformances"
import type { Enrichment } from "./enrichment"
import { existentialSource } from "./existentials"
import { getAllNamespacesInScope } from "./namespacesInScope"
import { narrowedBodyReport, narrowedMethodReport } from "./narrowedMethods"
import { conformingBindings } from "./otherApplications"
import { restatementEcho } from "./protocolDeclarations"
import { conformanceProvidersIn } from "./providedBodies"
import { methodsRead } from "./providedReads"
import {
	allProtocolsInScope,
	choiceTypeArgumentsOf,
	choiceTypeOf,
	ConformanceSolveResult,
	conformanceStateFor,
	constrainedGenericOrder,
	describeProtocol,
	knownProtocol,
	protocolOf,
	specializeNamespace,
} from "./resolvers"
import { noteConformedName } from "./scope"
import { annotateAtChoiceHelp, choiceNameIn } from "./spelling"
import { structuralIn } from "./structuralSources"
import {
	emittedNamespaceName,
	protocolsConformedBy,
} from "./travellingNamespaces"
import { conformanceConditionsOf, orderConditions } from "./typeParameters"

// Where a silent solve stands. Nothing it reports is kept.
const unplacedPosition: common.Position = {
	start: { line: 1, column: 1 },
	end: { line: 1, column: 1 },
}

// Whether the conformance bringing in `provider`'s body holds for this
// receiver, `where` included. Where none does, the derive stands in. Asked
// silently.
export function providerConformanceHolds(
	namespace: common.NamespaceType,
	bindings: GenericBindings,
	provider: string,
	receiver: common.Type,
	enrichment: Enrichment,
): boolean {
	return (namespace.conformsTo ?? []).some((declared) => {
		if (!protocolGrants(declared, provider, enrichment.scope)) {
			return false
		}

		let conditions = orderConditions(
			namespace.conformanceConditions?.[declared] ?? [],
			namespace.generics,
		)

		return (
			conditions.length === 0 ||
			solveCandidateConditions(
				conditions,
				bindings,
				receiver,
				declared,
				enrichment.trial(),
				unplacedPosition,
			).ok
		)
	})
}

// The witness a derive provides for a Choice, or null. Where `written`
// claimed the conformance, the derive fills in only if it writes none of the
// Protocol's Methods. The derived Methods are checked like any candidate's.

export function derivedConformanceSource(
	binding: common.Type,
	protocolName: string,
	written: common.NamespaceType | null,
	enrichment: Enrichment,
	position: common.Position,
): common.ConformanceSource | null {
	let { scope } = enrichment

	let choiceType = choiceTypeOf(binding, scope)

	if (choiceType === null) {
		return null
	}

	// Checked against the flat Methods, whose Parameters are the applied
	// Choice. A generic Choice's witnesses are solved by hand.
	let protocol = knownProtocol(protocolName, scope)

	if (protocol === null) {
		return null
	}

	// Printing is derived only where `written` declared it.
	let derived =
		protocolName === printableProtocolName
			? written === null
				? null
				: derivedPrintableNamespaceForChoice(choiceType)
			: protocolName === enumerableProtocolName
				? derivedEnumerableNamespaceForChoice(choiceType, protocol)
				: derivedEquatableNamespaceForChoice(choiceType)

	if (derived === null || !derived.conformsTo?.includes(protocolName)) {
		return null
	}

	if (
		written !== null &&
		Object.keys(protocol.methods).some((methodName) =>
			Object.hasOwn(written.methods, methodName),
		)
	) {
		return null
	}

	let result = computeConformanceMethodMap(protocol, derived, binding, {
		grants: conformanceGrantsIn(scope),
		providerOf: conformanceProvidersIn(
			derived.conformsTo ?? [],
			protocol,
			derived.targetType ?? binding,
			scope,
		),
	})

	if (result.kind !== "conforms") {
		return null
	}

	// Printing needs no witness and no descriptor.
	if (derived.name === derivedPrintableNamespaceName) {
		return {
			kind: "namespace",
			name: derivedPrintableNamespaceName,
			methodMap: result.methodMap,
			...providedMethodsOf(result),
			conditions: [],
		}
	}

	// The Case listing needs no witness, but its static Method needs the
	// tags, having no receiver.
	if (derived.name === derivedEnumerableNamespaceName) {
		return {
			kind: "namespace",
			name: derivedEnumerableNamespaceName,
			methodMap: result.methodMap,
			...providedMethodsOf(result),
			conditions: [],
			derivedCases: derivedCaseTags(choiceType) ?? [],
		}
	}

	// Without a plan, the derive is unconditional.
	let routing = choiceRouting(binding, enrichment, position, null)

	if (routing === null) {
		return {
			kind: "namespace",
			name: derivedEquatableNamespaceName,
			methodMap: result.methodMap,
			...providedMethodsOf(result),
			conditions: [],
		}
	}

	// A generic Choice conforms where each mentioned Type Parameter's
	// Argument does, solved in slot order. A failure withholds the derive.
	let aliasGenerics = routing.alias
	let genericNames =
		aliasGenerics?.generics.map((generic) => generic.name) ?? []
	let typeArguments = choiceTypeArgumentsOf(binding)
	let conditions: Array<common.Conformance> = []

	for (let name of aliasGenerics === null
		? []
		: constrainedGenericOrder(aliasGenerics)) {
		let typeArgument = typeArguments[genericNames.indexOf(name)] ?? {
			kind: "Error" as const,
		}

		let solved = solveConformance(
			typeArgument,
			protocolName,
			enrichment,
			position,
		)

		if (!solved.ok) {
			return null
		}

		conditions.push({
			genericName: name,
			protocolName,
			source: solved.source,
		})
	}

	// Then the routed payload members, in slot order.
	for (let [index, memberType] of routing.routedTypes.entries()) {
		let solved = solveConformance(
			memberType,
			protocolName,
			enrichment,
			position,
		)

		if (!solved.ok) {
			return null
		}

		conditions.push({
			genericName: routedMemberGenericName(index),
			protocolName,
			source: solved.source,
		})
	}

	return {
		kind: "namespace",
		name: derivedEquatableNamespaceName,
		methodMap: result.methodMap,
		...providedMethodsOf(result),
		conditions,
		derivedDescriptor: routing.descriptor,
	}
}

// The name a routed member's witness is bound under. The slot is decided by
// position, so the name only labels the `Conformance`.
export function routedMemberGenericName(index: number): string {
	return borrowedGenericName(`Member${index}`)
}

// What a Record's declared members say about its conformance: structural,
// routed through some member's witness, or refused by a member. See "Records
// that route their members" in DEVELOPMENT.md.
type RecordMemberRouting =
	| { kind: "structural" }
	| {
			kind: "routed"
			members: Array<string>
			conditions: Array<common.Conformance>
			// Set for a recursive Record, whose slots `members` only labels.
			descriptor?: common.DerivedEquatableDescriptor
	  }
	| {
			kind: "refused"
			memberPath: string
			chain: Array<string>
			culprit?: { type: common.Type; protocolName: string }
	  }

// The members a Record Type declares, in declaration order, or null where it
// declares none. A member keeps the Type it was declared with, refinements
// included. See "Records that route their members" in DEVELOPMENT.md.
function declaredRecordMembers(
	type: common.Type,
): Array<[string, common.Type]> | null {
	if (type.kind !== "Record") {
		return null
	}

	let members = Object.entries(type.members)

	return members.length === 0 ? null : members
}

// A member's conformance, solved silently. Only the `ambiguous-conformance`
// Diagnostics are handed back, for the caller to forward; anything else is
// reported where the mistake is made.
export function memberConformance(
	memberType: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
): {
	result: ConformanceSolveResult
	ambiguities: Array<common.Diagnostic>
} {
	let trial = enrichment.trial()
	let result = solveConformance(memberType, protocolName, trial, position)

	// An ambiguity about a Type holding an Error repeats that Error.
	return {
		result,
		ambiguities: typeContainsError(memberType)
			? []
			: trial.diagnostics.reported.filter(
					(diagnostic) => diagnostic.code === "ambiguous-conformance",
				),
	}
}

function recordMemberRouting(
	binding: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
): RecordMemberRouting {
	let members = declaredRecordMembers(binding)

	if (members === null) {
		return { kind: "structural" }
	}

	let described =
		protocolName === equatableProtocolName && binding.kind === "Record"
			? describedRecordRouting(binding, enrichment, position)
			: null

	if (described !== null) {
		return described
	}

	let routed: Array<string> = []
	let conditions: Array<common.Conformance> = []

	for (let [name, memberType] of members) {
		let asked = memberConformance(
			memberType,
			protocolName,
			enrichment,
			position,
		)
		let solved = asked.result

		// Forwarded whatever the member answered, with a Note naming the
		// member. A nested Record adds one Note per level, innermost first.
		for (let ambiguity of asked.ambiguities) {
			enrichment.diagnostics.report({
				...ambiguity,
				notes: [
					...(ambiguity.notes ?? []),
					`Its member '${name}' is what asks ${describeType(binding)} to conform.`,
				],
			})
		}

		if (!solved.ok) {
			if (solved.chain.length === 0) {
				continue
			}

			// The dotted path, such as `inner.run`, built as the refusal
			// travels up. Of a nested chain only the last sentence is kept,
			// since the rest is folded into the path.
			let memberPath =
				solved.memberPath === undefined
					? name
					: `${name}.${solved.memberPath}`

			return {
				kind: "refused",
				memberPath,
				chain:
					solved.memberPath === undefined
						? solved.chain
						: solved.chain.slice(-1),
				...(solved.culprit === undefined
					? {}
					: { culprit: solved.culprit }),
			}
		}

		if (structuralIn(enrichment.scope, solved.source, protocolName)) {
			continue
		}

		routed.push(name)
		conditions.push({
			genericName: name,
			protocolName,
			source: solved.source,
		})
	}

	return routed.length === 0
		? { kind: "structural" }
		: { kind: "routed", members: routed, conditions }
}

// A recursive Record compares through a descriptor. A member that reaches it
// again is walked, since asking it would depend on itself. Every other part
// takes a slot as a member would. Null for a Record that does not reach itself.
function describedRecordRouting(
	binding: common.RecordType,
	enrichment: Enrichment,
	position: common.Position,
): RecordMemberRouting | null {
	let conditions: Array<common.Conformance> = []
	let refusal: RecordMemberRouting | null = null

	let descriptor = recursiveRecordDescriptor(
		binding,
		(memberType) => {
			let asked = memberConformance(
				memberType,
				equatableProtocolName,
				enrichment,
				position,
			)

			for (let ambiguity of asked.ambiguities) {
				enrichment.diagnostics.report(ambiguity)
			}

			let solved = asked.result

			if (!solved.ok) {
				if (solved.chain.length > 0 && refusal === null) {
					refusal = {
						kind: "refused",
						memberPath: describeType(memberType),
						chain: solved.chain,
					}
				}

				return null
			}

			if (
				structuralIn(
					enrichment.scope,
					solved.source,
					equatableProtocolName,
				)
			) {
				return null
			}

			conditions.push({
				genericName: `slot${conditions.length}`,
				protocolName: equatableProtocolName,
				source: solved.source,
			})

			return conditions.length - 1
		},
		enrichment.diagnostics,
	)

	if (descriptor === null) {
		return null
	}

	if (refusal !== null) {
		return refusal
	}

	return conditions.length === 0
		? { kind: "structural" }
		: {
				kind: "routed",
				members: conditions.map((condition) => condition.genericName),
				conditions,
				descriptor,
			}
}

// Whether a candidate is the standard library's Record Namespace, the one
// targeting the top Record. A Program's `namespace Record for { x: Integer }`
// shares the name.
function isBuiltinRecordNamespace(
	name: string,
	declaredTarget: NamespaceTarget,
): boolean {
	let target = declaredTarget.targetType

	return (
		name === "Record" &&
		target !== null &&
		target.kind === "Record" &&
		Object.keys(target.members).length === 0
	)
}

// The witness a Record gets when its members decide its conformance, or null
// where nothing routes. The member names beside the conditions tell the
// rewriter to emit the routing helper.
function routedRecordSource(
	binding: common.Type,
	protocolName: string,
	methodMap: ConformanceMethodMap,
	provided: { providedMethods?: Record<string, string> },
	enrichment: Enrichment,
	position: common.Position,
): ConformanceSolveResult | null {
	let { scope } = enrichment

	let routing = recordMemberRouting(
		binding,
		protocolName,
		enrichment,
		position,
	)

	if (routing.kind === "structural") {
		return null
	}

	if (routing.kind === "refused") {
		return {
			ok: false,
			memberPath: routing.memberPath,
			// Shaped as a failed `where` condition's chain, so the caller
			// reports `unsatisfied-conformance-condition`.
			chain: [
				`${describeType(binding)} does not conform to '${describeProtocol(protocolName, scope)}'.`,
				`Its member '${routing.memberPath}' does not conform to '${describeProtocol(protocolName, scope)}'.`,
				...routing.chain,
			],
			...(routing.culprit === undefined
				? {}
				: { culprit: routing.culprit }),
		}
	}

	return {
		ok: true,
		source: {
			kind: "namespace",
			name: "Record",
			methodMap,
			...provided,
			conditions: routing.conditions,
			derivedMembers: routing.members,
			...(routing.descriptor === undefined
				? {}
				: { derivedDescriptor: routing.descriptor }),
		},
	}
}

// The routing for a direct call such as `r::is(other)`, which the Record
// Namespace resolves without a `where` clause to solve. Null where nothing
// routes. See "Records that route their members" in DEVELOPMENT.md.

export function routedRecordCall(
	namespaceName: string,
	namespace: common.NamespaceType,
	methodName: string,
	baseType: common.Type,
	enrichment: Enrichment,
	position: common.Position,
): {
	members: Array<string>
	conformances: Array<common.Conformance>
	descriptor?: common.DerivedEquatableDescriptor
} | null {
	// Neither Method is overloaded, so the written name is the name.
	let protocolName = recordRoutedMethods[methodName]

	if (
		protocolName === undefined ||
		// A provided Method such as `isNot` runs over the Record's whole
		// witness, which the bounded rail already routed. Routing it here would
		// put a witness in a value's slot, failing inside `String.compare`.
		namespace.providedBy !== undefined ||
		!isBuiltinRecordNamespace(namespaceName, {
			targetType: namespace.targetType,
			generics: namespace.generics,
		})
	) {
		return null
	}

	// Asked with reports, since this is the call the reader wrote. The
	// refusal is always `unsatisfied-conformance-condition`, as a direct call
	// binds no Type Parameter.
	let solved = solveConformance(baseType, protocolName, enrichment, position)

	if (!solved.ok) {
		if (solved.chain.length > 0) {
			let culprit = solved.culprit?.type ?? baseType
			let missing = missingConformance(
				culprit,
				solved.culprit?.protocolName ?? protocolName,
				enrichment,
				position,
				"condition",
			)

			let protocol = describeProtocol(protocolName, enrichment.scope)
			let message = `${describeType(baseType)} does not conform to '${protocol}'`

			enrichment.diagnostics.reportError(message, position, {
				code: "unsatisfied-conformance-condition",
				labels: [
					primary(
						position,
						`this asks each declared member for its own '${protocol}'`,
					),
				],
				notes: [
					...withoutRepeatedHead(solved.chain, message),
					...missing.notes,
				],
				// No `inspect` Help for `value::toString()`. See
				// `printingEscapeHelps`.
				helps: missing.helps,
				...(missing.data === undefined ? {} : { data: missing.data }),
			})
		}

		return null
	}

	if (
		solved.source.kind !== "namespace" ||
		solved.source.derivedMembers === undefined
	) {
		return null
	}

	return {
		members: solved.source.derivedMembers,
		conformances: solved.source.conditions,
		...(solved.source.derivedDescriptor === undefined
			? {}
			: { descriptor: solved.source.derivedDescriptor }),
	}
}

// A chain without its first sentence where that repeats the message. Only
// when rendering, since the chain's length chooses the Diagnostic.

export function withoutRepeatedHead(
	chain: Array<string>,
	message: string,
): Array<string> {
	return chain[0] === `${message}.` ? chain.slice(1) : chain
}

// The Protocol of each Method the Record Namespace writes. `keys` belongs to
// none, and `isNot` is provided by `Equatable`.
const recordRoutedMethods: Record<string, string> = {
	is: equatableProtocolName,
	toString: printableProtocolName,
}

// The first Help when a value can not be printed: `Terminal.inspect` takes
// any value. It follows the call, so `value::toString()`, which wants a
// String, gets none. Equality has no such escape.

export function printingEscapeHelps(
	protocolName: string,
	atPrintingCall: boolean,
): Array<string> {
	return protocolName === printableProtocolName && atPrintingCall
		? [
				"Write 'Terminal.inspect(…)' instead — it renders any value structurally and asks for no conformance.",
			]
		: []
}

// The provided half of a conformance, left out where nothing is provided or
// the conformer writes everything.
function providedMethodsOf(result: {
	providedMethods: Record<string, string>
}): { providedMethods?: Record<string, string> } {
	return Object.keys(result.providedMethods).length === 0
		? {}
		: { providedMethods: result.providedMethods }
}

// Whether conforming to `declared` also conforms to `wanted`, as
// `is Orderable` answers an `is Comparable` bound.

export function protocolGrants(
	declared: string,
	wanted: string,
	scope: enricher.Scope,
): boolean {
	if (declared === wanted) {
		return true
	}

	let parts = composedParts(wanted)

	if (parts !== null) {
		return parts.every((part) => protocolGrants(declared, part, scope))
	}

	return protocolOf(declared, scope).conformsTo?.includes(wanted) === true
}

// The `grants` question `computeConformanceMethodMap` asks, bound to a Scope,
// since that helper takes none.

export function conformanceGrantsIn(
	scope: enricher.Scope,
): (declared: string, wanted: string) => boolean {
	return (declared, wanted) => protocolGrants(declared, wanted, scope)
}

// What a call says of a requirement the Namespace does not answer. It writes
// none, and a body of the name fails to fulfil it.
function missingRequirementNotes(
	namespaceName: string,
	namespace: common.NamespaceType,
	methodName: string,
	protocolName: string,
	scope: enricher.Scope,
): Array<string> {
	let spelled = describeProtocol(protocolName, scope)
	let writer = (namespace.conformsTo ?? [])
		.map((identity) =>
			providedMethodProtocol(protocolOf(identity, scope), methodName),
		)
		.find((provider) => provider !== null)

	return [
		`'${namespaceName}' does not write '${methodName}', which '${spelled}' requires.`,
		...(writer === undefined
			? []
			: [
					`'${describeProtocol(writer, scope)}' provides a '${methodName}' whose signature does not fulfil the one '${spelled}' declares.`,
				]),
	]
}

// A body chosen at the declared target runs with `Self` bound to the
// binding, so it has to fulfil its requirement there as well.
function fulfilledAt(
	result: ConformanceCheckResult,
	protocol: common.ProtocolType,
	binding: common.Type,
	scope: enricher.Scope,
): ConformanceCheckResult {
	if (result.kind !== "conforms") {
		return result
	}

	for (let [methodName, provider] of Object.entries(result.providedMethods)) {
		let requirement = protocol.methods[methodName]
		let body = protocolOf(provider, scope).methods[methodName]

		if (
			body !== requirement &&
			!providedBodyFulfils(methodName, requirement, body, binding)
		) {
			return { kind: "mismatched", methodName, provider }
		}
	}

	return result
}

// One source of a receiver's conformance: a Namespace declaring it, or a
// derive. See "Provided Methods at a call" in DEVELOPMENT.md.

export type ConformanceSourceNamespace = {
	// The Namespace's name, or the Protocol's for a derive.
	name: string
	// The target specialized against the receiver, which `Self` binds to.
	selfType: common.Type
	// What the witness is solved for where that differs from `selfType`, as
	// for the standard library's `Record` Namespace.
	witnessType?: common.Type
	// The unspecialized target and Type Parameters, for the specificity order.
	targetType: common.Type
	generics: Array<common.GenericDeclaration>
	// The names the Namespace writes, which replace this source's provided
	// Methods.
	writes: ReadonlySet<string>
	// The Type Parameters `selfType` still mentions, which the call binds.
	// Unbounded, since `Self`'s witness proves the conditions.
	openGenerics: Array<common.GenericDeclaration>
	// Where the source is a travelling conformance, what a report names it by.
	travelling?: { travelsFrom: string; declaredName: string }
	// What the Namespace's `type Item = …` entries fix, specialized like
	// `selfType`.
	associatedTypes?: Record<string, common.Type>
}

// The Protocols that wrote a body for this name, in scope or conformed to by
// one of the conformances. It runs for every Method Invocation, so it asks by
// name alone. See "Travelling conformances" in
// packages/compiler/src/modules/DEVELOPMENT.md.

export function protocolsProviding(
	methodName: string,
	scope: enricher.Scope,
	conformances: Iterable<common.NamespaceType> = [],
): Array<common.ProtocolType> {
	let providers = new Map<string, common.ProtocolType>()

	for (let protocol of [
		...allProtocolsInScope(scope),
		...protocolsConformedBy(conformances, scope),
	]) {
		// An inherited name is offered by the Protocol that wrote it.
		if (
			!providers.has(protocol.identity) &&
			providedMethodProtocol(protocol, methodName) === protocol.identity
		) {
			providers.set(protocol.identity, protocol)
		}
	}

	return [...providers.values()]
}

// The Namespace's target as it covers this receiver. A covering Union stays
// the Union, so `3::isLessThan(π)` takes either kind, and a generic target
// binds against the receiver.
function specializedTargetFor(
	namespace: common.NamespaceType,
	baseType: common.Type,
): common.Type {
	if (namespace.targetType === null) {
		return baseType
	}

	if (namespace.generics.length === 0) {
		return namespace.targetType
	}

	let bindings = bindNamespaceTarget(namespace, baseType)
	let targetType = namespace.targetType

	// Where the receiver leaves a Type Parameter open, the receiver stands
	// in, since a later solve would read the name as one in scope.
	return bindings === null ||
		namespace.generics.some(
			(generic) =>
				!bindings.has(generic.name) &&
				typeMentionsGeneric(targetType, generic.name),
		)
		? baseType
		: applyGenericBindings(targetType, bindings)
}

// What a Namespace's `type Item = …` entries fix for one receiver.
function specializedAssociatedTypes(
	namespace: common.NamespaceType,
	baseType: common.Type,
): { associatedTypes?: Record<string, common.Type> } {
	if (namespace.associatedTypes === undefined) {
		return {}
	}

	let bindings =
		namespace.generics.length === 0
			? new Map()
			: (bindNamespaceTarget(namespace, baseType) ?? new Map())

	return {
		associatedTypes: Object.fromEntries(
			Object.entries(namespace.associatedTypes).map(([member, type]) => [
				member,
				applyGenericBindings(type, bindings),
			]),
		),
	}
}

// The sources of a receiver's conformance to one Protocol: each Namespace
// declaring it, or else a derive. The derive is asked silently; the call site
// solves the witness again and reports.

export function conformanceSourcesFor(
	protocol: common.ProtocolType,
	baseType: common.Type,
	namespaces: ReadonlyArray<common.NamespaceType>,
	enrichment: Enrichment,
	position: common.Position,
): Array<ConformanceSourceNamespace> {
	let sources: Array<ConformanceSourceNamespace> = []

	for (let namespace of namespaces) {
		if (namespace.conformsTo?.includes(protocol.identity) !== true) {
			continue
		}

		sources.push({
			name: namespace.name,
			selfType: specializedTargetFor(namespace, baseType),
			...specializedAssociatedTypes(namespace, baseType),
			...(isBuiltinRecordNamespace(namespace.name, {
				targetType: namespace.targetType,
				generics: namespace.generics,
			})
				? { witnessType: baseType }
				: {}),
			targetType: namespace.targetType ?? baseType,
			generics: namespace.generics,
			writes: new Set(Object.keys(namespace.methods)),
			// Bound by `specializedTargetFor` already.
			openGenerics: [],
			...(namespace.travelsFrom === undefined
				? {}
				: {
						travelling: {
							travelsFrom: namespace.travelsFrom,
							declaredName:
								namespace.declaredName ?? namespace.name,
						},
					}),
		})
	}

	if (sources.length > 0) {
		return sources
	}

	if (
		derivedConformanceSource(
			baseType,
			protocol.identity,
			null,
			enrichment.trial(),
			position,
		) === null
	) {
		return []
	}

	// A derive's `Self` is the whole Choice, so a sibling Case fits.
	let derivedSelf = choiceTypeOf(baseType, enrichment.scope) ?? baseType

	return [
		{
			name: protocol.name,
			selfType: derivedSelf,
			targetType: derivedSelf,
			generics: [],
			writes: new Set(),
			openGenerics: [],
		},
	]
}

// The pseudo Namespace one provided Method is reached through for one
// source, with `Self` pinned to the source's target. A pick solves the witness
// through the Protocol it names. See "Provided Methods at a call" in
// DEVELOPMENT.md.

export function providedMethodNamespaceFor(
	protocol: common.ProtocolType,
	methodName: string,
	source: ConformanceSourceNamespace,
	witnessed: common.ProtocolType = protocol,
): common.NamespaceType | null {
	let method = protocol.methods[methodName]

	if (method?.kind !== "SimpleMethod") {
		return null
	}

	let bindings = protocolSelfBindings(
		source.selfType,
		protocol,
		source.associatedTypes,
	)

	return {
		kind: "Namespace",
		name: source.name,
		targetType: source.targetType,
		generics: source.generics,
		properties: {},
		methods: {
			[methodName]: {
				...(applyGenericBindings(
					method,
					bindings,
				) as common.SimpleMethodType),
				// Fresh Declarations per Method. The open Type Parameters
				// stand before the pin, so a pin such as `List<ItemType>` can
				// still be settled by the Arguments.
				generics: [
					...source.openGenerics,
					{
						name: "Self",
						infer: false,
						defaultType: source.witnessType ?? source.selfType,
						constraint: witnessed.identity,
					},
				],
			},
		},
		conformsTo: [protocol.identity],
		providedBy: protocol.identity,
		...source.travelling,
	}
}

// The candidates the provided Methods of this name offer the receiver, one
// per source, each ranked by its source's target. A Namespace writing the name
// is left out for its own source alone.

export function providedMethodNamespaces(
	methodName: string,
	baseType: common.Type,
	namespaces: Iterable<common.NamespaceType>,
	enrichment: Enrichment,
	position: common.Position,
): Map<string, common.NamespaceType> {
	let { scope } = enrichment

	let listed = [...namespaces]
	let providers = protocolsProviding(methodName, scope, listed)

	if (providers.length === 0) {
		return new Map()
	}

	// Every Protocol a source reaches is gathered first, since a
	// descendant that provides the name again answers alone.
	let reached = new Map<
		string,
		{
			source: ConformanceSourceNamespace
			protocols: Array<common.ProtocolType>
		}
	>()

	for (let protocol of providers) {
		for (let source of conformanceSourcesFor(
			protocol,
			baseType,
			listed,
			enrichment,
			position,
		)) {
			if (source.writes.has(methodName)) {
				continue
			}

			let entry = reached.get(source.name)

			if (entry === undefined) {
				entry = { source, protocols: [] }
				reached.set(source.name, entry)
			}

			entry.protocols.push(protocol)
		}
	}

	let found = new Map<string, common.NamespaceType>()

	for (let { source, protocols } of reached.values()) {
		for (let protocol of protocols) {
			// `other` extends `protocol`, so its body stands, as at the
			// declaration.
			if (
				protocols.some(
					(other) =>
						other !== protocol &&
						other.conformsTo?.includes(protocol.identity) === true,
				)
			) {
				continue
			}

			let namespace = providedMethodNamespaceFor(
				protocol,
				methodName,
				source,
			)

			if (namespace === null) {
				continue
			}

			// Keyed by the source's name, as a `::<Name>` specifier writes it.
			// Two Protocols through one source need two keys, to be reported
			// as `ambiguous-namespace`.
			found.set(
				found.has(source.name)
					? `${source.name} (${describeProtocol(protocol.identity, scope)})`
					: source.name,
				namespace,
			)
		}
	}

	return found
}

// A bound that fixes an associated Type, as `Container<Item = Integer>`, holds
// where the conformance to `Container` holds and fixes `Item` as `Integer`.
function solveFixedConformance(
	binding: common.Type,
	protocolName: string,
	fixes: Record<string, common.Type>,
	enrichment: Enrichment,
	position: common.Position,
	only?: string,
): ConformanceSolveResult {
	let unfixed = unfixedIdentity(protocolName)
	let solved = solveConformance(binding, unfixed, enrichment, position, only)

	if (!solved.ok) {
		return solved
	}

	let answered =
		solved.source.kind === "namespace"
			? (solved.source.associatedTypes ?? {})
			: {}

	for (let [member, wanted] of Object.entries(fixes)) {
		let fixed = answered[member] ?? null

		if (
			fixed === null ||
			!matchesType(wanted, fixed) ||
			!matchesType(fixed, wanted)
		) {
			return {
				ok: false,
				chain: [
					`${describeType(binding)} does not conform to '${describeProtocol(protocolName, enrichment.scope)}'.`,
				],
				mismatchedFix: { member, fixed, wanted, protocol: unfixed },
			}
		}
	}

	return solved
}

// Solves whether `binding` conforms to `protocolName`, producing the witness.
// A GenericUse forwards the enclosing Function's conformance Parameter; a
// concrete Type selects its conforming Namespace and solves its conditions.
export function solveConformance(
	binding: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
	// The one Namespace to ask, which the memo does not key.
	only?: string,
): ConformanceSolveResult {
	let { scope } = enrichment

	// A recursive Type's back edge conforms as the Type it names.
	if (binding.kind === "Recursive") {
		return solveConformance(
			exposed(binding),
			protocolName,
			enrichment,
			position,
			only,
		)
	}

	let parts = composedParts(protocolName)

	if (parts !== null && !boundGrants(binding, protocolName, scope)) {
		return solveComposedConformance(
			binding,
			parts,
			enrichment,
			position,
			only,
		)
	}

	if (binding.kind === "GenericUse") {
		// A bound answers for every Protocol it extends too, since a
		// descendant's witness holds its ancestors' requirements.
		if (
			binding.constraint !== undefined &&
			protocolGrants(binding.constraint, protocolName, scope)
		) {
			return {
				ok: true,
				source: {
					kind: "parameter",
					name: conformanceParameterName(binding.name),
				},
			}
		}

		return {
			ok: false,
			chain:
				binding.refusedBound === true
					? []
					: [
							`Type Parameter '${displayGenericName(binding.name)}' does not conform to '${describeProtocol(protocolName, scope)}'.`,
						],
		}
	}

	// An `any P` answers for `P` and every Protocol it extends, with a
	// witness that opens the box. Any other Protocol is asked of the
	// Namespaces `for any P`. See "Existentials" in DEVELOPMENT.md.
	if (
		binding.kind === "Existential" &&
		protocolGrants(binding.constraint, protocolName, scope)
	) {
		return { ok: true, source: existentialSource(protocolName, scope) }
	}

	// An Error binding, or a Function refused as a value, was already reported.
	if (isReportedValue(binding)) {
		return { ok: false, chain: [] }
	}

	let fixes = applicationOf(protocolName)?.fixes ?? {}

	if (Object.keys(fixes).length > 0) {
		return solveFixedConformance(
			binding,
			protocolName,
			fixes,
			enrichment,
			position,
			only,
		)
	}

	let protocol = protocolOf(protocolName, scope)

	if (only !== undefined) {
		return solveNamespaceConformance(
			binding,
			protocol,
			protocolName,
			enrichment,
			position,
			only,
		)
	}

	let key = conformanceKey(protocolName, binding)
	let state = conformanceStateFor(scope)

	let cached = state.memo.get(key)
	if (cached !== undefined) {
		return cached
	}

	let dependsOnItself: ConformanceSolveResult = {
		ok: false,
		cycle: true,
		chain: [
			`${describeType(binding)} conforming to '${describeProtocol(protocolName, scope)}' depends on itself.`,
		],
	}

	// A recursive Type compares and prints by the structural walk where every
	// member does, so a cycle assumes that, and the solve it reached checks.
	if (state.inProgress.has(key)) {
		if (!structurallyAnswered.has(protocolName)) {
			return dependsOnItself
		}

		state.assumed.add(key)

		return { ok: true, source: assumedStructural }
	}

	state.inProgress.add(key)

	try {
		let result = solveNamespaceConformance(
			binding,
			protocol,
			protocolName,
			enrichment,
			position,
		)

		if (
			state.assumed.delete(key) &&
			result.ok &&
			!structuralIn(scope, result.source, protocolName)
		) {
			return dependsOnItself
		}

		// Only successes are memoised, since a failure reached through a
		// cycle depends on what else was in progress. A success that leans on
		// an assumption still open waits for its check.
		if (result.ok && state.assumed.size === 0) {
			state.memo.set(key, result)
		}

		return result
	} finally {
		state.inProgress.delete(key)
	}
}

// Whether a Type Parameter's own bound answers `protocolName` whole.
function boundGrants(
	binding: common.Type,
	protocolName: string,
	scope: enricher.Scope,
): boolean {
	return (
		binding.kind === "GenericUse" &&
		binding.constraint !== undefined &&
		protocolGrants(binding.constraint, protocolName, scope)
	)
}

// A composed bound conforms where every part does. Its witness merges the
// parts' witnesses, and a failure names the part that failed.
function solveComposedConformance(
	binding: common.Type,
	parts: Array<string>,
	enrichment: Enrichment,
	position: common.Position,
	only: string | undefined,
): ConformanceSolveResult {
	let solved: Array<common.Conformance> = []

	for (let part of parts) {
		let result = solveConformance(binding, part, enrichment, position, only)

		if (!result.ok) {
			return { ...result, part }
		}

		solved.push({
			genericName: "",
			protocolName: part,
			source: result.source,
		})
	}

	let first = solved[0]!.source

	// One Type Parameter's witness for every part is that witness whole.
	if (
		first.kind === "parameter" &&
		solved.every(
			(each) =>
				each.source.kind === "parameter" &&
				each.source.name === first.name,
		)
	) {
		return { ok: true, source: first }
	}

	return { ok: true, source: { kind: "composition", parts: solved } }
}

// The Protocols the structural walk answers, and the witness a cycle assumes
// for them. It is never emitted: the check drops every structural witness.
const structurallyAnswered = new Set([
	equatableProtocolName,
	printableProtocolName,
])

const assumedStructural: common.ConformanceSource = {
	kind: "namespace",
	name: "Record",
	methodMap: {},
	conditions: [],
}

export type ConformanceCandidate = {
	name: string
	// How a report names it, which differs for a travelling conformance.
	shownName: string
	type: common.NamespaceType
	// The target and Type Parameters as declared, for the specificity order;
	// specializing erases the difference between `for List<Integer>` and
	// `List<ItemType>`.
	declaredTarget: NamespaceTarget & { targetType: common.Type }
	// The Namespace's `where` conditions for this Protocol, in its Type
	// Parameters' declaration order, and the bindings each is solved under.
	conditions: Array<{ generic: string; protocol: string }>
	conditionBindings: GenericBindings
}

function solveNamespaceConformance(
	binding: common.Type,
	protocol: common.ProtocolType,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
	only?: string,
): ConformanceSolveResult {
	let { scope } = enrichment

	let candidates: Array<ConformanceCandidate> = []

	for (let [name, namespace] of getAllNamespacesInScope(enrichment, null)) {
		if (
			(only !== undefined && name !== only) ||
			namespace.conformsTo === undefined ||
			namespace.targetType === null
		) {
			continue
		}

		// A Namespace conforms where its target covers the binding, as a `::`
		// call's lookup reads it. A generic one is then specialized against it.
		let targetBindings = namespace.conformsTo.some((declared) =>
			mayDeclare(declared, protocolName),
		)
			? conformingBindings(namespace, binding, scope)
			: null
		let declared =
			targetBindings === null
				? undefined
				: namespace.conformsTo.find(
						(identity) =>
							substituteProtocolIdentity(identity, (type) =>
								applyGenericBindings(type, targetBindings),
							) === protocolName,
					)

		if (declared === undefined) {
			continue
		}

		let orderedConditions = conformanceConditionsOf(namespace, declared)

		let declaredTarget = {
			targetType: namespace.targetType,
			generics: namespace.generics,
		}

		if (targetBindings !== null) {
			candidates.push({
				name: emittedNamespaceName(name, namespace),
				shownName: shownNamespaceName(name, namespace),
				type:
					namespace.generics.length === 0
						? namespace
						: specializeNamespace(namespace, targetBindings),
				declaredTarget,
				conditions: orderedConditions,
				conditionBindings: targetBindings,
			})
		}
	}

	// The specificity order Method dispatch uses, on the declared targets:
	// `for List<Integer>` beats `List<ItemType>`, and an exact target beats a
	// covering Union.
	candidates = filterMostSpecificByTarget(
		candidates,
		(candidate) => candidate.declaredTarget,
	)

	for (let candidate of candidates) {
		noteConformedName(scope, candidate.name)
	}

	if (candidates.length === 0) {
		// Without a written Namespace, a Choice may still derive.
		let derived = derivedConformanceSource(
			binding,
			protocolName,
			null,
			enrichment,
			position,
		)

		if (derived !== null) {
			return { ok: true, source: derived }
		}

		return {
			ok: false,
			chain: [
				`${describeType(binding)} does not conform to '${describeProtocol(protocolName, scope)}'.`,
			],
			culprit: { type: binding, protocolName },
		}
	}

	if (candidates.length > 1) {
		enrichment.diagnostics.reportError(
			`More than one Namespace makes ${describeType(binding)} conform to '${describeProtocol(protocolName, scope)}'`,
			position,
			{
				code: "ambiguous-conformance",
				labels: [
					primary(position, "the conformance can not be chosen here"),
				],
				notes: candidates.map(
					(candidate) =>
						`'${candidate.shownName}' conforms to '${describeProtocol(protocolName, scope)}'.`,
				),
				// Specificity chooses, so the edit is at a declaration.
				helps: [
					`Drop the conformance from one of them, or narrow one target Type so it is the more specific for ${describeType(binding)}.`,
				],
			},
		)

		return { ok: false, chain: [] }
	}

	let candidate = candidates[0]

	// The `where` conditions are assumed, so a Method carrying the same bound
	// fulfils its requirement, then solved.
	let assumptions = new Map(
		candidate.conditions.map((condition) => [
			condition.generic,
			condition.protocol,
		]),
	)

	let providers = conformanceProvidersIn(
		candidate.type.conformsTo ?? [],
		protocol,
		candidate.declaredTarget.targetType,
		scope,
	)

	// A provided body whose conformance does not hold here fulfils nothing,
	// and a Choice's derived printing answers instead, where there is one.
	let providerOf =
		protocolName === printableProtocolName &&
		derivesPrinting(binding, scope)
			? (methodName: string): string | null => {
					let provider = providers(methodName)

					return provider !== null &&
						!providerConformanceHolds(
							candidate.type,
							candidate.conditionBindings,
							provider,
							binding,
							enrichment,
						)
						? null
						: provider
				}
			: providers

	let result = fulfilledAt(
		computeConformanceMethodMap(protocol, candidate.type, binding, {
			assumptions,
			grants: conformanceGrantsIn(scope),
			providerOf,
		}),
		protocol,
		binding,
		scope,
	)

	if (result.kind !== "conforms") {
		// A Choice's Namespace that declares the conformance and writes none
		// of it is fulfilled by the derive, as at the declaration.
		let derived = derivedConformanceSource(
			binding,
			protocolName,
			candidate.type,
			enrichment,
			position,
		)

		if (derived !== null) {
			return { ok: true, source: derived }
		}

		let echo =
			result.kind === "needs-condition"
				? { silent: false, notes: [] }
				: restatementEcho(candidate.type, [result.methodName], scope)

		if (echo.silent) {
			return { ok: false, chain: [] }
		}

		// Reached where a covering target's `Self` does not fit this narrower
		// binding, or a Method carries a bound not assumed. Reported here.
		let label =
			result.kind === "needs-condition"
				? `Method '${result.methodName}' needs '${result.genericName} is ${describeProtocol(result.protocolName, scope)}'`
				: `this needs ${describeType(binding)} to conform`
		let narrowed =
			result.kind !== "mismatched"
				? { notes: [], helps: [] }
				: result.provider === undefined
					? narrowedMethodReport(
							protocol,
							result.methodName,
							candidate,
							binding,
							scope,
						)
					: narrowedBodyReport(
							protocol,
							result.methodName,
							result.provider,
							binding,
							scope,
							candidate.type.associatedTypes ?? {},
						)

		enrichment.diagnostics.reportError(
			`Namespace '${candidate.shownName}' does not conform to '${describeProtocol(protocolName, scope)}'`,
			position,
			{
				code: "nonconforming-namespace",
				labels: [primary(position, label)],
				notes: [
					...(result.kind === "missing"
						? missingRequirementNotes(
								candidate.shownName,
								candidate.type,
								result.methodName,
								protocolName,
								scope,
							)
						: []),
					...narrowed.notes,
					...echo.notes,
				],
				helps: narrowed.helps,
			},
		)

		return { ok: false, chain: [] }
	}

	// The chosen Namespace's `where` conditions. A failure adds this level
	// to the chain.
	let solvedConditions = solveCandidateConditions(
		candidate.conditions,
		candidate.conditionBindings,
		binding,
		protocolName,
		enrichment,
		position,
		candidate.declaredTarget.targetType,
	)

	if (!solvedConditions.ok) {
		return solvedConditions
	}

	let conditions = solvedConditions.conditions

	// The standard library's `Record` Namespace is conditional on the
	// receiver's members. See "Records that route their members" in
	// DEVELOPMENT.md.
	if (isBuiltinRecordNamespace(candidate.name, candidate.declaredTarget)) {
		let routed = routedRecordSource(
			binding,
			protocolName,
			result.methodMap,
			providedMethodsOf(result),
			enrichment,
			position,
		)

		if (routed !== null) {
			return routed
		}
	}

	let group = providedWitnessGroup(
		{
			protocol,
			name: candidate.name,
			methodMap: result.methodMap,
			providedMethods: result.providedMethods,
			declared: candidate.conditions,
			conditions,
		},
		candidate,
		binding,
		enrichment,
		position,
	)

	if (!group.ok) {
		return group
	}

	let associated = solveAssociatedWitnesses(
		protocol,
		candidate,
		enrichment,
		position,
	)

	if (!associated.ok) {
		return associated
	}

	return {
		ok: true,
		source: {
			kind: "namespace",
			name: candidate.name,
			methodMap: result.methodMap,
			...providedMethodsOf(result),
			...group.fields,
			conditions,
			...(candidate.type.associatedTypes === undefined
				? {}
				: { associatedTypes: candidate.type.associatedTypes }),
			...associated.fields,
		},
	}
}

// The witness of each associated Type the Protocol bounds, solved for what the
// conformance fixes under this binding. A bounded body reads it off the
// conformance's own witness, so a call passes nothing more.
function solveAssociatedWitnesses(
	protocol: common.ProtocolType,
	candidate: {
		type: common.NamespaceType
		conditionBindings: GenericBindings
	},
	enrichment: Enrichment,
	position: common.Position,
):
	| {
			ok: true
			fields: { associatedWitnesses?: Record<string, common.Conformance> }
	  }
	| Extract<ConformanceSolveResult, { ok: false }> {
	let witnesses: Record<string, common.Conformance> = {}

	for (let [member, bound] of Object.entries(
		protocol.associatedTypeBounds ?? {},
	)) {
		let fixed = candidate.type.associatedTypes?.[member]

		// A missing entry is reported where the Namespace is.
		if (fixed === undefined) {
			continue
		}

		let solved = solveConformance(
			applyGenericBindings(fixed, candidate.conditionBindings),
			bound,
			enrichment,
			position,
		)

		if (!solved.ok) {
			return solved
		}

		witnesses[member] = {
			genericName: member,
			protocolName: bound,
			source: solved.source,
		}
	}

	return {
		ok: true,
		fields:
			Object.keys(witnesses).length === 0
				? {}
				: { associatedWitnesses: witnesses },
	}
}

type SolvedConditions =
	| { ok: true; conditions: Array<common.Conformance> }
	| Extract<ConformanceSolveResult, { ok: false }>
// A candidate's `where` conditions for one of its Protocols, each solved
// against the binding the unification gave its Generic.
function solveCandidateConditions(
	declared: Array<{ generic: string; protocol: string }>,
	conditionBindings: GenericBindings,
	binding: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
	// The declared target, whose Cases may carry the Type Arguments.
	target: common.Type | null = null,
): SolvedConditions {
	let { scope } = enrichment

	let conditions: Array<common.Conformance> = []

	for (let condition of declared) {
		let conditionBinding = conditionBindings.get(condition.generic)
		let differing =
			conditionBinding === undefined && target !== null
				? disagreeingTypeArguments(target, binding, condition.generic)
				: null

		// Cases with differing Type Arguments, as in a List of
		// `Tag<Integer>#A` and `Tag<String>#B`, leave the Type Parameter open.
		if (differing !== null) {
			let names = differing.typeArguments.map(describeType)
			let application = `${choiceNameIn(differing.choice, scope)}<${Array.from({ length: differing.arity }, () => "…").join(", ")}>`

			return {
				ok: false,
				chain: [
					`${describeType(binding)} does not conform to '${describeProtocol(protocolName, scope)}'.`,
					`Its Cases carry different Type Arguments for '${condition.generic}', ${names.slice(0, -1).join(", ")} and ${names.at(-1)}, so the condition on '${condition.generic}' has no one Type to be solved against.`,
				],
				helps: [
					`Give every Case of the value the same Type Argument for '${condition.generic}', so that it is one '${application}'.`,
				],
			}
		}

		// An empty List Literal pins no Type Parameter, so the condition is
		// refused rather than solved without a witness.
		if (conditionBinding === undefined) {
			return {
				ok: false,
				// An Error in the binding was reported already.
				chain: typeContainsError(binding)
					? []
					: [
							`${describeType(binding)} does not conform to '${describeProtocol(protocolName, scope)}'.`,
							`Its '${condition.generic}' is not determined here — an empty List Literal leaves the item Type unknown until something pins it down.`,
						],
			}
		}

		// A condition's Type Arguments may name the Namespace's Type
		// Parameters, as in `where From is Convertible<To>`.
		let conditionProtocol = substituteProtocolIdentity(
			condition.protocol,
			(type) => applyGenericBindings(type, conditionBindings),
		)
		let solved = solveConformance(
			conditionBinding,
			conditionProtocol,
			enrichment,
			position,
		)

		if (!solved.ok) {
			return {
				ok: false,
				chain:
					solved.chain.length === 0
						? []
						: [
								`${describeType(binding)} does not conform to '${describeProtocol(protocolName, scope)}'.`,
								...solved.chain,
							],
				// The culprit is the deeper level's.
				...(solved.culprit === undefined
					? {}
					: { culprit: solved.culprit }),
				...(solved.helps === undefined ? {} : { helps: solved.helps }),
			}
		}

		conditions.push({
			genericName: condition.generic,
			protocolName: conditionProtocol,
			source: solved.source,
		})
	}

	return { ok: true, conditions }
}

// One witness of a conformer's group, and the member each of its provided
// bodies is curried with where that is another. Its conditions are solved as it
// joins, except the root's and those of a witness a Choice derives.
type GroupWitness = {
	protocol: common.ProtocolType
	name: string
	methodMap: Record<string, string>
	providedMethods: Record<string, string>
	declared: Array<{ generic: string; protocol: string }>
	conditions: Array<common.Conformance> | null
	conditionIndices?: Array<number>
	derivedDescriptor?: common.DerivedEquatableDescriptor
	curriedWith?: Record<string, number>
}

// A provided body of another Protocol runs with the witness being solved
// where that answers each entry it reads as the body's own Protocol does.
// Otherwise it is curried with that Protocol's witness, which joins the group.
// Where that witness does not hold either, the conformance is refused as
// `nonconforming-namespace`.
function providedWitnessGroup(
	root: GroupWitness & { conditions: Array<common.Conformance> },
	candidate: ConformanceCandidate,
	binding: common.Type,
	enrichment: Enrichment,
	position: common.Position,
):
	| {
			ok: true
			fields: {
				curriedWith?: Record<string, number>
				providedWitnesses?: Array<common.ProvidedWitness>
				groupConditions?: Array<common.Conformance>
				sharedConditions?: Array<common.SharedCondition>
			}
	  }
	| Extract<ConformanceSolveResult, { ok: false }> {
	let { scope } = enrichment

	let group: Array<GroupWitness> = [root]
	let solved = new Map<string, GroupWitness | null>([
		[root.protocol.identity, root],
	])
	// Every condition of the group once, the root's first. Members share
	// their Namespace's condition bindings, so a condition two of them take is
	// one witness. A slot keeps its Generic where the Namespace declares it.
	let slots: Array<
		| { conformance: common.Conformance; generic: string | null }
		| { shared: common.SharedCondition }
	> = root.conditions.map((conformance) => ({
		conformance,
		generic: conformance.genericName,
	}))
	let conditionAt = new Map(
		root.declared.map((condition, index) => [
			JSON.stringify([condition.generic, condition.protocol]),
			index,
		]),
	)

	let witnessFor = (identity: string): GroupWitness | null => {
		let known = solved.get(identity)

		if (known !== undefined) {
			return known
		}

		let witness = bodyProtocolWitness(
			protocolOf(identity, scope),
			candidate,
			binding,
			enrichment,
			position,
		)

		solved.set(identity, witness)

		return witness
	}

	// The witness of only the Methods a body reads of its Protocol.
	let readWitness = (
		identity: string,
		reads: Array<string>,
	): GroupWitness | null => {
		let protocol = protocolOf(identity, scope)

		return bodyProtocolWitness(
			{ ...protocol, methods: methodsRead(reads, protocol.methods) },
			candidate,
			binding,
			enrichment,
			position,
		)
	}

	// The witness a condition asks for, where the group of a condition of
	// the same Generic already builds it from the same Namespace. Taking it
	// from there builds each witness once however deep the Type nests.
	let sharedFor = (
		condition: common.Conformance,
	): common.SharedCondition | null => {
		let source = condition.source

		if (
			source.kind !== "namespace" ||
			source.derivedMembers !== undefined ||
			source.derivedCases !== undefined
		) {
			return null
		}

		for (let [index, slot] of slots.entries()) {
			if (
				!("conformance" in slot) ||
				slot.generic !== condition.genericName ||
				slot.conformance.source.kind !== "namespace"
			) {
				continue
			}

			let witness = (
				slot.conformance.source.providedWitnesses ?? []
			).findIndex(
				(member) =>
					member.protocolName === condition.protocolName &&
					member.name === source.name &&
					isDeepStrictEqual(
						member.derivedDescriptor,
						source.derivedDescriptor,
					) &&
					isDeepStrictEqual(member.methodMap, source.methodMap) &&
					isDeepStrictEqual(
						member.providedMethods ?? {},
						source.providedMethods ?? {},
					),
			)

			if (witness !== -1) {
				return { condition: index, witness: witness + 1 }
			}
		}

		return null
	}

	let joinConditions = (
		own: GroupWitness,
		methodName: string,
		provider: string,
	): Extract<ConformanceSolveResult, { ok: false }> | null => {
		if (own.conditions !== null) {
			own.conditionIndices = own.conditions.map(
				(conformance) => slots.push({ conformance, generic: null }) - 1,
			)

			return null
		}

		own.conditionIndices = []

		for (let condition of own.declared) {
			let key = JSON.stringify([condition.generic, condition.protocol])
			let slot = conditionAt.get(key)

			if (slot === undefined) {
				let joined = solveCandidateConditions(
					[condition],
					candidate.conditionBindings,
					binding,
					provider,
					enrichment,
					position,
				)

				if (!joined.ok) {
					return joined.chain.length === 0
						? joined
						: {
								...joined,
								chain: [
									`${describeType(binding)} does not conform to '${describeProtocol(root.protocol.identity, scope)}'.`,
									`'${methodName}' runs the body '${describeProtocol(provider, scope)}' provides, which needs the conformance to '${describeProtocol(provider, scope)}'.`,
									...joined.chain,
								],
							}
				}

				let conformance = joined.conditions[0]!
				let shared = sharedFor(conformance)

				slot =
					slots.push(
						shared === null
							? { conformance, generic: condition.generic }
							: { shared },
					) - 1
				conditionAt.set(key, slot)
			}

			own.conditionIndices.push(slot)
		}

		return null
	}

	for (let index = 0; index < group.length; index++) {
		let member = group[index]!

		for (let [methodName, provider] of Object.entries(
			member.providedMethods,
		)) {
			// A body of the member's own Protocol runs with the member. An
			// ancestor's is asked like any other, since a descendant may restate
			// what it reads.
			if (provider === member.protocol.identity) {
				continue
			}

			let reads = providedReadsOf(provider, methodName, scope)

			if (reads.length === 0) {
				continue
			}

			// The witness of the read entries alone is solved first, and the
			// whole one only where that answers some entry differently.
			let restricted = readWitness(provider, reads)
			let answersAlike = (answers: GroupWitness | null): boolean =>
				answers !== null &&
				reads.every((entry) => {
					let answer = witnessAnswer(member, entry)

					return (
						answer !== undefined &&
						answer === witnessAnswer(answers, entry)
					)
				})

			if (answersAlike(restricted)) {
				continue
			}

			let own = witnessFor(provider)

			if (answersAlike(own)) {
				continue
			}

			if (own === null) {
				let echo = restatementEcho(candidate.type, reads, scope)

				if (!echo.silent) {
					let unanswered = unansweredReadReport(
						{ methodName, provider },
						reads,
						candidate,
						binding,
						root.protocol.identity,
						scope,
					)

					enrichment.diagnostics.reportError(
						`Namespace '${candidate.shownName}' does not conform to '${describeProtocol(root.protocol.identity, scope)}'`,
						position,
						{
							code: "nonconforming-namespace",
							labels: [
								primary(
									position,
									`this needs ${describeType(binding)} to conform`,
								),
							],
							notes: [...unanswered.notes, ...echo.notes],
							helps: unanswered.helps,
						},
					)
				}

				return { ok: false, chain: [] }
			}

			let at = group.indexOf(own)

			if (at === -1) {
				let refused = joinConditions(own, methodName, provider)

				if (refused !== null) {
					return refused
				}

				at = group.push(own) - 1
			}

			member.curriedWith = { ...member.curriedWith, [methodName]: at }
		}
	}

	// Each member's own associated witnesses, since two Protocols may bound
	// one associated Type differently.
	let associated: Array<{
		associatedWitnesses?: Record<string, common.Conformance>
	}> = []

	for (let member of group.slice(1)) {
		let witnesses = solveAssociatedWitnesses(
			member.protocol,
			candidate,
			enrichment,
			position,
		)

		if (!witnesses.ok) {
			return witnesses
		}

		associated.push(witnesses.fields)
	}

	// The shared slots are emitted after every built one, so each slot's
	// index is renumbered: the built ones in order, then the shared ones.
	let conditions: Array<common.Conformance> = []
	let shared: Array<common.SharedCondition> = []
	let renumbered: Array<number> = []

	for (let [index, slot] of slots.entries()) {
		if ("conformance" in slot) {
			renumbered[index] = conditions.push(slot.conformance) - 1
		}
	}

	for (let [index, slot] of slots.entries()) {
		if ("shared" in slot) {
			renumbered[index] =
				conditions.length +
				shared.push({
					condition: renumbered[slot.shared.condition]!,
					witness: slot.shared.witness,
				}) -
				1
		}
	}

	return {
		ok: true,
		fields: {
			...(root.curriedWith === undefined
				? {}
				: { curriedWith: root.curriedWith }),
			...(group.length === 1
				? {}
				: {
						providedWitnesses: group.slice(1).map((member, at) => ({
							protocolName: member.protocol.identity,
							name: member.name,
							...(member.derivedDescriptor === undefined
								? {}
								: {
										derivedDescriptor:
											member.derivedDescriptor,
									}),
							methodMap: member.methodMap,
							...providedMethodsOf(member),
							...(member.curriedWith === undefined
								? {}
								: { curriedWith: member.curriedWith }),
							conditionIndices: (
								member.conditionIndices ?? []
							).map((index) => renumbered[index]!),
							...associated[at],
						})),
					}),
			...(conditions.length === root.conditions.length
				? {}
				: {
						groupConditions: conditions.slice(
							root.conditions.length,
						),
					}),
			...(shared.length === 0 ? {} : { sharedConditions: shared }),
		},
	}
}

// The conformer's witness for the Protocol that wrote a body, as a bound of
// that Protocol solves it, or the one a Choice derives.
function bodyProtocolWitness(
	protocol: common.ProtocolType,
	candidate: ConformanceCandidate,
	binding: common.Type,
	enrichment: Enrichment,
	position: common.Position,
): GroupWitness | null {
	let { declared, result } = bodyProtocolCheck(
		protocol,
		candidate,
		binding,
		enrichment.scope,
	)

	if (result.kind === "conforms") {
		return {
			protocol,
			name: candidate.name,
			methodMap: result.methodMap,
			providedMethods: result.providedMethods,
			declared,
			conditions: null,
		}
	}

	let derived = derivedConformanceSource(
		binding,
		protocol.identity,
		candidate.type,
		enrichment,
		position,
	)

	return derived === null || derived.kind !== "namespace"
		? null
		: {
				protocol,
				name: derived.name,
				methodMap: derived.methodMap,
				providedMethods: derived.providedMethods ?? {},
				declared: [],
				conditions: derived.conditions,
				...(derived.derivedDescriptor === undefined
					? {}
					: { derivedDescriptor: derived.derivedDescriptor }),
			}
}

// The conformer's conformance at the binding to the Protocol that wrote a
// body, as the Namespace declares it, before a Choice's derive is asked.

export function bodyProtocolCheck(
	protocol: common.ProtocolType,
	candidate: ConformanceCandidate,
	binding: common.Type,
	scope: enricher.Scope,
): {
	declared: Array<{ generic: string; protocol: string }>
	result: ConformanceCheckResult
} {
	let declared = orderConditions(
		candidate.type.conformanceConditions?.[protocol.identity] ?? [],
		candidate.declaredTarget.generics,
	)
	let assumptions = new Map(
		declared.map((condition) => [condition.generic, condition.protocol]),
	)
	let providers = conformanceProvidersIn(
		candidate.type.conformsTo ?? [],
		protocol,
		candidate.declaredTarget.targetType,
		scope,
	)

	return {
		declared,
		result: fulfilledAt(
			computeConformanceMethodMap(protocol, candidate.type, binding, {
				assumptions,
				grants: conformanceGrantsIn(scope),
				providerOf: providers,
			}),
			protocol,
			binding,
			scope,
		),
	}
}

// What a report says of a body whose own Protocol's witness fails here. It
// names the first entry read that the conformer answers otherwise than that
// Protocol declares. Failing that, the body needs the whole conformance.
function unansweredReadReport(
	body: { methodName: string; provider: string },
	reads: Array<string>,
	candidate: ConformanceCandidate,
	binding: common.Type,
	asked: string,
	scope: enricher.Scope,
): { notes: Array<string>; helps: Array<string> } {
	let protocol = protocolOf(body.provider, scope)
	let { result } = bodyProtocolCheck(
		{ ...protocol, methods: methodsRead(reads, protocol.methods) },
		candidate,
		binding,
		scope,
	)
	let at = describeType(binding)
	let provides = `'${body.methodName}' runs the body '${describeProtocol(body.provider, scope)}' provides`
	let target = candidate.declaredTarget.targetType
	// Only a value narrower than the Namespace's target has another
	// Namespace to reach; at the target the conformance itself is at fault.
	let helps =
		!matchesType(target, binding) || matchesType(binding, target)
			? []
			: [
					binding.kind === "Case"
						? annotateAtChoiceHelp(binding, scope, ", since")
						: `Declare a Namespace for ${at} that conforms to '${describeProtocol(asked, scope)}'.`,
				]

	if (result.kind === "conforms") {
		return {
			notes: [
				`${provides}, which needs '${candidate.shownName}' to conform to '${describeProtocol(body.provider, scope)}' at ${at}.`,
			],
			helps,
		}
	}

	let reading = `${provides}, which reads '${result.methodName}'`

	if (result.kind === "mismatched" && result.provider !== undefined) {
		let narrowed = narrowedBodyReport(
			protocol,
			result.methodName,
			result.provider,
			binding,
			scope,
			candidate.type.associatedTypes ?? {},
			asked,
		)

		return {
			notes: [`${reading}.`, ...narrowed.notes],
			helps: narrowed.helps,
		}
	}

	if (result.kind === "missing") {
		return {
			notes: [
				`${reading}, and '${candidate.shownName}' does not write it.`,
			],
			helps,
		}
	}

	if (result.kind === "needs-condition") {
		return {
			notes: [
				`${reading}, and '${candidate.shownName}' answers it only where '${result.genericName} is ${describeProtocol(result.protocolName, scope)}'.`,
			],
			helps,
		}
	}

	let mismatch = writtenMismatch(
		protocol.methods[result.methodName],
		candidate.type.methods[result.methodName],
		binding,
	)

	return {
		notes: [
			mismatch === null
				? `${reading}, and at ${at} '${candidate.shownName}' does not write it as '${describeProtocol(body.provider, scope)}' declares it.`
				: mismatch.parameter === null
					? `${reading}: at ${at} '${candidate.shownName}' answers it with ${withArticle(describeType(mismatch.written))}, where '${describeProtocol(body.provider, scope)}' answers ${withArticle(describeType(mismatch.required))}.`
					: `${reading}: at ${at} '${describeProtocol(body.provider, scope)}' passes it ${withArticle(describeType(mismatch.required))} as ${mismatch.parameter}, where '${candidate.shownName}' takes ${withArticle(describeType(mismatch.written))}.`,
		],
		helps,
	}
}

// The first Parameter a written Method takes narrower than its requirement
// passes here, or else its answer where that is wider. Null unless both are
// Simple.
function writtenMismatch(
	requirement: common.MethodType | undefined,
	written: common.MethodType | undefined,
	binding: common.Type,
): {
	parameter: string | null
	written: common.Type
	required: common.Type
} | null {
	if (
		requirement?.kind !== "SimpleMethod" ||
		written?.kind !== "SimpleMethod" ||
		requirement.parameterTypes.length !== written.parameterTypes.length
	) {
		return null
	}

	let required = applyGenericBindings(
		requirement,
		new Map([["Self", binding]]),
	) as common.SimpleMethodType

	// The first Parameter is `Self`, the receiver, which both take.
	for (let index = 1; index < required.parameterTypes.length; index++) {
		let passed = required.parameterTypes[index]!
		let taken = written.parameterTypes[index]!

		if (!matchesType(taken.type, passed.type)) {
			return {
				parameter: describeParameter(passed, index - 1),
				written: taken.type,
				required: passed.type,
			}
		}
	}

	return matchesType(required.returnType, written.returnType)
		? null
		: {
				parameter: null,
				written: written.returnType,
				required: required.returnType,
			}
}

// The entries a provided body reads. A Protocol with no record of them
// is taken to read every Method it has.
function providedReadsOf(
	identity: string,
	methodName: string,
	scope: enricher.Scope,
): Array<string> {
	let protocol = protocolOf(identity, scope)

	return protocol.providedReads?.[methodName] ?? Object.keys(protocol.methods)
}

// What a witness answers for one of its entries: the Method it reads off
// its Namespace, or the Protocol whose body it runs.
function witnessAnswer(
	witness: GroupWitness,
	entry: string,
): string | undefined {
	if (Object.hasOwn(witness.methodMap, entry)) {
		return `method ${witness.name}.${witness.methodMap[entry]}`
	}

	return Object.hasOwn(witness.providedMethods, entry)
		? `body ${witness.providedMethods[entry]}`
		: undefined
}
