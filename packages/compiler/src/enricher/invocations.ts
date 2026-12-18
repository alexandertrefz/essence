import { isDeepStrictEqual } from "node:util"

import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	containsErrors,
	Diagnostics,
	primary,
	secondary,
} from "../diagnostics/index"
import { derivedEquatableNamespaceName } from "../helpers/conformance"
import {
	describeType,
	displayGenericName,
	displayProtocolName,
	withArticle,
	writtenValueHelps,
} from "../helpers/describe"
import { samePosition } from "../helpers/positions"
import {
	admittedMergeValue,
	admittedTypeOf,
	asksAdmission,
} from "../helpers/predicateEval"
import { isWrittenLiteral } from "../helpers/undeclaredMembers"
import {
	buildUnion,
	type GenericInferenceContext,
	matchesType,
	matchesTypeWithBindings,
} from "../types/algebra"
import type { Admission } from "../types/existentialAdmission"
import {
	type ArgumentPosition,
	type ArgumentPositions,
	createFreshenedInference,
	filterMostSpecificByTarget,
	type MatchableArgument,
	matchArguments,
	matchFreshened,
	mentionsUnsolvedTypeParameter,
	pairArguments,
	resolveUnknownSlots,
	unfreshenBindings,
} from "../types/inference"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import {
	flattenUnionMembers,
	genericNamesMentioned,
	isReportedValue,
	typeContainsError,
	typeContainsUnknown,
} from "../types/walks"
import {
	type Widening,
	wholeWidenedIntegerType,
	widenedIntegerType,
} from "../types/widening"
import { reportAmbiguousNamespace } from "./ambiguousNamespaces"
import {
	splitArgumentsOf,
	resolveArgumentDispatch,
	type ArgumentCombination,
} from "./argumentDispatch"
import { withAssociatedTypes } from "./associatedTypes"
import { wrapSingleMemberShorthand } from "./caseShorthand"
import {
	type CaseArgument,
	type OfferedChoices,
	payloadFitsCase,
	resolveBareCaseReference,
	resolveCaseReference,
	resolveCaseValueType,
} from "./caseValues"
import {
	type CompetingConformances,
	competingConformances,
	keepCompetingConformances,
	withConformanceArguments,
} from "./conformanceArguments"
import { resolveConformances } from "./conformanceChecks"
import { routedRecordCall } from "./conformanceSolving"
import {
	needsContext,
	probeAt,
	resolveContextualParameterTypes,
	returnTypeHelpIn,
	typerReadingLiteralBodies,
} from "./contextualParameters"
import { derivedEquatableDescriptorFor } from "./derivedConformances"
import { refuseForeignSelfArguments } from "./distinctTypes"
import {
	bindsNoTypeParameter,
	enrichCaseValue,
	enrichExpression,
	enrichFunctionValueWith,
	enrichRecordValue,
	instantiateCaseFromPayload,
	makePayloadReadings,
	PayloadReadings,
} from "./enrichers"
import type { Enrichment } from "./enrichment"
import { admissionIn } from "./existentials"
import {
	instantiatingLiteral,
	namesWrappedFunction,
	wrappedLabels,
} from "./genericFunctionValues"
import {
	candidateAccepts,
	candidateNamespaceName,
	overloadRefusalReport,
	refusedCandidates,
	reportNoMatchingOverload,
	reportUndecidedReceiverType,
	reportUnknownMethod,
	unboundedParameterHelps,
	unimportedNamespaceHelps,
} from "./invocationRefusals"
import { enrichMemberPathArgument, probedMemberPathType } from "./memberPaths"
import {
	getAllNamespacesInScope,
	namespacesTargeting,
} from "./namespacesInScope"
import { namespaceCallHelps } from "./namespaceValues"
import { selectOverload } from "./overloadSelection"
import { resolvedDocumentation } from "./parameterDocumentation"
import {
	answeringNamespaces,
	compilesWithoutPick,
	reportPickedRequirement,
} from "./protocolPicks"
import { pairedByPlace, placesInWrittenOrder } from "./readerPairing"
import { pinnedForReceiver } from "./receiverPins"
import {
	holdsOnlyHoles,
	typerAroundRefusedFunctions,
	typerRefusingErrorPlaces,
} from "./refusedArguments"
import { capturesReportedUndecided } from "./refusedCaptures"
import {
	isStaticMethod,
	namespacesDeclaringMethod,
	partitionInstanceMethodNamespaces,
	resolveFunctionSignatureType,
	resolveGenericDeclarations,
	resolveMethodLookupNamespacesForReceiverType,
	resolveType,
	scopeWithGenerics,
} from "./resolvers"
import { inferReturnTypeFromBody } from "./returnInference"
import { bodyCanWait, completionBarrierIn } from "./scope"
import { reportEmptyLookup, specifierWasRefused } from "./specifiers"
import { reportStaticMethodOnValue } from "./staticMethods"
import { emittedNamespaceName } from "./travellingNamespaces"
import { isUnwrittenTypeParameter } from "./typeParameterSteps"
import {
	resolveUnionMethodDispatch,
	dispatchedInvocation,
} from "./unionDispatch"

// A written List, Dictionary or Record literal's Node with the Type a call
// decided for its Parameter, or null. A Node built from other Nodes keeps their
// Types, and a name keeps what its Declaration decided.
function decidedLiteralNode(
	node: common.typed.ExpressionNode,
	decided: common.Type,
): common.typed.ExpressionNode | null {
	if (node.nodeType === "ListValue" && decided.kind === "List") {
		return { ...node, type: decided }
	}

	if (node.nodeType === "DictionaryValue" && decided.kind === "Dictionary") {
		return { ...node, type: decided }
	}

	if (node.nodeType === "RecordValue" && decided.kind === "Record") {
		return { ...node, type: decided }
	}

	return null
}

// Enriches each Argument value at most once per Invocation, reusing the typed
// Node for every overload probe and the final Node. An Argument that reads its
// position is read at each candidate's, and finally at the winner's. A reading
// reports into the Enrichment it is handed, since a probe reads in a trial of
// its own.

export type ArgumentTyper = {
	// What one Argument is at one position. See "Arguments that read their
	// position" in DEVELOPMENT.md.
	getType: (
		value: parser.ExpressionNode,
		position: ArgumentPosition,
		enrichment: Enrichment,
	) => common.Type
	// The final reading of one Argument, at the position the call read it at,
	// or null where the call selected nothing.
	enrichArgumentNode: (
		argument: parser.ArgumentNode,
		enrichment: Enrichment,
		position: ArgumentPosition | null,
	) => common.typed.ArgumentNode
	// The enriched value of one Argument, from the same cache. A candidate may
	// need to see what was written, such as a Record Literal with path keys.
	// It passes the position it read the Argument at. A written container that
	// reads its position answers as read there, or without one as a refused
	// call's Argument.
	enrichedArgumentValue: (
		value: parser.ExpressionNode,
		enrichment: Enrichment,
		position?: ArgumentPosition,
	) => common.typed.ExpressionNode
	// Whether any Argument typed as Error. An Error matches anything and leaves
	// a Type Parameter unbound, so this is asked before reporting one as
	// uninferable.
	hasErrorArgument: () => boolean
	// Runs `probe` with that answer held aside. An Argument may be an Error
	// under one candidate only; `noteErrorArgument` hands the committed one's
	// back.
	probeErrorArguments: <Result>(probe: () => Result) => {
		result: Result
		sawErrorArgument: boolean
	}
	noteErrorArgument: () => void
	// What the position around the Invocation asks it to be, or null. Read by
	// `decidedSeedBindings`, for a Type Parameter the Arguments left open, such
	// as `List<Unknown>` from `startingWith []`, and by `namespaceCallHelps`.
	expectedType: common.Type | null
	// Where the Arguments are read, which tells a Function name that reads
	// its position in a container.
	scope: enricher.Scope
}

// Each written value's admitted Types, by the spelling of the position.
type Admissions = Map<parser.ExpressionNode, Map<string, common.Type | null>>

// The Type this written value is admitted at, kept per position spelling,
// since each candidate asks again. The spelling includes Type Arguments,
// because `NonEmptyList<Integer>` and `NonEmptyList<String>` are different
// questions. Two refinements spelled alike, from two Modules in one
// Overload, would share an answer; the validator asks the committed call
// again.
function admitted(
	admissions: Admissions,
	value: parser.ExpressionNode,
	expectedType: common.Type,
	admission: Admission,
	enrichOnce: (value: parser.ExpressionNode) => common.typed.ExpressionNode,
): common.Type | null {
	if (!asksAdmission(expectedType)) {
		return null
	}

	let bySpelling = admissions.get(value)

	if (bySpelling === undefined) {
		bySpelling = new Map()
		admissions.set(value, bySpelling)
	}

	// A probe asks with and without widening, to tell whether it converted the
	// value, so each answer is kept apart.
	let spelling = `${describeType(expectedType)} ${admission.widening}`

	if (!bySpelling.has(spelling)) {
		bySpelling.set(
			spelling,
			admittedTypeOf(expectedType, enrichOnce(value), admission),
		)
	}

	return bySpelling.get(spelling) ?? null
}

// The Type a plain Argument is read as at a position, under the reading's
// widening. A position that admitted it only by converting it is marked
// (`converted`), which ranks its candidate below one that took the Argument as
// written. See "Integers where a Rational is declared" in DEVELOPMENT.md.
function admittedArgumentType(
	value: parser.ExpressionNode,
	type: common.Type,
	position: ArgumentPosition,
	reading: Enrichment,
	admissions: Admissions,
	enrichOnce: (value: parser.ExpressionNode) => common.typed.ExpressionNode,
): common.Type {
	let { expectedType } = position

	// A dispatch widens an Integer Argument only as a whole.
	let whole = wholeWidenedIntegerType(expectedType, type, reading.widening)

	if (whole !== null) {
		position.converted = true

		return whole
	}

	// A written value where a refinement stands is admitted by deciding
	// the predicate, so `3` answers as a NonZeroInteger. The Node keeps
	// its own Type, so a losing candidate leaves nothing behind.
	if (reading.proofsErased) {
		let widened = widenedIntegerType(expectedType, type, reading.widening)

		if (widened !== null) {
			position.converted = true
		}

		return widened ?? withoutRefinement(type)
	}

	let admit = (widening: Widening) =>
		admitted(
			admissions,
			value,
			expectedType,
			admissionIn(reading, widening),
			enrichOnce,
		)
	let admittedType = admit(reading.widening)

	if (!isDeepStrictEqual(admittedType, admit("none"))) {
		position.converted = true
	}

	return admittedType ?? type
}

// One call's readings of its Arguments, shared by every candidate's probe and
// the committed candidate's final reading. See "Arguments that read their
// position" in DEVELOPMENT.md.
type ArgumentReadings = {
	// The Scope the call stands in, which every Argument reads in.
	scope: enricher.Scope
	// Each Argument that reads no position, read once.
	readOnce: Map<parser.ExpressionNode, common.typed.ExpressionNode>
	payloads: SharedPayloads
	// The Types every candidate offered each bare Case Argument; see
	// `OfferedChoices`.
	offers: Map<parser.CaseValueNode, OfferedChoices>
	admissions: Admissions
	// Each `::` call that two Namespaces answer when read alone, with that
	// reading. A candidate reads it under its Parameter Type instead.
	pickers: Map<parser.ExpressionNode, ProbedReading>
	// What a container or picker was read as at each position a match made,
	// so the final reading of the committed candidate reuses it. Read again,
	// a literal nested a dozen levels deep would be read once per path
	// through the levels.
	readingsByPosition: WeakMap<ArgumentPosition, ProbedReading>
	// What a Function literal resolved to at each position a match read it
	// at, so the final reading of the committed candidate reuses it.
	literalsByPosition: WeakMap<ArgumentPosition, common.FunctionType>
	// Whether an Argument read so far holds an Error. See `noteErrors`.
	sawErrorArgument: boolean
}

export function makeArgumentTyper(
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): ArgumentTyper {
	let readings: ArgumentReadings = {
		scope,
		readOnce: new Map(),
		payloads: new Map(),
		offers: new Map(),
		admissions: new Map(),
		pickers: new Map(),
		readingsByPosition: new WeakMap(),
		literalsByPosition: new WeakMap(),
		sawErrorArgument: false,
	}
	let typer: ArgumentTyper = {
		expectedType,
		scope,
		getType: (value, position, enrichment) =>
			argumentTypeAt(value, position, enrichment.within(scope), readings),
		hasErrorArgument: () => readings.sawErrorArgument,
		probeErrorArguments(probe) {
			let outerSawErrorArgument = readings.sawErrorArgument

			readings.sawErrorArgument = false

			try {
				return {
					result: probe(),
					sawErrorArgument: readings.sawErrorArgument,
				}
			} finally {
				readings.sawErrorArgument = outerSawErrorArgument
			}
		},
		noteErrorArgument() {
			readings.sawErrorArgument = true
		},
		enrichedArgumentValue: (value, enrichment, position) =>
			probedArgumentValue(
				value,
				enrichment.within(scope),
				readings,
				position,
			),
		enrichArgumentNode(argument, enrichment, position) {
			let value = finalReading(
				argument.value,
				enrichment.within(scope),
				position,
				readings,
			)

			return {
				nodeType: "Argument",
				name: argument.name ? argument.name.content : null,
				value,
				type: value.type,
			}
		},
	}

	return typerRefusingErrorPlaces(typerReadingLiteralBodies(typer))
}

// A bare Case Argument's shared payload readings, and the Types candidates
// offered it so far.
function caseArgument(
	value: parser.CaseValueNode,
	reading: Enrichment,
	readings: ArgumentReadings,
): CaseArgument {
	let offered = readings.offers.get(value) ?? []

	readings.offers.set(value, offered)

	return { payload: payloadOf(readings.payloads, value, reading), offered }
}

// A value holding an Error anywhere counts, as `Colr | Integer` does. A
// Function literal counts where its body was refused, which types its
// return as an Error. Only the return position counts, since an Error
// elsewhere was not reported about this Argument.
function noteErrors(
	type: common.Type,
	readings: ArgumentReadings,
): common.Type {
	if (
		type.kind === "Function"
			? type.returnType.kind === "Error"
			: typeContainsError(type)
	) {
		readings.sawErrorArgument = true
	}

	return type
}

// A Record Literal Argument merges into the Parameter's default, so it may
// carry path keys. `enrichment` reads in the call's Scope.
function enrichOnce(
	value: parser.ExpressionNode,
	enrichment: Enrichment,
	readings: ArgumentReadings,
): common.typed.ExpressionNode {
	// An Argument that reads its position gets its Node from `finalReading`,
	// at that position. Asked about before, it answers as a refused call's
	// Argument. A Case construction, a written container and an unannotated
	// literal answer silently. A refusal report may ask before the call is
	// known to be refused.
	if (value.nodeType === "MemberPath") {
		return enrichMemberPathArgument(value, enrichment, null)
	}

	if (value.nodeType === "CaseValue") {
		return enrichCaseValue(value, enrichment.trial().forRefusedCall())
	}

	if (
		holdsPositionReader(value, readings.scope) ||
		(value.nodeType === "FunctionValue" && needsContext(value.value))
	) {
		return enrichedContainer(
			value,
			enrichment.trial().forRefusedCall(),
			null,
		)
	}

	let cached = readings.readOnce.get(value)

	if (cached !== undefined) {
		return cached
	}

	if (value.nodeType === "MethodInvocation") {
		return enrichedCall(
			value,
			enrichment,
			readings.pickers,
			readings.readOnce,
		)
	}

	cached =
		value.nodeType === "RecordValue"
			? enrichRecordValue(value, enrichment, null, { mergeable: true })
			: enrichExpression(value, enrichment)
	readings.readOnce.set(value, cached)

	return cached
}

// A written container holding a literal that reads its position, or a
// picker, read at one position. Read silently, since the final reading
// reports, and kept by the position. See "Arguments that read their
// position" in DEVELOPMENT.md.
function probedReading(
	value: parser.ExpressionNode,
	position: ArgumentPosition,
	enrichment: Enrichment,
	readings: ArgumentReadings,
): ProbedReading {
	let trial = enrichment.trial()
	let reading = {
		node: enrichedContainer(value, trial, containerContext(position)),
		diagnostics: trial.diagnostics,
	}

	readings.readingsByPosition.set(position, reading)

	return reading
}

// The reading the committed candidate's match made at `position`, with its
// reports kept. Read afresh where no match read the Argument there.
function keptReadingAt(
	value: parser.ExpressionNode,
	position: ArgumentPosition,
	enrichment: Enrichment,
	readings: ArgumentReadings,
): common.typed.ExpressionNode {
	let reading =
		readings.readingsByPosition.get(position) ??
		probedReading(value, position, enrichment, readings)

	enrichment.diagnostics.keep(reading.diagnostics)

	return reading.node
}

// A `::` call Argument's final reading. One that two Namespaces answer
// alone reads its position where the call let it pick. Among several
// Overloads it keeps that alone reading, which reports the ambiguity. A
// refused call had no position to pick by. There the ambiguity is the
// refusal's, and only the rest of what the call reported stands.
function finalCallReading(
	value: parser.MethodInvocationNode,
	enrichment: Enrichment,
	position: ArgumentPosition | null,
	readings: ArgumentReadings,
): common.typed.ExpressionNode {
	let read = enrichOnce(value, enrichment, readings)
	let alone = readings.pickers.get(value)

	if (alone === undefined) {
		return read
	}

	if (position === null) {
		for (let diagnostic of alone.diagnostics.reported) {
			if (!isAmbiguityOf(value, diagnostic)) {
				enrichment.diagnostics.report(diagnostic)
			}
		}

		return alone.node
	}

	if (position.amongOverloads === true) {
		enrichment.diagnostics.keep(alone.diagnostics)

		return alone.node
	}

	return keptReadingAt(value, position, enrichment, readings)
}

// A Function literal read at the position its call read it at.
function literalAt(
	literal: parser.FunctionValueNode,
	enrichment: Enrichment,
	position: ArgumentPosition,
	readings: ArgumentReadings,
): common.typed.FunctionValueNode {
	return enrichFunctionValueWith(
		literal,
		enrichment,
		literalSignatureAt(
			literal.value,
			enrichment,
			position,
			readings.literalsByPosition.get(position),
		),
	)
}

// An Argument's final reading. One that reads its position is read at the
// position its call read it at, and a refused call's in a refused one.
function finalReading(
	value: parser.ExpressionNode,
	enrichment: Enrichment,
	position: ArgumentPosition | null,
	readings: ArgumentReadings,
): common.typed.ExpressionNode {
	switch (value.nodeType) {
		case "MemberPath":
			return enrichMemberPathArgument(value, enrichment, position)
		case "CaseValue":
			return enrichCaseValueArgument(
				value,
				enrichment,
				position,
				caseArgument(value, enrichment, readings),
			)
		case "MethodInvocation":
			return finalCallReading(value, enrichment, position, readings)
	}

	// A Function literal, or a generic Function's name read as one.
	if (position !== null) {
		let literal = contextualLiteral(
			value,
			readings.scope,
			position.expectedType,
		)

		if (literal !== null) {
			return literalAt(literal, enrichment, position, readings)
		}
	}

	// An unannotated literal no position was handed reads as a refused
	// call's Argument.
	if (value.nodeType === "FunctionValue" && needsContext(value.value)) {
		return enrichExpression(value, enrichment)
	}

	if (!holdsPositionReader(value, readings.scope)) {
		return decidedArgumentNode(
			enrichOnce(value, enrichment, readings),
			position,
		)
	}

	return position === null
		? enrichedContainer(value, enrichment, null)
		: keptReadingAt(value, position, enrichment, readings)
}

// The Type an Argument offers one candidate's Parameter at `position`.
// `reading` reads in the call's Scope.
function argumentTypeAt(
	value: parser.ExpressionNode,
	position: ArgumentPosition,
	reading: Enrichment,
	readings: ArgumentReadings,
): common.Type {
	let { expectedType } = position
	let { scope } = readings
	// A Function literal without annotations is resolved fresh per probe,
	// and kept by the position for the final reading.
	let literal = contextualLiteral(value, scope, expectedType)

	if (literal !== null) {
		let probe = probeAt(position)
		let literalReports =
			probe === null ? reading.diagnostics : new Diagnostics()
		let resolved = resolveFunctionDefinitionType(
			literal.value,
			reading,
			expectedType,
			literalReports,
		)

		if (probe !== null && needsContext(literal.value)) {
			probe.literalReported(literal.value, literalReports.reported)
		}

		readings.literalsByPosition.set(position, resolved)

		return noteErrors(resolved, readings)
	}

	// A Case construction reads its position too. See "Arguments that
	// read their position" in DEVELOPMENT.md.
	if (value.nodeType === "CaseValue") {
		return noteErrors(
			caseValueAt(
				value,
				expectedType,
				reading,
				caseArgument(value, reading, readings),
			).type,
			readings,
		)
	}

	let readOnce = (each: parser.ExpressionNode) =>
		enrichOnce(each, reading, readings)

	// So does a container holding a literal that does, and a `::` call that
	// two Namespaces answer alone.
	if (
		holdsPositionReader(value, scope) ||
		isPicker(value, position, readOnce, readings.pickers)
	) {
		return noteErrors(
			probedReading(value, position, reading, readings).node.type,
			readings,
		)
	}

	// So does a member path. Asked silently; the enrichment reports under
	// the committed candidate.
	if (value.nodeType === "MemberPath") {
		return noteErrors(
			probedMemberPathType(value, expectedType, reading),
			readings,
		)
	}

	let type = noteErrors(readOnce(value).type, readings)

	return admittedArgumentType(
		value,
		type,
		position,
		reading,
		readings.admissions,
		readOnce,
	)
}

// An Argument's value as a candidate's match reads it, at `position` when
// it has one. A literal or container is read silently, since its final
// reading reports.
function probedArgumentValue(
	value: parser.ExpressionNode,
	reading: Enrichment,
	readings: ArgumentReadings,
	position?: ArgumentPosition,
): common.typed.ExpressionNode {
	if (position === undefined) {
		return enrichOnce(value, reading, readings)
	}

	let literal = contextualLiteral(
		value,
		readings.scope,
		position.expectedType,
	)

	if (literal !== null) {
		return literalAt(literal, reading.trial(), position, readings)
	}

	if (!holdsPositionReader(value, readings.scope)) {
		return enrichOnce(value, reading, readings)
	}

	return (
		readings.readingsByPosition.get(position) ??
		probedReading(value, position, reading, readings)
	).node
}

// Each construction's payload readings in one call, with the Enrichment the
// first reading of them asked under.
type SharedPayloads = Map<
	parser.CaseValueNode,
	Array<{ reading: Enrichment; readings: PayloadReadings }>
>

// A construction's payload readings, shared by every probe of a call and its
// final reading under the same modes. A probe under modes of its own, such as
// no widening, reads apart.
function payloadOf(
	payloads: SharedPayloads,
	node: parser.CaseValueNode,
	enrichment: Enrichment,
): PayloadReadings {
	let shared = payloads.get(node) ?? []
	let found = shared.find(({ reading }) => reading.readsLike(enrichment))

	if (found !== undefined) {
		return found.readings
	}

	let readings = makePayloadReadings(node, enrichment)

	payloads.set(node, [...shared, { reading: enrichment, readings }])

	return readings
}

// What the payload alone makes of a bare construction, read silently and
// kept nowhere, so no probe enriches the committed Node early. A Type
// Parameter it leaves open answers an Error.
function payloadDecidedCaseType(
	node: parser.CaseValueNode,
	payload: PayloadReadings,
	enrichment: Enrichment,
): common.Type {
	let trial = enrichment.trial()
	let declared = resolveBareCaseReference(node.caseName, trial)
	let value = declared.kind === "Case" ? payload.valueUnder(declared) : null
	let result =
		declared.kind !== "Case" || value === null
			? declared
			: instantiateCaseFromPayload(
					declared,
					wrapSingleMemberShorthand(
						declared,
						value,
						admissionIn(enrichment),
					),
					trial,
					node.position,
				)

	return mentionsUnsolvedTypeParameter(result) ? { kind: "Error" } : result
}

// What one position makes of a Case construction: the Type it answers a
// candidate with, and whether the position decides the construction. The
// final reading reads at the position only where it does. See "Arguments
// that read their position" in DEVELOPMENT.md.
function caseValueAt(
	node: parser.CaseValueNode,
	expectedType: common.Type,
	enrichment: Enrichment,
	// What the call's probes share; see `payloadOf`.
	{ payload, offered }: CaseArgument,
): { type: common.Type; decides: boolean } {
	let result = resolveCaseValueType(
		node,
		enrichment.trial(),
		expectedType,
		payload.valueUnder,
		offered,
	)
	let payloadDecides = node.choice === null && node.value !== null

	if (result.kind === "Case") {
		// A Case still carrying `choiceGenerics` is the declared one, which
		// the position did not decide.
		if (
			mentionsUnsolvedTypeParameter(result) ||
			result.choiceGenerics !== undefined
		) {
			return {
				type: payloadDecides
					? payloadDecidedCaseType(node, payload, enrichment)
					: { kind: "Error" },
				decides: false,
			}
		}

		// Read under what this candidate decided, as the real enrichment
		// will. Arm selection may already have read it.
		let payloadType = payload.typeUnder(result)
		let fits =
			payloadType === null ||
			payloadFitsCase(
				result,
				payloadType,
				payload.valueUnder(result),
				admissionIn(enrichment),
			)

		if (fits) {
			return { type: result, decides: true }
		}

		// A prefixed form is decided by its position even where its payload
		// does not fit, so the final reading reports the payload there. A
		// bare form is not, or a candidate it does not fit would decide it.
		if (!payloadDecides) {
			return {
				type: namedCase(node, enrichment.trial()),
				decides: true,
			}
		}
	}

	return {
		type: payloadDecides
			? payloadDecidedCaseType(node, payload, enrichment)
			: namedCase(node, enrichment.trial()),
		decides: false,
	}
}

// A Case construction's final reading, at the position its call read it at
// where that position decides it. Elsewhere it is left to itself, or to a
// refused call's refused position. See "Argument positions" in
// DEVELOPMENT.md.
function enrichCaseValueArgument(
	node: parser.CaseValueNode,
	enrichment: Enrichment,
	position: ArgumentPosition | null,
	argument: CaseArgument,
): common.typed.CaseValueNode {
	let decided =
		position !== null &&
		caseValueAt(node, position.expectedType, enrichment, argument).decides
			? decidedContext(position)
			: null

	return enrichCaseValue(node, enrichment, decided, argument)
}

// The Case a construction names, read away from any position.
function namedCase(
	node: parser.CaseValueNode,
	enrichment: Enrichment,
): common.CaseType | common.ErrorType {
	return node.choice === null
		? resolveBareCaseReference(node.caseName, enrichment)
		: resolveCaseReference(node.choice, node.caseName, enrichment)
}

// The Function literal an Argument is read as at a Parameter Type. That is
// an unannotated literal, or a generic Function's name at a Function Type.
// Null for any other Argument.
function contextualLiteral(
	value: parser.ExpressionNode,
	scope: enricher.Scope,
	expectedType: common.Type,
): parser.FunctionValueNode | null {
	if (value.nodeType === "FunctionValue") {
		return needsContext(value.value) ? value : null
	}

	let labels = wrappedLabels(value, scope, expectedType)

	return labels !== null &&
		(value.nodeType === "Identifier" || value.nodeType === "Lookup")
		? instantiatingLiteral(value, labels)
		: null
}

// A Function literal's Type. A fully annotated one is a plain signature. An
// omitted annotation is worked out from the expected Type or the body.
function resolveFunctionDefinitionType(
	node: parser.FunctionDefinitionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
	// Where an annotation nothing stands in for is reported; see
	// `resolveContextualParameterTypes`.
	literalReports: Diagnostics = enrichment.diagnostics,
): common.FunctionType {
	if (!needsContext(node)) {
		return resolveFunctionSignatureType(node, enrichment)
	}

	let functionScope = scopeWithGenerics(node.generics, enrichment)
	let expectedFunction =
		expectedType !== null && expectedType.kind === "Function"
			? expectedType
			: null

	let parameterTypes = resolveContextualParameterTypes(
		node,
		enrichment.within(functionScope),
		expectedFunction,
		literalReports,
	)

	return {
		kind: "Function",
		generics: resolveGenericDeclarations(node.generics, enrichment),
		parameterTypes,
		returnType: resolveContextualReturnType(
			node,
			enrichment.within(functionScope),
			parameterTypes,
			expectedFunction,
			literalReports,
		),
		documentation: resolvedDocumentation(
			node.documentation,
			node.parameters,
		),
	}
}

// One Invocation inferred against one signature. `unboundGenerics` are the Type
// Parameters nothing bound, substituted as Error in `returnType` and reported
// once a candidate is selected.

export type InferredInvocation = {
	returnType: common.Type
	unboundGenerics: Array<string>
	// What each Type Parameter was bound to, read for the winner's
	// conformances.
	bindings: GenericBindings
	// The Parameters this call wrote no Argument for, indexed over the full
	// signature, receiver included, as the simplifier emits Arguments.
	omittedParameterIndices: Array<number>
	// Where the match read each Argument, a Method's receiver first.
	positions: ArgumentPositions
}

// Matches the Arguments left to right against a signature, binding `infer` Type
// Parameters on first occurrence. Undefined when they do not match. A fresh
// context per call keeps bindings from leaking between candidates.
function inferInvocation(
	signature: common.BaseFunction,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): InferredInvocation | undefined {
	if (signature.generics.length === 0) {
		let matched = matchArguments(
			signature.parameterTypes,
			matchableArguments,
			enrichment,
		)

		if (matched.type !== "Match") {
			return undefined
		}

		return {
			returnType: signature.returnType,
			unboundGenerics: [],
			bindings: new Map(),
			omittedParameterIndices: matched.omittedParameterIndices,
			positions: matched.positions,
		}
	}

	let { parameterTypes, context, freshToOriginal } =
		createFreshenedInference(signature)

	let matched = matchArguments(
		parameterTypes,
		matchableArguments,
		enrichment,
		{
			inference: context,
		},
	)

	// Asked even of a failed match, since an undecided seed can be why it
	// failed. `[[]]::append([1])` must decide the item Type rather than be
	// measured against it. See `invocationWithDecidedSeeds`.
	let decided = invocationWithDecidedSeeds(
		signature,
		parameterTypes,
		context,
		freshToOriginal,
		matchableArguments,
		typer,
		enrichment,
	)

	if (decided !== undefined) {
		return decided
	}

	if (matched.type !== "Match") {
		return undefined
	}

	return {
		...substituteInferredReturnType(
			signature,
			unfreshenBindings(context.bindings, freshToOriginal),
			matched.omittedParameterIndices,
		),
		positions: matched.positions,
	}
}

// The Type Parameters this call bound to a Type with an undecided slot, as an
// empty seed does. See "Seeds an Invocation decides" in DEVELOPMENT.md.
function undecidedBindingNames(
	context: GenericInferenceContext,
): Set<common.GenericName> {
	let undecided = new Set<common.GenericName>()

	for (let [name, type] of context.bindings) {
		if (typeContainsUnknown(type)) {
			undecided.add(name)
		}
	}

	return undecided
}

// This call's bindings with the slots its Arguments left open filled from the
// position, the checked Arguments and literal bodies, or null. See "Seeds an
// Invocation decides" in DEVELOPMENT.md.
function decidedSeedBindings(
	signature: common.BaseFunction,
	parameterTypes: common.BaseFunction["parameterTypes"],
	context: GenericInferenceContext,
	freshToOriginal: Map<common.GenericName, common.GenericName>,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	expectedType: common.Type | null,
	enrichment: Enrichment,
): GenericBindings | null {
	let seeded = undecidedBindingNames(context)
	// A Type Parameter nothing bound at all is decided by the position alone,
	// as `constant names: List<String> = emptied()` decides `Item`.
	let unbound = new Set(
		expectedType === null
			? []
			: [...context.bindableNames].filter(
					(name) => !context.bindings.has(name),
				),
	)
	let undecided = new Set([...seeded, ...unbound])

	if (undecided.size === 0) {
		return null
	}

	// What the Arguments did decide, under freshened names, substituted into
	// the Types while the open Parameters stay standing.
	let settled: GenericBindings = new Map()

	for (let [name, type] of context.bindings) {
		if (!undecided.has(name)) {
			settled.set(name, type)
		}
	}

	let decisions: GenericBindings = new Map()

	// One unification, bindable over only the open Parameters. A failed one
	// decides nothing.
	let decideFrom = (declared: common.Type, answer: common.Type): void => {
		let open = new Set(
			[...undecided].filter((name) => !decisions.has(name)),
		)

		if (open.size === 0) {
			return
		}

		// An anonymous Union answer is unified branch by branch, since a Union
		// is not one Type. A branch the declared Type can not be read against
		// is skipped.
		let anonymous =
			answer.kind === "Union" &&
			answer.name === undefined &&
			answer.alias === undefined
		let candidates = new Map<common.GenericName, Array<common.Type>>()

		for (let branch of anonymous
			? (answer as common.UnionType).types
			: [answer]) {
			let probe: GenericInferenceContext = {
				bindableNames: open,
				bindings: new Map(),
			}

			if (
				!matchesTypeWithBindings(
					applyGenericBindings(declared, settled),
					branch,
					probe,
				)
			) {
				continue
			}

			for (let [name, candidate] of probe.bindings) {
				candidates.set(name, [
					...(candidates.get(name) ?? []),
					candidate,
				])
			}
		}

		// The branches' findings join as a Union, which `resolveUnknownSlots`
		// weighs slot by slot.
		for (let [name, found] of candidates) {
			let bound = context.bindings.get(name)

			// Only one branch may speak for a Type Parameter nothing bound,
			// since two would be a guess between them.
			if (bound === undefined) {
				if (unbound.has(name) && found.length === 1) {
					decisions.set(name, found[0]!)
				}

				continue
			}

			let filled = resolveUnknownSlots(bound, buildUnion(found))

			if (filled !== bound) {
				decisions.set(name, filled)
			}
		}
	}

	if (expectedType !== null) {
		// The return Type under this call's freshened names.
		let rename: GenericBindings = new Map()

		for (let [fresh, original] of freshToOriginal) {
			rename.set(original, { kind: "GenericUse", name: fresh })
		}

		decideFrom(
			applyGenericBindings(signature.returnType, rename),
			expectedType,
		)
	}

	let argumentFor = argumentsByParameter(parameterTypes, matchableArguments)
	let waitsOnAnOpenParameter = (type: common.Type): boolean =>
		decisions.size < undecided.size &&
		[...genericNamesMentioned(type)].some(
			(name) => seeded.has(name) && !decisions.has(name),
		)

	// The Arguments checked against an open Parameter rather than binding it.
	// An undecided slot accepts every check, so what they say is read here.
	for (let [index, parameter] of parameterTypes.entries()) {
		let argument = argumentFor(index)

		if (
			parameter.type.kind === "Function" ||
			argument === undefined ||
			!waitsOnAnOpenParameter(parameter.type)
		) {
			continue
		}

		decideFrom(
			applyGenericBindings(parameter.type, settled),
			argument.getType(
				{
					expectedType: applyGenericBindings(
						parameter.type,
						context.bindings,
					),
					bindings: context.bindings,
					amongOverloads: argument.amongOverloads,
					probe: argument.probe,
				},
				enrichment,
			),
		)
	}

	// The bindings so far, so a body is read with what is already decided.
	let bindingsSoFar = (): GenericBindings => {
		let bindings = new Map(context.bindings)

		for (let [name, type] of decisions) {
			bindings.set(name, type)
		}

		return bindings
	}

	// Rounds, because one body may decide a second Type Parameter only once a
	// first is decided. A round that decides nothing ends the loop.
	let decidedBefore = -1

	while (decisions.size > decidedBefore && decisions.size < undecided.size) {
		decidedBefore = decisions.size

		for (let [index, parameter] of parameterTypes.entries()) {
			let argument = argumentFor(index)

			if (
				parameter.type.kind !== "Function" ||
				argument === undefined ||
				!waitsOnAnOpenParameter(parameter.type.returnType)
			) {
				continue
			}

			// Read against the Parameter Types as the seed left them, with the
			// return Type left unsolved, so `resolveContextualReturnType` reads
			// the body.
			let bindings = bindingsSoFar()
			let substituted = applyGenericBindings(parameter.type, bindings)
			let open = applyGenericBindings(parameter.type, settled)

			if (substituted.kind !== "Function" || open.kind !== "Function") {
				continue
			}

			// Silent, since the return Type is held open on purpose and no
			// reading commits to it. The kept readings report for themselves.
			let answered = argument.getType(
				{
					expectedType: {
						...substituted,
						returnType: open.returnType,
					},
					bindings,
					amongOverloads: argument.amongOverloads,
					probe: argument.probe,
				},
				enrichment.trial(),
			)

			if (answered.kind === "Function") {
				decideFrom(open.returnType, answered.returnType)
			}
		}
	}

	if (decisions.size === 0) {
		return null
	}

	let decided = new Map(context.bindings)

	for (let [name, type] of decisions) {
		decided.set(name, type)
	}

	return unfreshenBindings(decided, freshToOriginal)
}

// The Invocation matched a second time with the open slots decided, or
// undefined. See "Seeds an Invocation decides" in DEVELOPMENT.md.
function invocationWithDecidedSeeds(
	signature: common.BaseFunction,
	parameterTypes: common.BaseFunction["parameterTypes"],
	context: GenericInferenceContext,
	freshToOriginal: Map<common.GenericName, common.GenericName>,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): InferredInvocation | undefined {
	// An Error Argument seen here belongs to the decision, and counts only if
	// the second match is kept.
	let { result, sawErrorArgument } = typer.probeErrorArguments(() => {
		// Decided apart from the second match, which reads the Arguments
		// again, at the positions the call keeps.
		let decided = decidedSeedBindings(
			signature,
			parameterTypes,
			context,
			freshToOriginal,
			matchableArguments,
			typer.expectedType,
			enrichment,
		)

		if (decided === null) {
			return undefined
		}

		let second = createFreshenedInference(signature)

		for (let [fresh, original] of second.freshToOriginal) {
			let type = decided.get(original)

			if (type !== undefined) {
				second.context.bindings.set(fresh, type)
			}
		}

		let trial = enrichment.trial()
		let result = matchArguments(
			second.parameterTypes,
			matchableArguments,
			trial,
			{ inference: second.context, seedsDecided: true },
		)

		// A second match that fails leaves the first one's answer standing.
		if (result.type !== "Match") {
			return undefined
		}

		enrichment.diagnostics.keep(trial.diagnostics)

		return {
			...substituteInferredReturnType(
				signature,
				unfreshenBindings(
					second.context.bindings,
					second.freshToOriginal,
				),
				result.omittedParameterIndices,
			),
			positions: result.positions,
		}
	})

	if (result !== undefined && sawErrorArgument) {
		typer.noteErrorArgument()
	}

	return result
}

// Whether the reading converted an Argument to admit it at one of these
// positions, as an Integer is read as a Rational. See "Integers where a
// Rational is declared" in DEVELOPMENT.md.
export function convertsAnArgument(
	positions: ArgumentPositions | undefined,
): boolean {
	return (positions ?? []).some((each) => each?.converted === true)
}

// The Argument at each Parameter, or undefined where the call wrote none or its
// Arguments could not be paired.
function argumentsByParameter(
	parameterTypes: common.BaseFunction["parameterTypes"],
	matchableArguments: Array<MatchableArgument<Enrichment>>,
): (index: number) => MatchableArgument<Enrichment> | undefined {
	let pairing = pairArguments(parameterTypes, matchableArguments)

	return (index) => {
		let argumentIndex = pairing?.forParameter[index]

		return argumentIndex === null || argumentIndex === undefined
			? undefined
			: matchableArguments[argumentIndex]
	}
}

// Substitutes the bindings into the return Type. An unbound Type Parameter
// becomes an Error, so one report does not cascade.
function substituteInferredReturnType(
	signature: common.BaseFunction,
	bindings: GenericBindings,
	omittedParameterIndices: Array<number> = [],
): Omit<InferredInvocation, "positions"> {
	bindings = withTypeParameterDefaults(signature, bindings)

	let originalBindings = bindings
	let unboundGenerics = signature.generics
		.filter((generic) => !bindings.has(generic.name))
		.map((generic) => generic.name)

	if (unboundGenerics.length > 0) {
		bindings = new Map(bindings)

		for (let name of unboundGenerics) {
			bindings.set(name, { kind: "Error" })
		}
	}

	return {
		returnType: applyGenericBindings(signature.returnType, bindings),
		unboundGenerics,
		bindings: originalBindings,
		omittedParameterIndices,
	}
}

// A Type Parameter no Argument bound takes its default, as `<Item = Integer>`
// writes it. An Argument that binds it decides instead.
function withTypeParameterDefaults(
	signature: common.BaseFunction,
	bindings: GenericBindings,
): GenericBindings {
	let defaulted = signature.generics.filter(
		(generic) =>
			!bindings.has(generic.name) && generic.defaultType !== null,
	)

	if (defaulted.length === 0) {
		return bindings
	}

	let completed = new Map(bindings)

	for (let generic of defaulted) {
		completed.set(
			generic.name,
			applyGenericBindings(generic.defaultType!, completed),
		)
	}

	return completed
}

// The Overload an Invocation settled on. `diagnostics` are what probing it
// reported, held until the candidate is committed.

export type SelectedOverload = {
	index: number
	inferred: InferredInvocation
	conformances: Array<common.Conformance>
	diagnostics: Array<common.Diagnostic>
}

type ProbedOverload = {
	inferred: InferredInvocation
	conformances: Array<common.Conformance>
	// What solving this candidate's bounds reported, held until it is
	// committed.
	diagnostics: Array<common.Diagnostic>
	// Whether an Argument typed as Error against this candidate's Parameter
	// Types.
	sawErrorArgument: boolean
}

// One candidate matched and its bounds solved, with its reports and Argument
// Errors handed back separately.

export function probeOverload(
	overload: common.BaseFunction,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	enrichment: Enrichment,
	position: common.Position,
	typer: ArgumentTyper,
	// Carried for `resolveConformances`, which decides one Help by it; see
	// `printingEscapeHelps`.
	atPrintingCall = false,
): ProbedOverload | undefined {
	let { result, sawErrorArgument } = typer.probeErrorArguments(() => {
		let found = inferInvocation(
			overload,
			matchableArguments,
			typer,
			enrichment,
		)

		if (found === undefined) {
			return undefined
		}

		let withArguments = withConformanceArguments(
			overload,
			found,
			enrichment,
		)
		let inferred = withAssociatedTypes(
			overload,
			withArguments,
			enrichment,
			position,
		)

		keepCompetingConformances(
			withArguments.unboundGenerics,
			inferred.unboundGenerics,
		)

		let trial = enrichment.trial()
		let conformances = resolveConformances(
			overload.generics,
			inferred.bindings,
			trial,
			position,
			atPrintingCall,
		)

		return {
			inferred,
			conformances,
			diagnostics: [...trial.diagnostics.reported],
		}
	})

	if (result === undefined) {
		return undefined
	}

	return { ...result, sawErrorArgument }
}

// The one written Argument that is a Function literal without `-> Type`. Null
// for none or several, since a Help naming the wrong literal misleads.
function unannotatedLiteralArgument(
	writtenArguments: Array<parser.ArgumentNode>,
): parser.FunctionValueNode | null {
	let literals = writtenArguments
		.map((argument) => argument.value)
		.filter(
			(value): value is parser.FunctionValueNode =>
				value.nodeType === "FunctionValue" &&
				value.value.returnType === null,
		)

	return literals.length === 1
		? (literals[0] as parser.FunctionValueNode)
		: null
}

// Silent when an Argument already typed as Error, whose own Diagnostic
// explains the call.
export function reportUnboundGenerics(
	unboundGenerics: Array<string>,
	// What the call answers, each unbound Type Parameter in it an Error.
	answer: common.Type,
	position: common.Position,
	typer: ArgumentTyper,
	diagnostics: Diagnostics,
	{
		receiver = null,
		writtenArguments = [],
		positions = [],
		callee = null,
	}: {
		receiver?: parser.ExpressionNode | null
		// The call's written Arguments. A Function literal among them decides
		// which edit binds the Parameter.
		writtenArguments?: Array<parser.ArgumentNode>
		// Where the selected candidate read each written Argument.
		positions?: ArgumentPositions
		// A Function call's callee, where the Help can spell its Type Arguments.
		callee?: parser.ExpressionNode | null
	} = {},
): void {
	if (typer.hasErrorArgument() || unboundGenerics.length === 0) {
		return
	}

	// Silent over a receiver already refused for being read before its Type was
	// decided.
	if (
		receiver?.nodeType === "Identifier" &&
		capturesReportedUndecided.has(receiver)
	) {
		return
	}

	let literal = unannotatedLiteralArgument(writtenArguments)

	// `[=]::length()` binds neither of a Dictionary's Type Parameters, so the
	// empty Dictionary gets one report naming the annotation that decides it.
	if (
		receiver?.nodeType === "DictionaryValue" &&
		receiver.entries.length === 0
	) {
		diagnostics.reportError(
			`Type Parameters ${unboundGenerics
				.map((name) => `'${name}'`)
				.join(" and ")} could not be inferred`,
			position,
			{
				code: "uninferable-type-parameter",
				labels: [
					primary(position, "nothing here determines what it holds"),
				],
				helps: [
					"Annotate the declaration — 'constant d: Dictionary<…, …> = [=]', with the Type you mean in place of each '…'.",
				],
			},
		)

		return
	}

	// The return Type of the Parameter Type the literal was read at, such as
	// `Step<State, Answer>` for `loop`. Only the names it mentions does the
	// literal's `-> Type` bind.
	let literalPosition =
		literal === null
			? null
			: (positions[
					writtenArguments.findIndex(
						(argument) => argument.value === literal,
					)
				] ?? null)
	let literalAnswers =
		literalPosition?.expectedType.kind === "Function"
			? literalPosition.expectedType.returnType
			: null

	// Compared by the names as shown, since inference renames a callee's Type
	// Parameters for one call.
	let answeredNames = new Set(
		[...genericNamesMentioned(literalAnswers ?? { kind: "Unknown" })].map(
			displayGenericName,
		),
	)

	for (let name of unboundGenerics) {
		let boundByTheLiteral = answeredNames.has(displayGenericName(name))
		let tie = competingConformances(unboundGenerics, name)

		if (tie !== null) {
			reportTiedConformances(name, tie, position, callee, diagnostics)

			continue
		}

		diagnostics.reportError(
			`Type Parameter '${name}' could not be inferred`,
			position,
			{
				code: "uninferable-type-parameter",
				labels: [
					primary(
						position,
						"nothing here determines what it binds to",
					),
				],
				// Where the literal's `-> Type` would bind this name, that is
				// the edit. Otherwise a Function call can write its Type
				// Arguments, and the Helps also name the signature and the value.
				helps: boundByTheLiteral
					? [
							`Write the Function literal's return Type — '-> Type' after its Parameter list — which is what binds '${name}'.`,
						]
					: [
							...typeArgumentHelps(callee),
							`${callee === null || calleeSpelling(callee) === null ? "Give" : "Or give"} the Type Parameter a place among the Parameters, so that an Argument binds it.`,
							...writtenValueHelps(answer),
						],
			},
		)
	}
}

// A Type Parameter two conformances of a bound's binding would each bind,
// as `Target` where Celsius is both `Convertible<Kelvin>` and
// `Convertible<Fahrenheit>`.
function reportTiedConformances(
	name: string,
	tie: CompetingConformances,
	position: common.Position,
	callee: parser.ExpressionNode | null,
	diagnostics: Diagnostics,
): void {
	let applications = tie.applications.map(
		(identity) => `'${displayProtocolName(identity)}'`,
	)

	diagnostics.reportError(
		`Type Parameter '${name}' could not be inferred`,
		position,
		{
			code: "uninferable-type-parameter",
			labels: [
				primary(
					position,
					`${applications.length} conformances of ${describeType(tie.binding)} fit here`,
				),
			],
			notes: [
				`${describeType(tie.binding)} conforms to ${applications.slice(0, -1).join(", ")} and ${applications.at(-1)}.`,
			],
			helps: [
				...typeArgumentHelps(callee),
				`${callee === null || calleeSpelling(callee) === null ? "Declare" : "Or declare"} the Type the call answers, as a constant's Type, which picks the conformance.`,
			],
		},
	)
}

// `emptied` or `Dictionary.of`: a callee the Help can write Type Arguments on.
function calleeSpelling(callee: parser.ExpressionNode): string | null {
	if (callee.nodeType === "Identifier") {
		return callee.content
	}

	return callee.nodeType === "Lookup" && callee.base.nodeType === "Identifier"
		? `${callee.base.content}.${callee.member.content}`
		: null
}

function typeArgumentHelps(
	callee: parser.ExpressionNode | null,
): Array<string> {
	let spelling = callee === null ? null : calleeSpelling(callee)

	return spelling === null
		? []
		: [
				`Write the Type Arguments at the call — '${spelling}<…>(…)', with the Type you mean in place of each '…'.`,
			]
}

// What every written Argument offers a match: its label, its Type under the
// Parameter Type tried, and the typer's other answers.

export function argumentMatchables(
	args: Array<parser.ArgumentNode>,
	typer: ArgumentTyper,
): Array<MatchableArgument<Enrichment>> {
	return args.map((argument) => ({
		name: argument.name?.content ?? null,
		getType: (position, enrichment) =>
			typer.getType(argument.value, position, enrichment),
		bindsNothing: bindsNoTypeParameter(argument),
		mergedValue: (position, enrichment) =>
			admittedMergeValue(
				position.expectedType,
				typer.enrichedArgumentValue(
					argument.value,
					enrichment,
					position,
				),
				admissionIn(enrichment),
			),
		spellsItsMembers: argument.value.nodeType === "RecordValue",
		writtenLiteral: isWrittenLiteral(argument.value),
	}))
}

// Whether a `::` call Argument is read under each candidate's Parameter
// Type. Reading it alone first is what tells. Among several Overloads it is
// not, since the first that fits would pick silently.
function isPicker(
	value: parser.ExpressionNode,
	position: ArgumentPosition,
	enrichOnce: (value: parser.ExpressionNode) => unknown,
	pickers: ReadonlyMap<parser.ExpressionNode, ProbedReading>,
): boolean {
	if (
		value.nodeType !== "MethodInvocation" ||
		position.amongOverloads === true
	) {
		return false
	}

	enrichOnce(value)

	return pickers.has(value)
}

// One reading of an Argument, with the collector it reported into.
type ProbedReading = {
	node: common.typed.ExpressionNode
	diagnostics: Diagnostics
}

// A `::` call Argument, read alone. One that two Namespaces answer then
// is a picker, read again under the committed candidate's Parameter Type,
// as `kelvinsIn(warm::convert())` picks the conformance to
// `Convertible<Kelvin>`. Its reports wait for that reading.
function enrichedCall(
	value: parser.MethodInvocationNode,
	enrichment: Enrichment,
	pickers: Map<parser.ExpressionNode, ProbedReading>,
	cache: Map<parser.ExpressionNode, common.typed.ExpressionNode>,
): common.typed.ExpressionNode {
	let alone = pickers.get(value)

	if (alone !== undefined) {
		return alone.node
	}

	let trial = enrichment.trial()
	let result = enrichExpression(value, trial)

	if (
		trial.diagnostics.reported.some((diagnostic) =>
			isAmbiguityOf(value, diagnostic),
		)
	) {
		pickers.set(value, { node: result, diagnostics: trial.diagnostics })

		return result
	}

	enrichment.diagnostics.keep(trial.diagnostics)
	cache.set(value, result)

	return result
}

// Whether `diagnostic` says that two Namespaces answer the call `value`.
function isAmbiguityOf(
	value: parser.MethodInvocationNode,
	diagnostic: common.Diagnostic,
): boolean {
	return (
		diagnostic.code === "ambiguous-namespace" &&
		diagnostic.position !== null &&
		samePosition(diagnostic.position, value.position)
	)
}

// What a container or picker reads at a position: its Parameter Type, or
// nothing where the Type still mentions the call's own unsolved Type
// Parameters. A nested literal read there could decide nothing.
function containerContext(position: ArgumentPosition): common.Type | null {
	return mentionsUnsolvedTypeParameter(position.expectedType)
		? null
		: position.expectedType
}

function enrichedContainer(
	value: parser.ExpressionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): common.typed.ExpressionNode {
	return value.nodeType === "RecordValue"
		? enrichRecordValue(value, enrichment, expectedType, {
				mergeable: true,
			})
		: enrichExpression(value, enrichment, expectedType)
}

// Whether a written Record, List or Dictionary holds a member path, a bare
// Case or a Function literal that leaves an annotation out. Each reads the
// Type its position expects, and any may sit in a nested written container. A
// bare Case is resolved against that Type first, so its Choice needs no name
// in scope. A Match without an arrow is read as a whole under that Type, as
// such a container is.
export function holdsPositionReader(
	value: parser.ExpressionNode,
	// Given, a generic, lazy or overloaded Function's name counts too.
	scope?: enricher.Scope,
): boolean {
	let readsPosition = (inner: parser.ExpressionNode | null): boolean =>
		inner !== null &&
		((inner.nodeType === "FunctionValue" && needsContext(inner.value)) ||
			inner.nodeType === "MemberPath" ||
			(inner.nodeType === "CaseValue" && inner.choice === null) ||
			(scope !== undefined && namesWrappedFunction(inner, scope)) ||
			holdsPositionReader(inner, scope))

	switch (value.nodeType) {
		case "RecordValue":
			return Object.values(value.members).some(
				(member) =>
					readsPosition(member.value) ||
					(member.group !== undefined &&
						holdsPositionReader(member.group, scope)),
			)
		case "ListValue":
			return value.values.some(readsPosition)
		case "DictionaryValue":
			return value.entries.some(
				(entry) =>
					readsPosition(entry.key) || readsPosition(entry.value),
			)
		case "Match":
			return value.returnType === null
		default:
			return false
	}
}

// The Arguments of a `::` call with the receiver in front, as it occupies every
// instance Method's first Parameter. Shared by selection and its failure
// report. `receiverType` stands in per member of a Union receiver.

export function methodMatchableArguments(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	typer: ArgumentTyper,
	receiverType: common.Type | null = null,
): Array<MatchableArgument<Enrichment>> {
	return [
		{ name: null, getType: () => receiverType ?? baseType },
		...argumentMatchables(node.arguments, typer),
	]
}

// Where each of those Arguments is written, the receiver first.

export function methodArgumentPositions(
	node: parser.MethodInvocationNode,
): Array<common.Position> {
	return [
		node.base.position,
		...node.arguments.map((argument) => argument.value.position),
	]
}

// What each written Argument came to. It enriches, so only the fallback report
// asks; the typer keeps the one Node per Argument. That report refuses the call,
// so a Function literal typed here takes no Types and reports nothing.

export function writtenArgumentTypes(
	args: Array<parser.ArgumentNode>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
	// Where a refused call read its literals.
	places: ArgumentPositions = [],
): Array<common.Type> {
	let typeOf = (argument: parser.ArgumentNode, index: number) =>
		typer.enrichedArgumentValue(
			argument.value,
			enrichment.forRefusedCall(),
			places[index] ?? undefined,
		).type

	return args.map(typeOf)
}

export function resolveInvokedMethodInNamespace(
	node: parser.MethodInvocationNode,
	resolvedNamespace: common.NamespaceType,
	baseType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	// Where what the call's literals reported against this Namespace's
	// candidates lands. It stands only where the call commits no Namespace.
	literalReports: Diagnostics,
	receiverType: common.Type | null = null,
):
	| {
			returnType: common.Type
			overloadedMethodIndex: number | null
			unboundGenerics: Array<string>
			conformances: Array<common.Conformance>
			omittedParameterIndices: Array<number>
			bindings: GenericBindings
			// What selecting this Overload reported, replayed once the caller
			// commits to this Namespace.
			selectionDiagnostics: Array<common.Diagnostic>
			// Where it read each written Argument.
			positions: ArgumentPositions
	  }
	| undefined {
	let receiver = receiverType ?? baseType
	let methodType = pinnedForReceiver(resolvedNamespace, node, receiver)

	// A static Method has no receiver Parameter for `value::method(…)`. Static
	// Methods are filtered out earlier, and refusing them here keeps that
	// filter from being load-bearing.
	if (isStaticMethod(methodType)) {
		return
	}

	let matchableArguments = methodMatchableArguments(
		node,
		baseType,
		typer,
		receiverType,
	)

	// A SimpleMethod is a set of one candidate, so both Method shapes take the
	// same path.
	let overloads =
		methodType.kind === "SimpleMethod"
			? [methodType]
			: methodType.kind === "OverloadedMethod"
				? methodType.overloads
				: undefined

	if (overloads === undefined) {
		return undefined
	}

	let selection = selectOverload(
		overloads,
		matchableArguments,
		enrichment,
		node.position,
		typer,
		1,
		isPrintingMethod(node, resolvedNamespace),
	)
	let { selected } = selection

	literalReports.keep(selection.literalReports)

	if (selected === undefined) {
		return undefined
	}

	// Collected, since a Warning about the chosen entry is news only once the
	// call commits to this Namespace.
	let nesting = enrichment.trial()

	reportAmbiguousNestingLevel(
		node,
		receiver,
		overloads,
		selected,
		matchableArguments,
		nesting,
		typer,
	)

	return {
		returnType: selected.inferred.returnType,
		overloadedMethodIndex:
			methodType.kind === "SimpleMethod" ? null : selected.index,
		unboundGenerics: selected.inferred.unboundGenerics,
		conformances: selected.conformances,
		omittedParameterIndices: selected.inferred.omittedParameterIndices,
		bindings: selected.inferred.bindings,
		selectionDiagnostics: [
			...selected.diagnostics,
			...nesting.diagnostics.reported,
		],
		// The receiver is matched first.
		positions: selected.inferred.positions.slice(1),
	}
}

// A failed Method Invocation resolves to a placeholder Namespace and an Error
// Type, after its Diagnostic. A dispatched one reuses the placeholder and keeps
// its targets in `dispatch`.
export function placeholderNamespace(): {
	name: string
	type: common.NamespaceType
} {
	return {
		name: "",
		type: {
			kind: "Namespace",
			targetType: null,
			name: "",
			generics: [],
			properties: {},
			methods: {},
		},
	}
}

export type ResolvedMethodInvocation = {
	namespace: { name: string; type: common.NamespaceType }
	type: common.Type
	overloadedMethodIndex: number | null
	conformances: Array<common.Conformance>
	omittedParameterIndices: Array<number>
	// What the call bound its callee's Type Parameters to. See
	// `bindings` on a typed MethodInvocationNode.
	bindings?: GenericBindings
	// Set only for a generic Choice's derived `is` or `isNot`, the plan its
	// runtime helper interprets.
	derivedDescriptor?: common.DerivedEquatableDescriptor
	// Set only for a Record receiver that routes a declared member: the names
	// its runtime helper is curried with, in the order of the conformances.
	derivedMembers?: Array<string>
	dispatch: Array<common.DispatchCase> | null
	// Set where no Method resolved, rather than one answering an Error.
	failed?: true
	// Where the selected entry read each written Argument; a dispatched call's
	// last branch stands for its shared Arguments. Absent where none was.
	positions?: ArgumentPositions
}

// A refused call, whose literals read at `places` where a reader pairs them.
export function failedMethodInvocation(
	places?: ArgumentPositions,
): ResolvedMethodInvocation {
	return {
		failed: true,
		namespace: placeholderNamespace(),
		type: { kind: "Error" },
		overloadedMethodIndex: null,
		conformances: [],
		omittedParameterIndices: [],
		dispatch: null,
		...(places === undefined ? {} : { positions: places }),
	}
}

// The places a refused call's literals were read at, and no other Argument's,
// which reads as a refused call's Argument.
export function literalPlaces(
	args: Array<parser.ArgumentNode>,
	places: ArgumentPositions,
	scope: enricher.Scope,
): ArgumentPositions {
	return places.map((place, index) =>
		place !== null &&
		contextualLiteral(args[index]!.value, scope, place.expectedType) !==
			null
			? place
			: null,
	)
}

export function resolveMethodInvocation(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): ResolvedMethodInvocation {
	let { scope } = enrichment

	let namespaces = resolveMethodLookupNamespacesForReceiverType(
		baseType,
		node.namespaceSpecifier,
		enrichment,
	)

	// A specifier that names no Namespace was already refused, and its empty
	// lookup is no second mistake.
	if (specifierWasRefused(node.namespaceSpecifier)) {
		return failedMethodInvocation()
	}

	let { instanceNamespaces: matchingNamespaces, staticNamespaces } =
		partitionInstanceMethodNamespaces(
			node.member.content,
			namespacesDeclaringMethod(
				node.member.content,
				namespaces,
				baseType,
				enrichment,
				node.position,
				node.namespaceSpecifier,
			),
		)

	// A Union receiver falls back to per-member dispatch when no covering
	// Namespace resolves the Method. A covering one, such as `Ordering`, takes
	// precedence.
	if (matchingNamespaces.size === 0) {
		let helps = () => [
			...unboundedParameterHelps(baseType, node.member.content, scope),
			...unimportedNamespaceHelps(node.member.content, baseType, scope),
		]

		// A pick of a requirement is refused before a Union dispatches it.
		if (reportPickedRequirement(node, baseType, enrichment, typer, helps)) {
			return failedMethodInvocation()
		}

		if (baseType.kind === "Union") {
			// Each branch widens a whole Argument on its own. See "Integers
			// where a Rational is declared" in DEVELOPMENT.md.
			return resolveUnionMethodDispatch(
				node,
				baseType,
				enrichment.withWholeWidening(),
				typer,
			)
		}

		// The name resolves, but only to a static Method, which neither "no
		// such Method" report would say.
		if (staticNamespaces.size > 0) {
			reportStaticMethodOnValue(
				node,
				baseType,
				null,
				staticNamespaces,
				enrichment,
			)

			return failedMethodInvocation()
		}

		// No Namespace targets the value, or one does without a Method of this
		// name: two mistakes, two Diagnostics.
		if (namespaces.size === 0) {
			if (
				!isReportedValue(baseType) &&
				!isUnwrittenTypeParameter(baseType, scope)
			) {
				reportEmptyLookup(
					node,
					baseType,
					enrichment,
					answeringNamespaces(
						node.member.content,
						baseType,
						enrichment,
						node.position,
					),
					helps(),
					{
						compilesWithout: () =>
							compilesWithoutPick(
								node,
								baseType,
								enrichment,
								typer,
							),
					},
				)
			}
		} else {
			reportUnknownMethod(node, baseType, namespaces, enrichment)
		}

		return failedMethodInvocation()
	}

	let resolvedMethods = []

	// Every Namespace is probed, to find an ambiguity. What the literals
	// reported under each is held, since a committed Namespace reads them
	// again. The hold stands where the call commits none.
	let literalReports = new Diagnostics()

	for (let [namespaceName, namespaceType] of matchingNamespaces) {
		let resolvedMethod = resolveInvokedMethodInNamespace(
			node,
			namespaceType,
			baseType,
			enrichment,
			typer,
			literalReports,
		)

		if (resolvedMethod) {
			resolvedMethods.push({
				namespace: {
					name: emittedNamespaceName(namespaceName, namespaceType),
					type: namespaceType,
				},
				overloadedMethodIndex: resolvedMethod.overloadedMethodIndex,
				type: resolvedMethod.returnType,
				unboundGenerics: resolvedMethod.unboundGenerics,
				conformances: resolvedMethod.conformances,
				omittedParameterIndices: resolvedMethod.omittedParameterIndices,
				bindings: resolvedMethod.bindings,
				selectionDiagnostics: resolvedMethod.selectionDiagnostics,
				positions: resolvedMethod.positions,
			})
		}
	}

	// A Namespace that takes the Arguments as written beats one that only
	// takes them by widening an Integer, however specific its target. See
	// "Integers where a Rational is declared" in DEVELOPMENT.md.
	if (resolvedMethods.length > 1) {
		let exact = resolvedMethods.filter(
			(method) => !convertsAnArgument(method.positions),
		)

		if (exact.length > 0 && exact.length < resolvedMethods.length) {
			resolvedMethods = exact
		}
	}

	if (resolvedMethods.length > 1) {
		// An undecided receiver is refused before the specificity order is
		// asked; see `reportUndecidedReceiverType`. Completion still lists
		// every Namespace.
		if (typeContainsUnknown(baseType)) {
			enrichment.diagnostics.keep(literalReports)

			reportUndecidedReceiverType(
				node,
				baseType,
				null,
				resolvedMethods.map((method) =>
					candidateNamespaceName(
						method.namespace.name,
						method.namespace.type,
					),
				),
				enrichment.diagnostics,
			)

			return failedMethodInvocation()
		}

		// The raw Namespaces, whose generic targets keep their own Type
		// Parameters for the specificity order to compare.
		resolvedMethods = filterMostSpecificByTarget(
			resolvedMethods,
			(candidate) => candidate.namespace.type,
		)
	}

	// Of Namespaces that still all answer, the position picks those whose
	// answer it takes. So `constant k: Kelvin = warm::convert()` reaches the
	// conformance to `Convertible<Kelvin>`.
	let expectedType = typer.expectedType

	if (resolvedMethods.length > 1 && expectedType !== null) {
		let fitting = resolvedMethods.filter((method) =>
			matchesType(expectedType, method.type),
		)

		if (fitting.length > 0) {
			resolvedMethods = fitting
		}
	}

	// No candidate takes a Union-typed Argument whole, so the call may
	// dispatch on its members. Each combination reads the literals again.
	if (resolvedMethods.length === 0 && baseType.kind !== "Union") {
		let split = splitArgumentsOf(node, typer, enrichment)
		let dispatched = resolveArgumentDispatch(
			node,
			{ baseType, union: null, member: null, later: [] },
			matchingNamespaces,
			enrichment.withWholeWidening(),
			typer,
			split,
		)

		// The branches read the literals again, so the hold is dropped.
		if (dispatched.kind === "resolved") {
			return dispatchedInvocation(
				node,
				dispatched.cases,
				null,
				split,
				enrichment,
			)
		}

		if (dispatched.kind === "refused") {
			enrichment.diagnostics.keep(literalReports)

			return failedMethodInvocation()
		}
	}

	if (resolvedMethods.length === 0) {
		// The covering Namespace rejects the Arguments, but per-member dispatch
		// may accept them with each member's own receiver Type.
		// Per-member dispatch probes the call afresh, and the hold stands.
		if (baseType.kind === "Union") {
			enrichment.diagnostics.keep(literalReports)

			return resolveUnionMethodDispatch(
				node,
				baseType,
				enrichment,
				typer,
				matchingNamespaces,
			)
		}

		enrichment.diagnostics.keep(literalReports)

		return failedMethodInvocation(
			reportNoMatchingOverload(
				node,
				matchingNamespaces,
				baseType,
				enrichment,
				typer,
			),
		)
	} else if (resolvedMethods.length === 1) {
		// The winner reads its literals again, so the hold is dropped.
		let resolvedMethod = resolvedMethods[0]

		// Reported only for the selected candidate, so losing Overloads and
		// Namespaces leak nothing.
		reportUnboundGenerics(
			resolvedMethod.unboundGenerics,
			resolvedMethod.type,
			node.position,
			typer,
			enrichment.diagnostics,
			{
				receiver: node.base,
				writtenArguments: node.arguments,
				positions: resolvedMethod.positions,
			},
		)

		// What selecting the Overload reported, now that this Namespace is
		// committed.
		for (let diagnostic of resolvedMethod.selectionDiagnostics) {
			enrichment.diagnostics.report(diagnostic)
		}

		// The call meant the winner, so its literals keep their places.
		if (
			refuseForeignSelfArguments(
				node,
				baseType,
				resolvedMethod.namespace.type,
				() => writtenArgumentTypes(node.arguments, typer, enrichment),
				enrichment,
			)
		) {
			return failedMethodInvocation(
				literalPlaces(
					node.arguments,
					resolvedMethod.positions,
					enrichment.scope,
				),
			)
		}

		// A direct `is`, `isNot` or `toString` on a Record. The builtin Record
		// Namespace declares no `where`, so its members' conformances are
		// solved here as the call's hidden Arguments.
		let routedRecord = routedRecordCall(
			resolvedMethod.namespace.name,
			resolvedMethod.namespace.type,
			node.member.content,
			baseType,
			enrichment,
			node.position,
		)

		return {
			namespace: resolvedMethod.namespace,
			type: resolvedMethod.type,
			overloadedMethodIndex: resolvedMethod.overloadedMethodIndex,
			conformances:
				routedRecord === null
					? resolvedMethod.conformances
					: routedRecord.conformances,
			omittedParameterIndices: resolvedMethod.omittedParameterIndices,
			bindings: resolvedMethod.bindings,
			positions: resolvedMethod.positions,
			...(routedRecord === null
				? {}
				: { derivedMembers: routedRecord.members }),
			// A direct `is` or `isNot` on a generic Choice: the runtime
			// helper's descriptor comes from the Choice's declared Alias, which
			// the applied receiver erased.
			derivedDescriptor:
				routedRecord?.descriptor ??
				(resolvedMethod.namespace.name === derivedEquatableNamespaceName
					? (derivedEquatableDescriptorFor(
							baseType,
							enrichment,
							node.position,
						) ?? undefined)
					: undefined),
			dispatch: null,
		}
	} else {
		enrichment.diagnostics.keep(literalReports)

		reportAmbiguousNamespace(
			node,
			resolvedMethods.map(({ namespace }) => ({
				key: namespace.name,
				namespaceType: namespace.type,
			})),
			enrichment,
		)

		return failedMethodInvocation()
	}
}

// The typer with each split Argument read as one member of its Union. Every
// other answer is the call's own.
export function typerSplittingArguments(
	node: parser.MethodInvocationNode,
	typer: ArgumentTyper,
	combination: ArgumentCombination,
): ArgumentTyper {
	let members = new Map<parser.ExpressionNode, common.Type>(
		combination.map(({ index, memberType }) => [
			node.arguments[index]!.value,
			memberType,
		]),
	)

	return {
		...typer,
		getType(value, position, enrichment) {
			let member = members.get(value)

			if (member === undefined) {
				return typer.getType(value, position, enrichment)
			}

			// As the typer reads a value while the caller's proof is erased.
			// An Integer member widens as a whole, as a whole Argument does.
			let whole = wholeWidenedIntegerType(
				position.expectedType,
				member,
				enrichment.widening,
			)

			if (whole !== null) {
				position.converted = true

				return whole
			}

			return enrichment.proofsErased ? withoutRefinement(member) : member
		},
	}
}

// The Arguments a dispatch branch needs its own copy of: those that read their
// position, each read at the position the branch read it at. See "Union
// receivers" in DEVELOPMENT.md.
export function contextualArgumentsForBranch(
	node: parser.MethodInvocationNode,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	positions: ArgumentPositions,
): common.DispatchCase["contextualArguments"] {
	let contextualArguments: common.DispatchCase["contextualArguments"] = []

	for (let [index, argument] of node.arguments.entries()) {
		// An unannotated Function literal and a member path read their
		// position, so each branch needs its own typed copy.
		let readsItsPosition =
			argument.value.nodeType === "MemberPath" ||
			(argument.value.nodeType === "FunctionValue" &&
				needsContext(argument.value.value)) ||
			holdsPositionReader(argument.value, enrichment.scope)

		if (!readsItsPosition) {
			continue
		}

		contextualArguments.push({
			index,
			argument: typer.enrichArgumentNode(
				argument,
				enrichment,
				positions[index] ?? null,
			),
		})
	}

	return contextualArguments
}

// An Identifier callee names itself and a `Namespace.method` Lookup spells both
// halves. Any other callee is "This callee"; the Position says which call.
function describeInvocationCallee(name: parser.ExpressionNode): string {
	if (name.nodeType === "Identifier") {
		return `'${name.content}'`
	}

	if (name.nodeType === "Lookup" && name.base.nodeType === "Identifier") {
		return `'${name.base.content}.${name.member.content}'`
	}

	return "This callee"
}

// Whether this is a terminal's `print`, which the `Terminal.inspect` Help is
// an edit for.
function isPrintingMethod(
	node: parser.MethodInvocationNode,
	namespace: common.NamespaceType,
): boolean {
	return node.member.content === "print" && namespace.name === "Terminal"
}

export function resolveFunctionInvocation(
	node: parser.FunctionInvocationNode,
	nameType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): {
	type: common.Type
	conformances: Array<common.Conformance>
	// Which Overload the Arguments picked, or null. The simplifier mangles the
	// callee to `__overload$N` with it.
	overloadedMethodIndex: number | null
	omittedParameterIndices: Array<number>
	// What the selected candidate bound its Type Parameters to.
	bindings?: GenericBindings
	// Whether a candidate was selected. A lone signature that did not match
	// still answers its return Type, so the validator reports the Argument. The
	// dead-fallback re-probe must not read that as an answer.
	selected: boolean
	// Set by a lone signature, whose Arguments are read as a refused call's
	// only where their count does not pair. Its mismatch is the validator's to
	// report, even where a bound makes the call answer an Error.
	refused?: boolean
	// Why that lone signature refused the Arguments, for the validator.
	refusal: common.typed.ArgumentRefusal | null
	// Where the selected candidate read each Argument, or the lone signature
	// whose Arguments pair. Absent for a refused call.
	positions?: ArgumentPositions
} {
	let { scope } = enrichment

	const type = nameType

	if (
		type.kind === "Function" ||
		type.kind === "SimpleMethod" ||
		type.kind === "StaticMethod"
	) {
		let matchableArguments = argumentMatchables(node.arguments, typer)

		// A callee without an `overload` block is a set of one candidate, so
		// both callee shapes take the same path, as a SimpleMethod does.
		let { selected, literalReports } = selectOverload(
			[type],
			matchableArguments,
			enrichment,
			node.position,
			typer,
			0,
		)

		enrichment.diagnostics.keep(literalReports)

		if (selected !== undefined) {
			reportUnboundGenerics(
				selected.inferred.unboundGenerics,
				selected.inferred.returnType,
				node.position,
				typer,
				enrichment.diagnostics,
				{
					writtenArguments: node.arguments,
					positions: selected.inferred.positions,
					callee: node.name,
				},
			)

			// Held until the candidate was selected, and the call's to report
			// now.
			for (let diagnostic of selected.diagnostics) {
				enrichment.diagnostics.report(diagnostic)
			}

			return {
				type: selected.inferred.returnType,
				conformances: selected.conformances,
				overloadedMethodIndex: null,
				omittedParameterIndices:
					selected.inferred.omittedParameterIndices,
				bindings: selected.inferred.bindings,
				selected: true,
				refusal: null,
				positions: selected.inferred.positions,
			}
		}

		// With one candidate a mismatch is a plain Argument mismatch, recorded
		// for the validator to report. Every Argument is still matched, so a Function
		// literal reads the Parameter at its place rather than reporting as
		// uninferable. A count that does not pair refuses the call.
		// See "Matching Arguments" in packages/compiler/src/types/DEVELOPMENT.md.
		let { parameterTypes, context, freshToOriginal } =
			createFreshenedInference(type)
		let paired = pairArguments(parameterTypes, matchableArguments) !== null
		let [placed, kept, written] = pairedByPlace(
			parameterTypes,
			matchableArguments,
		)
		let matched = matchArguments(
			placed,
			kept,
			paired
				? enrichment.outsideRefusedCall()
				: enrichment.forRefusedCall(),
			{
				collectAllMismatches: true,
				inference: context,
			},
		)
		let places = placesInWrittenOrder(
			matched,
			written,
			node.arguments.length,
		)

		// A bounded Type Parameter needs a witness, and a call that selected
		// nothing has none. An Error Type says the call never resolved, so the
		// validator reports the Argument mismatch rather than a missing
		// witness.
		let unresolvedBound = type.generics.some(
			(generic) => generic.constraint != null,
		)

		return {
			type: unresolvedBound
				? { kind: "Error" }
				: substituteInferredReturnType(
						type,
						unfreshenBindings(context.bindings, freshToOriginal),
					).returnType,
			conformances: [],
			overloadedMethodIndex: null,
			omittedParameterIndices: [],
			selected: false,
			refused: !paired,
			refusal: paired
				? signatureRefusal(type, node.arguments, typer, enrichment)
				: { type: "ArityMismatch" },
			// A refused call's literals read where a reader pairs them.
			positions: paired
				? places
				: literalPlaces(node.arguments, places, scope),
		}
	} else if (
		type.kind === "OverloadedMethod" ||
		type.kind === "OverloadedStaticMethod"
	) {
		const matchableArguments = argumentMatchables(node.arguments, typer)

		let { selected, literalReports } = selectOverload(
			type.overloads,
			matchableArguments,
			enrichment,
			node.position,
			typer,
			0,
		)

		enrichment.diagnostics.keep(literalReports)

		if (selected !== undefined) {
			reportUnboundGenerics(
				selected.inferred.unboundGenerics,
				selected.inferred.returnType,
				node.position,
				typer,
				enrichment.diagnostics,
				{
					writtenArguments: node.arguments,
					positions: selected.inferred.positions,
					callee: node.name,
				},
			)

			// Held until the candidate was selected, and the call's to report
			// now.
			for (let diagnostic of selected.diagnostics) {
				enrichment.diagnostics.report(diagnostic)
			}

			return {
				type: selected.inferred.returnType,
				conformances: selected.conformances,
				overloadedMethodIndex: selected.index,
				omittedParameterIndices:
					selected.inferred.omittedParameterIndices,
				bindings: selected.inferred.bindings,
				selected: true,
				refusal: null,
				positions: selected.inferred.positions,
			}
		}

		let failed = {
			type: { kind: "Error" } as const,
			conformances: [],
			overloadedMethodIndex: null,
			omittedParameterIndices: [],
			selected: false,
			refusal: null,
		}

		// Candidates are listed as this call writes them. A Method reached
		// through its Namespace passes its receiver as an ordinary Argument, so
		// nothing is dropped.
		let callee = describeInvocationCallee(node.name)
		let candidates = type.overloads.map((overload) => ({
			name: callee,
			qualifier: "",
			signature: overload,
			receiverParameters: 0,
		}))
		let measured = typerAroundRefusedFunctions(
			node.arguments,
			typer,
			enrichment,
		)
		let measuredArguments =
			measured === null
				? matchableArguments
				: argumentMatchables(node.arguments, measured)

		// Refused only for a Function the validator reports where it stands.
		if (
			measured !== null &&
			candidates.some((candidate) =>
				candidateAccepts(candidate, measuredArguments, enrichment),
			)
		) {
			return failed
		}

		let { labels, notes, helps, data } = overloadRefusalReport(
			refusedCandidates(candidates, measuredArguments, enrichment),
			measuredArguments,
			node.arguments.map((argument) => argument.value.position),
			{
				position: node.position,
				callee: node.name.position,
				name: callee,
				passed: () =>
					writtenArgumentTypes(
						node.arguments,
						measured ?? typer,
						enrichment,
					),
				canWait: bodyCanWait(scope),
				barrier: completionBarrierIn(scope),
				holesOnly: (index) =>
					holdsOnlyHoles(node.arguments[index], typer, enrichment),
			},
			enrichment,
		)

		enrichment.diagnostics.reportError(
			"No overload accepts these Arguments",
			node.position,
			{
				code: "no-matching-overload",
				labels,
				notes,
				helps,
				...(data === undefined ? {} : { data }),
			},
		)

		return failed
	} else {
		if (!isReportedValue(type)) {
			enrichment.diagnostics.reportError(
				"This Expression is not a Function",
				node.name.position,
				{
					code: "not-a-function",
					labels: [
						primary(
							node.name.position,
							`this is ${withArticle(describeType(type))}`,
						),
					],
					// The parentheses made this a call, so they are what goes.
					// A Method is the other reading, reached with `::`.
					helps:
						type.kind === "Namespace"
							? namespaceCallHelps(
									node,
									type,
									writtenArgumentTypes(
										node.arguments,
										typer,
										enrichment,
									),
									(receiver) =>
										namespacesTargeting(
											getAllNamespacesInScope(
												enrichment,
												null,
											),
											receiver,
										).values(),
									typer.expectedType,
								)
							: [
									"Remove the '()' — the name already reads the value.",
									"Or call a Method on it with '::', which is how a Method is reached.",
								],
				},
			)
		}

		return {
			type: { kind: "Error" },
			conformances: [],
			overloadedMethodIndex: null,
			omittedParameterIndices: [],
			selected: false,
			refusal: null,
		}
	}
}

// Why a lone signature that selection refused does not accept these
// Arguments, for the validator to report. See "Argument refusals" in
// packages/compiler/src/validator/DEVELOPMENT.md.
function signatureRefusal(
	signature: common.BaseFunction,
	args: Array<parser.ArgumentNode>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): common.typed.ArgumentRefusal | null {
	let measured = typerAroundRefusedFunctions(args, typer, enrichment) ?? typer
	let matchables = argumentMatchables(args, measured).map(
		(matchable, index) => ({
			...matchable,
			bindsNothing:
				matchable.bindsNothing ||
				holdsUndecidedSlot(args[index], typer, enrichment),
		}),
	)
	let verdict = matchFreshened(
		createFreshenedInference(signature),
		matchables,
		enrichment,
		true,
	)

	if (verdict.type === "Match") {
		return null
	}

	if (verdict.type === "ArityMismatch") {
		return verdict
	}

	return {
		type: "ArgumentMismatch",
		mismatchedArgumentIndices: verdict.mismatchedArgumentIndices,
		parameterForArgument: verdict.parameterForArgument,
		decided: [...(verdict.decided ?? [])],
	}
}

// A name holding an undecided slot, such as an empty List's, binds no Type
// Parameter. A Function literal is left untyped, as it reads its Parameter.
function holdsUndecidedSlot(
	argument: parser.ArgumentNode,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): boolean {
	return (
		argument.value.nodeType !== "FunctionValue" &&
		typeContainsUnknown(
			typer.enrichedArgumentValue(argument.value, enrichment).type,
		)
	)
}

// The label the standard library gives a fallback Argument, as in
// `firstItem(defaultingTo 0)`. Matched by name alone, so a Program's own
// Namespace following the convention counts too.
const fallbackArgumentLabel = "defaultingTo"
// The Argument a dead fallback would be reported on.
function writtenFallbackArgument(
	args: Array<parser.ArgumentNode>,
): parser.ArgumentNode | undefined {
	return args.find(
		(argument) => argument.name?.content === fallbackArgumentLabel,
	)
}

// Whether the bare call could still come back empty: any Case of the builtin
// `Optional` in the answer. A Module's own `choice Optional` is another Choice.
function answersOptional(type: common.Type): boolean {
	if (type.kind === "Case") {
		return type.choice === "Optional"
	}

	if (type.kind === "Union") {
		return flattenUnionMembers(type).some(
			(member) => member.kind === "Case" && member.choice === "Optional",
		)
	}

	return false
}

// A Type without its outermost refinement. A nested one promises something
// about the items, not that the answer is there.
function withoutRefinement(type: common.Type): common.Type {
	return type.kind === "Refinement" ? type.base : type
}

// Which entry a resolution selected, as one line: Namespace and Overload
// position, one per branch for a dispatched receiver. Two entries can answer
// the same Type and still be different code.
function selectedEntry(
	entries: Array<{
		namespaceName: string
		overloadedMethodIndex: number | null
	}>,
): string {
	return entries
		.map((entry) => `${entry.namespaceName}#${entry.overloadedMethodIndex}`)
		.join("|")
}

// Whether a re-probe keeps the caller's proof or erases it.
type ProofKept = "kept" | "erased"
// What one re-probe answered, and which entry answered it.
type ProbedBareAnswer = {
	type: common.Type
	selected: boolean
	entry: string
}

// What the Invocation answers with the `defaultingTo` Argument struck out, or
// null where that says nothing. See "Dead fallbacks" in DEVELOPMENT.md.
function bareAnswerWithoutFallback(
	writtenEntry: string,
	enrichment: Enrichment,
	probe: (proof: ProofKept, trial: Enrichment) => ProbedBareAnswer,
): common.Type | null {
	// A call inside the re-probe is probed by its own enrichment, whose report
	// stands; see `whatIf`.
	if (enrichment.whatIf) {
		return null
	}

	function ask(proof: ProofKept): {
		result: ProbedBareAnswer
		diagnostics: Diagnostics
	} {
		let trial = enrichment.trial().asWhatIf()
		let reading = proof === "erased" ? trial.erasingProofs() : trial

		return {
			result: probe(proof, reading),
			diagnostics: trial.diagnostics,
		}
	}

	function answersBare(probed: {
		result: ProbedBareAnswer
		diagnostics: Diagnostics
	}): boolean {
		return (
			probed.result.selected &&
			!probed.diagnostics.containsErrors() &&
			!typeContainsError(probed.result.type) &&
			!answersOptional(probed.result.type)
		)
	}

	let bare = ask("kept")

	if (!answersBare(bare) || bare.result.entry === writtenEntry) {
		return null
	}

	if (answersBare(ask("erased"))) {
		return null
	}

	return bare.result.type
}

// Warns about a `defaultingTo` Argument that can never be read. See "Dead
// fallbacks" in DEVELOPMENT.md.
function reportDeadFallback(
	fallback: parser.ArgumentNode,
	bareType: common.Type,
	diagnostics: Diagnostics,
): void {
	// The label is part of the span, since the Help drops it too.
	let position = {
		start: (fallback.name ?? fallback.value).position.start,
		end: fallback.value.position.end,
	}
	let answer = withArticle(describeType(bareType))

	diagnostics.reportWarning(
		`This '${fallbackArgumentLabel}' Argument can never be read`,
		position,
		{
			code: "fallback-never-used",
			labels: [primary(position, "this fallback can never be read")],
			notes: [
				`Without it the call answers ${answer}, which is never empty.`,
			],
			helps: [
				`Drop the '${fallbackArgumentLabel}' Argument; the call already answers ${answer}.`,
			],
			tags: ["unnecessary"],
		},
	)
}

// A `::` call, including a dispatched Union receiver, and a call with its
// Arguments in parentheses ask the same helper.
export function reportDeadFallbackOnMethodInvocation(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	written: ResolvedMethodInvocation,
): void {
	let fallback = writtenFallbackArgument(node.arguments)

	if (fallback === undefined || typeContainsError(written.type)) {
		return
	}

	let bareType = bareAnswerWithoutFallback(
		methodInvocationEntry(written),
		enrichment,
		(proof, trial) => {
			let resolved = resolveMethodInvocation(
				{
					...node,
					arguments: node.arguments.filter(
						(argument) => argument !== fallback,
					),
				},
				// The receiver is the caller's other proof, so the erasing
				// probe widens it to its base.
				proof === "erased" ? withoutRefinement(baseType) : baseType,
				trial,
				typer,
			)

			// A Method Invocation that resolved to nothing answers an Error
			// Type.
			return {
				type: resolved.type,
				selected: resolved.type.kind !== "Error",
				entry: methodInvocationEntry(resolved),
			}
		},
	)

	if (bareType !== null) {
		reportDeadFallback(fallback, bareType, enrichment.diagnostics)
	}
}

// A dispatched Invocation is named by its branches, any other by its one
// Namespace.
function methodInvocationEntry(resolved: ResolvedMethodInvocation): string {
	return selectedEntry(
		resolved.dispatch ?? [
			{
				namespaceName: resolved.namespace.name,
				overloadedMethodIndex: resolved.overloadedMethodIndex,
			},
		],
	)
}

export function reportDeadFallbackOnFunctionInvocation(
	node: parser.FunctionInvocationNode,
	nameType: common.Type,
	enrichment: Enrichment,
	typer: ArgumentTyper,
	resolved: {
		type: common.Type
		selected: boolean
		overloadedMethodIndex: number | null
	},
): void {
	let fallback = writtenFallbackArgument(node.arguments)

	// The written call must have selected something. A lone signature that did
	// not match still answers its return Type, and the validator reports its
	// Arguments.
	if (
		fallback === undefined ||
		!resolved.selected ||
		typeContainsError(resolved.type)
	) {
		return
	}

	// One callee, so the Overload position names the entry. The Arguments are
	// the only proof to erase.
	let bareType = bareAnswerWithoutFallback(
		functionInvocationEntry(resolved.overloadedMethodIndex),
		enrichment,
		(_proof, trial) => {
			let probed = resolveFunctionInvocation(
				{
					...node,
					arguments: node.arguments.filter(
						(argument) => argument !== fallback,
					),
				},
				nameType,
				trial,
				typer,
			)

			return {
				type: probed.type,
				selected: probed.selected,
				entry: functionInvocationEntry(probed.overloadedMethodIndex),
			}
		},
	)

	if (bareType !== null) {
		reportDeadFallback(fallback, bareType, enrichment.diagnostics)
	}
}

function functionInvocationEntry(overloadedMethodIndex: number | null): string {
	return selectedEntry([{ namespaceName: "", overloadedMethodIndex }])
}

// Warns where one written Argument fits both the receiver and what it holds, as
// `nested::is(#Empty)` does on an `Optional<Optional<Integer>>`. See "Two
// nesting levels" in DEVELOPMENT.md.
function reportAmbiguousNestingLevel(
	node: parser.MethodInvocationNode,
	receiverType: common.Type,
	overloads: Array<common.BaseFunction>,
	selected: SelectedOverload,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	enrichment: Enrichment,
	typer: ArgumentTyper,
): void {
	let argument = node.arguments[0]
	let selectedOverload = overloads[selected.index]

	// One unlabelled Argument against an Overload with another entry: the two
	// levels are two readings of one written value.
	if (
		overloads.length < 2 ||
		node.arguments.length !== 1 ||
		argument === undefined ||
		argument.name !== null ||
		selectedOverload === undefined
	) {
		return
	}

	let wholeType = soleArgumentType(selectedOverload, selected.inferred)

	if (wholeType === null) {
		return
	}

	// Asked before any probe. It also keeps this off numeric comparisons, since
	// an Integer holds nothing.
	let held = payloadsByCase(wholeType)

	if (held.length === 0) {
		return
	}

	// The entry must take the receiver's own Type, compared both ways.
	if (
		!matchesType(wholeType, receiverType) ||
		!matchesType(receiverType, wholeType)
	) {
		return
	}

	// The written value must read as some Case's payload. What the Program
	// built is compared, since an Error inside an Argument matches anything.
	// Asked before the loop, whose probes are the cost.
	let writtenType = probedArgumentType(
		matchableArguments,
		wholeType,
		enrichment,
	)

	if (
		writtenType === null ||
		typeContainsError(writtenType) ||
		!held.some(([, payloadType]) => matchesType(payloadType, writtenType))
	) {
		return
	}

	for (let [index, other] of overloads.entries()) {
		if (index === selected.index) {
			continue
		}

		let heldType = probeAcceptedOverload(
			other,
			matchableArguments,
			enrichment,
			node.position,
			typer,
		)

		if (heldType === null) {
			continue
		}

		// The other entry must take a Case's payload, a second level of the
		// value. Every matching Case is named, since each asks a different
		// question.
		let holding = held.filter(
			([, payloadType]) =>
				matchesType(payloadType, heldType) &&
				matchesType(heldType, payloadType),
		)

		if (holding.length === 0) {
			continue
		}

		// And this entry must take exactly the written value.
		if (!matchesType(heldType, writtenType)) {
			continue
		}

		let position = argument.value.position

		enrichment.diagnostics.reportWarning(
			"This Argument fits the receiver and what it holds",
			position,
			{
				code: "ambiguous-nesting-level",
				labels: [
					primary(
						position,
						`read as ${withArticle(describeType(wholeType))} here`,
					),
					secondary(
						node.member.position,
						`this takes ${withArticle(describeType(heldType))} as well`,
					),
				],
				notes: [
					"A call reaches the first entry its Arguments fit, and the entry taking the receiver's own Type is written first — so this asks whether the receiver IS the Argument, not whether it holds it.",
					...(holding.length > 1
						? [
								`${holding.length} Cases of the receiver hold ${withArticle(describeType(heldType))}, and each of them is a different question.`,
							]
						: []),
				],
				helps: [
					...holding.map(
						([caseName]) =>
							`Write '#${caseName}(…)' around the Argument to ask whether the receiver holds it.`,
					),
					`Name it in a Constant annotated '${describeType(wholeType)}' to go on asking about the receiver.`,
				],
				data: {
					kind: "holding-case",
					caseNames: holding.map(([caseName]) => caseName),
				},
			},
		)

		return
	}
}

// The Type of an entry's single non-receiver Parameter, as this call bound it,
// or null. An unsolved Type Parameter is no Type to compare.
function soleArgumentType(
	overload: common.BaseFunction,
	inferred: InferredInvocation,
): common.Type | null {
	let parameter = overload.parameterTypes[1]

	if (
		overload.parameterTypes.length !== 2 ||
		parameter === undefined ||
		inferred.unboundGenerics.length > 0
	) {
		return null
	}

	return applyGenericBindings(parameter.type, inferred.bindings)
}

// What each single-member Case of a Choice holds. A payload-free Case holds
// nothing, and a multi-member one holds a Record rather than a level.
function payloadsByCase(type: common.Type): Array<[string, common.Type]> {
	let members = type.kind === "Union" ? flattenUnionMembers(type) : [type]

	return members.flatMap((member) => {
		if (member.kind !== "Case") {
			return []
		}

		let entries = Object.entries(member.members)
		let only = entries[0]

		return entries.length === 1 && only !== undefined
			? [[member.name, only[1]] as [string, common.Type]]
			: []
	})
}

// How many Overload entries the two-level Warning has probed. A spec reads the
// count to hold the check's cost without a clock.

export const nestingLevelProbes = { count: 0 }
// The Parameter Type another entry would read this call's Argument at, where it
// accepts the call as `selectOverload` would, or null. Probed silently.
function probeAcceptedOverload(
	overload: common.BaseFunction,
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	enrichment: Enrichment,
	position: common.Position,
	typer: ArgumentTyper,
): common.Type | null {
	nestingLevelProbes.count += 1

	let trial = enrichment.trial()
	let probed = probeOverload(
		overload,
		matchableArguments,
		trial,
		position,
		typer,
	)

	// None of these rejections can arise from the shapes that reach here: a
	// payload-free Case's Type never matches a sibling Case's payload. They
	// restate `selectOverload`'s contract, so an entry whose bounds refuse the
	// call is never a second reading.
	if (
		probed === undefined ||
		probed.sawErrorArgument ||
		trial.diagnostics.containsErrors() ||
		containsErrors(probed.diagnostics)
	) {
		return null
	}

	return soleArgumentType(overload, probed.inferred)
}

// What the one written Argument comes to under the Parameter Type the call
// settled on. Held aside, so the Invocation's own reports are not repeated.
function probedArgumentType(
	matchableArguments: Array<MatchableArgument<Enrichment>>,
	expectedType: common.Type,
	enrichment: Enrichment,
): common.Type | null {
	let argument = matchableArguments[1]

	if (argument === undefined) {
		return null
	}

	return argument.getType(
		{
			expectedType,
			bindings: null,
			amongOverloads: argument.amongOverloads,
			probe: argument.probe,
		},
		enrichment.trial(),
	)
}

export function resolveFunctionValueType(
	node: parser.FunctionValueNode,
	enrichment: Enrichment,
): common.FunctionType {
	return resolveFunctionDefinitionType(node.value, enrichment)
}

// What a Function literal's omitted annotations resolved to. `declaredReturn`
// is the return Type its Parameter declared, its Type Parameters left open,
// which a `<-` names members against.
export type LiteralSignature = {
	resolved: common.FunctionType
	declaredReturn: common.Type | null
}

// A literal that leaves an annotation out takes it from an expected Function
// Type: an annotation, a return Type or a Record member. Without one it is
// resolved from its own body, and reports what it lacks. Undefined for a
// literal that writes every annotation.
export function literalSignature(
	node: parser.FunctionDefinitionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): LiteralSignature | undefined {
	if (!needsContext(node)) {
		return undefined
	}

	return {
		resolved: resolveFunctionDefinitionType(node, enrichment, expectedType),
		declaredReturn:
			expectedType?.kind === "Function" ? expectedType.returnType : null,
	}
}

// A literal Argument's signature at the position its call read it at, as its
// match resolved it there. Where the call's finished bindings close what the
// match left open, it is resolved again under them, silently, since the match
// already reported. A callback such as the `step` of `loop` is matched while
// its `Result` is still unbound. See "Argument positions" in DEVELOPMENT.md.
function literalSignatureAt(
	node: parser.FunctionDefinitionNode,
	enrichment: Enrichment,
	position: ArgumentPosition,
	// The resolution the match made at `position`, where it made one.
	resolved: common.FunctionType | undefined,
): LiteralSignature | undefined {
	let { expectedType, bindings, declaredType = null } = position

	// A position that expects no Function decides nothing, so the literal is
	// read on its own and reports where it stands.
	if (expectedType.kind !== "Function") {
		return literalSignature(node, enrichment, null)
	}

	let declaredReturn =
		declaredType?.kind === "Function" ? declaredType.returnType : null
	let decided =
		bindings === null || !mentionsUnsolvedTypeParameter(expectedType)
			? expectedType
			: applyGenericBindings(expectedType, bindings)

	// Still open, so only the body can decide it, as `map`'s `Result` is
	// decided by the literal.
	if (decided === expectedType || mentionsUnsolvedTypeParameter(decided)) {
		return {
			resolved:
				resolved ??
				resolveFunctionDefinitionType(
					node,
					enrichment.trial(),
					expectedType,
				),
			declaredReturn,
		}
	}

	return {
		resolved: resolveFunctionDefinitionType(
			node,
			enrichment.trial(),
			decided,
		),
		declaredReturn,
	}
}

// A written container's Node with the Type its call decided for an empty
// seed's open slots, so the validator's Overload rail agrees. A name keeps its
// Declaration's Type. See "Seeds an Invocation decides" in DEVELOPMENT.md.
function decidedArgumentNode(
	node: common.typed.ExpressionNode,
	position: ArgumentPosition | null,
): common.typed.ExpressionNode {
	if (
		position?.seedsDecided !== true ||
		position.declaredType === undefined
	) {
		return node
	}

	let decided =
		position.bindings === null
			? position.declaredType
			: applyGenericBindings(position.declaredType, position.bindings)

	// A Parameter Type mentioning the call's own unsolved Type Parameters is
	// no decision.
	if (mentionsUnsolvedTypeParameter(decided)) {
		return node
	}

	let type = resolveUnknownSlots(node.type, decided)

	return type === node.type ? node : (decidedLiteralNode(node, type) ?? node)
}

// A position's Parameter Type with the call's bindings substituted. An unbound
// Type Parameter stays, which `mentionsUnsolvedTypeParameter` detects and the
// call reports.
function decidedContext(
	position: Pick<ArgumentPosition, "expectedType" | "bindings">,
): common.Type {
	return position.bindings === null
		? position.expectedType
		: applyGenericBindings(position.expectedType, position.bindings)
}

// Whether the body's last line is a value rather than a `<-`, the usual cause.
// Everything that is no Statement form is an Expression.
function endsInAnUnreturnedValue(
	body: Array<parser.ImplementationNode>,
): boolean {
	let last = body.at(-1)

	if (last === undefined) {
		return false
	}

	switch (last.nodeType) {
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
		case "VariableAssignmentStatement":
		case "NamespaceDefinitionStatement":
		case "ProtocolDeclarationStatement":
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
		case "IfElseStatement":
		case "IfStatement":
		case "ReturnStatement":
		case "FunctionStatement":
		case "OverloadedFunctionStatement":
		case "ExpectStatement":
		case "RequireStatement":
		case "RefutableConstantStatement":
			return false
		default:
			return true
	}
}

// The annotation a literal outside Argument position has to write, spelled from
// its body where it can be. A nested Function, an Unknown or a value already
// reported can not be typed back in, so a schematic stands there. Inside
// another literal's inference the report is dropped, so the body is not read.
function returnTypeHelp(
	node: parser.FunctionDefinitionNode,
	parameterTypes: Array<common.Parameter>,
	enrichment: Enrichment,
): string {
	let inferred = enrichment.inferringReturnType
		? null
		: inferReturnTypeFromBody(node, parameterTypes, enrichment)
	let spelling =
		inferred === null || isReportedValue(inferred)
			? null
			: describeType(inferred)

	return spelling === null ||
		spelling.includes("…") ||
		spelling.includes("Unknown")
		? "Write the return Type after the Parameter list — '-> <Type>', naming what this body's '<-' answers with."
		: `Write the return Type after the Parameter list — '-> ${spelling}', which is what this body answers with.`
}

function resolveContextualReturnType(
	node: parser.FunctionDefinitionNode,
	enrichment: Enrichment,
	parameterTypes: Array<common.Parameter>,
	expectedFunction: common.FunctionType | null,
	// Where a missing `-> Type` is reported, as for a Parameter's annotation.
	reports: Diagnostics,
): common.Type {
	let { scope } = enrichment

	if (node.returnType !== null) {
		return resolveType(node.returnType, enrichment)
	}

	// A Parameter that could not be inferred was already reported.
	if (parameterTypes.some((parameter) => parameter.type.kind === "Error")) {
		return { kind: "Error" }
	}

	// Without an expected signature only the body could say what this returns,
	// which is hard to follow across a Program. Only a literal in Argument
	// position may omit `-> Type`. One passed to a refused call is silent; see
	// `refusedCall`.
	if (expectedFunction === null) {
		if (!enrichment.refusedCall) {
			reports.reportError(
				"This Function must write its return Type",
				node.parameterListPosition,
				{
					code: "missing-return-type",
					labels: [
						primary(
							node.parameterListPosition,
							"no '-> Type' here",
						),
					],
					notes: [
						"A Function literal takes its Types only from a Function Type expected where it stands.",
					],
					// Read once in the Scope the literal stands in.
					helps: [
						returnTypeHelpIn(node, scope.parent ?? scope, () =>
							returnTypeHelp(node, parameterTypes, enrichment),
						),
					],
				},
			)
		}

		return { kind: "Error" }
	}

	// An expected return Type the call has not solved is read off the body, as
	// for `map`'s `Result`. A Type Parameter of an enclosing Namespace or
	// Function is a decision. See "Return Type inference from a body" in
	// DEVELOPMENT.md.
	if (mentionsUnsolvedTypeParameter(expectedFunction.returnType)) {
		let refused = { body: false }
		let inferred = inferReturnTypeFromBody(
			node,
			parameterTypes,
			enrichment,
			refused,
		)

		if (inferred !== null) {
			return inferred
		}

		// A body refused in its own right is answered where it was refused.
		if (refused.body) {
			return { kind: "Error" }
		}

		// The first Parameter, or the empty list of a literal with none.
		let position =
			node.parameters[0]?.position ?? node.parameterListPosition
		let message = "The return Type could not be inferred from the body"
		// A missing `<-` is the usual cause, so the Help names it first. Only
		// `-> {}` fits a body that returns nothing, and any other annotation
		// would move the report to `missing-return`.
		let helps = endsInAnUnreturnedValue(node.body)
			? [
					"Return the value with '<-' — a body whose last line is a value answers with nothing.",
					"Or, where the body is meant to answer nothing, write '-> {}' after its Parameter list.",
				]
			: ["Give the Function an explicit '-> Type'."]

		enrichment.diagnostics.reportError(message, position, {
			code: "uninferable-return-type",
			labels: [
				primary(position, "the body's Type is not determined here"),
			],
			helps,
		})

		return { kind: "Error" }
	}

	return expectedFunction.returnType
}
