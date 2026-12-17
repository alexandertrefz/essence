import type { common, enricher, parser } from "@essence-lang/interfaces"

import { Diagnostics, primary, secondary } from "../diagnostics/index"
import {
	derivedEnumerableNamespaceName,
	enumerableMethodName,
	providedMethodProtocol,
} from "../helpers/conformance"
import {
	barredCompletion,
	choiceIdentity,
	countOf,
	describeType,
	joinBoundNames,
	printSignature,
	recordMismatchEvidence,
	spellChoiceName,
	spellType,
	undecidedSlotAnnotation,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import {
	overloadName,
	parameterInternalName,
	synthesizedName,
} from "../helpers/names"
import { reportPathKeyStep } from "../helpers/pathKeys"
import { patternBase } from "../helpers/patterns"
import { samePosition } from "../helpers/positions"
import {
	admittedPartialType,
	fitsWritten,
	reducedRationalSpelling,
} from "../helpers/predicateEval"
import { spellWrittenBound } from "../helpers/spellWritten"
import { undeclaredMembers } from "../helpers/undeclaredMembers"
import { signaturesOf } from "../printType"
import {
	buildUnion,
	isPartialOf,
	matchesType,
	matchesTypeWithBindings,
} from "../types/algebra"
import {
	distinctRecordOf,
	type DistinctType,
	isDistinct,
	matchedView,
	memberView,
	untestableRefinementIn,
} from "../types/distinct"
import {
	createFreshenedChoiceInference,
	mentionsUnsolvedTypeParameter,
	resolveUnknownSlots,
} from "../types/inference"
import { refinableBaseTag } from "../types/predicates"
import { exposed, exposedNode } from "../types/recursive"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import {
	flattenUnionMembers,
	isReportedValue,
	measuredValue,
	returnedTypeOf,
	typeContainsError,
	typeContainsUnknown,
	typeMentionsGeneric,
	unionMembersKeepingNames,
} from "../types/walks"
import { enrichAssertionStatement, enrichRefutableConstant } from "./assertions"
import {
	checkAssociatedTypeBounds,
	checkAssociatedTypes,
	selfProjections,
} from "./associatedTypes"
import { wrapSingleMemberShorthand } from "./caseShorthand"
import {
	irrefutablePatternBindings,
	payloadFitsCase,
	PayloadReader,
	refuseRefutablePattern,
	resolveCaseValueType,
	selfPathLookup,
	unionArmsOf,
} from "./caseValues"
import { checkedDictionaryType, checkedListType } from "./checkedLiterals"
import {
	checkProtocolConformance,
	resolveConformances,
} from "./conformanceChecks"
import { solveConformance } from "./conformanceSolving"
import { enteringCall } from "./contextualParameters"
import {
	derivedCaseTags,
	derivedEnumerableNamespaceFor,
} from "./derivedConformances"
import { distinctConstructorOf } from "./distinctTypes"
import { Enrichment } from "./enrichment"
import {
	branchScope,
	conditionEvidence,
	alwaysLeaves,
	falseBranchNarrowings,
	Narrowing,
	narrowingsFor,
	scopeShadowing,
	narrowRestOfBlock,
	trueBranchNarrowings,
	writtenReceiver,
} from "./flowNarrowing"
import { asFunctionValueType, asValue } from "./functionValues"
import {
	instantiatingLiteral,
	isInstantiatingLiteral,
	wrappedLabels,
} from "./genericFunctionValues"
import {
	interpolationAnswer,
	reportRedundantInterpolatedToString,
} from "./interpolationReports"
import {
	contextualFunctionTypeOf,
	makeArgumentTyper,
	recordedContextualCaseValueType,
	recordedMemberPathType,
	reportDeadFallbackOnFunctionInvocation,
	reportDeadFallbackOnMethodInvocation,
	resolveFunctionInvocation,
	resolveAgainstExpectedFunction,
	resolveFunctionValueType,
	resolveMethodInvocation,
} from "./invocations"
import { matchAnswerType } from "./matchAnswer"
import { resolveMatcher } from "./matchers"
import {
	alternativeGuards,
	declareHandlerBindings,
	handlerBindings,
	guardScopeOf,
	handlerSelfType,
	namedValuesOf,
	retiredTypes,
	typedAlternatives,
} from "./matchHandlers"
import { refuseMalformedMethodBounds, weaveMethodBounds } from "./methodBounds"
import { valueOf } from "./namespaceValues"
import { reportOrphanConformances } from "./orphanConformances"
import { noteOuterRead, refuseShadowingAfterRead } from "./outerReads"
import { reportDocumentationParameters } from "./parameterDocumentation"
import {
	bindsLastStep,
	refuseBareNames,
	reportBarePathKeys,
} from "./pathKeyShorthand"
import { typePatternBindings } from "./patternBindings"
import { isOneShapeMatch } from "./patternMembers"
import { printedName, printedRead } from "./printed"
import { contextualFunctionTypes, discardingRecordings } from "./probes"
import { parameterUses } from "./protocolArguments"
import {
	incompatibleRestatements,
	protocolMethodBody,
	resolveProtocolDeclarationStatementType,
} from "./protocolDeclarations"
import { type InvokingCall, providedNamespaceMember } from "./providedBodies"
import { typedBodyNamespaceReaches } from "./providedReach"
import { readsEveryEntry, typedBodyReads } from "./providedReads"
import { recordWrittenConstant, refuseReassignment } from "./reassignment"
import {
	insideRefusedCall,
	refusedPosition,
	outsideRefusedCall,
	withCallRefused,
} from "./refusedCalls"
import { carriesRefusedCapture, noteRefusedCapture } from "./refusedCaptures"
import {
	readDroppedEntries,
	readDroppedPathValues,
	refusePathKeys,
} from "./refusedPathKeys"
import { noteCallNamespaces, noteNamespace } from "./resolvedNames"
import {
	combinationTypeOf,
	describeProtocol,
	enclosingNamespaceOf,
	findTypeInScope,
	knownProtocol,
	listItemTypeOf,
	lookupTypeOf,
	type MemberAccessContext,
	methodGenericSplits,
	namespaceNamedByType,
	namespacesDeclaringMethod,
	recordValueTypeOf,
	reportProvidedBodyReaches,
	reportReservedTypeName,
	resolveChoiceDeclarationStatementType,
	resolveFunctionSignatureType,
	resolveIdentifierType,
	resolveMethodLookupNamespacesForReceiverType,
	resolveOverloadedFunctionStatementType,
	resolveSelfType,
	resolveType,
	scopeWithGenerics,
} from "./resolvers"
import { inferringReturnType, unionOfTypes } from "./returnInference"
import {
	bindProtocol,
	bindType,
	bindValue,
	childScope,
	completionBarrierIn,
	completionContextIn,
	expectedReturnTypeIn,
	modulePathOf,
	registerProtocol,
	scopeMap,
} from "./scope"
import { spellingIn } from "./spelling"
import { settleProperty } from "./staticProperties"
import { refuseStoredCapability } from "./storedCapabilities"
import {
	refinementPredicateScope,
	resolveNamespaceDefinitionStatementType,
	resolveTypeAliasStatementType,
	scopeWithNamespaceSelf,
	scopeWithRefinedSelf,
} from "./typeDeclarations"
import {
	conformanceBoundHelps,
	refuseDuplicateTypeParameters,
} from "./typeParameters"
import {
	answersStepOffTypeParameter,
	stepOffValueAdvice,
} from "./typeParameterSteps"
import { markDeclaredValue, reportUndecidedBareCase } from "./undecidedCases"
import { type NameContext } from "./unknownNames"
import { withWrittenTypeArguments } from "./writtenTypeArguments"

// Hoisting resolves each order-independent declaration's Type up front, keyed
// by its Node, and the in-order enrichment reuses it. A Node absent from the
// Map resolves in place and reports its own Diagnostics.
export type HoistedTypes = Map<
	parser.ImplementationNode,
	common.Type | common.ProtocolType
>

// A declaration's head: from its start to the end of the last part that
// describes the declaration itself, before any body. Hover anchors here, so a
// blank line inside a Namespace answers nothing. The part reaching furthest
// wins.
function headPositionOf(
	position: common.Position,
	parts: Array<common.Position | null | undefined>,
): common.Position {
	let end = position.start

	for (let part of parts) {
		if (part == null) {
			continue
		}

		if (
			part.end.line > end.line ||
			(part.end.line === end.line && part.end.column > end.column)
		) {
			end = part.end
		}
	}

	return { start: position.start, end }
}

// A signature's own span, such as `<Item>(a: Integer) -> String`. No
// parser Node covers it: a FunctionValue starts at its `(`, and a
// FunctionDefinition has no Position.
function signatureHeadPositionOf(
	definition: parser.FunctionDefinitionNode,
): common.Position {
	let start = (
		definition.generics[0]?.position ?? definition.parameterListPosition
	).start

	return headPositionOf({ start, end: start }, [
		definition.parameterListPosition,
		definition.returnType?.position,
	])
}

// One parsed Node becomes a list of typed ones. A `require` with a Matcher
// becomes the Constant holding its subject, the assertion, and the Constants
// the Matcher binds. Returning an Array makes every body walk flatMap rather
// than drop any.
export function enrichNode(
	node: parser.ImplementationNode,
	enrichment: Enrichment,
	hoistedTypes?: HoistedTypes,
): Array<common.typed.ImplementationNode> {
	switch (node.nodeType) {
		case "MethodInvocation":
		case "FunctionInvocation":
		case "Combination":
		case "RecordValue":
		case "StringValue":
		case "InterpolatedStringValue":
		case "IntegerValue":
		case "RationalValue":
		case "BooleanValue":
		case "FunctionValue":
		case "ListValue":
		case "DictionaryValue":
		case "Lookup":
		case "MemberPath":
		case "Identifier":
		case "Self":
		case "Match":
		case "Define":
		case "CaseValue":
		case "Start":
		case "Complete":
		case "RefusedValue":
			return [enrichExpression(node, enrichment)]
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
			return [enrichDeclarationStatement(node, enrichment)]
		// The Parser reports `expect-outside-test` for an assertion outside a
		// test, but the Statement is still typed so that Hover over it answers.
		case "ExpectStatement":
		case "RequireStatement":
			return enrichAssertionStatement(node, enrichment)
		case "RefutableConstantStatement":
			return enrichRefutableConstant(node, enrichment)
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
			return [enrichStatement(node, enrichment, hoistedTypes)]
	}
}

// #region Expressions

// `expectedType` is what the surrounding position wants: an annotation, an
// Assignment's target, the declared return Type at a `<-`.
//
// A Function or Method read as a value loses its defaults, because only a
// direct call reaches the callee's frame that fills them in. The callee of an
// Invocation is read through `enrichCalleeExpression` instead.
export function enrichExpression(
	node: parser.ExpressionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.ExpressionNode {
	return asValue(enrichCalleeExpression(node, enrichment, expectedType))
}

// The same Expression read where it is called, the one position where a default
// still applies. `Terminal.describe("…")` and
// `constant describe = Terminal.describe` hold the same Lookup.
function enrichCalleeExpression(
	node: parser.ExpressionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
	// The Invocation that asked for this Expression. Only a Lookup reads it,
	// to tell `names.length()` from `names.length` when the member is missing.
	call: InvokingCall | null = null,
): common.typed.ExpressionNode {
	// A back edge expects, and holds, what a value of it holds. A member, a
	// payload or an item read out of a recursive Type is such a value.
	return exposedNode(
		refuseStoredCapability(
			enrichExpressionShape(
				node,
				enrichment,
				expectedType && exposed(expectedType),
				call,
			),
			enrichment.diagnostics,
		),
	)
}

function enrichExpressionShape(
	node: parser.ExpressionNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
	call: InvokingCall | null,
): common.typed.ExpressionNode {
	let { scope } = enrichment

	switch (node.nodeType) {
		// A call reads its own Arguments' positions; see `enteringCall`.
		case "MethodInvocation":
			return enteringCall(() =>
				enrichMethodInvocation(node, enrichment, expectedType),
			)
		case "FunctionInvocation":
			return enteringCall(() =>
				enrichFunctionInvocation(node, enrichment, expectedType),
			)
		case "Combination":
			return enrichCombination(node, enrichment)
		case "RecordValue":
			return enrichRecordValue(node, enrichment, expectedType)
		case "StringValue":
			return enrichStringValue(node, scope)
		case "InterpolatedStringValue":
			return enrichInterpolatedStringValue(node, enrichment)
		case "IntegerValue":
			return enrichIntegerValue(node, scope)
		case "RationalValue":
			return enrichRationalValue(node, scope)
		case "BooleanValue":
			return enrichBooleanValue(node, scope)
		case "FunctionValue":
			return enrichFunctionValue(node, enrichment, expectedType)
		case "ListValue":
			return enrichListValue(node, enrichment, expectedType)
		case "DictionaryValue":
			return enrichDictionaryValue(node, enrichment, expectedType)
		case "Lookup":
			return call === null &&
				wrappedLabels(node, scope, expectedType) !== null
				? enrichInstantiation(node, enrichment, expectedType)
				: enrichLookup(node, enrichment, call)
		case "MemberPath":
			return enrichMemberPath(node, enrichment, expectedType)
		case "Identifier":
			return call === null &&
				wrappedLabels(node, scope, expectedType) !== null
				? enrichInstantiation(node, enrichment, expectedType)
				: enrichIdentifierExpression(node, enrichment, {
						applied: call !== null,
					})
		case "Self":
			return enrichSelf(node, enrichment)
		case "Match":
			return enrichMatch(node, enrichment, expectedType)
		case "Define":
			return enrichDefine(node, enrichment, expectedType)
		case "CaseValue":
			return enrichCaseValue(node, enrichment, expectedType)
		case "Start":
			return enrichStart(node, enrichment)
		case "Complete":
			return enrichComplete(node, enrichment)
		case "RefusedValue":
			return enrichRefusedValue(node, enrichment)
	}
}

// A value the Parser refused and reported where it was written, such as
// `primes[0]`. The base is still enriched so that rename reaches its names, but
// its Type becomes an Error and its Diagnostics are dropped. Readers stay
// silent on an Error. The base's own reports would be about where the Parser
// cut, such as a label read as the indexed value.
function enrichRefusedValue(
	node: parser.RefusedValueNode,
	enrichment: Enrichment,
): common.typed.RefusedValueNode {
	return {
		nodeType: "RefusedValue",
		base: enrichExpression(node.base, enrichment.trial()),
		position: node.position,
		type: { kind: "Error" },
	}
}

// Whether the position this construction stands in was itself refused. A Case
// then stays silent about which Choice or Type Arguments it means, since the
// real error is reported elsewhere. An unknown Case is still reported.
export function positionWasRefused(expectedType: common.Type | null): boolean {
	return expectedType?.kind === "Error"
}

export function enrichCaseValue(
	node: parser.CaseValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
	// An Argument's readings, which the probes of its call share.
	payload: PayloadReadings = makePayloadReadings(node, enrichment),
): common.typed.CaseValueNode {
	// An Argument's expected Type is the one the Invocation committed for the
	// winning candidate's Parameter, read back here. A refused call's Argument
	// stands in a refused position; see `positionWasRefused`.
	let context =
		expectedType ??
		recordedContextualCaseValueType(node) ??
		refusedPosition()

	// The Case resolves before its payload, so the position's members are what
	// the payload stands in: `Box<Box<Integer>>#Full(Box#Full(1))` reads the
	// inner Type Arguments off the outer. Where the position offers several
	// instantiations, the payload is read silently under each and chooses among
	// them. It decides one only where the position offers none the prefix can
	// write, and the position then refuses it.
	let type = resolveCaseValueType(
		node,
		enrichment,
		context,
		payload.valueUnder,
	)

	if (context !== null) {
		reportUncarriedTypeArgumentDisagreement(
			node,
			type,
			context,
			expectedType === null,
			enrichment,
		)
	}

	let value = payload.commit(type, enrichment)

	if (type.kind === "Case") {
		// The one-member shorthand rewraps first, so `#Done(5)` and `#Done({
		// value = 5 })` bind the Choice's Type Parameters from the same Record.
		if (value !== null) {
			value = wrapSingleMemberShorthand(type, value)
		}

		// Kept before the instantiation drops them, for the undecided report.
		// Set only on the payload path; every other path returns a Case a
		// position decided.
		let choiceGenerics = type.choiceGenerics

		type = instantiateCaseFromPayload(
			type,
			value,
			enrichment,
			node.position,
		)

		if (
			choiceGenerics !== undefined &&
			payloadStandsForCase(type, value) &&
			!positionWasRefused(context)
		) {
			type = reportUndecidedPayloadTypeArguments(
				node,
				type,
				choiceGenerics,
				enrichment,
			)
		}
	}

	return {
		nodeType: "CaseValue",
		// The Choice's name is a Type name, typed by Type-scope lookup, so
		// hovering it describes the Choice's Union.
		choice:
			node.choice === null
				? null
				: {
						nodeType: "Identifier",
						content: node.choice.content,
						position: node.choice.position,
						type: findTypeInScope(
							node.choice.content,
							enrichment.scope,
						) ?? {
							kind: "Error",
						},
					},
		caseName: {
			nodeType: "Identifier",
			content: node.caseName.content,
			position: node.caseName.position,
			type,
		},
		value,
		position: node.position,
		type,
	}
}

// Reports written Type Arguments that disagree with the position where no other
// report can see it. See "Written Type Arguments at a construction" in
// DEVELOPMENT.md.
function reportUncarriedTypeArgumentDisagreement(
	node: parser.CaseValueNode,
	written: common.CaseType | common.ErrorType,
	expectedType: common.Type,
	inArgumentPosition: boolean,
	enrichment: Enrichment,
): void {
	if (node.typeArguments === null || written.kind !== "Case") {
		return
	}

	let writtenArguments = written.typeArguments

	if (writtenArguments === undefined) {
		return
	}

	// An offered instantiation that keeps no Type Arguments is no decision to
	// compare against. Nor is one that mentions a Type Parameter the call has
	// not solved.
	let offered = unionArmsOf(expectedType).flatMap((member) =>
		member.kind === "Case" &&
		member.name === written.name &&
		member.choice === written.choice &&
		member.typeArguments !== undefined &&
		!mentionsUnsolvedTypeParameter(member)
			? [
					member as common.CaseType & {
						typeArguments: Array<common.Type>
					},
				]
			: [],
	)

	if (offered.length === 0) {
		return
	}

	let agrees = offered.some(
		(candidate) =>
			candidate.typeArguments.length === writtenArguments.length &&
			candidate.typeArguments.every((argument, index) =>
				matchesType(argument, writtenArguments[index]),
			),
	)

	if (agrees) {
		return
	}

	// Where the value's own Type does not match, the position reports the
	// mismatch itself.
	if (offered.some((candidate) => matchesType(candidate, written))) {
		let reader = spellingIn(enrichment.scope)
		let spell = (typeArguments: Array<common.Type>) =>
			`${spellChoiceName(written, reader)}<${typeArguments.map((typeArgument) => spellType(typeArgument, reader)).join(", ")}>`

		enrichment.diagnostics.reportError(
			"These Type Arguments are not the ones this position decided",
			node.position,
			{
				code: inArgumentPosition
					? "argument-type-mismatch"
					: "assignment-type-mismatch",
				labels: [
					primary(
						node.position,
						`this is ${spell(writtenArguments)}`,
					),
				],
				notes: [
					`The position decided ${offered
						.map((candidate) => spell(candidate.typeArguments))
						.join(" or ")}.`,
				],
				helps: [
					`Write '${spell(offered[0].typeArguments)}#${node.caseName.content}'.`,
					"Or leave the Type Arguments out, and let the position decide them.",
				],
			},
		)
	}
}

// What a Case expects of its payload: its Record, or on a one-member Case that
// Record or the member's own Type. `null` for a declared Case, whose members
// are the Choice's Type Parameters, and for anything that is no Case.
function expectedPayloadType(caseType: common.Type): common.Type | null {
	if (caseType.kind !== "Case" || caseType.choiceGenerics !== undefined) {
		return null
	}

	let recordShape: common.RecordType = {
		kind: "Record",
		members: caseType.members,
	}
	let memberNames = Object.keys(caseType.members)

	if (memberNames.length !== 1) {
		return recordShape
	}

	return {
		kind: "Union",
		types: [recordShape, exposed(caseType.members[memberNames[0]])],
	}
}

// An Argument that reads its Choice's Type Arguments off its Parameter and so
// binds none of the call's. It is matched after the Arguments that can. See
// "Written Type Arguments at a construction" in DEVELOPMENT.md.
export function bindsNoTypeParameter(argument: parser.ArgumentNode): boolean {
	return (
		argument.value.nodeType === "CaseValue" &&
		argument.value.typeArguments === null &&
		(argument.value.choice !== null || argument.value.value === null)
	)
}

// The payload read once per candidate Case, in a trial held until the commit.
// See "Case construction" in DEVELOPMENT.md.
type PayloadReading = {
	value: common.typed.ExpressionNode
	diagnostics: Diagnostics
}

export type PayloadReadings = {
	typeUnder: (under: common.Type) => common.Type | null
	// The reading, still unreported, for a probe that needs the typed Node.
	// `commit` reports the reading's Diagnostics into the committing
	// Enrichment, and is called once.
	valueUnder: PayloadReader
	commit: (
		under: common.Type,
		enrichment: Enrichment,
	) => common.typed.ExpressionNode | null
}

export function makePayloadReadings(
	node: parser.CaseValueNode,
	enrichment: Enrichment,
): PayloadReadings {
	let readings = new Map<common.Type, PayloadReading>()

	function read(under: common.Type): PayloadReading | null {
		let payload = node.value

		if (payload === null) {
			return null
		}

		let reading = readings.get(under)

		if (reading === undefined) {
			// A Record Literal payload merges into the Case's payload default
			// as an Argument merges into a Parameter's, so it may carry path
			// keys.
			let trial = enrichment.trial()
			let value =
				payload.nodeType === "RecordValue"
					? enrichRecordValue(
							payload,
							trial,
							expectedPayloadType(under),
							{
								mergeable: true,
							},
						)
					: enrichExpression(
							payload,
							trial,
							expectedPayloadType(under),
						)

			reading = { value, diagnostics: trial.diagnostics }

			readings.set(under, reading)
		}

		return reading
	}

	return {
		typeUnder: (under) => read(under)?.value.type ?? null,
		valueUnder: (under) => read(under)?.value ?? null,
		commit: (under, committing) => {
			let reading = read(under)

			if (reading === null) {
				return null
			}

			committing.diagnostics.keep(reading.diagnostics)

			return reading.value
		},
	}
}

// Instantiates a generic Case from its already wrapped payload. See
// "Instantiating a generic Case from its payload" in DEVELOPMENT.md.
export function instantiateCaseFromPayload(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode | null,
	enrichment: Enrichment,
	position: common.Position,
): common.CaseType {
	let choiceGenerics = caseType.choiceGenerics

	if (choiceGenerics === undefined) {
		return caseType
	}

	// Freshened, because the payload may mention a caller Type Parameter
	// spelled like one of the Choice's.
	let { rename, freshNames, context } =
		createFreshenedChoiceInference(choiceGenerics)

	let mentionsGenerics = Object.values(caseType.members).some((member) =>
		choiceGenerics.some((generic) =>
			typeMentionsGeneric(member, generic.name),
		),
	)

	if (value !== null && mentionsGenerics) {
		matchesTypeWithBindings(
			applyGenericBindings(
				{ kind: "Record", members: caseType.members },
				rename,
			),
			value.type,
			context,
		)
	}

	// What the payload bound, under the Choice's names, and what it did not,
	// under its fresh name. `applyGenericBindings` stamps both onto
	// `typeArguments` in declaration order.
	let bindings: GenericBindings = new Map()

	for (let [index, generic] of choiceGenerics.entries()) {
		bindings.set(
			generic.name,
			context.bindings.get(freshNames[index]) ?? {
				kind: "GenericUse",
				name: freshNames[index],
			},
		)
	}

	// The construction checks the Choice's bounds for what its payload bound,
	// since an unannotated `#Full(f)` has no annotation to check them. Only
	// bound Type Parameters are asked, so `Holder#Bare` raises no bound error.
	let boundGenerics = choiceGenerics.filter(
		(_, index) => context.bindings.get(freshNames[index]) !== undefined,
	)

	resolveConformances(boundGenerics, bindings, enrichment, position)

	return applyGenericBindings(caseType, bindings) as common.CaseType
}

// Refuses a payload construction that leaves a Type Argument undecided. See
// "Instantiating a generic Case from its payload" in DEVELOPMENT.md.
function reportUndecidedPayloadTypeArguments(
	node: parser.CaseValueNode,
	caseType: common.CaseType,
	choiceGenerics: Array<common.GenericDeclaration>,
	enrichment: Enrichment,
): common.CaseType | common.ErrorType {
	if (inferringReturnType()) {
		return caseType
	}

	let hasUndecided = choiceGenerics.some((_, index) => {
		let typeArgument = caseType.typeArguments?.[index]

		return (
			typeArgument !== undefined &&
			mentionsUnsolvedTypeParameter(typeArgument)
		)
	})

	if (!hasUndecided) {
		return caseType
	}

	return reportUndecidedBareCase(
		`#${node.caseName.content}(…)`,
		caseType,
		choiceGenerics,
		node,
		true,
		enrichment,
	)
}

// Whether a payload stands for the Case. A missing payload or one of the wrong
// Type is the validator's to report, and an Error payload binds nothing.
function payloadStandsForCase(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode | null,
): boolean {
	if (value === null || typeContainsError(value.type)) {
		return false
	}

	return payloadFitsCase(caseType, value.type, value)
}

function enrichMethodInvocation(
	node: parser.MethodInvocationNode,
	enrichment: Enrichment,
	// Handed to the typer: the position only decides a Type Parameter the
	// Arguments left open. See `decidedSeedBindings`.
	expectedType: common.Type | null = null,
): common.typed.MethodInvocationNode {
	// The receiver is enriched once, with no expected Type. Dispatch reads its
	// Type to find the Namespace, so a construction on a `::` decides its own
	// Type Arguments. `writtenReceiver` adds what a written receiver proves
	// about itself, so Hover over the `4` in `4::squareRoot()` agrees with
	// dispatch.
	let base = writtenReceiver(
		enrichExpression(node.base, enrichment),
		enrichment.scope,
	)
	let typer = makeArgumentTyper(enrichment.scope, expectedType)
	let resolved = resolveMethodInvocation(node, base.type, enrichment, typer)
	let {
		namespace,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
		bindings,
		derivedDescriptor,
		derivedMembers,
		dispatch,
	} = resolved

	reportDeadFallbackOnMethodInvocation(
		node,
		base.type,
		enrichment,
		typer,
		resolved,
	)

	noteCallNamespaces(node, resolved, base.type, enrichment)

	return {
		nodeType: "MethodInvocation",
		base,
		member: {
			name: node.member.content,
			position: node.member.position,
		},
		arguments: withCallRefused(resolved.failed === true, () =>
			node.arguments.map((argument) =>
				typer.enrichArgumentNode(argument, enrichment),
			),
		),
		position: node.position,
		namespace,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
		...recordedBindings(bindings),
		derivedDescriptor,
		derivedMembers,
		dispatch,
	}
}

// A call's solved Type Parameters, kept on its Node only where it has some.
function recordedBindings(bindings: GenericBindings | undefined): {
	bindings?: Record<common.GenericName, common.Type>
} {
	return bindings === undefined || bindings.size === 0
		? {}
		: { bindings: Object.fromEntries(bindings) }
}

function enrichFunctionInvocation(
	node: parser.FunctionInvocationNode,
	enrichment: Enrichment,
	// Read as a Method Invocation's is.
	expectedType: common.Type | null = null,
): common.typed.FunctionInvocationNode {
	// The callee and every Argument are enriched once and reused for the final
	// Node.
	let typer = makeArgumentTyper(enrichment.scope, expectedType)
	let constructor = distinctConstructorOf(node.name, enrichment)
	let callee =
		constructor?.callee ??
		enrichCalleeExpression(node.name, enrichment, null, { node, typer })
	let calleeType = withWrittenTypeArguments(callee.type, node, enrichment)
	let name =
		calleeType === callee.type
			? callee
			: ({ ...callee, type: calleeType } as common.typed.ExpressionNode)
	let {
		type,
		conformances,
		overloadedMethodIndex,
		omittedParameterIndices,
		bindings,
		selected,
		refused,
		refusal,
	} = resolveFunctionInvocation(node, name.type, enrichment, typer)

	reportDeadFallbackOnFunctionInvocation(node, name.type, enrichment, typer, {
		type,
		selected,
		overloadedMethodIndex,
	})

	return {
		nodeType: "FunctionInvocation",
		name,
		// A call answering an Error is no refusal while it selected a candidate.
		// A lone signature says for itself whether it refused its Arguments.
		arguments: withCallRefused(
			refused ?? (type.kind === "Error" && !selected),
			() =>
				node.arguments.map((argument) =>
					typer.enrichArgumentNode(argument, enrichment),
				),
		),
		position: node.position,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
		...recordedBindings(bindings),
		refusal,
		...(constructor === null
			? {}
			: { construction: constructor.construction }),
	}
}

export function enrichCombination(
	node: parser.CombinationNode,
	enrichment: Enrichment,
): common.typed.CombinationNode {
	let lhs = enrichExpression(node.lhs, enrichment)
	// A refined base updates as its base does and answers a Dictionary, because
	// a set key proves nothing the refinement asked. An update proves only that
	// it holds an entry; see `literalValueOf` in `helpers/predicateEval.ts`.
	// A distinct Record updates as its Record does.
	let baseType =
		distinctRecordOf(lhs.type) ??
		(lhs.type.kind === "Refinement" ? lhs.type.base : lhs.type)

	if (baseType.kind === "Dictionary") {
		return enrichDictionaryCombination(node, lhs, baseType, enrichment)
	}

	// Brackets over a Record are reported here and answer the base's Type, so
	// the ordinary reading does not report a second time.
	if (node.brackets === true && baseType.kind === "Record") {
		reportUpdateBrackets(node, lhs, baseType, enrichment.diagnostics)

		return combinationOfWrongBrackets(node, lhs, enrichment)
	}

	let keys =
		node.bare === true && node.rhs.nodeType === "RecordValue"
			? refuseBareNames(node.lhs, node.rhs, enrichment)
			: node.rhs

	if (keys.nodeType === "RecordValue" && hasPathKeys(keys)) {
		reportBarePathKeys(keys, enrichment)

		if (updatableThroughPaths(node.lhs, lhs, enrichment.diagnostics)) {
			return enrichPathCombination(node, lhs, keys, enrichment)
		}

		// The path keys are dropped, so a member called `server.port` does not
		// raise a second Diagnostic. Their values are still read.
		readDroppedPathValues(
			keys.members,
			expectedRecordMembers(baseType),
			enrichment,
		)
		keys = { ...keys, members: withoutPathKeys(keys.members) }
	}

	// The update is read against the updated value's Type. A bare Case
	// resolves, and one arm of a Union-typed member is enough, as at the
	// Declaration.
	let rhs = enrichExpression(keys, enrichment, memberView(lhs.type))

	return {
		nodeType: "Combination",
		lhs,
		rhs,
		position: node.position,
		type: combinationTypeOf(
			lhs.type,
			rhs.type,
			node.lhs.position,
			node.rhs.position,
			enrichment.diagnostics,
			rhs,
		),
	}
}

// `[ages with "kim" = 7]` sets the entries it names, and `[ages with other]`
// merges a whole Dictionary in, the Argument winning on a shared key. Both
// answer the base's Type and are checked against the base's slots. An Unknown
// slot, as after `[=]`, is decided by the update and checks nothing.
function enrichDictionaryCombination(
	node: parser.CombinationNode,
	lhs: common.typed.ExpressionNode,
	baseType: common.DictionaryType,
	enrichment: Enrichment,
): common.typed.CombinationNode {
	if (reportUpdateBrackets(node, lhs, baseType, enrichment.diagnostics)) {
		return combinationOfWrongBrackets(node, lhs, enrichment)
	}

	let declaredKeyType =
		baseType.keyType.kind === "Unknown" ? null : baseType.keyType
	let declaredValueType =
		baseType.valueType.kind === "Unknown" ? null : baseType.valueType

	let rhs =
		node.rhs.nodeType === "DictionaryValue"
			? enrichDictionaryUpdateKeys(
					node.rhs,
					enrichment,
					declaredKeyType,
					declaredValueType,
				)
			: enrichExpression(node.rhs, enrichment, baseType)

	let merged =
		rhs.nodeType === "DictionaryValue"
			? rhs.type
			: reportUnmergeableDictionary(
					node,
					baseType,
					rhs,
					enrichment.diagnostics,
				)

	let type: common.DictionaryType = {
		kind: "Dictionary",
		keyType: declaredKeyType ?? dictionarySlotOf(merged, "keyType"),
		valueType: declaredValueType ?? dictionarySlotOf(merged, "valueType"),
	}

	if (rhs.nodeType === "DictionaryValue") {
		reportUnsettableEntries(
			rhs,
			declaredKeyType,
			declaredValueType,
			lhs,
			enrichment.diagnostics,
		)
	}

	// The witness is the base's, since the emitted `set` compares a written key
	// with the keys the Dictionary already holds. A base without a key Type
	// takes the update's, and an update that decided neither needs none.
	let keyConformance =
		type.keyType.kind === "Unknown"
			? null
			: equatableKeyConformance(type.keyType, enrichment, node.position)

	return {
		nodeType: "Combination",
		lhs,
		rhs,
		position: node.position,
		type,
		...(keyConformance === null ? {} : { keyConformance }),
	}
}

// The key list of an update carries no witness of its own: the base's
// Equatable, recorded on the Combination, compares its keys.
function enrichDictionaryUpdateKeys(
	node: parser.DictionaryValueNode,
	enrichment: Enrichment,
	expectedKeyType: common.Type | null,
	expectedValueType: common.Type | null,
): common.typed.DictionaryValueNode {
	let entries = enrichDictionaryEntries(
		node.entries,
		enrichment,
		expectedKeyType,
		expectedValueType,
	)

	return {
		nodeType: "DictionaryValue",
		entries,
		position: node.position,
		type: {
			kind: "Dictionary",
			keyType: listItemTypeOf(entries.map((entry) => entry.key.type)),
			valueType: listItemTypeOf(entries.map((entry) => entry.value.type)),
		},
		keyConformance: null,
	}
}

function dictionarySlotOf(
	type: common.Type,
	slot: "keyType" | "valueType",
): common.Type {
	return type.kind === "Dictionary" ? type[slot] : { kind: "Unknown" }
}

// Each entry measured against the slot it is written into. The Diagnostic
// points at the half that did not fit, which a Record's `partial-type-mismatch`
// can not.
function reportUnsettableEntries(
	rhs: common.typed.DictionaryValueNode,
	keyType: common.Type | null,
	valueType: common.Type | null,
	lhs: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): void {
	for (let entry of rhs.entries) {
		if (keyType !== null && !fitsWritten(keyType, entry.key)) {
			diagnostics.reportError(
				"This is not a key the Dictionary can hold",
				entry.key.position,
				{
					code: "partial-type-mismatch",
					labels: [
						primary(
							entry.key.position,
							`this is ${withArticle(describeType(entry.key.type))}`,
						),
						secondary(
							lhs.position,
							`this is ${withArticle(describeType(lhs.type))}`,
						),
					],
					notes: [
						"An update may only set keys of the Dictionary's key Type, with the Type it declared for its values.",
					],
				},
			)
		}

		// A Function refused as a value is reported where it is written, so it
		// is a hole here.
		let held = measuredValue(entry.value)

		if (valueType !== null && !fitsWritten(valueType, held)) {
			// The labels name the entry and the Dictionary. A Record value's
			// refusing member goes into the notes rather than a third label.
			let record = recordMismatchEvidence(valueType, held.type, null)

			diagnostics.reportError(
				"This is not a value the Dictionary holds",
				entry.value.position,
				{
					code: "partial-type-mismatch",
					labels: [
						primary(
							entry.value.position,
							`this is ${withArticle(describeType(held.type))}`,
						),
						secondary(
							lhs.position,
							`this is ${withArticle(describeType(lhs.type))}`,
						),
					],
					notes: [
						"An update may only set keys of the Dictionary's key Type, with the Type it declared for its values.",
						...record.notes,
					],
					helps: record.helps,
				},
			)
		}
	}
}

// What is merged in must be a Dictionary the base could hold. Answers the Type
// the merge decided, so a base with Unknown slots takes them from it.
function reportUnmergeableDictionary(
	node: parser.CombinationNode,
	baseType: common.DictionaryType,
	rhs: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): common.Type {
	if (rhs.type.kind === "Error" || matchesType(baseType, rhs.type)) {
		return rhs.type
	}

	diagnostics.reportError(
		"This is not a Dictionary the update can merge in",
		node.rhs.position,
		{
			code: "partial-type-mismatch",
			labels: [
				primary(
					node.rhs.position,
					`this is ${withArticle(describeType(rhs.type))}`,
				),
				secondary(
					node.lhs.position,
					`this is ${withArticle(describeType(baseType))}`,
				),
			],
			notes: [
				"A whole-value update merges one Dictionary into another, so what is merged in has to hold the same key and value Types. The Argument wins on a key both hold.",
			],
			helps: [
				"Write the entries to set instead: '[base with \"key\" = value]'.",
			],
		},
	)

	return { kind: "Error" }
}

// Braces update a Record and brackets a Dictionary. A base that wants the other
// pair is told so rather than reported as a Type mismatch. See "Record and
// Dictionary updates" in DEVELOPMENT.md.
function reportUpdateBrackets(
	node: parser.CombinationNode,
	lhs: common.typed.ExpressionNode,
	baseType: common.Type,
	diagnostics: Diagnostics,
): boolean {
	let wantsBrackets = baseType.kind === "Dictionary"

	if (wantsBrackets === (node.brackets === true)) {
		return false
	}

	diagnostics.reportError(
		wantsBrackets
			? "A Dictionary is updated in brackets"
			: "A Record is updated in braces",
		node.position,
		{
			code: "wrong-update-brackets",
			labels: [
				primary(
					node.position,
					wantsBrackets
						? "this update is written in braces"
						: "this update is written in brackets",
				),
				secondary(
					node.lhs.position,
					`this is ${withArticle(describeType(lhs.type))}`,
				),
			],
			notes: [
				"A Record's keys are the member names it declares, and a Dictionary's are values of its key Type — so the two are written differently and never interchangeably.",
			],
			helps: [
				wantsBrackets
					? "Write the update in brackets: '[base with \"key\" = value]'."
					: "Write the update in braces: '{ base with member = value }'.",
			],
		},
	)

	return true
}

// The update was written in the other pair and already reported. The right side
// is enriched silently for the language server, and the Combination answers the
// base's Type.
function combinationOfWrongBrackets(
	node: parser.CombinationNode,
	lhs: common.typed.ExpressionNode,
	enrichment: Enrichment,
): common.typed.CombinationNode {
	return {
		nodeType: "Combination",
		lhs,
		rhs: enrichExpression(node.rhs, enrichment.trial()),
		position: node.position,
		type: lhs.type,
	}
}

// A braced descend, `server.{ port = 1 }`, is a path key too.
function hasPathKeys(record: parser.RecordValueNode): boolean {
	return Object.values(record.members).some(
		(member) => member.steps !== undefined,
	)
}

function withoutPathKeys(
	members: Record<string, parser.RecordValueMemberNode>,
): Record<string, parser.RecordValueMemberNode> {
	return Object.fromEntries(
		Object.entries(members).filter(
			([, member]) => member.steps === undefined,
		),
	)
}

// The desugar mentions the updated value once per level, so it must be a place.
// A base that is no Record, or an Error, is left to the ordinary reading. See
// "Path keys" in DEVELOPMENT.md.
function updatableThroughPaths(
	node: parser.ExpressionNode,
	lhs: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): boolean {
	if (memberView(lhs.type).kind !== "Record") {
		return false
	}

	if (isPlace(node)) {
		return true
	}

	diagnostics.reportError(
		"A path key updates a value it can name",
		node.position,
		{
			code: "path-on-computed-value",
			labels: [
				primary(node.position, "this is worked out here, not named"),
			],
			notes: [
				"A path reaches into the value one level at a time, so the value is read once for each level it reaches through. A name, '@', or a chain of member reads over one of those reads the same value every time; anything worked out on the spot would be worked out again for each level.",
			],
			helps: [
				"Bind it to a Constant first, and update the Constant.",
				"Or write the nesting out by hand, so the value is worked out once.",
			],
		},
	)

	return false
}

function isPlace(node: parser.ExpressionNode): boolean {
	switch (node.nodeType) {
		case "Identifier":
		case "Self":
			return true
		case "Lookup":
			return isPlace(node.base)
		default:
			return false
	}
}

// Desugars dotted keys into nested updates, one level per shared first step.
// See "Path keys" in DEVELOPMENT.md.
function enrichPathCombination(
	node: parser.CombinationNode,
	lhs: common.typed.ExpressionNode,
	keys: parser.RecordValueNode,
	enrichment: Enrichment,
): common.typed.CombinationNode {
	let rhs = pathUpdate(
		lhs,
		memberView(lhs.type) as common.RecordType,
		pathKeyEntries(keys),
		keys.position,
		enrichment,
	)

	return {
		nodeType: "Combination",
		lhs,
		rhs,
		position: node.position,
		type: combinationTypeOf(
			lhs.type,
			rhs.type,
			node.lhs.position,
			node.rhs.position,
			enrichment.diagnostics,
			rhs,
		),
	}
}

export type PathKeyEntry = {
	// The steps still to walk, the first being the member this level writes.
	// Never empty.
	steps: Array<parser.IdentifierNode>
	member: parser.RecordValueMemberNode
}

function pathKeyEntries(record: parser.RecordValueNode): Array<PathKeyEntry> {
	return Object.values(record.members).map((member) => ({
		steps: member.steps ?? [member.name],
		member,
	}))
}

// What an entry writes one step further in. That is the rest of its path, or
// the member list of its braced descend once the path is used up.
export function stepInto(entry: PathKeyEntry): Array<PathKeyEntry> {
	if (entry.steps.length > 1) {
		return [{ steps: entry.steps.slice(1), member: entry.member }]
	}

	return pathKeyEntries(entry.member.group!)
}

function pathUpdate(
	base: common.typed.ExpressionNode,
	baseType: common.RecordType,
	entries: Array<PathKeyEntry>,
	position: common.Position,
	enrichment: Enrichment,
): common.typed.RecordValueNode {
	let groups = new Map<string, Array<PathKeyEntry>>()

	for (let entry of entries) {
		let group = groups.get(entry.steps[0].content)

		if (group === undefined) {
			groups.set(entry.steps[0].content, [entry])
		} else {
			group.push(entry)
		}
	}

	let members: Record<string, common.typed.ExpressionNode> = {}
	// Where each key of this level was written. The written AST has no Node for
	// it; see `typed.RecordValueNode.memberPositions`.
	let memberPositions: Record<string, common.Position> = {}

	for (let [name, group] of groups) {
		memberPositions[name] = group[0].steps[0].position

		// The Parser already refused a group holding both a whole member and a
		// path into it with `duplicate-member`. The whole member stands on its
		// own.
		let whole = group.find(
			(entry) =>
				entry.steps.length === 1 && entry.member.group === undefined,
		)

		if (whole !== undefined) {
			members[name] = enrichMember(
				whole.member,
				enrichment,
				baseType.members[name] ?? null,
			)

			continue
		}

		let step = group[0].steps[0]
		let stepType = pathKeyStepType(
			step,
			baseType,
			base.position,
			enrichment,
		)

		if (stepType.kind !== "Record") {
			readDroppedEntries(group.flatMap(stepInto), null, enrichment)

			continue
		}

		let lookup: common.typed.LookupNode = {
			nodeType: "Lookup",
			base: clonePlace(base),
			member: {
				nodeType: "Identifier",
				content: step.content,
				position: step.position,
				type: stepType,
			},
			position: step.position,
			type: stepType,
		}
		let inner = pathUpdate(
			lookup,
			stepType,
			group.flatMap(stepInto),
			groupPosition(group),
			enrichment,
		)

		members[name] = {
			nodeType: "Combination",
			lhs: lookup,
			rhs: inner,
			position: inner.position,
			type: combinationTypeOf(
				stepType,
				inner.type,
				step.position,
				inner.position,
				enrichment.diagnostics,
				inner,
			),
		}
	}

	let memberTypes: Record<string, common.Type> = {}

	for (let [name, member] of Object.entries(members)) {
		memberTypes[name] = member.type
	}

	return {
		nodeType: "RecordValue",
		members,
		position,
		type: recordValueTypeOf(
			null,
			memberTypes,
			null,
			enrichment.diagnostics,
		),
		declaredType: null,
		memberPositions,
	}
}

// A step a path key reaches through must be a Record. A Case is not updated,
// since rebuilding one is a construction. Silent on an Error.
function pathKeyStepType(
	step: parser.IdentifierNode,
	baseType: common.RecordType,
	basePosition: common.Position,
	enrichment: Enrichment,
): common.Type {
	let stepType = lookupTypeOf(
		baseType,
		step.content,
		{
			member: step.position,
			base: basePosition,
		},
		enrichment,
	)

	if (stepType.kind === "Record" || stepType.kind === "Error") {
		return stepType
	}

	reportPathKeyStep(
		step.position,
		step.content,
		stepType,
		enrichment.diagnostics,
	)

	return { kind: "Error" }
}

// The span of one level's keys, starting after the step that opened the level
// so two labels never share a span. `server.port = 1` gives `port = 1`, and
// `server.{ port = 1 }` gives the braces.
function groupPosition(group: Array<PathKeyEntry>): common.Position {
	let first = group[0]
	let last = group[group.length - 1].member

	return {
		start: (first.steps[1] ?? first.member.group!).position.start,
		end: (last.value ?? last.group!).position.end,
	}
}

// The same place as a Node of its own, so the optimiser never rewrites one Node
// in several places.
function clonePlace(
	node: common.typed.ExpressionNode,
): common.typed.ExpressionNode {
	if (node.nodeType !== "Lookup") {
		return { ...node }
	}

	return { ...node, base: clonePlace(node.base), member: { ...node.member } }
}

// The Scope a Method's Parameter list and body are read in. It holds the
// Method's Type Parameters as opaque uses, then `@` bound to the receiver or
// refused. A native Method's defaults are read in the same Scope.
function methodScope(
	generics: Array<parser.GenericDeclarationNode>,
	enrichment: Enrichment,
	selfType: common.Type | null,
	isStatic: boolean,
): enricher.Scope {
	let newScope = scopeWithGenerics(generics, enrichment)

	if (isStatic) {
		// A static Method is emitted without the `_self` Parameter `@` lowers
		// to. The mark refuses `@`, rather than letting the Namespace's `@`
		// answer.
		newScope.isStaticMethodBody = true
	} else if (selfType !== null) {
		declareVariableInScope(
			"@",
			shadowSelfTypeGenerics(selfType, generics, newScope),
			enrichment.within(newScope),
			"constant",
		)
	}

	return newScope
}

export function enrichMethodFunctionDefinition(
	method: parser.FunctionValueNode,
	enrichment: Enrichment,
	selfType: common.Type | null,
	// The Method's resolved signature, so the annotations resolve once.
	signature: common.FunctionType,
	// Constrained Namespace Type Parameters of a conditional conformance's
	// fulfilling Method. They are bounded in the body Scope and lead the typed
	// Generics, so their hidden conformance Parameters are emitted first.
	injectedGenerics: Array<common.typed.GenericDeclarationNode> = [],
	// A static Method has no receiver, and its body Scope stops `@` resolution.
	isStatic: boolean = false,
	// The Method a bound report names; see `Scope.methodName`.
	methodName: string | null = null,
): common.typed.FunctionDefinitionNode {
	// `scope` and `selfType` already carry any injected bounds. The Method's
	// own Type Parameters are registered as GenericUses for its signature and
	// body.
	let newScope = methodScope(
		method.value.generics,
		enrichment,
		selfType,
		isStatic,
	)

	if (methodName !== null) {
		newScope.methodName = methodName
	}

	// Set before the body so a bare Case after `<-` resolves against the
	// declared return Type.
	let returnType = signature.returnType
	let completing = method.value.completing === true

	newScope.expectedReturnType = returnedTypeOf(returnType, completing)

	// A default suspends nothing, as in `enrichFunctionDefinition`.
	newScope.completing = null
	newScope.completingBarrier = "parameter-default"

	let parameters = enrichParameterList(
		method.value.parameters,
		enrichment.within(newScope),
		signature.parameterTypes,
	)

	newScope.completing = completing ? returnType : null
	delete newScope.completingBarrier

	return {
		nodeType: "FunctionDefinition",
		generics: [
			...injectedGenerics,
			...method.value.generics.map((generic) =>
				enrichGenericDeclarationNode(generic, enrichment),
			),
		],
		parameters,
		body: method.value.body.flatMap((node) =>
			enrichNode(node, enrichment.within(newScope)),
		),
		returnType,
		// A Method always writes its annotations; only a Function literal may
		// omit them.
		inferredReturnType: null,
		parameterListPosition: method.value.parameterListPosition,
		headPosition: signatureHeadPositionOf(method.value),
		...(completing ? { completing: true as const } : {}),
	}
}

// A Method's Type Parameter shadows a Namespace's of the same name, as in
// `List.sorted<ItemType is Comparable>`. `@` must then carry the Method's
// bounded Type Parameter so the body can call through the bound.
// `withInjectedBounds` does the same for injected Namespace Type Parameters.
function shadowSelfTypeGenerics(
	selfType: common.Type,
	generics: Array<parser.GenericDeclarationNode>,
	scope: enricher.Scope,
): common.Type {
	if (generics.length === 0) {
		return selfType
	}

	// Read from the Scope the Method's Type Parameters were registered in, so
	// `@` and the Parameter Types share one object.
	let bindings: GenericBindings = new Map(
		generics.flatMap((generic) => {
			let shadowing = scope.types[generic.name.content]

			return shadowing === undefined
				? []
				: [[generic.name.content, shadowing] as const]
		}),
	)

	return applyGenericBindings(selfType, bindings)
}

function enrichGenericDeclarationNode(
	node: parser.GenericDeclarationNode,
	enrichment: Enrichment,
): common.typed.GenericDeclarationNode {
	return {
		nodeType: "GenericDeclaration",
		defaultType: node.defaultType
			? resolveType(node.defaultType, enrichment)
			: null,
		name: node.name.content,
		inferred: node.inferred,
		constraint:
			node.bounds.length === 0
				? null
				: joinBoundNames(node.bounds.map(spellWrittenBound)),
		position: node.position,
	}
}

function enrichFunctionDefinition(
	node: parser.FunctionDefinitionNode,
	enrichment: Enrichment,
): common.typed.FunctionDefinitionNode {
	refuseDuplicateTypeParameters(node.generics, enrichment.diagnostics)

	// Declared Type Parameters are opaque GenericUses in the body; each call
	// site binds them through inference.
	let newScope = scopeWithGenerics(node.generics, enrichment)

	// A literal that omitted its annotations was resolved against the expected
	// signature during overload matching. The expected Type is gone here, so it
	// is read back.
	let contextualType = contextualFunctionTypeOf(node, enrichment)

	// Resolved before the body so a bare Case after `<-` resolves against the
	// declared return Type.
	let returnType =
		contextualType?.returnType ??
		(node.returnType === null
			? { kind: "Error" as const }
			: resolveType(node.returnType, enrichment.within(newScope)))

	let completing = node.completing === true

	newScope.expectedReturnType = returnedTypeOf(returnType, completing)

	// A default suspends nothing: the emitted Function fills it in outside the
	// async closure of a completing body. The barrier stands while the
	// Parameters are read.
	newScope.completing = null
	newScope.completingBarrier = "parameter-default"

	let parameters = enrichParameterList(
		node.parameters,
		enrichment.within(newScope),
		contextualType?.parameterTypes,
	)

	newScope.completing = completing ? returnType : null
	delete newScope.completingBarrier

	return {
		nodeType: "FunctionDefinition",
		parameters,
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, enrichment),
		),
		// A body stands in no Argument; see `callRefused`.
		body: outsideRefusedCall(() =>
			node.body.flatMap((node) =>
				enrichNode(node, enrichment.within(newScope)),
			),
		),
		returnType,
		inferredReturnType: node.returnType === null ? returnType : null,
		...declaredReturnShape(node),
		parameterListPosition: node.parameterListPosition,
		headPosition: signatureHeadPositionOf(node),
		...(completing ? { completing: true as const } : {}),
	}
}

// The return Type the expected signature declared for an omitted one, its
// Type Parameters left open, which a `<-` names members against.
function declaredReturnShape(node: parser.FunctionDefinitionNode): {
	returnShape?: common.Type
} {
	let shape = contextualFunctionTypes.lookup(node)?.declaredReturn ?? null

	return node.returnType === null && shape !== null
		? { returnShape: shape }
		: {}
}

// A Scope where the injected Namespace Type Parameters carry their `where`
// bounds, with the matching `selfType`. A fulfilling Method then resolves
// Protocol Methods on `Item` and on the members of `@`.
function withInjectedBounds(
	scope: enricher.Scope,
	selfType: common.Type | null,
	injectedGenerics: Array<common.typed.GenericDeclarationNode>,
	// The Method's `<…>` as written, whose bounds on the Namespace's Type
	// Parameters a bound report may add to.
	written: Array<parser.GenericDeclarationNode>,
): { scope: enricher.Scope; selfType: common.Type | null } {
	if (injectedGenerics.length === 0) {
		return { scope, selfType }
	}

	let boundedUses = injectedGenerics.map(
		(generic): common.GenericUse => ({
			kind: "GenericUse",
			name: generic.name,
			...(generic.constraint !== null
				? { constraint: generic.constraint }
				: {}),
		}),
	)

	// `namespaceDeclaringGeneric` asks only the Scope that declares a name.
	// INVARIANT: a Scope declaring one of a Namespace's Type Parameters carries
	// the Namespace.
	let enclosing = enclosingNamespaceOf(scope)
	let boundedScope = childScope(scope, {
		types: Object.fromEntries(boundedUses.map((use) => [use.name, use])),
		...(enclosing === null ? {} : { namespace: enclosing }),
	})

	boundedScope.methodBounds = new Set(
		written
			.filter((generic) => generic.bounds.length > 0)
			.map((generic) => generic.name.content),
	)

	let bindings = new Map(boundedUses.map((use) => [use.name, use]))

	return {
		scope: boundedScope,
		selfType:
			selfType === null ? null : applyGenericBindings(selfType, bindings),
	}
}

// One form of a Method without the `<…>` entries that bound the Namespace's own
// Type Parameters. `withInjectedBounds` brings those in already bounded. Left
// in, the name would be declared twice and two witness Parameters emitted.
function methodWithOwnGenerics(
	method: parser.FunctionValueNode,
	own: Array<parser.GenericDeclarationNode>,
): parser.FunctionValueNode {
	return own.length === method.value.generics.length
		? method
		: { ...method, value: { ...method.value, generics: own } }
}

function enrichMethodFunctionValue(
	node: parser.SimpleMethod | parser.StaticMethod,
	enrichment: Enrichment,
	selfType: common.Type | null,
	injectedGenerics: Array<common.typed.GenericDeclarationNode> = [],
	own: Array<parser.GenericDeclarationNode> = node.method.value.generics,
): common.typed.FunctionValueNode {
	let bounded = withInjectedBounds(
		enrichment.scope,
		selfType,
		injectedGenerics,
		node.method.value.generics,
	)
	let method = methodWithOwnGenerics(node.method, own)

	// The signature is resolved once and seeds the body enrichment.
	let type = resolveFunctionValueType(
		method,
		enrichment.within(bounded.scope),
	)

	return {
		nodeType: "FunctionValue",
		value: enrichMethodFunctionDefinition(
			method,
			enrichment.within(bounded.scope),
			bounded.selfType,
			type,
			injectedGenerics,
			// Read off the Node, so a call site can not enrich a static Method
			// as an instance one. Its `selfType` is still the target Type,
			// which its signature may name.
			node.nodeType === "StaticMethod",
			node.name.content,
		),
		position: node.method.position,
		type,
	}
}

function enrichMethodsFunctionValue(
	node: parser.OverloadedMethod | parser.OverloadedStaticMethod,
	enrichment: Enrichment,
	selfType: common.Type | null,
	// One list per Overload, matching the Overload's own entry in the resolved
	// Method Type.
	injectedGenerics: Array<Array<common.typed.GenericDeclarationNode>> = [],
	// One list per Overload, since a per-Method bound is written on one form's
	// `<…>`.
	ownGenerics: Array<Array<parser.GenericDeclarationNode>> = [],
): Array<common.typed.FunctionValueNode> {
	let results: Array<common.typed.FunctionValueNode> = []

	for (let [index, entry] of Object.values(node.methods).entries()) {
		let injected = injectedGenerics[index] ?? []
		let bounded = withInjectedBounds(
			enrichment.scope,
			selfType,
			injected,
			entry.value.generics,
		)
		let method = methodWithOwnGenerics(
			entry,
			ownGenerics[index] ?? entry.value.generics,
		)
		let type = resolveFunctionValueType(
			method,
			enrichment.within(bounded.scope),
		)

		results.push({
			nodeType: "FunctionValue",
			value: enrichMethodFunctionDefinition(
				method,
				enrichment.within(bounded.scope),
				bounded.selfType,
				type,
				injected,
				node.nodeType === "OverloadedStaticMethod",
				node.name.content,
			),
			position: method.position,
			type,
		})
	}

	return results
}

export function enrichRecordValue(
	node: parser.RecordValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
	// Set where the Literal merges into a default: an Argument for a Record
	// Parameter, or a Case payload. Only there may it carry path keys. See
	// "Path keys" in DEVELOPMENT.md.
	{ mergeable = false }: { mergeable?: boolean } = {},
): common.typed.RecordValueNode {
	// The annotation is resolved once and handed to the core, the one place
	// that reports `record-annotation-not-record`.
	let resolvedAnnotation =
		node.type !== null ? resolveType(node.type, enrichment) : null

	// A member's expected Type comes from the Literal's own annotation first,
	// then from the surrounding position.
	let expectedMembers = expectedRecordMembers(
		resolvedAnnotation ?? expectedType,
	)

	if (hasPathKeys(node) && mergeable) {
		reportBarePathKeys(node, enrichment)
	}

	let level =
		hasPathKeys(node) && mergeable
			? mergedLevel(pathKeyEntries(node), enrichment, expectedMembers)
			: {
					members: enrichMembers(
						hasPathKeys(node)
							? refusePathKeys(
									node.members,
									enrichment,
									expectedMembers,
								)
							: node.members,
						enrichment,
						expectedMembers,
					),
					memberPositions: undefined,
				}

	let memberTypes: Record<string, common.Type> = {}

	for (let [memberKey, memberValue] of Object.entries(level.members)) {
		memberTypes[memberKey] = memberValue.type
	}

	return {
		nodeType: "RecordValue",
		members: level.members,
		position: node.position,
		// Where each key of a merged Literal was written, so a Diagnostic about
		// a path can underline its step. Absent on a Literal without path keys.
		...(level.memberPositions === undefined
			? {}
			: { memberPositions: level.memberPositions }),
		type: recordValueTypeOf(
			resolvedAnnotation,
			memberTypes,
			node.type?.position ?? null,
			enrichment.diagnostics,
		),
		// Only a Record annotation is a declared Type.
		declaredType:
			resolvedAnnotation !== null && resolvedAnnotation.kind === "Record"
				? resolvedAnnotation
				: null,
	}
}

// One level of a merged Literal, with its path keys written out as nested
// partial Records. See "Path keys" in DEVELOPMENT.md.
function mergedLevel(
	entries: Array<PathKeyEntry>,
	enrichment: Enrichment,
	expectedMembers: Record<string, common.Type> | null,
): {
	members: Record<string, common.typed.ExpressionNode>
	memberPositions: Record<string, common.Position>
} {
	let groups = new Map<string, Array<PathKeyEntry>>()

	for (let entry of entries) {
		let group = groups.get(entry.steps[0].content)

		if (group === undefined) {
			groups.set(entry.steps[0].content, [entry])
		} else {
			group.push(entry)
		}
	}

	let members: Record<string, common.typed.ExpressionNode> = {}
	let memberPositions: Record<string, common.Position> = {}

	for (let [name, group] of groups) {
		memberPositions[name] = group[0].steps[0].position

		// The Parser already refused a group holding both a whole member and a
		// path into it with `duplicate-member`. The whole member stands on its
		// own.
		let whole = group.find(
			(entry) =>
				entry.steps.length === 1 && entry.member.group === undefined,
		)

		if (whole !== undefined) {
			members[name] = enrichMember(
				whole.member,
				enrichment,
				expectedMembers?.[name] ?? null,
			)

			continue
		}

		let inner = mergedLevel(
			group.flatMap(stepInto),
			enrichment,
			expectedRecordMembers(expectedMembers?.[name] ?? null),
		)
		let innerTypes: Record<string, common.Type> = {}

		for (let [innerKey, innerValue] of Object.entries(inner.members)) {
			innerTypes[innerKey] = innerValue.type
		}

		members[name] = {
			nodeType: "RecordValue",
			members: inner.members,
			position: groupPosition(group),
			type: { kind: "Record", members: innerTypes },
			declaredType: null,
			memberPositions: inner.memberPositions,
			merged: true,
		}
	}

	return { members, memberPositions }
}

function enrichStringValue(
	node: parser.StringValueNode,
	_scope: enricher.Scope,
): common.typed.StringValueNode {
	return {
		nodeType: "StringValue",
		value: node.value,
		position: node.position,
		type: { kind: "String" },
	}
}

// A hole prints through its value's `toString`, so its Type must be
// `Printable`, solved as a bounded Method's items are. Otherwise it reports
// `interpolation-not-printable`, and a placeholder witness keeps enriching.
function enrichInterpolatedStringValue(
	node: parser.InterpolatedStringValueNode,
	enrichment: Enrichment,
): common.typed.InterpolatedStringValueNode {
	let segments: Array<common.typed.InterpolationSegmentNode> =
		node.segments.map((segment) => {
			if (segment.kind === "text") {
				return segment
			}

			// A hole holding only a name may not be meant as a hole, as in
			// `"use { and } carefully"`, so an undeclared name there is
			// answered differently.
			let expression =
				segment.expression.nodeType === "Identifier"
					? enrichIdentifierExpression(
							segment.expression,
							enrichment,
							{
								inStringHole: true,
							},
						)
					: enrichExpression(segment.expression, enrichment)

			reportRedundantInterpolatedToString(expression, enrichment)

			let solved = solveConformance(
				expression.type,
				"Printable",
				enrichment,
				expression.position,
			)

			if (!solved.ok) {
				// An empty chain was already reported, as in
				// `resolveConformances`.
				if (solved.chain.length > 0) {
					let answer = interpolationAnswer(
						expression.type,
						enrichment.scope,
					)

					enrichment.diagnostics.reportError(
						`${describeType(expression.type)} can not be interpolated into a String`,
						expression.position,
						{
							code: "interpolation-not-printable",
							labels: [
								primary(
									expression.position,
									`this is ${describeType(expression.type)}, which is not Printable`,
								),
							],
							notes: [...solved.chain, ...answer.notes],
							helps: answer.helps,
							...(answer.data === undefined
								? {}
								: { data: answer.data }),
						},
					)
				}

				return {
					kind: "expression",
					expression,
					conformance: {
						genericName: "$interpolation",
						protocolName: "Printable",
						source: { kind: "parameter", name: "$interpolation" },
					},
				}
			}

			return {
				kind: "expression",
				expression,
				conformance: {
					genericName: "$interpolation",
					protocolName: "Printable",
					source: solved.source,
				},
			}
		})

	return {
		nodeType: "InterpolatedStringValue",
		segments,
		position: node.position,
		type: { kind: "String" },
	}
}

function enrichIntegerValue(
	node: parser.IntegerValueNode,
	_scope: enricher.Scope,
): common.typed.IntegerValueNode {
	return {
		nodeType: "IntegerValue",
		value: node.value,
		position: node.position,
		type: { kind: "Integer" },
	}
}

function enrichRationalValue(
	node: parser.RationalValueNode,
	_scope: enricher.Scope,
): common.typed.RationalValueNode {
	return {
		nodeType: "RationalValue",
		numerator: node.numerator,
		denominator: node.denominator,
		position: node.position,
		type: { kind: "Rational" },
	}
}

function enrichBooleanValue(
	node: parser.BooleanValueNode,
	_scope: enricher.Scope,
): common.typed.BooleanValueNode {
	return {
		nodeType: "BooleanValue",
		value: node.value,
		position: node.position,
		type: { kind: "Boolean" },
	}
}

// A generic, lazy or overloaded Function named at a Function Type. See
// "Functions as values at a Function Type" in DEVELOPMENT.md.
function enrichInstantiation(
	node: parser.IdentifierNode | parser.LookupNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): common.typed.FunctionValueNode {
	return enrichFunctionValue(
		instantiatingLiteral(
			node,
			wrappedLabels(node, enrichment.scope, expectedType)!,
		),
		enrichment,
		expectedType,
	)
}

function enrichFunctionValue(
	node: parser.FunctionValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.FunctionValueNode {
	resolveAgainstExpectedFunction(node, enrichment, expectedType)
	captureBoundaries.push(enrichment.scope)

	try {
		return {
			nodeType: "FunctionValue",
			value: enrichFunctionDefinition(node.value, enrichment),
			position: node.position,
			type: asFunctionValueType(
				resolveFunctionValueType(node, enrichment),
			) as common.FunctionType,
			...(isInstantiatingLiteral(node.value)
				? { instantiation: true as const }
				: {}),
		}
	} finally {
		captureBoundaries.pop()
	}
}

// The Scopes of the Function literals being enriched, innermost last. A name
// resolving at or above one is captured, and the body is checked once against
// the Type the captured name has now.
let captureBoundaries: Array<enricher.Scope> = []

// Whether `declaringScope` is the innermost literal's Scope or an ancestor of
// it. The literal's own Parameters and locals live below the boundary and are
// no captures.
function isCapturedFrom(
	boundary: enricher.Scope,
	declaringScope: enricher.Scope,
): boolean {
	let searchScope: enricher.Scope | null = boundary

	while (searchScope !== null) {
		if (searchScope === declaringScope) {
			return true
		}

		searchScope = searchScope.parent
	}

	return false
}

// A capture of an undecided Type, such as a `List<Unknown>` from `[]`, is
// refused. The body was checked against a Type that fits every List, and a
// later assignment can not make that check true.
function reportUninferableCapture(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	type: common.Type,
): void {
	let boundary = captureBoundaries[captureBoundaries.length - 1]

	if (boundary === undefined || !typeContainsUnknown(type)) {
		return
	}

	let declaringScope = findDeclaringScope(node.content, enrichment.scope)

	if (declaringScope === null || !isCapturedFrom(boundary, declaringScope)) {
		return
	}

	let declarationPosition = declaringScope.declarations[node.content] ?? null
	// A Dictionary has two slots rather than an item Type. The Help's
	// annotation is the captured Type with its blanks filled where they stand,
	// under the Declaration's own keyword.
	let annotation = undecidedSlotAnnotation(
		type,
		declaringScope.constants.has(node.content) ? "constant" : "variable",
		node.content,
	)
	let dictionary = annotation.container === "Dictionary"

	enrichment.diagnostics.reportError(
		dictionary
			? `'${node.content}' is captured before its key and value Types are decided`
			: `'${node.content}' is captured before its item Type is decided`,
		node.position,
		{
			code: "uninferable-item-type",
			labels: [
				primary(
					node.position,
					`captured here as ${withArticle(describeType(type))}`,
				),
				...(declarationPosition === null
					? []
					: [
							secondary(
								declarationPosition,
								"declared with nothing to say what it holds",
							),
						]),
			],
			notes: [
				dictionary
					? "An empty Dictionary Literal leaves its key and value Types unknown until an assignment decides them, and this Function was checked before that happened."
					: "An empty List Literal leaves its item Type unknown until an assignment decides it, and this Function was checked before that happened.",
			],
			// The printed Type is made up, since nothing decided the blank, so
			// the Help says it is an example.
			helps: [
				`Annotate the declaration — '${annotation.annotation}', for instance — so the Function is checked against the ${dictionary ? "Types" : "Type"} it will hold.`,
			],
		},
	)

	capturesReportedUndecided.add(node)
	noteRefusedCapture(type)
}

// Captures already refused for an undecided Type. The call around one has an
// undecided receiver, so its unbound Type Parameters are not reported again.
export let capturesReportedUndecided = new WeakSet<parser.IdentifierNode>()

function enrichListValue(
	node: parser.ListValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.ListValueNode {
	// The items are read under the expected List's item Type, so `constant
	// items: List<Box<Integer>> = [Box#Empty]` decides the Case as an
	// annotation would.
	let expectedItemType = expectedListItemType(expectedType)

	let values = node.values.map((expr) =>
		enrichExpression(expr, enrichment, expectedItemType),
	)

	return {
		nodeType: "ListValue",
		values,
		position: node.position,
		type: checkedListType(expectedType, values),
	}
}

// `["alex" = 39, "sam" = 25]` and `[=]`. Each slot is decided as a List's item
// Type is, and is Unknown where nothing was written. A Dictionary compares its
// keys, so a literal with entries carries an Equatable witness for the
// construction.
function enrichDictionaryValue(
	node: parser.DictionaryValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.DictionaryValueNode {
	let expected = expectedDictionarySlots(expectedType)
	let entries = enrichDictionaryEntries(
		node.entries,
		enrichment,
		expected?.keyType ?? null,
		expected?.valueType ?? null,
	)
	let type = checkedDictionaryType(expectedType, entries)

	return {
		nodeType: "DictionaryValue",
		entries,
		position: node.position,
		type,
		// The empty Dictionary has an Unknown key Type and no key to compare,
		// so it asks for no witness.
		keyConformance:
			entries.length === 0
				? null
				: equatableKeyConformance(
						type.keyType,
						enrichment,
						node.position,
					),
	}
}

// One bracket list's entries, enriched and checked for a key written twice.
// Shared by the literal and by the key list of an update.
function enrichDictionaryEntries(
	entries: Array<parser.DictionaryEntryNode>,
	enrichment: Enrichment,
	expectedKeyType: common.Type | null,
	expectedValueType: common.Type | null,
): Array<common.typed.DictionaryEntryNode> {
	// Each half is read under the expected slot, so a bare `#Red` resolves
	// under a `Dictionary<Suit, Integer>` as under a `List<Suit>`.
	let enriched = entries.map((entry) => ({
		key: enrichExpression(entry.key, enrichment, expectedKeyType),
		value: enrichExpression(entry.value, enrichment, expectedValueType),
		position: entry.position,
	}))

	reportDuplicateKeys(enriched, enrichment.diagnostics)

	return enriched
}

// The key and value Types an expected Type wants, unwrapping a Union as
// `expectedListItemType` does. `null` where no arm is a Dictionary.
function expectedDictionarySlots(
	expectedType: common.Type | null,
): { keyType: common.Type; valueType: common.Type } | null {
	if (expectedType === null) {
		return null
	}

	let dictionaries = unionArmsOf(expectedType).flatMap((member) =>
		member.kind === "Dictionary" ? [member] : [],
	)

	if (dictionaries.length === 0) {
		return null
	}

	return {
		keyType: buildUnion(
			dictionaries.map((dictionary) => dictionary.keyType),
		),
		valueType: buildUnion(
			dictionaries.map((dictionary) => dictionary.valueType),
		),
	}
}

// The Equatable witness a construction compares its keys through. It resolves
// as the bound of `Dictionary.of` does, so both refuse a key Type in the same
// words. `null` where the bound went unsatisfied and was reported.
export function equatableKeyConformance(
	keyType: common.Type,
	enrichment: Enrichment,
	position: common.Position,
): common.Conformance | null {
	return (
		resolveConformances(
			[
				{
					name: "KeyType",
					infer: true,
					defaultType: null,
					constraint: "Equatable",
				},
			],
			new Map([["KeyType", keyType]]),
			enrichment,
			position,
		)[0] ?? null
	)
}

// Two keys in one bracket list that are the same value. At runtime the later
// one silently wins, so a key written twice loses an entry. Only keys
// comparable as written are reported.
function reportDuplicateKeys(
	entries: Array<common.typed.DictionaryEntryNode>,
	diagnostics: Diagnostics,
): void {
	let seen = new Map<string, common.typed.DictionaryEntryNode>()

	for (let entry of entries) {
		let identity = writtenKeyIdentity(entry.key)

		if (identity === null) {
			continue
		}

		let first = seen.get(identity)

		if (first === undefined) {
			seen.set(identity, entry)

			continue
		}

		diagnostics.reportError(
			"This key is written twice",
			entry.key.position,
			{
				code: "duplicate-key",
				labels: [
					primary(entry.key.position, "written a second time here"),
					secondary(first.key.position, "first written here"),
				],
				notes: [
					"A Dictionary holds one value per key, so the second entry would take the first one's place and nothing would say the first was ever there.",
				],
				helps: ["Keep one entry for the key."],
			},
		)
	}
}

// What makes two written keys the same key, or null where this can not decide.
// It agrees with the runtime's key encoding: Strings compare NFC-normalised,
// Rationals in lowest terms, and `3/1` as the Integer `3`. A Case with a
// payload is not read, because a Namespace may define its own `is` for it.
function writtenKeyIdentity(key: common.typed.ExpressionNode): string | null {
	switch (key.nodeType) {
		case "IntegerValue":
			return /^-?\d+$/.test(key.value)
				? `Integer ${BigInt(key.value)}`
				: null
		case "RationalValue": {
			let spelling = reducedRationalSpelling(
				key.numerator,
				key.denominator,
			)
			let whole = spelling.match(/^(-?\d+)\/1$/)

			return whole === null
				? `Rational ${spelling}`
				: `Integer ${whole[1]}`
		}
		case "StringValue":
			return `String ${JSON.stringify(key.value.normalize("NFC"))}`
		case "BooleanValue":
			return `Boolean ${key.value}`
		case "CaseValue":
			return key.value === null && key.type.kind === "Case"
				? `Case ${key.type.choice}#${key.type.name}`
				: null
		default:
			return null
	}
}

// The base of a Lookup, enriched knowing the member's name. `user?.name` is one
// Identifier, and its Help offers `user::map(.name)`.
function enrichLookupBase(
	node: parser.LookupNode,
	enrichment: Enrichment,
): common.typed.ExpressionNode {
	if (node.base.nodeType !== "Identifier") {
		return enrichExpression(node.base, enrichment)
	}

	return enrichIdentifierExpression(node.base, enrichment, {
		readMember: node.member.content,
	})
}

function enrichLookup(
	node: parser.LookupNode,
	enrichment: Enrichment,
	// The Invocation that calls this Lookup. A missing member that is called
	// is a Method call written with another language's separator, and the
	// Diagnostic says so. A provided member's Arguments choose its Protocol.
	call: InvokingCall | null = null,
): common.typed.LookupNode {
	let { scope } = enrichment

	// A base naming a Type, such as a Choice or a bounded Type Parameter, reads
	// its member off a Namespace nobody declared. Asked before enriching the
	// base, which would report `unknown-name`, and only for a member that
	// Namespace offers.
	let named = namespaceNamedByType(node, enrichment)
	let base: common.typed.ExpressionNode =
		named === null || node.base.nodeType !== "Identifier"
			? enrichLookupBase(node, enrichment)
			: {
					nodeType: "Identifier",
					content: node.base.content,
					position: node.base.position,
					// Typed as what the author named, not as the fabricated
					// Namespace, whose name Hover would otherwise show.
					type: named.targetType ?? { kind: "Error" },
				}
	// A Method a conformance puts in reach is read off the Namespace, as in
	// `Number.isLessThan(a, b)`. Asked before `lookupTypeOf`, and only for a
	// name the Namespace does not declare.
	let provided =
		base.type.kind === "Namespace" &&
		!Object.hasOwn(base.type.properties, node.member.content) &&
		!Object.hasOwn(base.type.methods, node.member.content)
			? providedNamespaceMember(base.type, node, enrichment, call)
			: null
	// A Method no Namespace holds: a Choice's derived `cases`, or what a
	// bounded Type Parameter's conformance answers. Both carry what the
	// emission needs.
	let fabricated = fabricatedMember(
		named,
		base.type,
		node.member.content,
		scope,
	)
	// The Lookup and its member Identifier share one Type.
	let type =
		provided?.type ??
		fabricated?.type ??
		lookupTypeOf(
			base.type,
			node.member.content,
			{
				member: node.member.position,
				base: node.base.position,
			},
			enrichment,
			memberAccessContext(
				node,
				base.type,
				enrichment,
				call !== null,
				call?.node.arguments.length ?? 0,
			),
			scope,
		)

	noteNamespace(scope, fabricated?.namespaceName, provided?.providedBy)

	return {
		nodeType: "Lookup",
		base,
		member: {
			nodeType: "Identifier",
			content: node.member.content,
			position: node.member.position,
			type,
		},
		position: node.position,
		type,
		...(provided === null ? {} : { providedBy: provided.providedBy }),
		...(fabricated?.derivedCases === undefined
			? {}
			: { derivedCases: fabricated.derivedCases }),
		...(fabricated?.conformanceName === undefined
			? {}
			: { conformanceName: fabricated.conformanceName }),
		...(fabricated?.namespaceName === undefined
			? {}
			: { namespaceName: fabricated.namespaceName }),
	}
}

// The base of a Lookup as the reader wrote it, a name or a run of members read
// off one, and null otherwise. A Help prints the reader's own text or nothing,
// as `writtenValueText` in the Parser does.
function spelledLookupBase(base: parser.ExpressionNode): string | null {
	if (base.nodeType === "Identifier") {
		return base.content
	}

	if (base.nodeType === "Lookup") {
		let inner = spelledLookupBase(base.base)

		return inner === null ? null : `${inner}.${base.member.content}`
	}

	return null
}

// What a Lookup that finds no member is answered with; see
// `MemberAccessContext`. The Method question is a thunk, so a Lookup that finds
// its member never walks the Namespaces. Null for a Namespace base, whose
// members a `.` reaches.
function memberAccessContext(
	node: parser.LookupNode,
	baseType: common.Type,
	enrichment: Enrichment,
	isCalled: boolean,
	writtenArguments: number,
): MemberAccessContext | null {
	if (baseType.kind === "Namespace") {
		return null
	}

	return {
		// The `.` and any whitespace around it, which a fix overwrites whole.
		separator: {
			start: node.base.position.end,
			end: node.member.position.start,
		},
		isCalled,
		writtenArguments,
		spelledBase: spelledLookupBase(node.base),
		methodNamed: (name) => {
			let declaring = namespacesDeclaringMethod(
				name,
				resolveMethodLookupNamespacesForReceiverType(
					baseType,
					null,
					enrichment,
				),
				baseType,
				enrichment,
				node.member.position,
			)

			for (let namespace of declaring.values()) {
				let method = namespace.methods[name]

				if (method !== undefined) {
					return method
				}
			}

			return null
		},
	}
}

// A member of a Namespace nobody declared, with what its emission needs. A
// Choice's derived `cases` is emitted from the Case tags. A bounded Type
// Parameter's member is emitted against the hidden witness Parameter.
function fabricatedMember(
	named: common.NamespaceType | null,
	baseType: common.Type,
	memberName: string,
	scope: enricher.Scope,
): {
	type: common.MethodType
	derivedCases?: Array<string>
	conformanceName?: string
	namespaceName?: string
} | null {
	let namespace =
		named ??
		(baseType.kind === "Namespace" && memberName === enumerableMethodName
			? derivedEnumerableNamespaceFor(baseType, scope)
			: null)

	if (namespace === null || namespace.targetType === null) {
		return null
	}

	let method = namespace.methods[memberName]

	if (method === undefined) {
		return null
	}

	return {
		type: method,
		...(namespace.name === derivedEnumerableNamespaceName
			? { derivedCases: derivedCaseTags(namespace.targetType) ?? [] }
			: {}),
		...(namespace.targetType.kind === "GenericUse"
			? { conformanceName: namespace.name }
			: {}),
		// A Namespace that writes the Method the derive would answer. The base
		// spells the Choice, so the emission needs the Namespace's name.
		...(namespace.name !== derivedEnumerableNamespaceName &&
		namespace.targetType.kind !== "GenericUse"
			? { namespaceName: namespace.name }
			: {}),
	}
}

// `.price` and `.address.city`: the Function the compiler writes for the
// position the path stands in. See "Member paths" in DEVELOPMENT.md.
function enrichMemberPath(
	node: parser.MemberPathNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.MemberPathNode {
	// An Argument is matched in one pass and enriched in another, so a path
	// matched as an Argument reads back what the matching recorded.
	let expected = expectedType ?? recordedMemberPathType(node)
	let rootType = memberPathRootType(expected)

	if (rootType === null) {
		// Silent inside a refused call, and at a position that is itself an
		// Error; see `callRefused` and `positionWasRefused`.
		if (!insideRefusedCall() && !positionWasRefused(expected)) {
			reportPathWithoutContext(node, expected, enrichment.diagnostics)
		}

		return memberPathNode(
			node,
			{ kind: "Error" },
			node.steps.map(() => ({ kind: "Error" })),
		)
	}

	return memberPathNode(
		node,
		rootType,
		memberPathStepTypes(node, rootType, enrichment),
	)
}

// What a path reads its first member off: the one Parameter of the Function the
// position expects, and nothing else.
export function memberPathRootType(
	expected: common.Type | null,
): common.Type | null {
	if (
		expected === null ||
		expected.kind !== "Function" ||
		expected.parameterTypes.length !== 1
	) {
		return null
	}

	return expected.parameterTypes[0].type
}

// The Type each step reads, in written order, so the last is the Function's
// return Type. A step reads off a Record or a Case only.
export function memberPathStepTypes(
	node: parser.MemberPathNode,
	rootType: common.Type,
	enrichment: Enrichment,
): Array<common.Type> {
	let stepTypes: Array<common.Type> = []
	let baseType = rootType
	let basePosition = node.position

	for (let step of node.steps) {
		let stepType = memberPathStepType(
			node,
			step,
			baseType,
			basePosition,
			enrichment,
		)

		stepTypes.push(stepType)
		baseType = stepType
		basePosition = step.position
	}

	return stepTypes
}

function memberPathStepType(
	node: parser.MemberPathNode,
	step: parser.IdentifierNode,
	baseType: common.Type,
	basePosition: common.Position,
	enrichment: Enrichment,
): common.Type {
	if (baseType.kind === "Record" || baseType.kind === "Case") {
		return lookupTypeOf(
			baseType,
			step.content,
			{
				member: step.position,
				base: basePosition,
			},
			enrichment,
		)
	}

	// Silent on an Error and an Unknown, which the Invocation reports itself.
	// A Type Parameter the reader wrote has no members.
	if (
		baseType.kind === "Error" ||
		baseType.kind === "Unknown" ||
		(baseType.kind === "GenericUse" &&
			answersStepOffTypeParameter(node, step, baseType, enrichment))
	) {
		return { kind: "Error" }
	}

	enrichment.diagnostics.reportError(
		"A member path steps through Records only",
		step.position,
		{
			code: "path-step-not-a-record",
			labels: [
				primary(
					step.position,
					`read off ${withArticle(describeType(baseType))}`,
				),
			],
			...stepOffValueAdvice(baseType, step.content),
		},
	)

	return { kind: "Error" }
}

// How a path is written, for Diagnostics that quote it.
function memberPathSpelling(node: parser.MemberPathNode): string {
	return `.${node.steps.map((step) => step.content).join(".")}`
}

function reportPathWithoutContext(
	node: parser.MemberPathNode,
	expected: common.Type | null,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"A member path stands where no Function is expected",
		node.position,
		{
			code: "path-without-context",
			labels: [primary(node.position, "this path names no value")],
			notes: [
				"A member path is a Function the Compiler writes for you, so it needs a Parameter Type to read the members off — and only a position expecting a Function of one Parameter names one.",
				pathContextNote(expected),
			],
			helps: pathWithoutContextHelps(node, expected),
		},
	)
}

// The edit a reader can make here. A position wanting a value gets a member
// read off a value. Otherwise the Help writes the literal with both Types as
// `<Type>` blanks, since a literal outside an Argument must annotate them.
function pathWithoutContextHelps(
	node: parser.MemberPathNode,
	expected: common.Type | null,
): Array<string> {
	let spelling = memberPathSpelling(node)

	if (expected !== null && expected.kind !== "Function") {
		return [
			`This position expects ${withArticle(describeType(expected))} rather than a Function — read the members off a value instead, writing what this answers with in place of '<value>': '<value>${spelling}'.`,
		]
	}

	// A position asking for a Function of another arity gets a literal of that
	// arity, with the Parameters left to the reader.
	if (expected !== null && expected.parameterTypes.length !== 1) {
		return [
			`Write the Function literal instead, with ${countOf(expected.parameterTypes.length, "Parameter")} and a return Type, reading '${spelling.slice(1)}' off the one you mean.`,
		]
	}

	return [
		`Pass the path where a Function of one Parameter is expected — '::map(${spelling})'.`,
		`Or write the Function literal, with the Parameter and return Types a path leaves out — '(_ item: <Type>) -> <Type> { <- item${spelling} }', filling each '<Type>' in.`,
	]
}

// What the position asks for. A Function of the wrong arity is named by its
// Parameter count rather than printed in full again.
function pathContextNote(expected: common.Type | null): string {
	if (expected === null) {
		return "This position expects no particular Type."
	}

	if (expected.kind === "Function") {
		return `This position expects a Function of ${countOf(expected.parameterTypes.length, "Parameter")}, and a path reads its members off exactly one.`
	}

	return `This position expects ${withArticle(describeType(expected))}.`
}

// A path's typed Node, each step typed as the member it reads. A refused
// path carries Error the whole way down but keeps its shape.
function memberPathNode(
	node: parser.MemberPathNode,
	rootType: common.Type,
	stepTypes: Array<common.Type>,
): common.typed.MemberPathNode {
	let returnType = stepTypes[stepTypes.length - 1] ?? rootType

	return {
		nodeType: "MemberPath",
		rootType,
		steps: node.steps.map((step, index) => ({
			nodeType: "Identifier",
			content: step.content,
			position: step.position,
			type: stepTypes[index] ?? { kind: "Error" },
		})),
		position: node.position,
		type: memberPathSignature(rootType, returnType),
	}
}

// The Type of the Function a path stands for. The Argument match asks for it
// before any Node is built.
export function memberPathSignature(
	rootType: common.Type,
	returnType: common.Type,
): common.FunctionType {
	return {
		kind: "Function",
		generics: [],
		parameterTypes: [{ name: null, type: rootType }],
		returnType,
	}
}

function enrichIdentifier(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	type: common.Type = resolveIdentifierType(node, enrichment),
): common.typed.IdentifierNode {
	reportUninferableCapture(node, enrichment, type)

	// A value read out of a refused capture is refused with it.
	if (carriesRefusedCapture(type)) {
		capturesReportedUndecided.add(node)
	}

	let declaringScope = findDeclaringScope(node.content, enrichment.scope)

	return {
		nodeType: "Identifier",
		content: node.content,
		position: node.position,
		type,
		...(declaringScope?.hostNames?.has(node.content) === true
			? { host: true as const }
			: {}),
		...printedRead(node, declaringScope, enrichment.diagnostics),
	}
}

// An Identifier may stand for a member of `@`; see `selfMemberAliases`. The
// alias is read off the Scope that declares the name, so an inner binding
// shadows it.
function enrichIdentifierExpression(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	// What the position knows about the name; see `NameContext`. It only
	// changes what an undeclared name is answered with.
	context: NameContext = {},
): common.typed.ExpressionNode {
	let { scope } = enrichment

	let declaringScope = findDeclaringScope(node.content, scope)
	let alias = declaringScope?.selfMemberAliases?.[node.content]

	if (declaringScope === null || alias === undefined) {
		let type = resolveIdentifierType(node, enrichment, context)
		let declaration = declaringScope?.declarations[node.content]

		noteOuterRead(node, type, scope)

		return valueOf(
			{
				...enrichIdentifier(node, enrichment, type),
				...(declaration === undefined ? {} : { declaration }),
			},
			context,
			enrichment.diagnostics,
		)
	}

	return selfPathLookup(
		alias.path,
		declaringScope.members[node.content]!,
		alias.selfType,
		node.position,
		alias.stepPositions,
	)
}

function enrichSelf(
	node: parser.SelfNode,
	enrichment: Enrichment,
	type: common.Type = resolveSelfType(node, enrichment),
): common.typed.SelfNode {
	// TODO: Can a namespace ever be a valid Type for Self?
	if (type.kind === "Namespace") {
		if (type.targetType) {
			type = type.targetType
		}
	}

	return {
		nodeType: "Self",
		position: node.position,
		type,
	}
}

// A wildcard Handler stands for what the earlier Handlers have not caught, so
// `case _` after `case #Empty` types `@` as the other Case. With nothing left
// it is Unknown, so a redundant `case _` stays harmless.
export function resolveWildcardMatcherType(
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
): common.Type {
	let isHandled = (memberType: common.Type) =>
		handledMatchers.some((handledMatcher) =>
			matchesType(handledMatcher, memberType),
		)

	if (valueType.kind !== "Union") {
		return isHandled(valueType) ? { kind: "Unknown" } : valueType
	}

	// Handling is checked member by member, as the validator's exhaustiveness
	// check does. A named nested Union with no member handled stays whole, so
	// Hover prints its name.
	let remainingTypes: Array<common.Type> = []

	for (let memberType of unionMembersKeepingNames(valueType)) {
		if (memberType.kind === "Union") {
			let flattened = flattenUnionMembers(memberType)
			let remaining = flattened.filter((member) => !isHandled(member))

			if (remaining.length === flattened.length) {
				remainingTypes.push(memberType)
			} else {
				remainingTypes.push(...remaining)
			}
		} else if (!isHandled(memberType)) {
			remainingTypes.push(memberType)
		}
	}

	if (remainingTypes.length === 0) {
		return { kind: "Unknown" }
	}

	if (remainingTypes.length === 1) {
		return remainingTypes[0]
	}

	return buildUnion(remainingTypes)
}

// A checked refinement can not be tested at runtime, since its predicate
// erases. A Matcher or a Pattern member annotation carrying one at any depth,
// such as `List<NonZero>`, is refused and answers an Error. A distinct Record
// is tested, by the identity its values carry.
export function refuseRefinementMatcher(
	type: common.Type,
	position: common.Position,
	diagnostics: Diagnostics,
): common.Type {
	let refinement = untestableRefinementIn(type)

	if (refinement === null) {
		return type
	}

	let described = describeType(type)
	let base = describeType(eraseRefinements(type))

	if (isDistinct(refinement)) {
		return refuseDistinctMatcher(type, refinement, position, diagnostics)
	}

	diagnostics.reportError(
		`A Matcher can not test for '${described}'`,
		position,
		{
			code: "refinement-as-matcher",
			labels: [
				primary(
					position,
					type.kind === "Refinement"
						? "this is a checked refinement"
						: "this carries a checked refinement",
				),
			],
			notes: [
				`A refinement's predicate erases before the Program runs, so the emitted check could only ask about '${base}' — and the arm would run for values the predicate refuses.`,
			],
			helps: [
				`Match on '${base}' and prove the predicate inside the arm, the way every '${described}' is proven: an 'if' condition, a Case naming a written value, or a written value.`,
			],
		},
	)

	return { kind: "Error" }
}

// A distinct Type of a base other than a Record erases to its base, so no
// Matcher can tell its values from the base's.
function refuseDistinctMatcher(
	type: common.Type,
	distinct: DistinctType,
	position: common.Position,
	diagnostics: Diagnostics,
): common.Type {
	let name = describeType(distinct)
	let base = describeType(eraseRefinements(distinct))

	diagnostics.reportError(
		`A Matcher can not test for '${describeType(type)}'`,
		position,
		{
			code: "refinement-as-matcher",
			labels: [
				primary(
					position,
					type === distinct
						? `this is a distinct Type of '${base}'`
						: `this carries '${name}', a distinct Type of '${base}'`,
				),
			],
			notes: [
				`A distinct Type erases to its base before the Program runs, unless its base is a Record. The emitted check could only ask about '${base}', and every '${base}' would pass.`,
			],
			helps: [
				`Match on a Choice whose Cases hold the values, or declare '${name}' as a distinct Record, such as 'distinct { value: ${base} }'.`,
			],
		},
	)

	return { kind: "Error" }
}

// What `start` and `complete` answer, member by member, as the runtime answers
// each member of a Union of work. One level: anonymous Unions are already flat,
// and a named Union stays whole. Null where no member is work.
function unwrapWork(
	type: common.Type,
	unwrap: (member: common.Type) => common.Type | null,
): common.Type | null {
	if (type.kind !== "Union") {
		return unwrap(type)
	}

	let unwrapped = false
	let members = type.types.map((member) => {
		let answer = unwrap(member)

		if (answer === null) {
			return member
		}

		unwrapped = true

		return answer
	})

	return unwrapped ? buildUnion(members) : null
}

// `start expr` turns a `Future<Value>` into the `Started<Value>` of one run. It
// waits for nothing, so it is legal anywhere. An operand that is no Future
// answers itself, so the Warning does not cascade.
function enrichStart(
	node: parser.StartNode,
	enrichment: Enrichment,
): common.typed.StartNode {
	let expression = enrichExpression(node.expression, enrichment)
	let type = expression.type
	let started = unwrapWork(type, (member) =>
		member.kind === "Future"
			? { kind: "Started", valueType: member.valueType }
			: null,
	)

	if (started !== null) {
		return {
			nodeType: "Start",
			expression,
			position: node.position,
			type: started,
		}
	}

	if (!isReportedValue(type)) {
		enrichment.diagnostics.reportWarning(
			type.kind === "Started"
				? "This is already in flight"
				: "This is not a Future, so there is nothing to start",
			node.position,
			{
				code: "needless-start",
				labels: [
					primary(
						node.expression.position,
						`this is ${withArticle(describeType(type))}`,
					),
				],
				tags: ["unnecessary"],
				// A Started is already work, so its Note says it is in flight
				// rather than that it is no work.
				notes: [
					type.kind === "Started"
						? "A Started is one run of a Future, and it belongs to whoever started it — there is no second run to ask for."
						: "'start' puts a Future in flight and answers the one run of it — a value that is not a Future describes no work to run.",
				],
				helps: ["Drop the 'start'."],
			},
		)
	}

	return {
		nodeType: "Start",
		expression,
		position: node.position,
		type,
	}
}

// `complete expr` answers the `Value` of a `Future<Value>` or `Started<Value>`.
// It suspends, so `scope.completing` decides where it may stand. The operand is
// typed first, so Hover works on a misplaced `complete`.
function enrichComplete(
	node: parser.CompleteNode,
	enrichment: Enrichment,
): common.typed.CompleteNode {
	let expression = enrichExpression(node.expression, enrichment)
	let type = expression.type
	let answered = unwrapWork(type, (member) =>
		member.kind === "Future" || member.kind === "Started"
			? member.valueType
			: null,
	)
	let notWork = answered === null && !isReportedValue(type)
	// A misplaced `complete` before no work is one mistake, reported once.
	let misplaced = reportMisplacedComplete(node, enrichment, notWork)

	if (answered !== null) {
		return {
			nodeType: "Complete",
			expression,
			position: node.position,
			type: answered,
		}
	}

	if (notWork && !misplaced) {
		enrichment.diagnostics.reportWarning(
			"This is not work to wait for",
			node.position,
			{
				code: "needless-complete",
				labels: [
					primary(
						node.expression.position,
						`this is ${withArticle(describeType(type))}`,
					),
				],
				tags: ["unnecessary"],
				notes: [notWorkNote],
				helps: ["Drop the 'complete'."],
			},
		)
	}

	return {
		nodeType: "Complete",
		expression,
		position: node.position,
		type,
	}
}

const notWorkNote =
	"'complete' waits for what a Future or a Started answers with — a value that is neither is already the answer."

// Decides `complete-outside-future`, and answers whether it reported. The Parser
// marks every body that writes `complete` as completing. What is left to be
// wrong is a declared return Type that is no Future. Before an operand that is
// no work, the word itself is the mistake, so the Help drops it.
function reportMisplacedComplete(
	node: parser.CompleteNode,
	enrichment: Enrichment,
	notWork: boolean,
): boolean {
	let { scope } = enrichment

	let context = completionContextOf(scope)

	// The top level and a Future body can wait. An Error is a return annotation
	// already reported.
	if (
		context === "top-level" ||
		context?.kind === "Future" ||
		context?.kind === "Error"
	) {
		return false
	}

	// A named Function that declared another Type lacks a `Future`. A position
	// that can not suspend, such as a default or a test's name, can only move
	// the word.
	let declared = context === null || context === undefined ? null : context
	let barred = barredCompletion(completionBarrierIn(scope))

	enrichment.diagnostics.reportError(
		"'complete' waits, and nothing here can wait",
		node.position,
		{
			code: "complete-outside-future",
			labels: [
				primary(
					node.position,
					declared === null
						? "this suspends, and this position can not"
						: `this Function returns ${describeType(declared)}`,
				),
			],
			notes: notWork
				? [notWorkNote]
				: declared === null
					? [barred.note]
					: [
							"A body that writes 'complete' suspends, so it hands back a Future the caller completes in its turn — which is what its declared Type has to say.",
						],
			helps: notWork
				? ["Drop the 'complete'."]
				: declared === null
					? barred.helps
					: [
							`Declare the return Type 'Future<${describeType(declared)}>'.`,
						],
			...(notWork ? { data: { kind: "not-work" as const } } : {}),
		},
	)

	return true
}

// The walks live beside `modulePathOf` in `scope.ts`, so the resolver answers
// the same questions the same way.
const completionContextOf = completionContextIn
const findExpectedReturnType = expectedReturnTypeIn

// A distinct Union's value is matched as its base. See `matchedView`.
function matchedValue(
	value: common.typed.ExpressionNode,
): common.typed.ExpressionNode {
	let type = matchedView(value.type)

	return type === value.type
		? value
		: ({ ...value, type } as common.typed.ExpressionNode)
}

function enrichMatch(
	node: parser.MatchNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): common.typed.MatchNode {
	let { scope } = enrichment

	let value = matchedValue(enrichExpression(node.value, enrichment))
	let returnType = matchAnswerType(node, enrichment, expectedType)
	let handledMatchers: Array<common.Type> = []
	// The values earlier Handlers named, as the questions they asked: after
	// `case 0`, every Handler is reached by a value that is not `0`. See
	// `refinedSelfType`.
	let namedValues: Array<common.PredicateConjunct> = []
	let oneShape = isOneShapeMatch(node, value.type)
	let held = { reported: false }

	return {
		nodeType: "Match",
		value,
		handlers: node.handlers.map((handler) => {
			// A bare Case after a Handler's `<-` resolves against the Match's
			// return Type. `isMatchHandlerBody` tells a Handler's `@` from a
			// Method's for `namespaceReach`.
			let bodyScope = childScope(scope, {
				expectedReturnType: returnType,
				isMatchHandlerBody: true,
			})

			let resolved = resolveMatcher(
				handler.matcher,
				value.type,
				handledMatchers,
				enrichment,
				held,
				oneShape,
			)
			let { matcher } = resolved
			let guarded = handler.guard !== null

			// See "Match Handlers and Guards" in DEVELOPMENT.md.
			handledMatchers.push(...retiredTypes(resolved, guarded))

			// Read from the values earlier Handlers named, so this Handler's
			// own join the list afterwards.
			declareVariableInScope(
				"@",
				handlerSelfType(resolved, namedValues, scope),
				enrichment.within(bodyScope),
				"constant",
			)
			namedValues.push(...namedValuesOf(resolved, guarded))

			let bindings = handlerBindings(
				handler.matcher,
				resolved,
				enrichment.diagnostics,
			)

			// A Guard runs before the body, so what it proves holds throughout.
			// It is read in the Scope it was enriched in.
			let guard: common.typed.ExpressionNode | null = null
			let guards: Array<common.typed.ExpressionNode | null> = []
			let guardNarrowings: Array<Narrowing> = []

			if (handler.guard !== null) {
				// The Guard is enriched in the body Scope so it can use `@`. A
				// Matcher's bindings are lent to it through an alias Scope; see
				// `selfMemberAliases`.
				let guardScope = guardScopeOf(
					bindings,
					resolved,
					enrichment.within(bodyScope),
				)

				guard = enrichExpression(
					handler.guard,
					enrichment.within(guardScope),
				)
				guards = alternativeGuards(
					handler.guard,
					guard,
					resolved,
					enrichment.within(bodyScope),
				)

				// Only that Scope knows the names the Handler bound.
				guardNarrowings = narrowingsFor(
					conditionEvidence(guard, guardScope),
					guardScope,
				)
			}

			// A Guard's proofs about a binding are declared with the binding,
			// and its other proofs are shadowed. See "Match Handlers and
			// Guards" in DEVELOPMENT.md.
			let boundNames = new Set(
				bindings.map((binding) => binding.name.content),
			)
			let bindingNarrowings = new Map(
				guardNarrowings
					.filter((narrowing) => boundNames.has(narrowing.name))
					.map((narrowing) => [narrowing.name, narrowing.type]),
			)
			let shadowedNarrowings = guardNarrowings.filter(
				(narrowing) => !boundNames.has(narrowing.name),
			)
			// The Handler's statements are a block inside the Scope the Guard is
			// read in, as an `if` body is, since the emitted Guard runs first.
			let handlerScope = childScope(
				shadowedNarrowings.length === 0
					? bodyScope
					: scopeShadowing(
							shadowedNarrowings,
							enrichment.within(bodyScope),
						),
			)

			// `@` still means the narrowed value, so an arm can bind parts and
			// pass the whole value on.
			let bindingStatements = declareHandlerBindings(
				bindings,
				resolved,
				enrichment.within(handlerScope),
				bindingNarrowings,
			)

			return {
				body: [
					...bindingStatements,
					...handler.body.flatMap((node) =>
						enrichNode(node, enrichment.within(handlerScope)),
					),
				],
				literal: resolved.literal,
				memberLiterals: resolved.memberLiterals,
				memberTypes: resolved.memberTypes,
				listLengths: resolved.listLengths,
				pattern: resolved.pattern,
				guard,
				matcher,
				matcherPosition: handler.matcher.position,
				...typedAlternatives(resolved, guards),
			}
		}),
		position: node.position,
		type: returnType,
	}
}

// An arm narrows by the complements of the earlier conditions and by its own.
// The answer Type comes from the arrow, the position or the arms. See "define
// arms" in DEVELOPMENT.md.
function enrichDefine(
	node: parser.DefineNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
): common.typed.DefineNode {
	let declaredType =
		node.returnType === null
			? null
			: resolveType(node.returnType, enrichment)
	// The Type every arm is read against, which is not necessarily what the
	// `define` answers. `settledAnswerType` settles that off the arms.
	let answerType = declaredType ?? expectedType
	// The Scope the next arm is read in, with every complement earlier arms
	// left.
	let armScope = enrichment.scope
	let arms: Array<common.typed.DefineArm> = []
	// The first arm that could not decide a Type. Reported after the arm's own
	// Diagnostic, since it is about the `define`.
	let undecided: common.typed.ExpressionNode | null = null

	let enrichAnswer = (
		value: parser.ExpressionNode,
		valueScope: enricher.Scope,
	): common.typed.ExpressionNode => {
		if (answerType !== null) {
			return enrichExpression(
				value,
				enrichment.within(valueScope),
				answerType,
			)
		}

		// Watched through the Diagnostics, since an undeclared Case is an Error
		// too and needs a different fix. The Diagnostics are passed on in
		// order.
		let trial = enrichment.within(valueScope).trial()
		let answer = enrichExpression(value, trial)

		enrichment.diagnostics.keep(trial.diagnostics)

		if (
			undecided === null &&
			trial.diagnostics.reported.some(
				(diagnostic) => diagnostic.code === "undecided-type-arguments",
			)
		) {
			undecided = answer
		}

		return answer
	}

	for (let arm of node.arms) {
		// The condition is typed before the value, because narrowing reads the
		// typed condition. Its Diagnostics follow the value's, in written
		// order.
		let asked = enrichment.within(armScope).trial()
		let condition = enrichExpression(arm.condition, asked)
		let narrowings = trueBranchNarrowings(condition, armScope)
		let value = enrichAnswer(
			arm.value,
			scopeShadowing(narrowings, enrichment.within(armScope)),
		)

		enrichment.diagnostics.keep(asked.diagnostics)

		// What this arm's condition leaves later arms: the next arm's Scope,
		// and whether it established anything.
		let complements = falseBranchNarrowings(condition, armScope)

		arms.push({
			value,
			condition,
			narrows: narrowings.length > 0,
			narrowsBelow: complements.length > 0,
			position: arm.position,
		})

		armScope = scopeShadowing(complements, enrichment.within(armScope))
	}

	// The `otherwise` arm holds every complement and no evidence of its own.
	let otherwise = {
		value: enrichAnswer(node.otherwise.value, armScope),
		position: node.otherwise.position,
	}

	// Every value the `define` answers with, the `otherwise` arm's included.
	let answers = [...arms.map((arm) => arm.value), otherwise.value]

	// The arrow is a claim and is taken. The position is an offer, read by
	// `settledAnswerType`. Otherwise the arms' Union decides. `unionOfTypes`
	// answers null only for an empty list, which a `define` with its
	// `otherwise` never is.
	let type =
		declaredType ??
		(expectedType === null
			? null
			: settledAnswerType(expectedType, answers)) ??
		unionOfTypes(answers.map((answer) => answer.type)) ??
		otherwise.value.type

	if (undecided !== null) {
		reportUndecidedAnswerType(node, undecided, enrichment.diagnostics)
	}

	return {
		nodeType: "Define",
		arms,
		otherwise,
		position: node.position,
		type,
		...(declaredType === null ? {} : { declared: true as const }),
	}
}

// What a `define` answers where the position offered a Type: the offers its
// arms took. See "define arms" in DEVELOPMENT.md.
function settledAnswerType(
	expectedType: common.Type,
	answers: Array<common.typed.ExpressionNode>,
): common.Type {
	let offered =
		expectedType.kind === "Union" &&
		expectedType.name === undefined &&
		expectedType.alias === undefined
			? expectedType.types
			: [expectedType]

	if (offered.length < 2) {
		return expectedType
	}

	let taken = offered.filter((offer) =>
		answers.some((answer) => fitsWritten(offer, answer)),
	)

	if (
		taken.length === offered.length ||
		!answers.every((answer) =>
			taken.some((offer) => fitsWritten(offer, answer)),
		)
	) {
		return expectedType
	}

	return buildUnion(taken)
}

// An arm decided no Type, as a bare Case does, and the `define` had none to
// hand it. The arrow always works, so it leads the Helps. An Argument position
// hands nothing down, since a call picks its Overload by the Arguments.
function reportUndecidedAnswerType(
	node: parser.DefineNode,
	undecided: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"Nothing decides what this 'define' answers",
		node.position,
		{
			code: "define-without-answer-type",
			labels: [
				primary(node.position, "this 'define' has no answer Type"),
				secondary(
					undecided.position,
					"this arm has none of its own to lend it",
				),
			],
			notes: [
				"A 'define' takes its answer Type from its arrow, from the position it stands in, or from what its arms answer with — and an arm that decides no Type Arguments of its own leaves nothing to take.",
			],
			helps: [
				"Write the answer Type on the 'define' itself: 'define -> Type { … }' — it is pushed into every arm.",
				"Or annotate the Declaration it stands in, where it stands in one. An Argument position hands nothing down: a call picks its Overload BY the Arguments, so no Parameter Type is decided before they are read.",
			],
		},
	)
}

// #endregion

// #region Statements

// The two Declarations are excluded from the parameter Type: they may become
// several Statements, so `enrichNode` routes them to
// `enrichDeclarationStatement`.
export function enrichStatement(
	node: Exclude<
		parser.StatementNode,
		| parser.ConstantDeclarationStatementNode
		| parser.VariableDeclarationStatementNode
		| parser.ExpectStatementNode
		| parser.RequireStatementNode
		| parser.RefutableConstantStatementNode
	>,
	enrichment: Enrichment,
	hoistedTypes?: HoistedTypes,
): common.typed.StatementNode {
	// A hoisted declaration's Type is reused. The casts hold because each entry
	// was produced by the resolver the matching case calls.
	let hoistedType = hoistedTypes?.get(node)

	switch (node.nodeType) {
		case "VariableAssignmentStatement":
			return enrichVariableAssignmentStatement(node, enrichment)
		case "NamespaceDefinitionStatement":
			return enrichNamespaceDefinitionStatement(
				node,
				enrichment,
				hoistedType as common.NamespaceType | undefined,
			)
		case "ProtocolDeclarationStatement":
			return enrichProtocolDeclarationStatement(
				node,
				enrichment,
				hoistedType as common.ProtocolType | undefined,
			)
		case "TypeAliasStatement":
			return enrichTypeAliasStatement(
				node,
				enrichment,
				hoistedType as common.Type | undefined,
			)
		case "ChoiceDeclarationStatement":
			return enrichChoiceDeclarationStatement(
				node,
				enrichment,
				hoistedType as
					| common.UnionType
					| common.GenericAliasType
					| undefined,
			)
		case "IfElseStatement":
			return enrichIfElseStatementNode(node, enrichment)
		case "IfStatement":
			return enrichIfStatement(node, enrichment)
		case "ReturnStatement":
			return enrichReturnStatement(node, enrichment)
		case "FunctionStatement":
			return enrichFunctionStatement(
				node,
				enrichment,
				hoistedType as common.FunctionType | undefined,
			)
		case "OverloadedFunctionStatement":
			// The top-level walk in `enrich.ts` enriches this with
			// `enrichOverloadedFunctionStatement`. One nested in a body has no
			// typed Node.
			throw new Error(
				`A '${node.nodeType}' may only appear at the top level of a 'declarations { … }' Program`,
			)
	}
}

// Value shapes that can not be a Function. A List of Functions takes no
// Parameters itself.
const parameterlessValues = new Set([
	"RecordValue",
	"StringValue",
	"InterpolatedStringValue",
	"IntegerValue",
	"RationalValue",
	"BooleanValue",
	"ListValue",
	"DictionaryValue",
	"CaseValue",
])

// The Parameters a Declaration's value holds, so a `///` block's `@param` can be
// checked against them. Null where they can not be read off the value, as for
// `constant alias = greet`, whose resolved Type keeps only external names.
function heldParameters(
	value: parser.ExpressionNode | null,
): Array<parser.ParameterNode> | null {
	if (value === null) {
		return null
	}

	if (value.nodeType === "FunctionValue") {
		return value.value.parameters
	}

	return parameterlessValues.has(value.nodeType) ? [] : null
}

function reportUnknownDocumentationOfValue(
	documentation: common.Documentation | null,
	value: parser.ExpressionNode | null,
	diagnostics: Diagnostics,
): void {
	let parameters = heldParameters(value)

	if (parameters !== null) {
		reportDocumentationParameters(documentation, [parameters], diagnostics)
	}
}

function enrichDeclarationStatement(
	node:
		| parser.ConstantDeclarationStatementNode
		| parser.VariableDeclarationStatementNode,
	enrichment: Enrichment,
): common.typed.StatementNode {
	if (node.name.nodeType !== "Identifier") {
		return enrichPatternDeclarationStatement(node, node.name, enrichment)
	}

	markDeclaredValue(node.value)

	return node.nodeType === "ConstantDeclarationStatement"
		? enrichConstantDeclarationStatement(node, node.name, enrichment)
		: enrichVariableDeclarationStatement(node, node.name, enrichment)
}

function enrichConstantDeclarationStatement(
	node: parser.ConstantDeclarationStatementNode,
	name: parser.IdentifierNode,
	enrichment: Enrichment,
): common.typed.ConstantDeclarationStatementNode {
	let { scope } = enrichment

	reportUnknownDocumentationOfValue(
		node.documentation,
		node.value,
		enrichment.diagnostics,
	)

	// The annotation is the value's expected Type, so a bare Case resolves
	// against it.
	let declaredType =
		node.type !== null ? resolveType(node.type, enrichment) : null
	let value = enrichExpression(node.value, enrichment, declaredType)
	// `constant _ = value` declares nothing. See "Discarded values" in
	// packages/compiler/src/validator/DEVELOPMENT.md.
	let discarded = name.content === "_"

	if (!discarded) {
		declareVariableInScope(
			name,
			declaredType ?? value.type,
			enrichment,
			"constant",
		)
		recordConstantValue(name.content, value, scope)
		recordWrittenConstant(name.content, scope)
	}

	return {
		nodeType: "ConstantDeclarationStatement",
		name: enrichIdentifier(
			name,
			enrichment,
			discarded ? (declaredType ?? value.type) : undefined,
		),
		value,
		position: node.position,
		headPosition: headPositionOf(node.position, [
			name.position,
			node.type?.position,
		]),
		type: value.type,
		declaredType,
		documentation: node.documentation,
	}
}

// What a Constant was given, so a Case payload default may name it; see
// `Scope.constantValues`. Only a top-level Scope carries one. A redeclaration
// overwrites, as `declareVariableInScope` does.
export function recordConstantValue(
	name: string,
	value: common.typed.ExpressionNode,
	scope: enricher.Scope,
): void {
	if (scope.constantValues !== undefined) {
		scope.constantValues[name] = value
	}
}

function enrichVariableDeclarationStatement(
	node: parser.VariableDeclarationStatementNode,
	name: parser.IdentifierNode,
	enrichment: Enrichment,
): common.typed.VariableDeclarationStatementNode {
	reportUnknownDocumentationOfValue(
		node.documentation,
		node.value,
		enrichment.diagnostics,
	)

	// The annotation is the value's expected Type, so a bare Case resolves
	// against it.
	let declaredType =
		node.type !== null ? resolveType(node.type, enrichment) : null
	let value = enrichExpression(node.value, enrichment, declaredType)

	declareVariableInScope(name, declaredType ?? value.type, enrichment)

	return {
		nodeType: "VariableDeclarationStatement",
		name: enrichIdentifier(name, enrichment, value.type),
		value,
		position: node.position,
		headPosition: headPositionOf(node.position, [
			name.position,
			node.type?.position,
		]),
		type: value.type,
		declaredType,
		documentation: node.documentation,
	}
}

// A Declaration whose name is a Pattern, which the Simplifier writes out. See
// "Pattern declarations" in DEVELOPMENT.md.
function enrichPatternDeclarationStatement(
	node:
		| parser.ConstantDeclarationStatementNode
		| parser.VariableDeclarationStatementNode,
	pattern: parser.PatternNode | parser.ListPatternNode,
	enrichment: Enrichment,
): common.typed.PatternDeclarationStatementNode {
	let { scope } = enrichment

	reportUnknownDocumentationOfValue(
		node.documentation,
		node.value,
		enrichment.diagnostics,
	)

	refuseRefutablePattern(
		pattern,
		"Declaration",
		enrichment.diagnostics,
		node.nodeType === "ConstantDeclarationStatement",
	)

	let declaredType =
		node.type !== null ? resolveType(node.type, enrichment) : null
	let value = enrichExpression(node.value, enrichment, declaredType)

	// Members are read off the declared Type where there is one, so bindings
	// and annotation agree.
	let subjectType = declaredType ?? value.type
	let base = patternBase(
		synthesizedName("pattern", pattern.position),
		pattern.position,
		subjectType,
	)

	// The hidden Constant is in Scope with its value, so a payload default
	// naming a binding reads through it to a literal.
	declareVariableInScope(base.content, subjectType, enrichment, "constant")
	recordConstantValue(base.content, value, scope)

	let kind: BindingKind =
		node.nodeType === "ConstantDeclarationStatement"
			? "constant"
			: "variable"
	let bindings = typePatternBindings(pattern, base, enrichment, kind)

	for (let binding of kind === "constant" ? bindings : []) {
		recordWrittenConstant(binding.name.content, scope)
	}

	return {
		nodeType: "PatternDeclarationStatement",
		kind,
		value,
		bindings,
		subjectType,
		position: node.position,
		patternPosition: pattern.position,
		declaredType,
		type: value.type,
	}
}

function enrichVariableAssignmentStatement(
	node: parser.VariableAssignmentStatementNode,
	enrichment: Enrichment,
): common.typed.VariableAssignmentStatementNode {
	let { scope } = enrichment

	let declaringScope = findDeclaringScope(node.name.content, scope)

	let declarationPosition =
		declaringScope?.declarations[node.name.content] ?? null

	// A name that can be no Variable at all has no Type to judge the value by.
	let { refused, type } = refuseReassignment(
		node.name,
		declaringScope,
		enrichment,
	)
	let name = enrichIdentifier(node.name, enrichment, type)

	noteOuterRead(node.name, name.type, scope, true)

	// The Variable's Type is the value's expected Type, so a bare Case resolves
	// against it.
	let value = enrichExpression(node.value, enrichment, name.type)
	let pinned = narrowUnknownSlots(
		node.name.content,
		declaringScope,
		value.type,
	)

	return {
		nodeType: "VariableAssignmentStatement",
		// Carries the Type the assignment decided, which the validator judges
		// it against. Rebuilt rather than re-enriched, so the capture check
		// stays where the name was read.
		name: pinned === null ? name : { ...name, type: pinned },
		value,
		declarationPosition,
		...(refused ? { refused: true as const } : {}),
		position: node.position,
	}
}

// The first assignment that decides an empty literal's Unknown slot decides it
// for good. Answers the decided Type, or null. See "Undecided slots" in
// DEVELOPMENT.md.
function narrowUnknownSlots(
	name: string,
	declaringScope: enricher.Scope | null,
	valueType: common.Type,
): common.Type | null {
	// A refused Constant reassignment decides nothing.
	if (declaringScope === null || declaringScope.constants.has(name)) {
		return null
	}

	let storedType = declaringScope.members[name]
	let narrowed = resolveUnknownSlots(storedType, valueType)

	if (narrowed === storedType) {
		return null
	}

	bindValue(declaringScope, name, narrowed)

	return narrowed
}

function enrichNamespaceDefinitionStatement(
	node: parser.NamespaceDefinitionStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.NamespaceType,
): common.typed.NamespaceDefinitionStatementNode {
	// Methods and Properties check their own blocks, so this only checks the
	// Namespace's own `@param` lines.
	reportDocumentationParameters(
		node.documentation,
		[],
		enrichment.diagnostics,
	)

	// `namespace Self for Integer { … }`: a Namespace is named and reached like
	// a Type, so `Self` is reserved for it too. Reported here because hoisting
	// may resolve a Namespace's Type more than once, and this pass runs once.
	if (node.name.content === "Self") {
		reportReservedTypeName(node.name.position, enrichment.diagnostics)
	}

	function enrichProperties(
		properties: Record<string, parser.NamespacePropertyNode>,
		namespaceType: common.NamespaceType,
		scope: enricher.Scope,
	): Record<string, common.typed.NamespaceProperty> {
		let result: Record<string, common.typed.NamespaceProperty> = {}

		// The Namespace as its static Properties see it, seeded as the
		// resolution pass seeded it: natives bound, bodied Properties Error
		// until enriched here.
		let boundProperties = scopeMap<common.Type>()

		for (let [propertyKey, propertyValue] of Object.entries(properties)) {
			boundProperties[propertyKey] =
				propertyValue.value === null
					? namespaceType.properties[propertyKey]
					: { kind: "Error" }
		}

		let selfScope = scopeWithNamespaceSelf(
			node,
			{ ...namespaceType, properties: boundProperties },
			scope,
		)

		for (let [propertyKey, propertyValue] of Object.entries(properties)) {
			// A native static Property has no value, so it is in the Namespace
			// Type but not in the typed tree, like a native Method.
			if (propertyValue.value === null) {
				continue
			}

			reportUnknownDocumentationOfValue(
				propertyValue.documentation,
				propertyValue.value,
				enrichment.diagnostics,
			)

			let type: common.Type
			let value: common.typed.ExpressionNode = enrichExpression(
				propertyValue.value,
				enrichment.within(selfScope),
			)

			if (propertyValue.type === null) {
				type = value.type
			} else {
				type = resolveType(propertyValue.type, enrichment.within(scope))
			}

			result[propertyKey] = {
				// A typed Identifier of its own, so the cursor can land on the
				// name.
				name: {
					nodeType: "Identifier",
					content: propertyKey,
					position: propertyValue.name.position,
					type,
				},
				type,
				value,
				documentation: propertyValue.documentation,
			}

			boundProperties[propertyKey] = type
			settleProperty(namespaceType, propertyKey, value)
		}

		return result
	}

	// A hoisted Namespace reuses its Type, since resolving it again re-enriches
	// every Property value. A nested or unhoisted one resolves in place.
	let type =
		hoistedType ?? resolveNamespaceDefinitionStatementType(node, enrichment)

	if (hoistedType === undefined) {
		declareVariableInScope(node.name, type, enrichment, "constant")
	}

	let checkedConformances = checkProtocolConformance(node, type, enrichment)

	checkAssociatedTypes(node, type, enrichment)
	checkAssociatedTypeBounds(node, type, enrichment)
	reportOrphanConformances(node, type, enrichment)

	// A bound on a Namespace's own Type Parameter would apply to every Method.
	// It belongs on a Method's `<…>`. A Method that fulfils a conformance can
	// carry no bound of its own, so its bound goes on that conformance's
	// `where`. The Help names only conformances this Namespace declares.
	for (let generic of node.generics) {
		let firstBound = generic.bounds[0]

		if (firstBound !== undefined) {
			let parameter = generic.name.content
			let protocolName = joinBoundNames(
				generic.bounds.map(spellWrittenBound),
			)

			enrichment.diagnostics.reportError(
				"A Namespace's Type Parameters can not carry Protocol bounds",
				firstBound.position,
				{
					code: "protocol-bound-namespace-generic",
					labels: [
						primary(
							firstBound.position,
							"this bound is not supported here",
						),
					],
					notes: [
						`A bound written here would apply to every Method of '${node.name.content}', including the ones that do not need it.`,
						"A 'where' condition reaches the Methods that fulfil its conformance, which is the part a bound on the Namespace itself could never say.",
					],
					helps: [
						`Bound it on each Method that needs it: write 'where ${parameter} is ${protocolName}' after that Method's return Type.`,
						// A `where` condition names one Protocol.
						...(generic.bounds.length === 1
							? conformanceBoundHelps(
									node,
									parameter,
									protocolName,
								)
							: []),
					],
				},
			)
		}
	}

	refuseDuplicateTypeParameters(node.generics, enrichment.diagnostics)
	refuseMalformedMethodBounds(node, type, enrichment.diagnostics)

	// Run again on purpose. The hoist wove these bounds into the Namespace Type
	// for earlier use sites. Only this pass makes the typed Generic
	// Declarations the rewriter emits witnesses from.
	let injectedGenerics = weaveMethodBounds(
		node,
		type,
		checkedConformances,
		enrichment,
		"reported",
	)

	// Namespace Type Parameters are opaque GenericUses in every Method, and
	// `Item` reads as what `type Item = …` fixes.
	let methodScope =
		type.associatedTypes === undefined
			? scopeWithGenerics(node.generics, enrichment)
			: childScope(scopeWithGenerics(node.generics, enrichment), {
					types: type.associatedTypes,
				})

	// Read by one Diagnostic. A Method body does not see the Namespace's name
	// as a binding; `Clock.noon` resolves through the surrounding Scope. See
	// `Scope.namespace`.
	methodScope.namespace = { name: node.name.content, type }

	return {
		nodeType: "NamespaceDefinitionStatement",
		targetType: type.targetType,
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, enrichment),
		),
		conformsTo: node.conformsTo.map((clause) => ({
			name: clause.protocol.content,
			position: clause.protocol.position,
			conditions: clause.conditions.map((condition) => ({
				generic: condition.generic.content,
				genericPosition: condition.generic.position,
				protocol: condition.bound.protocol.content,
				protocolPosition: condition.bound.protocol.position,
			})),
		})),
		name: enrichIdentifier(node.name, enrichment),
		properties: enrichProperties(node.properties, type, enrichment.scope),
		...enrichMethods(
			node.methods,
			enrichment.within(methodScope),
			type.targetType,
			type.methods,
			injectedGenerics,
			type.generics,
		),
		position: node.position,
		headPosition: headPositionOf(node.position, [
			node.name.position,
			...node.generics.map((generic) => generic.position),
			node.targetType?.position,
			// A clause's Position covers its `where` conditions.
			...node.conformsTo.map((clause) => clause.position),
		]),
		type,
		documentation: node.documentation,
	}
}

function enrichProtocolDeclarationStatement(
	node: parser.ProtocolDeclarationStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.ProtocolType,
): common.typed.ProtocolDeclarationStatementNode {
	// The Protocol's own block. Each Method signature it holds checks
	// its own as its Parameter Types are resolved.
	reportDocumentationParameters(
		node.documentation,
		[],
		enrichment.diagnostics,
	)

	let protocolType =
		hoistedType ?? resolveProtocolDeclarationStatementType(node, enrichment)

	if (hoistedType === undefined) {
		declareProtocolInScope(node.name, protocolType, enrichment)
	}

	// A Protocol is not a Type, so its name carries Unknown rather than a
	// Type borrowed from something else.
	let name = enrichIdentifier(node.name, enrichment, { kind: "Unknown" })

	refuseIncompatibleRestatements(node, protocolType, enrichment)

	let methods = enrichProvidedMethods(node, protocolType, enrichment)

	for (let method of Object.values(methods)) {
		if (method.nodeType === "SimpleMethod") {
			reportProvidedBodyReaches(
				typedBodyNamespaceReaches(method.method),
				protocolType.identity,
				enrichment,
			)
		}
	}

	// Nothing solved before this point reaches a Protocol that did not
	// hoist, so its bodies' typed reads stand in before anything asks.
	if (hoistedType === undefined) {
		Object.assign(
			protocolType.providedReads ?? {},
			narrowedReads(protocolType, methods, enrichment.scope),
		)
	}

	return {
		nodeType: "ProtocolDeclarationStatement",
		name,
		protocolType,
		conformsTo: node.conformsTo.map((clause) => ({
			name: clause.protocol.content,
			position: clause.protocol.position,
		})),
		methods,
		position: node.position,
		headPosition: headPositionOf(node.position, [
			node.name.position,
			...node.conformsTo.map((clause) => clause.position),
		]),
		documentation: node.documentation,
	}
}

// The bodies of a Protocol's own provided Methods. `@` is `Self` bounded by the
// Protocol, so a body calls the Protocol's surface through the bound's hidden
// witness. An inherited Method is emitted once, where it was written.
function enrichProvidedMethods(
	node: parser.ProtocolDeclarationStatementNode,
	protocolType: common.ProtocolType,
	enrichment: Enrichment,
): common.typed.Methods {
	let methods: common.typed.Methods = {}

	for (let [methodName, methodValue] of Object.entries(node.methods)) {
		let body = protocolMethodBody(methodValue)

		if (body === null) {
			refuseUnwritableProvidedMethod(methodValue, enrichment.diagnostics)

			continue
		}

		if (
			providedMethodProtocol(protocolType, methodName) !==
			protocolType.identity
		) {
			continue
		}

		let selfDeclaration: common.typed.GenericDeclarationNode = {
			nodeType: "GenericDeclaration",
			name: "Self",
			inferred: true,
			defaultType: null,
			constraint: protocolType.identity,
			position: node.name.position,
		}
		let boundSelf: common.GenericUse = {
			kind: "GenericUse",
			name: "Self",
			constraint: protocolType.identity,
		}
		let bodyScope = childScope(enrichment.scope, {
			types: {
				Self: boundSelf,
				...parameterUses(protocolType.generics),
				...selfProjections(protocolType.associatedTypes),
			},
			providedMethodOf: protocolType.identity,
		})
		let type = resolveFunctionValueType(body, enrichment.within(bodyScope))

		methods[methodName] = {
			nodeType: "SimpleMethod",
			name: enrichIdentifier(methodValue.name, enrichment, {
				kind: "Unknown",
			}),
			method: {
				nodeType: "FunctionValue",
				value: enrichMethodFunctionDefinition(
					body,
					enrichment.within(bodyScope),
					boundSelf,
					type,
					[selfDeclaration],
				),
				position: body.position,
				type,
			},
		}
	}

	return methods
}

// What each body the syntactic reading takes to read its whole witness
// reads once typed. The typing is a probe that reports and records nothing, and
// says nothing where it finds an Error, since the typing kept may then differ.
export function typedProvidedReads(
	node: parser.ProtocolDeclarationStatementNode,
	protocolType: common.ProtocolType,
	scope: enricher.Scope,
): Record<string, Array<string>> {
	if (
		!Object.values(protocolType.providedReads ?? {}).some((reads) =>
			readsEveryEntry(reads, protocolType.methods),
		)
	) {
		return {}
	}

	try {
		let trial = new Enrichment(scope, new Diagnostics())
		let methods = discardingRecordings(() =>
			enrichProvidedMethods(node, protocolType, trial),
		)

		return trial.diagnostics.containsErrors()
			? {}
			: narrowedReads(protocolType, methods, scope)
	} catch {
		return {}
	}
}

function narrowedReads(
	protocolType: common.ProtocolType,
	methods: common.typed.Methods,
	scope: enricher.Scope,
): Record<string, Array<string>> {
	let narrowed: Record<string, Array<string>> = {}

	for (let [methodName, reads] of Object.entries(
		protocolType.providedReads ?? {},
	)) {
		let method = methods[methodName]

		if (
			method?.nodeType === "SimpleMethod" &&
			readsEveryEntry(reads, protocolType.methods)
		) {
			narrowed[methodName] = typedBodyReads(
				method.method.value,
				protocolType.methods,
				(identity) => knownProtocol(identity, scope)?.methods ?? null,
			)
		}
	}

	return narrowed
}

// A body on a `static` or an `overload` entry is refused. A static Method has
// no receiver for `Self`, and an Overload has no name of its own to emit under.
// The signatures still stand as requirements.
function refuseUnwritableProvidedMethod(
	method: parser.ProtocolMethods[string],
	diagnostics: Diagnostics,
): void {
	let isStatic = method.nodeType === "StaticProtocolMethod"
	let signatures =
		method.nodeType === "StaticProtocolMethod"
			? [method.signature]
			: method.nodeType === "OverloadedProtocolMethod" ||
				  method.nodeType === "OverloadedStaticProtocolMethod"
				? method.signatures
				: []
	let bodied = signatures.find((signature) => signature.body !== null)

	if (bodied === undefined) {
		return
	}

	let position = bodied.body?.position ?? bodied.position

	diagnostics.reportError(
		isStatic
			? "A static Protocol Method can not carry a body"
			: "An overloaded Protocol Method can not carry a body",
		position,
		{
			code: "unwritable-provided-method",
			labels: [
				primary(
					position,
					isStatic
						? "this body has no receiver to run on"
						: "this body has no name of its own to be emitted under",
				),
			],
			notes: [
				isStatic
					? "A provided Method is written on '@', the conforming value, and a static Method is called on the Namespace instead."
					: "A provided Method is emitted once, under the Protocol's name and the Method's — and an entry of an 'overload' block is named for its slot in a Method Type the Protocol has no conformer to resolve against.",
			],
			helps: [
				`Write '${method.name.content}' as a requirement, and give each conforming Namespace a body of its own.`,
			],
		},
	)
}

// Reported at the Protocol rather than where a bounded value reaches the
// ancestor's bound.
function refuseIncompatibleRestatements(
	node: parser.ProtocolDeclarationStatementNode,
	protocolType: common.ProtocolType,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	for (let { methodName, refused, source } of incompatibleRestatements(
		protocolType,
	)) {
		let inherited = refused.ancestor.methods[methodName]
		let ancestorName = describeProtocol(refused.ancestor.identity, scope)
		let declared = quotedSignatures(methodName, inherited)
		let conforms = `Whatever conforms to '${node.name.content}' conforms to '${ancestorName}' as well, so a call through '${ancestorName}'`

		if (source === null) {
			let written = node.methods[methodName]
			let overloads =
				written.nodeType === "OverloadedProtocolMethod" &&
				inherited.kind === "SimpleMethod"

			enrichment.diagnostics.reportError(
				`Protocol '${node.name.content}' restates '${methodName}' with a signature '${ancestorName}' does not accept`,
				written.name.position,
				{
					code: "incompatible-restatement",
					labels: [
						primary(
							written.name.position,
							`'${ancestorName}' declares it as ${declared}`,
						),
					],
					notes: [
						`${conforms} reaches this '${methodName}' and calls it as '${ancestorName}' declares it.`,
						...(overloads
							? [
									`A call through '${ancestorName}' reaches the one '${methodName}' it declares, and an 'overload' block keeps each of its signatures as an entry of its own, so none of them is that one.`,
								]
							: []),
					],
					helps: [
						overloads
							? `Restate '${methodName}' as the one signature '${ancestorName}' declares for it, ${declared}, and give the other signatures a name of their own.`
							: `Restate '${methodName}' with the signature '${ancestorName}' declares for it, ${declared}, or give this Method a name of its own.`,
					],
				},
			)

			continue
		}

		let sourceName = describeProtocol(source.ancestor.identity, scope)

		enrichment.diagnostics.reportError(
			`Protocol '${node.name.content}' inherits '${methodName}' with a signature '${ancestorName}' does not accept`,
			source.clause.protocol.position,
			{
				code: "incompatible-restatement",
				labels: [
					primary(
						source.clause.protocol.position,
						`'${methodName}' comes from '${sourceName}' as ${quotedSignatures(methodName, protocolType.methods[methodName])}`,
					),
					secondary(
						refused.clause.protocol.position,
						`'${ancestorName}' declares it as ${declared}`,
					),
				],
				notes: [
					`${conforms} reaches the '${methodName}' '${sourceName}' declares and calls it as '${ancestorName}' declares it.`,
				],
				helps: [
					`Declare '${methodName}' with one signature in '${sourceName}' and '${ancestorName}', or give one of the two Methods a name of its own.`,
				],
			},
		)
	}
}

// A Method's signatures as a reader writes them, each quoted.
function quotedSignatures(
	methodName: string,
	method: common.MethodType,
): string {
	let prefix =
		method.kind === "StaticMethod" ||
		method.kind === "OverloadedStaticMethod"
			? "static "
			: ""

	return (signaturesOf(method) ?? [])
		.map(
			(signature) =>
				`'${prefix}${printSignature(signature, methodName)}'`,
		)
		.join(" and ")
}

function enrichTypeAliasStatement(
	node: parser.TypeAliasStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.Type,
): common.typed.TypeAliasStatementNode {
	reportDocumentationParameters(
		node.documentation,
		[],
		enrichment.diagnostics,
	)
	refuseDuplicateTypeParameters(node.generics, enrichment.diagnostics)

	let type = hoistedType ?? resolveTypeAliasStatementType(node, enrichment)

	if (hoistedType === undefined) {
		declareTypeInScope(node.name, type, enrichment)
	}

	return {
		nodeType: "TypeAliasStatement",
		name: enrichIdentifier(node.name, enrichment, type),
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, enrichment),
		),
		type,
		predicate:
			node.predicate === null
				? null
				: enrichAliasPredicate(node, node.predicate, type, enrichment),
		position: node.position,
		documentation: node.documentation,
	}
}

// The typed predicate, for the language server alone; the Type already holds
// the conjunct keys. Its Diagnostics are dropped, since resolution reported
// them. A generic refined Alias binds `@` to the base one level in.
function enrichAliasPredicate(
	node: parser.TypeAliasStatementNode,
	predicate: parser.ExpressionNode,
	type: common.Type,
	enrichment: Enrichment,
): common.typed.ExpressionNode {
	let refined =
		type.kind === "GenericAlias" && type.aliasedType.kind === "Refinement"
			? type.aliasedType
			: type

	let trial = enrichment.trial()

	return enrichExpression(
		predicate,
		trial.within(
			scopeWithRefinedSelf(
				refined.kind === "Refinement" ? refined.base : refined,
				trial.within(refinementPredicateScope(node, trial)),
			),
		),
	)
}

function enrichChoiceDeclarationStatement(
	node: parser.ChoiceDeclarationStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.UnionType | common.GenericAliasType,
): common.typed.ChoiceDeclarationStatementNode {
	reportDocumentationParameters(
		node.documentation,
		[],
		enrichment.diagnostics,
	)
	refuseDuplicateTypeParameters(node.generics, enrichment.diagnostics)

	let type =
		hoistedType ?? resolveChoiceDeclarationStatementType(node, enrichment)

	if (hoistedType === undefined) {
		declareTypeInScope(node.name, type, enrichment)
	}

	// A generic Choice is a Generic Alias over the Union of its Cases.
	let bodyUnion = type.kind === "GenericAlias" ? type.aliasedType : type
	let caseTypes =
		bodyUnion.kind === "Union"
			? bodyUnion.types.filter(
					(member): member is common.CaseType =>
						member.kind === "Case",
				)
			: []
	let isUnitChoice =
		caseTypes.length > 0 &&
		caseTypes.every((member) => member.unitChoice === true)

	return {
		nodeType: "ChoiceDeclarationStatement",
		name: enrichIdentifier(node.name, enrichment, type),
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, enrichment),
		),
		// A duplicate Case was reported and dropped from the Union, so its name
		// borrows the surviving Case's Type. The fallback carries `unitChoice`
		// when every Case does.
		cases: node.cases.map((choiceCase) => {
			let caseType = caseTypes.find(
				(candidate) => candidate.name === choiceCase.name.content,
			) ?? {
				kind: "Case" as const,
				choice: choiceIdentity(
					modulePathOf(enrichment.scope),
					node.name.content,
				),
				name: choiceCase.name.content,
				members: {},
				...(isUnitChoice ? { unitChoice: true as const } : {}),
			}

			return {
				name: {
					nodeType: "Identifier" as const,
					content: choiceCase.name.content,
					position: choiceCase.name.position,
					type: caseType,
				},
				type: caseType,
				defaultValue: enrichCasePayloadDefault(
					choiceCase,
					caseType,
					enrichment,
				),
			}
		}),
		type,
		position: node.position,
		headPosition: headPositionOf(node.position, [
			node.name.position,
			...node.generics.map((generic) => generic.position),
		]),
		documentation: node.documentation,
	}
}

// A Case payload's `= { … }`, read against the payload Record in the Module's
// own Scope and baked into the Case Type. See "Case payload defaults" in
// DEVELOPMENT.md.
function enrichCasePayloadDefault(
	choiceCase: parser.ChoiceCaseNode,
	caseType: common.CaseType,
	enrichment: Enrichment,
): common.typed.ExpressionNode | null {
	if (choiceCase.defaultValue === null) {
		return null
	}

	let payloadType: common.RecordType = {
		kind: "Record",
		members: caseType.members,
	}
	let value = enrichExpression(
		choiceCase.defaultValue,
		enrichment,
		payloadType,
	)

	// Already reported by the resolver for a generic Choice. Enriched anyway,
	// so the language server answers inside it.
	if (caseType.choiceGenerics !== undefined) {
		return value
	}

	// The resolver registers no default that is not a Record Literal, so it is
	// refused here, and `payloadDefault` is present after this check.
	if (
		value.nodeType !== "RecordValue" ||
		value.type.kind !== "Record" ||
		caseType.payloadDefault === undefined
	) {
		reportCaseDefaultNotARecordLiteral(
			value,
			caseType,
			enrichment.diagnostics,
		)

		return value
	}

	// A written member carries its own evidence for a refinement, and a
	// Function refused as a value is a hole, reported where it is written.
	let written = admittedPartialType(payloadType, value.type, value)

	if (!isPartialOf(payloadType, written)) {
		// A partial, so a member the default leaves out is not missing. Only
		// what it writes can be wrong.
		let record = recordMismatchEvidence(payloadType, written, value, {
			partial: true,
			subject: `'#${caseType.name}'`,
		})

		enrichment.diagnostics.reportError(
			`This default does not fit Case '#${caseType.name}'`,
			record.lead?.position ?? choiceCase.defaultValue.position,
			{
				code: "default-type-mismatch",
				labels: [
					record.lead ??
						primary(
							choiceCase.defaultValue.position,
							`this is ${withArticle(describeType(value.type))}`,
						),
					...record.labels,
				],
				notes: [
					`'#${caseType.name}' carries ${withArticle(describeType(payloadType))}.`,
					...record.notes,
					"A payload default may fill in only some of those members; it may not name one the payload does not declare, nor give one a value of another Type.",
				],
				helps: [
					...record.helps,
					`Write the members of ${describeType(payloadType)} this default means to fill in.`,
				],
				data: record.data,
			},
		)

		return value
	}

	let literal = true
	let baked: Record<string, common.typed.ExpressionNode> = {}

	for (let [name, member] of Object.entries(value.members)) {
		let result = bakeCaseDefaultValue(member, enrichment, [])

		if ("baked" in result) {
			baked[name] = result.baked
		} else {
			literal = false
		}
	}

	if (literal) {
		caseType.payloadDefault.values = baked
	}

	return value
}

// A payload default's value as data baked into the Case Type, or the Node the
// walk gave up at.
type BakedCaseDefault =
	| { baked: common.typed.ExpressionNode }
	| { offending: common.typed.ExpressionNode }

// One value of a payload default resolved to data. See "Case payload defaults"
// in DEVELOPMENT.md.
function bakeCaseDefaultValue(
	node: common.typed.ExpressionNode,
	enrichment: Enrichment,
	through: ReadonlyArray<string>,
): BakedCaseDefault {
	switch (node.nodeType) {
		// An interpolated String holds Expressions and is absent. A bare
		// `#Case` is a Case value with a null payload.
		case "IntegerValue":
		case "RationalValue":
		case "StringValue":
		case "BooleanValue":
			return { baked: node }
		case "ListValue": {
			let values: Array<common.typed.ExpressionNode> = []
			let changed = false

			for (let value of node.values) {
				let result = bakeCaseDefaultValue(value, enrichment, through)

				if (!("baked" in result)) {
					return result
				}

				changed ||= result.baked !== value
				values.push(result.baked)
			}

			// The Node itself where nothing under it was a name.
			return { baked: changed ? { ...node, values } : node }
		}
		case "RecordValue": {
			let members: Record<string, common.typed.ExpressionNode> = {}
			let changed = false

			for (let [name, member] of Object.entries(node.members)) {
				let result = bakeCaseDefaultValue(member, enrichment, through)

				if (!("baked" in result)) {
					return result
				}

				changed ||= result.baked !== member
				members[name] = result.baked
			}

			return { baked: changed ? { ...node, members } : node }
		}
		case "CaseValue": {
			if (node.value === null) {
				return { baked: node }
			}

			let result = bakeCaseDefaultValue(node.value, enrichment, through)

			if (!("baked" in result)) {
				return result
			}

			return {
				baked:
					result.baked === node.value
						? node
						: { ...node, value: result.baked },
			}
		}
		case "Identifier":
			return bakeNamedCaseDefaultValue(node, enrichment, through)
		default:
			if (through.length === 0 && !alreadyReportedAbout(node)) {
				reportCaseDefaultNotWrittenDown(node, enrichment.diagnostics)
			}

			return { offending: node }
	}
}

// Whether the value was already reported: an Error, such as a Constant named
// before its declaration, or a Function refused as a value.
function alreadyReportedAbout(node: common.typed.ExpressionNode): boolean {
	return typeContainsError(node.type) || isReportedValue(node.type)
}

// A name in a payload default stands for this Module's Constant whose value is
// written down. Anything else is refused.
function bakeNamedCaseDefaultValue(
	node: common.typed.IdentifierNode,
	enrichment: Enrichment,
	through: ReadonlyArray<string>,
): BakedCaseDefault {
	let name = node.content
	// The declaring Scope's map, so a binding that shadows a Module Constant
	// answers nothing.
	let declaring = findDeclaringScope(name, enrichment.scope)
	let value = declaring?.constantValues?.[name]

	// A Constant can only name Constants declared before it, so no cycle
	// arises, but the guard keeps the walk terminating regardless.
	if (value === undefined || through.includes(name)) {
		if (through.length === 0 && !alreadyReportedAbout(node)) {
			reportCaseDefaultNameNotAConstant(
				node,
				declaring,
				enrichment.diagnostics,
			)
		}

		return { offending: node }
	}

	let result = bakeCaseDefaultValue(value, enrichment, [...through, name])

	if ("baked" in result || through.length > 0) {
		return result
	}

	reportCaseDefaultConstantNotALiteral(
		node,
		declaring,
		result.offending,
		enrichment.diagnostics,
	)

	return result
}

// One code, read four ways: a payload default must be data by the time the Case
// Type carries it.
const CASE_DEFAULT_NOTE =
	"A payload default is spliced into every construction of its Case, and a construction may stand in a Module that never named the Choice — so the value travels with the Case Type, and a name read where the Case is built would be a name that is not there."

const CASE_DEFAULT_HELP =
	"Write a literal — a Number, a String, a Boolean, or a List, Record or Case value built out of those — or name a Constant of this Module whose value is one."

function reportCaseDefaultNotARecordLiteral(
	node: common.typed.ExpressionNode,
	caseType: common.CaseType,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`The default for Case '#${caseType.name}' is not a Record Literal`,
		node.position,
		{
			code: "case-default-not-a-literal",
			labels: [
				primary(
					node.position,
					"this names a value rather than writing one",
				),
			],
			notes: [
				"Which members a default fills in is read off the ones it writes, so the default itself is spelled out even where the values in it are names.",
				CASE_DEFAULT_NOTE,
			],
			// The member names fill the Help, while the values stay `…`, since
			// which value the reader meant can not be known.
			helps: [
				`Write the members out — '= { ${Object.keys(caseType.members)
					.map((member) => `${member} = …`)
					.join(
						", ",
					)} }' names every member of '#${caseType.name}', and a default may fill in any of them.`,
			],
		},
	)
}

function reportCaseDefaultNotWrittenDown(
	node: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"This value in a payload default is not a literal",
		node.position,
		{
			code: "case-default-not-a-literal",
			labels: [
				primary(
					node.position,
					"this is worked out rather than written down",
				),
			],
			notes: [CASE_DEFAULT_NOTE],
			helps: [CASE_DEFAULT_HELP],
		},
	)
}

function reportCaseDefaultNameNotAConstant(
	node: common.typed.IdentifierNode,
	declaring: enricher.Scope | null,
	diagnostics: Diagnostics,
): void {
	let name = node.content

	diagnostics.reportError(
		`'${name}' is not a Constant of this Module`,
		node.position,
		{
			code: "case-default-not-a-literal",
			labels: [
				primary(node.position, `this default value names '${name}'`),
				...declarationLabel(name, declaring),
			],
			notes: [
				declaring !== null && !declaring.constants.has(name)
					? "A Variable holds whatever it was last assigned; a payload default is read once, where the Choice is declared."
					: "A payload default is read where the Choice is declared, so the only name it can follow is a Constant declared in the same Module.",
				CASE_DEFAULT_NOTE,
			],
			helps: [CASE_DEFAULT_HELP],
		},
	)
}

function reportCaseDefaultConstantNotALiteral(
	node: common.typed.IdentifierNode,
	declaring: enricher.Scope | null,
	offending: common.typed.ExpressionNode,
	diagnostics: Diagnostics,
): void {
	let name = node.content

	diagnostics.reportError(
		`The Constant '${name}' does not hold a literal`,
		node.position,
		{
			code: "case-default-not-a-literal",
			labels: [
				primary(node.position, `this default value names '${name}'`),
				secondary(
					offending.position,
					"this is worked out rather than written down",
				),
				...declarationLabel(name, declaring, offending.position),
			],
			notes: [CASE_DEFAULT_NOTE],
			helps: [
				`Give '${name}' a value that is written down, or write this default's value out here.`,
			],
		},
	)
}

// Left out for a name the compiler declared, which has no source. Also left out
// where the declaration stands on a span a label marks, as a Pattern binding's
// does.
function declarationLabel(
	name: string,
	declaring: enricher.Scope | null,
	taken?: common.Position,
): Array<common.DiagnosticLabel> {
	let position = declaring?.declarations[name]

	if (
		position === undefined ||
		(taken !== undefined && samePosition(position, taken))
	) {
		return []
	}

	return [secondary(position, `'${name}' is declared here`)]
}

// The condition is enriched before the branch Scopes exist, because narrowing
// reads the typed condition: which Namespace and Overload answered, and the
// receiver's Type.
function enrichIfElseStatementNode(
	node: parser.IfElseStatementNode,
	enrichment: Enrichment,
): common.typed.IfElseStatementNode {
	let { scope } = enrichment

	let condition = enrichExpression(node.condition, enrichment)
	let narrowings = trueBranchNarrowings(condition, scope)
	// What the condition leaves its `else`: that branch's Scope, and whether it
	// established anything.
	let complements = falseBranchNarrowings(condition, scope)
	let trueScope = branchScope(narrowings, enrichment)
	let falseScope = branchScope(complements, enrichment)
	let trueBody = node.trueBody.flatMap((node) =>
		enrichNode(node, enrichment.within(trueScope)),
	)

	reportRedundantKeyCheck(condition, trueBody, enrichment.diagnostics)

	let falseBody = node.falseBody.flatMap((node) =>
		enrichNode(node, enrichment.within(falseScope)),
	)
	let trueLeaves = alwaysLeaves(trueBody)

	// The branch that falls through decides what the rest of the block knows.
	if (trueLeaves !== alwaysLeaves(falseBody)) {
		narrowRestOfBlock(trueLeaves ? complements : narrowings, scope)
	}

	return {
		nodeType: "IfElseStatement",
		condition,
		narrows: narrowings.length > 0,
		narrowsFalse: complements.length > 0,
		trueBody,
		falseBody,
		position: node.position,
	}
}

function enrichIfStatement(
	node: parser.IfStatementNode,
	enrichment: Enrichment,
): common.typed.IfStatementNode {
	let { scope } = enrichment

	let condition = enrichExpression(node.condition, enrichment)
	let narrowings = trueBranchNarrowings(condition, scope)
	let bodyScope = branchScope(narrowings, enrichment)
	let body = node.body.flatMap((node) =>
		enrichNode(node, enrichment.within(bodyScope)),
	)

	reportRedundantKeyCheck(condition, body, enrichment.diagnostics)

	// Past a guard that leaves, the rest of the block holds its complement.
	if (alwaysLeaves(body)) {
		narrowRestOfBlock(falseBranchNarrowings(condition, scope), scope)
	}

	return {
		nodeType: "IfStatement",
		condition,
		narrows: narrowings.length > 0,
		body,
		position: node.position,
	}
}

// The label a Dictionary lookup writes its key under, shared by both `value`
// Overloads.
const keyArgumentLabel = "at"

// `hasKey` is the lookup itself: its body is `@::value(at key)::hasValue()`. A
// branch guarded by it that opens with the same `value(at:)` asks twice.
// Reported only for a plain `hasKey` on a name, with a key written alike and no
// call, and the lookup in the branch's first Statement.
function reportRedundantKeyCheck(
	condition: common.typed.ExpressionNode,
	body: Array<common.typed.ImplementationNode>,
	diagnostics: Diagnostics,
): void {
	let check = writtenKeyCheck(condition)
	let first = body[0]

	if (check === null || first === undefined) {
		return
	}

	let lookup = writtenKeyLookup(first, check)

	if (lookup === null) {
		return
	}

	diagnostics.reportWarning(
		"This key is looked up twice",
		condition.position,
		{
			code: "redundant-key-check",
			labels: [
				primary(condition.position, "asked here"),
				secondary(lookup.position, "and answered here"),
			],
			notes: [
				"'hasKey' is a lookup of its own — it asks the Dictionary for the key's value and answers whether it found one.",
			],
			helps: [
				"Ask 'value(at:)' once and match its Optional, or use 'value(at:defaultingTo:)' or 'update(at:with:)'.",
			],
		},
	)
}

// The guarded Dictionary's name and the key's spelling, which the branch must
// repeat.
type WrittenKeyCheck = { receiver: string; key: string }

// A condition that is exactly one `hasKey` on a named Dictionary, or null.
function writtenKeyCheck(
	condition: common.typed.ExpressionNode,
): WrittenKeyCheck | null {
	if (
		condition.nodeType !== "MethodInvocation" ||
		condition.member.name !== "hasKey" ||
		condition.base.nodeType !== "Identifier" ||
		refinableBaseTag(condition.base.type) !== "Dictionary" ||
		condition.arguments.length !== 1
	) {
		return null
	}

	let key = writtenKeySpelling(condition.arguments[0]!.value)

	return key === null ? null : { receiver: condition.base.content, key }
}

// How a key was written, as a comparable String, or null for a key that was
// worked out. A literal, a name, a bare Case and a member path of a name read
// alike both times and run nothing.
function writtenKeySpelling(node: common.typed.ExpressionNode): string | null {
	switch (node.nodeType) {
		case "StringValue":
			return `string:${node.value}`
		case "IntegerValue":
			return `integer:${node.value}`
		case "RationalValue":
			return `rational:${node.numerator}/${node.denominator}`
		case "BooleanValue":
			return `boolean:${node.value}`
		case "Identifier":
			return `name:${node.content}`
		case "CaseValue":
			return node.value === null
				? `case:${node.choice?.content ?? ""}#${node.caseName.content}`
				: null
		case "Lookup":
			// A path off a name, so the chain's base is only read.
			if (
				node.base.nodeType !== "Identifier" &&
				node.base.nodeType !== "Lookup"
			) {
				return null
			}

			let base = writtenKeySpelling(node.base)

			return base === null ? null : `${base}.${node.member.content}`
		default:
			return null
	}
}

// The `value(at:)` the guard already asked, found in the Statement's own
// Expressions. Every Node kind is named, because a Function literal's body and
// a Match Handler's are left out on purpose.
function writtenKeyLookup(
	node: common.typed.ImplementationNode,
	check: WrittenKeyCheck,
): common.typed.MethodInvocationNode | null {
	switch (node.nodeType) {
		case "MethodInvocation":
			if (isKeyLookup(node, check)) {
				return node
			}

			return firstWrittenKeyLookup(
				[
					node.base,
					...node.arguments.map((argument) => argument.value),
				],
				check,
			)
		case "FunctionInvocation":
			return firstWrittenKeyLookup(
				[
					node.name,
					...node.arguments.map((argument) => argument.value),
				],
				check,
			)
		case "Lookup":
			return writtenKeyLookup(node.base, check)
		case "ExistentialValue":
			return writtenKeyLookup(node.value, check)
		case "Combination":
			return firstWrittenKeyLookup([node.lhs, node.rhs], check)
		case "CaseValue":
			return node.value === null
				? null
				: writtenKeyLookup(node.value, check)
		case "RecordValue":
			return firstWrittenKeyLookup(Object.values(node.members), check)
		case "ListValue":
			return firstWrittenKeyLookup(node.values, check)
		case "DictionaryValue":
			return firstWrittenKeyLookup(
				node.entries.flatMap((entry) => [entry.key, entry.value]),
				check,
			)
		case "InterpolatedStringValue":
			return firstWrittenKeyLookup(
				node.segments.flatMap((segment) =>
					segment.kind === "expression" ? [segment.expression] : [],
				),
				check,
			)
		// The subject is read where the Match stands; its Handlers are bodies.
		case "Match":
			return writtenKeyLookup(node.value, check)
		// A `define` evaluates its first arm's condition unconditionally, or
		// its `otherwise` value without arms. Everything else runs
		// conditionally and is a body here.
		case "Define": {
			let first = node.arms[0]

			return writtenKeyLookup(
				first === undefined ? node.otherwise.value : first.condition,
				check,
			)
		}
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
		case "PatternDeclarationStatement":
		case "VariableAssignmentStatement":
		case "ExpectStatement":
		case "RequireStatement":
		case "RefutableConstantStatement":
			return writtenKeyLookup(node.value, check)
		case "ReturnStatement":
			return writtenKeyLookup(node.expression, check)
		case "IfStatement":
		case "IfElseStatement":
			return writtenKeyLookup(node.condition, check)
		// Neither keyword opens a body, so the walk carries on through the
		// operand.
		case "Start":
		case "Complete":
			return writtenKeyLookup(node.expression, check)
		// A refused value stops the walk, so no Diagnostic cascades inside
		// refused text.
		case "RefusedValue":
		case "Identifier":
		case "Self":
		case "StringValue":
		case "IntegerValue":
		case "RationalValue":
		case "BooleanValue":
		case "FunctionValue":
		case "MemberPath":
		case "NamespaceDefinitionStatement":
		case "ProtocolDeclarationStatement":
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
		case "FunctionStatement":
			return null
	}
}

function firstWrittenKeyLookup(
	nodes: Array<common.typed.ImplementationNode>,
	check: WrittenKeyCheck,
): common.typed.MethodInvocationNode | null {
	for (let node of nodes) {
		let found = writtenKeyLookup(node, check)

		if (found !== null) {
			return found
		}
	}

	return null
}

// Both `value` Overloads count, the Optional one and the `defaultingTo` one,
// since the guard is redundant either way.
function isKeyLookup(
	node: common.typed.MethodInvocationNode,
	check: WrittenKeyCheck,
): boolean {
	let key = node.arguments[0]

	return (
		node.member.name === "value" &&
		node.base.nodeType === "Identifier" &&
		node.base.content === check.receiver &&
		key !== undefined &&
		key.name === keyArgumentLabel &&
		writtenKeySpelling(key.value) === check.key
	)
}

function enrichReturnStatement(
	node: parser.ReturnStatementNode,
	enrichment: Enrichment,
): common.typed.ReturnStatementNode {
	return {
		nodeType: "ReturnStatement",
		// The nearest declared return Type, the Function's or a Handler's
		// Match's, is the expected Type.
		expression: enrichExpression(
			node.expression,
			enrichment,
			findExpectedReturnType(enrichment.scope),
		),
		position: node.position,
	}
}

function enrichFunctionStatement(
	node: parser.FunctionStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.FunctionType,
): common.typed.FunctionStatementNode {
	let type =
		hoistedType ?? resolveFunctionSignatureType(node.value, enrichment)

	if (hoistedType === undefined) {
		declareVariableInScope(node.name, type, enrichment, "constant")
	}

	return {
		nodeType: "FunctionStatement",
		name: enrichIdentifier(node.name, enrichment, type),
		value: enrichFunctionDefinition(node.value, enrichment),
		position: node.position,
		headPosition: headPositionOf(node.position, [
			node.name.position,
			...node.value.generics.map((generic) => generic.position),
			node.value.parameterListPosition,
			node.value.returnType?.position,
		]),
		type,
	}
}

// A bodied entry of an `overload function` block becomes its own top-level
// Function, named `loop__overload$N` for its index among all the block's
// entries. A native entry keeps its slot, so call sites and native exports
// agree. The name is baked in here and never declared into Scope.
export function enrichOverloadedFunctionStatement(
	node: parser.OverloadedFunctionStatementNode,
	enrichment: Enrichment,
	hoistedType?: common.Type | common.ProtocolType,
): Array<common.typed.FunctionStatementNode> {
	let overloadedType =
		hoistedType !== undefined &&
		hoistedType.kind === "OverloadedStaticMethod"
			? hoistedType
			: resolveOverloadedFunctionStatementType(node, enrichment)

	let statements: Array<common.typed.FunctionStatementNode> = []

	for (let [index, entry] of node.methods.entries()) {
		if (entry.nodeType === "NativeMethodSignature") {
			continue
		}

		// The hoisted `overloads[index]` as a Function Type, which call sites
		// resolve against.
		let type: common.FunctionType = {
			kind: "Function",
			...overloadedType.overloads[index]!,
		}

		statements.push({
			nodeType: "FunctionStatement",
			name: {
				nodeType: "Identifier",
				content: overloadName(node.name.content, index),
				position: entry.position,
				type,
			},
			value: enrichFunctionDefinition(entry.value, enrichment),
			position: entry.position,
			headPosition: headPositionOf(entry.position, [
				...entry.value.generics.map((generic) => generic.position),
				entry.value.parameterListPosition,
				entry.value.returnType?.position,
			]),
			type,
		})
	}

	return statements
}

// #endregion

// #region Helpers

// A name the compiler declared, such as `@` or a builtin, is a bare string with
// no Position to underline.
function reportDuplicateDeclaration(
	identifier: parser.IdentifierNode | string,
	name: string,
	firstDeclarationPosition: common.Position | null,
	code: common.DiagnosticCode,
	kind: string,
	diagnostics: Diagnostics,
	notes: Array<string> = [],
): void {
	let message = `${kind} '${name}' is already declared`

	if (typeof identifier === "string") {
		diagnostics.reportError(message, null, { code, labels: [] })

		return
	}

	diagnostics.reportError(message, identifier.position, {
		code,
		labels: [
			primary(identifier.position, "declared a second time here"),
			...(firstDeclarationPosition === null
				? []
				: [secondary(firstDeclarationPosition, "first declared here")]),
		],
		notes,
	})
}

// Whether a declared name may be assigned again.
export type BindingKind = "constant" | "variable"

export function declareVariableInScope(
	identifier: parser.IdentifierNode | string,
	type: common.Type,
	enrichment: Enrichment,
	binding: BindingKind = "variable",
): enricher.Scope {
	let { scope } = enrichment

	const variableName =
		typeof identifier === "string" ? identifier : identifier.content

	refuseShadowingAfterRead(identifier, enrichment)

	if (scope.members[variableName] != null) {
		reportDuplicateDeclaration(
			identifier,
			variableName,
			scope.declarations[variableName] ?? null,
			"duplicate-variable",
			"Variable",
			enrichment.diagnostics,
			scope.printed !== undefined && variableName === printedName
				? [
						"Inside a test, 'printed' is what the test has printed so far.",
					]
				: [],
		)
	}

	bindValue(scope, variableName, type)

	if (typeof identifier !== "string") {
		scope.declarations[variableName] = identifier.position
	}

	if (binding === "constant") {
		scope.constants.add(variableName)
	} else {
		scope.constants.delete(variableName)
	}

	return scope
}

export function findDeclaringScope(
	name: string,
	scope: enricher.Scope,
): enricher.Scope | null {
	let searchScope: enricher.Scope | null = scope

	while (searchScope !== null) {
		if (searchScope.members[name] != null) {
			return searchScope
		}

		searchScope = searchScope.parent
	}

	return null
}

function declareTypeInScope(
	identifier: parser.IdentifierNode | string,
	type: common.Type,
	enrichment: Enrichment,
): enricher.Scope {
	let { scope } = enrichment

	const variableName =
		typeof identifier === "string" ? identifier : identifier.content

	if (variableName === "Self") {
		reportReservedTypeName(
			typeof identifier === "string" ? null : identifier.position,
			enrichment.diagnostics,
		)
	} else if (scope.types[variableName] != null) {
		reportDuplicateDeclaration(
			identifier,
			variableName,
			null,
			"duplicate-type",
			"Type",
			enrichment.diagnostics,
		)
	}

	bindType(scope, variableName, type)

	return scope
}

function declareProtocolInScope(
	identifier: parser.IdentifierNode,
	protocolType: common.ProtocolType,
	enrichment: Enrichment,
): enricher.Scope {
	let { scope } = enrichment

	if (scope.protocols[identifier.content] != null) {
		reportDuplicateDeclaration(
			identifier,
			identifier.content,
			null,
			"duplicate-protocol",
			"Protocol",
			enrichment.diagnostics,
		)
	}

	bindProtocol(scope, identifier.content, protocolType)
	registerProtocol(scope, protocolType)

	return scope
}

function enrichMembers(
	members: Record<string, parser.RecordValueMemberNode>,
	enrichment: Enrichment,
	expectedMemberTypes: Record<string, common.Type> | null = null,
): Record<string, common.typed.ExpressionNode> {
	let result: Record<string, common.typed.ExpressionNode> = {}

	for (let [memberKey, memberValue] of Object.entries(members)) {
		result[memberKey] = enrichMember(
			memberValue,
			enrichment,
			expectedMemberTypes?.[memberKey] ?? null,
		)
	}

	return result
}

// A shorthand member's value is its own name, read with the flag that says it
// stands in both positions. `asValue` drops a Function's defaults as anywhere
// else. A path key's leaf is read here too.
export function enrichMember(
	member: parser.RecordValueMemberNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
): common.typed.ExpressionNode {
	// A member without a value is a braced descend, which `pathUpdate` reaches
	// through `stepInto` and never asks for here.
	let value = member.value!

	// A bare path key, reported where its key list was read, reads a binding
	// only where the Scope holds one. Otherwise it is a refused value, so the
	// name is not reported again.
	if (
		member.steps !== undefined &&
		member.shorthand === true &&
		!bindsLastStep(member, enrichment.scope)
	) {
		return enrichRefusedValue(
			{ nodeType: "RefusedValue", base: value, position: value.position },
			enrichment,
		)
	}

	if (member.shorthand === true && value.nodeType === "Identifier") {
		return asValue(
			enrichIdentifierExpression(value, enrichment, {
				shorthandMember: true,
			}),
		)
	}

	return enrichExpression(value, enrichment, expectedType)
}

// What the item position of an expected Type wants. Several Lists in a Union
// offer the Union of their item Types. `null` where no arm is a List.
function expectedListItemType(
	expectedType: common.Type | null,
): common.Type | null {
	if (expectedType === null) {
		return null
	}

	let itemTypes = unionArmsOf(expectedType).flatMap((member) =>
		member.kind === "List" ? [member.itemType] : [],
	)

	return itemTypes.length === 0 ? null : buildUnion(itemTypes)
}

// The same for a Record's members, keyed by name. A member offered by several
// arms is their Union.
export function expectedRecordMembers(
	expectedType: common.Type | null,
): Record<string, common.Type> | null {
	if (expectedType === null) {
		return null
	}

	let records = unionArmsOf(expectedType).flatMap((member) =>
		member.kind === "Record" ? [member] : [],
	)

	if (records.length === 0) {
		return null
	}

	// A null prototype, since the keys are source member names, and a member
	// called `toString` would otherwise find the prototype's function.
	let members: Record<string, Array<common.Type>> = Object.create(null)

	for (let record of records) {
		for (let [name, type] of Object.entries(record.members)) {
			;(members[name] ??= []).push(type)
		}
	}

	return Object.fromEntries(
		Object.entries(members).map(([name, types]) => [
			name,
			buildUnion(types),
		]),
	)
}

// The frame a native Method's default needs. A native has no body, but a
// default on it is an Essence Expression to enrich and lower; see
// `NativeShimNode`. Its Scope matches a bodied Method's of the same shape.
function enrichNativeShim(
	memberName: string,
	overloadIndex: number | null,
	signature: parser.NativeMethodSignatureNode,
	enrichment: Enrichment,
	selfType: common.Type | null,
	methodType: common.Type | undefined,
	isStatic: boolean,
): common.typed.NativeShimNode | null {
	if (
		!signature.parameters.some(
			(parameter) => parameter.defaultValue !== null,
		)
	) {
		return null
	}

	let newScope = methodScope(
		signature.generics,
		enrichment,
		selfType,
		isStatic,
	)

	// `signaturesOf` already drops the receiver Parameter. An Overload block's
	// entry is its numbered slot; any other Method has one entry.
	let resolved = signaturesOf(methodType ?? { kind: "Error" })?.[
		overloadIndex ?? 0
	]

	let parameters = enrichParameterList(
		signature.parameters,
		enrichment.within(newScope),
		resolved?.parameterTypes,
	)

	return {
		nodeType: "NativeShim",
		memberName,
		overloadIndex,
		isStatic,
		parameters,
		// Read off the resolved signature, which the native contract generator
		// counts witness slots from, so frame and contract agree.
		conformances: (resolved?.generics ?? [])
			.filter((generic) => generic.constraint != null)
			.map((generic) => generic.name),
	}
}

function enrichMethods(
	members: parser.NamespaceMethods,
	enrichment: Enrichment,
	selfType: common.Type | null,
	methodTypes: Record<string, common.MethodType>,
	// The constrained Namespace Type Parameters for each fulfilling Method, one
	// list per Overload.
	injectedGenerics: Map<
		string,
		Array<Array<common.typed.GenericDeclarationNode>>
	> = new Map(),
	// The Namespace's own Type Parameters, so a Method's `<…>` is split here as
	// resolution split it.
	namespaceGenerics: Array<common.GenericDeclaration> = [],
): {
	methods: common.typed.Methods
	nativeShims: Array<common.typed.NativeShimNode>
} {
	let result: common.typed.Methods = {}
	let nativeShims: Array<common.typed.NativeShimNode> = []

	let addShim = (shim: common.typed.NativeShimNode | null): void => {
		if (shim !== null) {
			nativeShims.push(shim)
		}
	}

	for (let [memberKey, memberValue] of Object.entries(members)) {
		// A native Method has no body to enrich or emit. It stays in the
		// Namespace Type, and a default on it gets a synthesized frame.
		if (
			memberValue.nodeType === "SimpleMethodSignature" ||
			memberValue.nodeType === "StaticMethodSignature"
		) {
			addShim(
				enrichNativeShim(
					memberKey,
					null,
					memberValue.signature,
					enrichment,
					selfType,
					methodTypes[memberKey],
					memberValue.nodeType === "StaticMethodSignature",
				),
			)

			continue
		}

		// Typed as the Method, so a Type at the cursor on the name describes
		// the Method.
		let name: common.typed.IdentifierNode = {
			nodeType: "Identifier",
			content: memberKey,
			position: memberValue.name.position,
			type: methodTypes[memberKey] ?? { kind: "Unknown" },
		}

		let injected = injectedGenerics.get(memberKey) ?? []
		let own = methodGenericSplits(
			memberValue,
			namespaceGenerics,
			enrichment,
		).map((split) => split.own)

		if (memberValue.nodeType === "SimpleMethod") {
			result[memberKey] = {
				nodeType: "SimpleMethod",
				name,
				method: enrichMethodFunctionValue(
					memberValue,
					enrichment,
					selfType,
					injected[0] ?? [],
					own[0] ?? memberValue.method.value.generics,
				),
			}
		} else if (memberValue.nodeType === "StaticMethod") {
			result[memberKey] = {
				nodeType: "StaticMethod",
				name,
				method: enrichMethodFunctionValue(
					memberValue,
					enrichment,
					selfType,
					injected[0] ?? [],
					own[0] ?? memberValue.method.value.generics,
				),
			}
		} else if (memberValue.nodeType === "OverloadedMethod") {
			result[memberKey] = {
				nodeType: "OverloadedMethod",
				name,
				methods: enrichMethodsFunctionValue(
					memberValue,
					enrichment,
					selfType,
					injected,
					own,
				),
				// Every Overload is bodied, so the indices are the identity.
				overloadIndices: memberValue.methods.map((_, index) => index),
			}
		} else if (memberValue.nodeType === "OverloadedStaticMethod") {
			result[memberKey] = {
				nodeType: "OverloadedStaticMethod",
				name,
				methods: enrichMethodsFunctionValue(
					memberValue,
					enrichment,
					selfType,
					injected,
					own,
				),
				overloadIndices: memberValue.methods.map((_, index) => index),
			}
		} else {
			// An Overload block in a `declarations { … }` Program may mix
			// bodied and native entries, and only bodied ones reach the typed
			// Node. Each keeps its original index in `overloadIndices`, which
			// the `__overload$N` name is built from.
			let bodied: Array<parser.FunctionValueNode> = []
			let bodiedIndices: Array<number> = []
			let bodiedInjected: Array<
				Array<common.typed.GenericDeclarationNode>
			> = []
			let bodiedOwn: Array<Array<parser.GenericDeclarationNode>> = []

			let isStatic =
				memberValue.nodeType === "OverloadedStaticMethodSignatures"

			for (let [index, overload] of memberValue.methods.entries()) {
				if (overload.nodeType === "NativeMethodSignature") {
					addShim(
						enrichNativeShim(
							memberKey,
							index,
							overload,
							enrichment,
							selfType,
							methodTypes[memberKey],
							isStatic,
						),
					)

					continue
				}

				bodied.push(overload)
				bodiedIndices.push(index)
				bodiedInjected.push(injected[index] ?? [])
				bodiedOwn.push(own[index] ?? overload.value.generics)
			}

			if (bodied.length === 0) {
				continue
			}

			let nodeType =
				memberValue.nodeType === "OverloadedMethodSignatures"
					? ("OverloadedMethod" as const)
					: ("OverloadedStaticMethod" as const)

			result[memberKey] = {
				nodeType,
				name,
				methods: enrichMethodsFunctionValue(
					{
						nodeType,
						name: memberValue.name,
						methods: bodied,
						position: memberValue.position,
						documentation: memberValue.documentation,
					},
					enrichment,
					selfType,
					bodiedInjected,
					bodiedOwn,
				),
				overloadIndices: bodiedIndices,
			}
		}
	}

	return { methods: result, nativeShims }
}

// A Parameter list, each declared in Scope, with every name a Pattern binds.
export function enrichParameterList(
	nodes: Array<parser.ParameterNode>,
	enrichment: Enrichment,
	contextualParameters?: Array<common.Parameter | undefined>,
): Array<common.typed.ParameterNode> {
	let parameters: Array<common.typed.ParameterNode> = []
	// Built once for the whole list, since every default is barred from the
	// same names. A list without defaults builds nothing.
	let barred = nodes.some((node) => node.defaultValue !== null)
		? barredParameterNames(nodes)
		: null

	for (let [index, node] of nodes.entries()) {
		parameters.push(
			enrichParameter(
				node,
				enrichment,
				contextualParameters?.[index],
				barred === null ? null : { names: barred, index },
			),
		)
	}

	return parameters
}

// Every name this Parameter list binds, with what a default may make of each.
// See "Parameter defaults" in DEVELOPMENT.md.
function barredParameterNames(
	nodes: Array<parser.ParameterNode>,
): Map<string, enricher.BarredParameterName> {
	let names = new Map<string, enricher.BarredParameterName>()

	for (let [index, node] of nodes.entries()) {
		let name = node.internalName

		if (name === null) {
			continue
		}

		if (name.nodeType === "Identifier") {
			names.set(name.content, {
				kind: "parameter",
				index,
				position: name.position,
			})

			continue
		}

		// Exactly the bindings `typePatternBindings` declares.
		for (let binding of irrefutablePatternBindings(name)) {
			names.set(binding.name.content, {
				kind: "pattern",
				index,
				position: binding.name.position,
			})
		}
	}

	return names
}

function enrichParameter(
	node: parser.ParameterNode,
	enrichment: Enrichment,
	// Set for an unannotated Parameter, whose Type and label came from the
	// expected signature.
	contextualParameter?: common.Parameter,
	// The names the list binds and this Parameter's index, so a default is told
	// what it may not read. Null for a list without defaults.
	barrier: enricher.Scope["parameterDefaultBarrier"] | null = null,
): common.typed.ParameterNode {
	let type =
		contextualParameter?.type ??
		(node.type === null
			? { kind: "Error" as const }
			: resolveType(node.type, enrichment))

	let defaultValue = enrichParameterDefault(node, type, enrichment, barrier)

	// A Pattern in place of the internal name. The Simplifier names the
	// Parameter after the Pattern's Position, which `parameterBase` spells. The
	// enricher declares that name too, as for a Pattern Declaration's base.
	let binder = node.internalName

	if (binder !== null && binder.nodeType !== "Identifier") {
		let base = patternBase(
			synthesizedName("parameter", binder.position),
			binder.position,
			type,
		)

		refuseRefutablePattern(binder, "Parameter", enrichment.diagnostics)
		declareVariableInScope(base.content, type, enrichment, "constant")

		return {
			nodeType: "Parameter",
			externalName: node.externalName
				? enrichIdentifier(node.externalName, enrichment, type)
				: null,
			internalName: null,
			bindings: typePatternBindings(binder, base, enrichment, "constant"),
			patternPosition: binder.position,
			position: node.position,
			type,
			inferredType: node.type === null ? type : null,
			defaultValue,
		}
	}

	// `_: Type` binds no name, which makes the Parameter unreferenceable.
	if (binder !== null) {
		declareVariableInScope(binder, type, enrichment, "constant")
	}

	return {
		nodeType: "Parameter",
		externalName: node.externalName
			? enrichIdentifier(node.externalName, enrichment, type)
			: null,
		internalName: binder ? enrichIdentifier(binder, enrichment) : null,
		position: node.position,
		type,
		inferredType: node.type === null ? type : null,
		defaultValue,
		...(node.lazyPosition === undefined ? {} : { lazy: true as const }),
	}
}

// The `= expression` a caller may leave out, read before this Parameter is
// declared and under `parameterDefaultBarrier`. See "Parameter defaults" in
// DEVELOPMENT.md.
function enrichParameterDefault(
	node: parser.ParameterNode,
	type: common.Type,
	enrichment: Enrichment,
	barrier: enricher.Scope["parameterDefaultBarrier"] | null,
): common.typed.ExpressionNode | null {
	let { scope } = enrichment

	if (node.defaultValue === null) {
		return null
	}

	if (barrier !== null) {
		scope.parameterDefaultBarrier = barrier
	}

	let value = enrichExpression(node.defaultValue, enrichment, type)

	delete scope.parameterDefaultBarrier

	let valueType = value.type
	// A Function refused as a value is reported where it is written, so it is
	// a hole here.
	let measured = measuredValue(value)

	// A Literal default names only what its Type declares. See "Undeclared
	// members" in packages/compiler/src/helpers/DEVELOPMENT.md.
	let undeclared = undeclaredMembers(type, value).length > 0

	// A written default is admitted by deciding a refinement's predicate, as a
	// written Argument is.
	if (!undeclared && fitsWritten(type, measured)) {
		return value
	}

	// A Record default may be a partial Literal; `Parameter.defaultMembers`
	// records what it leaves out, agreeing with `recordDefaultMembers`. Its
	// written members carry their own evidence for a refinement.
	if (
		!undeclared &&
		type.kind === "Record" &&
		valueType.kind === "Record" &&
		node.defaultValue.nodeType === "RecordValue" &&
		isPartialOf(type, admittedPartialType(type, valueType, value))
	) {
		return value
	}

	if (
		!typeContainsError(type) &&
		!typeContainsError(valueType) &&
		(undeclared || !matchesType(type, measured.type))
	) {
		let name =
			parameterInternalName(node)?.content ??
			node.externalName?.content ??
			null

		// Not a partial, so a member it does not write is missing and named
		// with the rest.
		let record = recordMismatchEvidence(type, measured.type, value, {
			subject: "the Parameter's Type",
		})

		enrichment.diagnostics.reportError(
			name === null
				? "This default does not fit its Parameter"
				: `This default does not fit Parameter '${name}'`,
			record.lead?.position ?? node.defaultValue.position,
			{
				code: "default-type-mismatch",
				labels: [
					record.lead ??
						primary(
							node.defaultValue.position,
							`this is ${withArticle(describeType(measured.type))}`,
						),
					...record.labels,
				],
				notes: [
					name === null
						? `The Parameter is ${describeType(type)}.`
						: `Parameter '${name}' is ${describeType(type)}.`,
					...record.notes,
				],
				helps: [
					...record.helps,
					`Write a value of Type ${describeType(type)}.`,
				],
				data: record.data,
			},
		)
	}

	return value
}
