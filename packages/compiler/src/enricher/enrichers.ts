import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	collectDiagnostics,
	containsErrors,
	primary,
	report,
	reportError,
	reportWarning,
	secondary,
} from "../diagnostics/index"
import {
	enumerableMethodName,
	providedMethodProtocol,
} from "../helpers/conformance"
import {
	barredCompletion,
	choiceIdentity,
	countOf,
	describeType,
	displayChoiceName,
	namespaceHead,
	recordMismatchEvidence,
	spellChoiceName,
	spellType,
	undecidedSlotAnnotation,
	unnameableTarget,
	unwaitedWorkReport,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import {
	overloadName,
	parameterInternalName,
	synthesizedName,
	withoutOverloadSuffix,
} from "../helpers/names"
import { type PatternBinding, patternBindings } from "../helpers/patterns"
import { samePosition } from "../helpers/positions"
import {
	admittedPartialType,
	fitsWritten,
	reducedRationalSpelling,
} from "../helpers/predicateEval"
import { typedBodyNamespaceReaches } from "../helpers/providedReach"
import { readsEveryEntry, typedBodyReads } from "../helpers/providedReads"
import {
	applyGenericBindings,
	buildUnion,
	createFreshenedChoiceInference,
	flattenUnionMembers,
	type GenericBindings,
	isPartialOf,
	isReportedValue,
	matchesType,
	matchesTypeWithBindings,
	measuredValue,
	mentionsUnsolvedTypeParameter,
	refinableBaseTag,
	resolveUnknownSlots,
	returnedTypeOf,
	typeContainsError,
	typeContainsRefinement,
	typeContainsUnknown,
	typeMentionsGeneric,
	unionMembersKeepingNames,
} from "../helpers/types"
import { undeclaredMembers } from "../helpers/undeclaredMembers"
import { printSignature, printType, signaturesOf } from "../printType"
import { askAssertionQuestions } from "./assertionQuestions"
import { wrapSingleMemberShorthand } from "./caseShorthand"
import {
	declareMatcherBindings,
	irrefutablePatternBindings,
	MatcherBinding,
	memberPathLookup,
	memberTypeOf,
	payloadFitsCase,
	PayloadReader,
	PayloadRequirements,
	refuseRefutablePattern,
	resolveCaseMatcherType,
	resolveCaseValueType,
	resolveMatcherBindings,
	resolvePatternMatcherType,
	resolvePayloadRequirements,
	scopeLendingBindings,
	selfPathLookup,
	typeAtPath,
	unionArmsOf,
} from "./caseValues"
import {
	type CheckedConformance,
	checkProtocolConformance,
	resolveConformances,
	typeParameterBoundReport,
} from "./conformanceChecks"
import { solveConformance } from "./conformanceSolving"
import { enteringCall } from "./contextualParameters"
import {
	derivedCaseTags,
	derivedEnumerableNamespaceFor,
} from "./derivedConformances"
import {
	branchScope,
	conditionEvidence,
	falseBranchNarrowings,
	namedValueConjunct,
	Narrowing,
	narrowingsFor,
	refinedSelfType,
	scopeShadowing,
	trueBranchNarrowings,
	writtenReceiver,
} from "./flowNarrowing"
import {
	contextualFunctionTypeOf,
	makeArgumentTyper,
	recordedContextualCaseValueType,
	recordedMemberPathType,
	reportDeadFallbackOnFunctionInvocation,
	reportDeadFallbackOnMethodInvocation,
	resolveFunctionInvocation,
	resolveFunctionValueType,
	resolveMethodInvocation,
} from "./invocations"
import { valueOf } from "./namespaceValues"
import { noteOuterRead, refuseShadowingAfterRead } from "./outerReads"
import {
	bindsLastStep,
	refuseBareNames,
	reportBarePathKeys,
} from "./pathKeyShorthand"
import { isOneShapeMatch } from "./patternMembers"
import { contextualFunctionTypes, discardingRecordings } from "./probes"
import { type InvokingCall, providedNamespaceMember } from "./providedBodies"
import { recordWrittenConstant, refuseReassignment } from "./reassignment"
import {
	insideRefusedCall,
	noteRefusedCallNamespaces,
	refusedPosition,
	underRefusedCall,
} from "./refusedCalls"
import { carriesRefusedCapture, noteRefusedCapture } from "./refusedCaptures"
import {
	readDroppedEntries,
	readDroppedPathValues,
	refusePathKeys,
} from "./refusedPathKeys"
import {
	combinationTypeOf,
	derivedEnumerableNamespaceName,
	describeProtocol,
	enclosingNamespaceOf,
	findTypeInScope,
	getAllNamespacesInScope,
	impliedTargetBounds,
	incompatibleRestatements,
	invalidateNamespacesInScope,
	knownProtocol,
	listItemTypeOf,
	lookupTypeOf,
	type MemberAccessContext,
	type MethodGenericSplit,
	methodGenericSplits,
	type NameContext,
	namespaceNamedByType,
	namespacesDeclaringMethod,
	namespacesTargeting,
	protocolMethodBody,
	protocolOf,
	recordValueTypeOf,
	reportDocumentationParameters,
	reportProvidedBodyReaches,
	reportReservedTypeName,
	resolveChoiceDeclarationStatementType,
	resolveFunctionSignatureType,
	resolveIdentifierType,
	resolveMethodLookupNamespacesForReceiverType,
	resolveOverloadedFunctionStatementType,
	resolveProtocolDeclarationStatementType,
	resolveSelfType,
	resolveType,
	resolveWrittenProtocol,
	scopeWithGenerics,
	specializedNamespacesFor,
} from "./resolvers"
import { inferringReturnType, unionOfTypes } from "./returnInference"
import {
	bodyCanWait,
	childScope,
	completionBarrierIn,
	completionContextIn,
	countTypeDeclaration,
	expectedReturnTypeIn,
	modulePathOf,
	registerProtocol,
	scopeMap,
} from "./scope"
import { spellingIn } from "./spelling"
import { settleProperty } from "./staticProperties"
import { reportPropertyParameters, reportRowTypeMismatch } from "./tests"
import {
	refinementPredicateScope,
	resolveNamespaceDefinitionStatementType,
	resolveTypeAliasStatementType,
	scopeWithNamespaceSelf,
	scopeWithRefinedSelf,
} from "./typeDeclarations"
import {
	conformanceBoundHelps,
	namespaceParameterNames,
	refuseDuplicateTypeParameters,
	refuseUndecidedTypeParameters,
} from "./typeParameters"
import {
	answersStepOffTypeParameter,
	stepOffValueAdvice,
} from "./typeParameterSteps"
import { markDeclaredValue, reportUndecidedBareCase } from "./undecidedCases"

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

// A signature's own span, such as `<infer Item>(a: Integer) -> String`. No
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

// One parsed Node becomes a list of typed ones. A declaration whose name is a
// Pattern becomes the Constants it stands for: the base, then one per bound
// name. Returning an Array makes every body walk flatMap rather than drop
// bindings.
export function enrichNode(
	node: parser.ImplementationNode,
	scope: enricher.Scope,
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
			return [enrichExpression(node, scope)]
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
			return enrichDeclarationStatement(node, scope)
		// The Parser reports `expect-outside-test` for an assertion outside a
		// test, but the Statement is still typed so that Hover over it answers.
		case "ExpectStatement":
		case "RequireStatement":
			return enrichAssertionStatement(node, scope)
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
			return [enrichStatement(node, scope, hoistedTypes)]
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
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): common.typed.ExpressionNode {
	return asValue(enrichCalleeExpression(node, scope, expectedType))
}

// The same Expression read where it is called, the one position where a default
// still applies. `Terminal.print("…")` and `constant print = Terminal.print`
// hold the same Lookup.
function enrichCalleeExpression(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
	// The Invocation that asked for this Expression. Only a Lookup reads it,
	// to tell `names.length()` from `names.length` when the member is missing.
	call: InvokingCall | null = null,
): common.typed.ExpressionNode {
	switch (node.nodeType) {
		// A call reads its own Arguments' positions; see `enteringCall`.
		case "MethodInvocation":
			return enteringCall(() =>
				enrichMethodInvocation(node, scope, expectedType),
			)
		case "FunctionInvocation":
			return enteringCall(() =>
				enrichFunctionInvocation(node, scope, expectedType),
			)
		case "Combination":
			return enrichCombination(node, scope)
		case "RecordValue":
			return enrichRecordValue(node, scope, expectedType)
		case "StringValue":
			return enrichStringValue(node, scope)
		case "InterpolatedStringValue":
			return enrichInterpolatedStringValue(node, scope)
		case "IntegerValue":
			return enrichIntegerValue(node, scope)
		case "RationalValue":
			return enrichRationalValue(node, scope)
		case "BooleanValue":
			return enrichBooleanValue(node, scope)
		case "FunctionValue":
			return enrichFunctionValue(node, scope)
		case "ListValue":
			return enrichListValue(node, scope, expectedType)
		case "DictionaryValue":
			return enrichDictionaryValue(node, scope, expectedType)
		case "Lookup":
			return enrichLookup(node, scope, call)
		case "MemberPath":
			return enrichMemberPath(node, scope, expectedType)
		case "Identifier":
			return enrichIdentifierExpression(node, scope, {
				applied: call !== null,
			})
		case "Self":
			return enrichSelf(node, scope)
		case "Match":
			return enrichMatch(node, scope)
		case "Define":
			return enrichDefine(node, scope, expectedType)
		case "CaseValue":
			return enrichCaseValue(node, scope, expectedType)
		case "Start":
			return enrichStart(node, scope)
		case "Complete":
			return enrichComplete(node, scope)
		case "RefusedValue":
			return enrichRefusedValue(node, scope)
	}
}

// A value the Parser refused and reported where it was written, such as
// `primes[0]`. The base is still enriched so that rename reaches its names, but
// its Type becomes an Error and its Diagnostics are dropped. Readers stay
// silent on an Error. The base's own reports would be about where the Parser
// cut, such as a label read as the indexed value.
function enrichRefusedValue(
	node: parser.RefusedValueNode,
	scope: enricher.Scope,
): common.typed.RefusedValueNode {
	let { result: base } = collectDiagnostics(() =>
		enrichExpression(node.base, scope),
	)

	return {
		nodeType: "RefusedValue",
		base,
		position: node.position,
		type: { type: "Error" },
	}
}

// The Type a signature has once it is a value: the same Parameters, none of
// them omittable. Only a name can stand for a Function or a Method, so only an
// Identifier or a Lookup changes. Returns the given Node when nothing is
// dropped.
function asValue(
	node: common.typed.ExpressionNode,
): common.typed.ExpressionNode {
	if (node.nodeType === "Identifier") {
		let type = withoutParameterDefaults(node.type)

		return type === node.type ? node : { ...node, type }
	}

	if (node.nodeType === "Lookup") {
		let type = withoutParameterDefaults(node.type)

		// The Lookup and its member Identifier share one Type.
		return type === node.type
			? node
			: { ...node, type, member: { ...node.member, type } }
	}

	return node
}

function withoutParameterDefaults(type: common.Type): common.Type {
	switch (type.type) {
		case "Function":
		case "SimpleMethod":
		case "StaticMethod": {
			let parameterTypes = requiredParameters(type.parameterTypes)

			return parameterTypes === type.parameterTypes
				? type
				: { ...type, parameterTypes }
		}
		case "OverloadedMethod":
		case "OverloadedStaticMethod": {
			let overloads = type.overloads.map((overload) => {
				let parameterTypes = requiredParameters(overload.parameterTypes)

				return parameterTypes === overload.parameterTypes
					? overload
					: { ...overload, parameterTypes }
			})

			return overloads.every(
				(overload, index) => overload === type.overloads[index],
			)
				? type
				: { ...type, overloads }
		}
		default:
			return type
	}
}

// A Function taken as a value fills in no default, whole or per member. A
// partial default sets `defaultMembers` without `hasDefault`, so every default
// key is checked and dropped.
function requiredParameters(
	parameters: Array<common.Parameter>,
): Array<common.Parameter> {
	if (
		!parameters.some(
			(parameter) =>
				parameter.hasDefault || parameter.defaultMembers !== undefined,
		)
	) {
		return parameters
	}

	return parameters.map(
		// oxlint-disable-next-line eslint/no-unused-vars -- the keys being dropped
		({ hasDefault, defaultMembers, defaultNesting, ...parameter }) =>
			parameter,
	)
}

// Whether the position this construction stands in was itself refused. A Case
// then stays silent about which Choice or Type Arguments it means, since the
// real error is reported elsewhere. An unknown Case is still reported.
export function positionWasRefused(expectedType: common.Type | null): boolean {
	return expectedType?.type === "Error"
}

export function enrichCaseValue(
	node: parser.CaseValueNode,
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
	// An Argument's readings, which the probes of its call share.
	payload: PayloadReadings = makePayloadReadings(node, scope),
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
	let type = resolveCaseValueType(node, scope, context, payload.valueUnder)

	if (context !== null) {
		reportUncarriedTypeArgumentDisagreement(
			node,
			type,
			context,
			expectedType === null,
			scope,
		)
	}

	let value = payload.commit(type)

	if (type.type === "Case") {
		// The one-member shorthand rewraps first, so `#Done(5)` and `#Done({
		// value = 5 })` bind the Choice's Type Parameters from the same Record.
		if (value !== null) {
			value = wrapSingleMemberShorthand(type, value)
		}

		// Kept before the instantiation drops them, for the undecided report.
		// Set only on the payload path; every other path returns a Case a
		// position decided.
		let choiceGenerics = type.choiceGenerics

		type = instantiateCaseFromPayload(type, value, scope, node.position)

		if (
			choiceGenerics !== undefined &&
			payloadStandsForCase(type, value) &&
			!positionWasRefused(context)
		) {
			type = reportUndecidedPayloadTypeArguments(
				node,
				type,
				choiceGenerics,
				scope,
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
						type: findTypeInScope(node.choice.content, scope) ?? {
							type: "Error",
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
	scope: enricher.Scope,
): void {
	if (node.typeArguments === null || written.type !== "Case") {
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
		member.type === "Case" &&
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
		let reader = spellingIn(scope)
		let spell = (typeArguments: Array<common.Type>) =>
			`${spellChoiceName(written, reader)}<${typeArguments.map((typeArgument) => spellType(typeArgument, reader)).join(", ")}>`

		reportError(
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
	if (caseType.type !== "Case" || caseType.choiceGenerics !== undefined) {
		return null
	}

	let recordShape: common.RecordType = {
		type: "Record",
		members: caseType.members,
	}
	let memberNames = Object.keys(caseType.members)

	if (memberNames.length !== 1) {
		return recordShape
	}

	return {
		type: "Union",
		types: [recordShape, caseType.members[memberNames[0]]],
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

// The payload read once per candidate Case, with its Diagnostics held until the
// commit. See "Case construction" in DEVELOPMENT.md.
type PayloadReading = {
	value: common.typed.ExpressionNode
	diagnostics: Array<common.Diagnostic>
}

export type PayloadReadings = {
	typeUnder: (under: common.Type) => common.Type | null
	// The reading, still unreported, for a probe that needs the typed Node.
	// `commit` reports the reading's Diagnostics and is called once.
	valueUnder: PayloadReader
	commit: (under: common.Type) => common.typed.ExpressionNode | null
}

export function makePayloadReadings(
	node: parser.CaseValueNode,
	scope: enricher.Scope,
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
			let { result, diagnostics } = collectDiagnostics(() =>
				payload.nodeType === "RecordValue"
					? enrichRecordValue(
							payload,
							scope,
							expectedPayloadType(under),
							true,
						)
					: enrichExpression(
							payload,
							scope,
							expectedPayloadType(under),
						),
			)

			reading = { value: result, diagnostics }

			readings.set(under, reading)
		}

		return reading
	}

	return {
		typeUnder: (under) => read(under)?.value.type ?? null,
		valueUnder: (under) => read(under)?.value ?? null,
		commit: (under) => {
			let reading = read(under)

			if (reading === null) {
				return null
			}

			for (let diagnostic of reading.diagnostics) {
				report(diagnostic)
			}

			return reading.value
		},
	}
}

// Instantiates a generic Case from its already wrapped payload. See
// "Instantiating a generic Case from its payload" in DEVELOPMENT.md.
export function instantiateCaseFromPayload(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode | null,
	scope: enricher.Scope,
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
				{ type: "Record", members: caseType.members },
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
				type: "GenericUse",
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

	resolveConformances(boundGenerics, bindings, scope, position)

	return applyGenericBindings(caseType, bindings) as common.CaseType
}

// Refuses a payload construction that leaves a Type Argument undecided. See
// "Instantiating a generic Case from its payload" in DEVELOPMENT.md.
function reportUndecidedPayloadTypeArguments(
	node: parser.CaseValueNode,
	caseType: common.CaseType,
	choiceGenerics: Array<common.GenericDeclaration>,
	scope: enricher.Scope,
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
		scope,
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
	scope: enricher.Scope,
	// Handed to the typer: the position only decides a Type Parameter the
	// Arguments left open. See `decidedSeedBindings`.
	expectedType: common.Type | null = null,
): common.typed.MethodInvocationNode {
	// The receiver is enriched once, with no expected Type. Dispatch reads its
	// Type to find the Namespace, so a construction on a `::` decides its own
	// Type Arguments. `writtenReceiver` adds what a written receiver proves
	// about itself, so Hover over the `4` in `4::squareRoot()` agrees with
	// dispatch.
	let base = writtenReceiver(enrichExpression(node.base, scope), scope)
	let typer = makeArgumentTyper(scope, expectedType)
	let resolved = resolveMethodInvocation(node, base.type, scope, typer)
	let {
		namespace,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
		derivedDescriptor,
		derivedMembers,
		dispatch,
	} = resolved

	reportDeadFallbackOnMethodInvocation(
		node,
		base.type,
		scope,
		typer,
		resolved,
	)

	if (resolved.failed === true) {
		noteRefusedCallNamespaces(node, base.type, scope)
	}

	return {
		nodeType: "MethodInvocation",
		base,
		member: {
			name: node.member.content,
			position: node.member.position,
		},
		arguments: underRefusedCall(resolved.failed === true, () =>
			node.arguments.map((argument) =>
				typer.enrichArgumentNode(argument),
			),
		),
		position: node.position,
		namespace,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
		derivedDescriptor,
		derivedMembers,
		dispatch,
	}
}

function enrichFunctionInvocation(
	node: parser.FunctionInvocationNode,
	scope: enricher.Scope,
	// Read as a Method Invocation's is.
	expectedType: common.Type | null = null,
): common.typed.FunctionInvocationNode {
	// The callee and every Argument are enriched once and reused for the final
	// Node.
	let typer = makeArgumentTyper(scope, expectedType)
	let name = enrichCalleeExpression(node.name, scope, null, { node, typer })
	let {
		type,
		conformances,
		overloadedMethodIndex,
		omittedParameterIndices,
		selected,
		refused,
	} = resolveFunctionInvocation(node, name.type, scope, typer)

	reportDeadFallbackOnFunctionInvocation(node, name.type, scope, typer, {
		type,
		selected,
		overloadedMethodIndex,
	})

	return {
		nodeType: "FunctionInvocation",
		name,
		// A call answering an Error is no refusal while it selected a candidate.
		// A lone signature says for itself whether it refused its Arguments.
		arguments: underRefusedCall(
			refused ?? (type.type === "Error" && !selected),
			() =>
				node.arguments.map((argument) =>
					typer.enrichArgumentNode(argument),
				),
		),
		position: node.position,
		type,
		overloadedMethodIndex,
		conformances,
		omittedParameterIndices,
	}
}

export function enrichCombination(
	node: parser.CombinationNode,
	scope: enricher.Scope,
): common.typed.CombinationNode {
	let lhs = enrichExpression(node.lhs, scope)
	// A refined base updates as its base does and answers a Dictionary, because
	// a set key proves nothing the refinement asked. An update proves only that
	// it holds an entry; see `literalValueOf` in `helpers/predicateEval.ts`.
	let baseType = lhs.type.type === "Refinement" ? lhs.type.base : lhs.type

	if (baseType.type === "Dictionary") {
		return enrichDictionaryCombination(node, lhs, baseType, scope)
	}

	// Brackets over a Record are reported here and answer the base's Type, so
	// the ordinary reading does not report a second time.
	if (node.brackets === true && baseType.type === "Record") {
		reportUpdateBrackets(node, lhs, baseType)

		return combinationOfWrongBrackets(node, lhs, scope)
	}

	let keys =
		node.bare === true && node.rhs.nodeType === "RecordValue"
			? refuseBareNames(node.lhs, node.rhs, scope)
			: node.rhs

	if (keys.nodeType === "RecordValue" && hasPathKeys(keys)) {
		reportBarePathKeys(keys, scope)

		if (updatableThroughPaths(node.lhs, lhs)) {
			return enrichPathCombination(node, lhs, keys, scope)
		}

		// The path keys are dropped, so a member called `server.port` does not
		// raise a second Diagnostic. Their values are still read.
		readDroppedPathValues(
			keys.members,
			expectedRecordMembers(lhs.type),
			scope,
		)
		keys = { ...keys, members: withoutPathKeys(keys.members) }
	}

	// The update is read against the updated value's Type. A bare Case
	// resolves, and one arm of a Union-typed member is enough, as at the
	// Declaration.
	let rhs = enrichExpression(keys, scope, lhs.type)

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
	scope: enricher.Scope,
): common.typed.CombinationNode {
	if (reportUpdateBrackets(node, lhs, baseType)) {
		return combinationOfWrongBrackets(node, lhs, scope)
	}

	let declaredKeyType =
		baseType.keyType.type === "Unknown" ? null : baseType.keyType
	let declaredValueType =
		baseType.valueType.type === "Unknown" ? null : baseType.valueType

	let rhs =
		node.rhs.nodeType === "DictionaryValue"
			? enrichDictionaryUpdateKeys(
					node.rhs,
					scope,
					declaredKeyType,
					declaredValueType,
				)
			: enrichExpression(node.rhs, scope, baseType)

	let merged =
		rhs.nodeType === "DictionaryValue"
			? rhs.type
			: reportUnmergeableDictionary(node, baseType, rhs)

	let type: common.DictionaryType = {
		type: "Dictionary",
		keyType: declaredKeyType ?? dictionarySlotOf(merged, "keyType"),
		valueType: declaredValueType ?? dictionarySlotOf(merged, "valueType"),
	}

	if (rhs.nodeType === "DictionaryValue") {
		reportUnsettableEntries(rhs, declaredKeyType, declaredValueType, lhs)
	}

	// The witness is the base's, since the emitted `set` compares a written key
	// with the keys the Dictionary already holds. A base without a key Type
	// takes the update's, and an update that decided neither needs none.
	let keyConformance =
		type.keyType.type === "Unknown"
			? null
			: equatableKeyConformance(type.keyType, scope, node.position)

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
	scope: enricher.Scope,
	expectedKeyType: common.Type | null,
	expectedValueType: common.Type | null,
): common.typed.DictionaryValueNode {
	let entries = enrichDictionaryEntries(
		node.entries,
		scope,
		expectedKeyType,
		expectedValueType,
	)

	return {
		nodeType: "DictionaryValue",
		entries,
		position: node.position,
		type: {
			type: "Dictionary",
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
	return type.type === "Dictionary" ? type[slot] : { type: "Unknown" }
}

// Each entry measured against the slot it is written into. The Diagnostic
// points at the half that did not fit, which a Record's `partial-type-mismatch`
// can not.
function reportUnsettableEntries(
	rhs: common.typed.DictionaryValueNode,
	keyType: common.Type | null,
	valueType: common.Type | null,
	lhs: common.typed.ExpressionNode,
): void {
	for (let entry of rhs.entries) {
		if (keyType !== null && !fitsWritten(keyType, entry.key)) {
			reportError(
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

			reportError(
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
): common.Type {
	if (rhs.type.type === "Error" || matchesType(baseType, rhs.type)) {
		return rhs.type
	}

	reportError(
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

	return { type: "Error" }
}

// Braces update a Record and brackets a Dictionary. A base that wants the other
// pair is told so rather than reported as a Type mismatch. See "Record and
// Dictionary updates" in DEVELOPMENT.md.
function reportUpdateBrackets(
	node: parser.CombinationNode,
	lhs: common.typed.ExpressionNode,
	baseType: common.Type,
): boolean {
	let wantsBrackets = baseType.type === "Dictionary"

	if (wantsBrackets === (node.brackets === true)) {
		return false
	}

	reportError(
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
	scope: enricher.Scope,
): common.typed.CombinationNode {
	let { result: rhs } = collectDiagnostics(() =>
		enrichExpression(node.rhs, scope),
	)

	return {
		nodeType: "Combination",
		lhs,
		rhs,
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
): boolean {
	if (lhs.type.type !== "Record") {
		return false
	}

	if (isPlace(node)) {
		return true
	}

	reportError("A path key updates a value it can name", node.position, {
		code: "path-on-computed-value",
		labels: [primary(node.position, "this is worked out here, not named")],
		notes: [
			"A path reaches into the value one level at a time, so the value is read once for each level it reaches through. A name, '@', or a chain of member reads over one of those reads the same value every time; anything worked out on the spot would be worked out again for each level.",
		],
		helps: [
			"Bind it to a Constant first, and update the Constant.",
			"Or write the nesting out by hand, so the value is worked out once.",
		],
	})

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
	scope: enricher.Scope,
): common.typed.CombinationNode {
	let rhs = pathUpdate(
		lhs,
		lhs.type as common.RecordType,
		pathKeyEntries(keys),
		keys.position,
		scope,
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
	scope: enricher.Scope,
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
				scope,
				baseType.members[name] ?? null,
			)

			continue
		}

		let step = group[0].steps[0]
		let stepType = pathKeyStepType(step, baseType, base.position)

		if (stepType.type !== "Record") {
			readDroppedEntries(group.flatMap(stepInto), null, scope)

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
			scope,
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
		type: recordValueTypeOf(null, memberTypes, null),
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
): common.Type {
	let stepType = lookupTypeOf(baseType, step.content, {
		member: step.position,
		base: basePosition,
	})

	if (stepType.type === "Record" || stepType.type === "Error") {
		return stepType
	}

	reportError("A path key steps through Records only", step.position, {
		code: "path-step-not-a-record",
		labels: [
			primary(
				step.position,
				`this is ${withArticle(describeType(stepType))}`,
			),
		],
		notes: [
			"Every step but the last names the value the step after it reaches into, and only a Record has members to reach.",
		],
		helps: [`Set '${step.content}' as a whole instead.`],
	})

	return { type: "Error" }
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
	scope: enricher.Scope,
	selfType: common.Type | null,
	isStatic: boolean,
): enricher.Scope {
	let newScope = scopeWithGenerics(generics, scope)

	if (isStatic) {
		// A static Method is emitted without the `_self` Parameter `@` lowers
		// to. The mark refuses `@`, rather than letting the Namespace's `@`
		// answer.
		newScope.isStaticMethodBody = true
	} else if (selfType !== null) {
		declareVariableInScope(
			"@",
			shadowSelfTypeGenerics(selfType, generics, newScope),
			newScope,
			"constant",
		)
	}

	return newScope
}

export function enrichMethodFunctionDefinition(
	method: parser.FunctionValueNode,
	scope: enricher.Scope,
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
	refuseUndecidedTypeParameters(
		method.value.generics,
		namespaceParameterNames(scope),
	)

	let newScope = methodScope(method.value.generics, scope, selfType, isStatic)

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

	let { parameters, bindings } = enrichParameterList(
		method.value.parameters,
		newScope,
		signature.parameterTypes,
	)

	newScope.completing = completing ? returnType : null
	delete newScope.completingBarrier

	return {
		nodeType: "FunctionDefinition",
		generics: [
			...injectedGenerics,
			...method.value.generics.map((generic) =>
				enrichGenericDeclarationNode(generic, scope),
			),
		],
		parameters,
		// A Parameter's Pattern desugars into Constants at the head of the
		// body, as a Matcher's bindings do.
		body: [
			...bindings,
			...method.value.body.flatMap((node) => enrichNode(node, newScope)),
		],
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
// `List.sorted<infer ItemType is Comparable>`. `@` must then carry the Method's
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
	scope: enricher.Scope,
): common.typed.GenericDeclarationNode {
	return {
		nodeType: "GenericDeclaration",
		defaultType: node.defaultType
			? resolveType(node.defaultType, scope)
			: null,
		name: node.name.content,
		inferred: node.inferred,
		constraint: node.constraint?.content ?? null,
		position: node.position,
	}
}

function enrichFunctionDefinition(
	node: parser.FunctionDefinitionNode,
	scope: enricher.Scope,
): common.typed.FunctionDefinitionNode {
	refuseDuplicateTypeParameters(node.generics)
	refuseUndecidedTypeParameters(node.generics, new Set())

	// Declared Type Parameters are opaque GenericUses in the body; each call
	// site binds them through inference.
	let newScope = scopeWithGenerics(node.generics, scope)

	// A literal that omitted its annotations was resolved against the expected
	// signature during overload matching. The expected Type is gone here, so it
	// is read back.
	let contextualType = contextualFunctionTypeOf(node, scope)

	// Resolved before the body so a bare Case after `<-` resolves against the
	// declared return Type.
	let returnType =
		contextualType?.returnType ??
		(node.returnType === null
			? { type: "Error" as const }
			: resolveType(node.returnType, newScope))

	let completing = node.completing === true

	newScope.expectedReturnType = returnedTypeOf(returnType, completing)

	// A default suspends nothing: the emitted Function fills it in outside the
	// async closure of a completing body. The barrier stands while the
	// Parameters are read.
	newScope.completing = null
	newScope.completingBarrier = "parameter-default"

	let { parameters, bindings } = enrichParameterList(
		node.parameters,
		newScope,
		contextualType?.parameterTypes,
	)

	newScope.completing = completing ? returnType : null
	delete newScope.completingBarrier

	return {
		nodeType: "FunctionDefinition",
		parameters,
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, scope),
		),
		// A Parameter's Pattern desugars into Constants at the head of the
		// body, as a Matcher's bindings do.
		// A body stands in no Argument; see `callRefused`.
		body: [
			...bindings,
			...underRefusedCall(false, () =>
				node.body.flatMap((node) => enrichNode(node, newScope)),
			),
		],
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
): { scope: enricher.Scope; selfType: common.Type | null } {
	if (injectedGenerics.length === 0) {
		return { scope, selfType }
	}

	let boundedUses = injectedGenerics.map(
		(generic): common.GenericUse => ({
			type: "GenericUse",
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
	scope: enricher.Scope,
	selfType: common.Type | null,
	injectedGenerics: Array<common.typed.GenericDeclarationNode> = [],
	own: Array<parser.GenericDeclarationNode> = node.method.value.generics,
): common.typed.FunctionValueNode {
	let bounded = withInjectedBounds(scope, selfType, injectedGenerics)
	let method = methodWithOwnGenerics(node.method, own)

	// The signature is resolved once and seeds the body enrichment.
	let type = resolveFunctionValueType(method, bounded.scope)

	return {
		nodeType: "FunctionValue",
		value: enrichMethodFunctionDefinition(
			method,
			bounded.scope,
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
	scope: enricher.Scope,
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
		let bounded = withInjectedBounds(scope, selfType, injected)
		let method = methodWithOwnGenerics(
			entry,
			ownGenerics[index] ?? entry.value.generics,
		)
		let type = resolveFunctionValueType(method, bounded.scope)

		results.push({
			nodeType: "FunctionValue",
			value: enrichMethodFunctionDefinition(
				method,
				bounded.scope,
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
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
	// Set where the Literal merges into a default: an Argument for a Record
	// Parameter, or a Case payload. Only there may it carry path keys. See
	// "Path keys" in DEVELOPMENT.md.
	mergeable = false,
): common.typed.RecordValueNode {
	// The annotation is resolved once and handed to the core, the one place
	// that reports `record-annotation-not-record`.
	let resolvedAnnotation =
		node.type !== null ? resolveType(node.type, scope) : null

	// A member's expected Type comes from the Literal's own annotation first,
	// then from the surrounding position.
	let expectedMembers = expectedRecordMembers(
		resolvedAnnotation ?? expectedType,
	)

	if (hasPathKeys(node) && mergeable) {
		reportBarePathKeys(node, scope)
	}

	let level =
		hasPathKeys(node) && mergeable
			? mergedLevel(pathKeyEntries(node), scope, expectedMembers)
			: {
					members: enrichMembers(
						hasPathKeys(node)
							? refusePathKeys(
									node.members,
									scope,
									expectedMembers,
								)
							: node.members,
						scope,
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
		),
		// Only a Record annotation is a declared Type.
		declaredType:
			resolvedAnnotation !== null && resolvedAnnotation.type === "Record"
				? resolvedAnnotation
				: null,
	}
}

// One level of a merged Literal, with its path keys written out as nested
// partial Records. See "Path keys" in DEVELOPMENT.md.
function mergedLevel(
	entries: Array<PathKeyEntry>,
	scope: enricher.Scope,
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
				scope,
				expectedMembers?.[name] ?? null,
			)

			continue
		}

		let inner = mergedLevel(
			group.flatMap(stepInto),
			scope,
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
			type: { type: "Record", members: innerTypes },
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
		type: { type: "String" },
	}
}

// A hole prints through its value's `toString`, so its Type must be
// `Printable`, solved as a bounded Method's items are. Otherwise it reports
// `interpolation-not-printable`, and a placeholder witness keeps enriching.
function enrichInterpolatedStringValue(
	node: parser.InterpolatedStringValueNode,
	scope: enricher.Scope,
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
					? enrichIdentifierExpression(segment.expression, scope, {
							inStringHole: true,
						})
					: enrichExpression(segment.expression, scope)

			reportRedundantInterpolatedToString(expression, scope)

			let solved = solveConformance(
				expression.type,
				"Printable",
				scope,
				expression.position,
			)

			if (!solved.ok) {
				// An empty chain was already reported, as in
				// `resolveConformances`.
				if (solved.chain.length > 0) {
					let answer = interpolationAnswer(expression.type, scope)

					reportError(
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
		type: { type: "String" },
	}
}

// What a hole that can not print its value is told. A Future or a Started is a
// forgotten `complete`, and a Type Parameter a missing bound. Anything else,
// such as an Optional, is told to match it apart first.
function interpolationAnswer(
	type: common.Type,
	scope: enricher.Scope,
): {
	notes: Array<string>
	helps: Array<string>
	data?: common.DiagnosticData
} {
	let erased = eraseRefinements(type)
	let waiting = unwaitedWorkReport(
		erased,
		bodyCanWait(scope),
		completionBarrierIn(scope),
	)

	if (waiting !== null) {
		return waiting
	}

	if (erased.type === "GenericUse") {
		// The bound it already carries goes with the question, since a second
		// bound is the one-bound rule.
		let bound = typeParameterBoundReport(
			erased.name,
			"Printable",
			scope,
			erased.constraint ?? null,
		)

		return { notes: bound.notes, helps: bound.helps }
	}

	return {
		notes: [],
		helps: [
			"Interpolate only Printable values; match an Optional or a Union apart first and interpolate each Case.",
		],
	}
}

// A hole already renders its value through the `Printable` receiver's
// `toString`. The call is kept when it takes an Argument, answers no String, or
// has a receiver that is not itself Printable.
function reportRedundantInterpolatedToString(
	expression: common.typed.ExpressionNode,
	scope: enricher.Scope,
): void {
	if (
		expression.nodeType !== "MethodInvocation" ||
		expression.member.name !== "toString" ||
		expression.arguments.length > 0 ||
		expression.type.type !== "String"
	) {
		return
	}

	// Solved silently: an ambiguous conformance is the receiver's Diagnostic,
	// not the hole's.
	let { result: receiver } = collectDiagnostics(() =>
		solveConformance(
			expression.base.type,
			"Printable",
			scope,
			expression.base.position,
		),
	)

	if (!receiver.ok) {
		return
	}

	// The span runs from the end of the receiver to the end of the Invocation.
	// The greyed range is then exactly what deleting the call removes.
	let callPosition = {
		start: expression.base.position.end,
		end: expression.position.end,
	}

	reportWarning(
		"A String Interpolation calls 'toString' on its own",
		callPosition,
		{
			code: "redundant-interpolation-to-string",
			labels: [
				primary(callPosition, "this call is redundant"),
				secondary(
					expression.base.position,
					`this is ${describeType(expression.base.type)}, which is Printable`,
				),
			],
			notes: [
				"A hole renders its value through its 'Printable' conformance — the same Method this call names.",
			],
			helps: [
				"Drop the '::toString()' and interpolate the value itself.",
			],
			tags: ["unnecessary"],
		},
	)
}

function enrichIntegerValue(
	node: parser.IntegerValueNode,
	_scope: enricher.Scope,
): common.typed.IntegerValueNode {
	return {
		nodeType: "IntegerValue",
		value: node.value,
		position: node.position,
		type: { type: "Integer" },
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
		type: { type: "Rational" },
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
		type: { type: "Boolean" },
	}
}

function enrichFunctionValue(
	node: parser.FunctionValueNode,
	scope: enricher.Scope,
): common.typed.FunctionValueNode {
	captureBoundaries.push(scope)

	try {
		return {
			nodeType: "FunctionValue",
			value: enrichFunctionDefinition(node.value, scope),
			position: node.position,
			type: resolveFunctionValueType(node, scope),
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
	scope: enricher.Scope,
	type: common.Type,
): void {
	let boundary = captureBoundaries[captureBoundaries.length - 1]

	if (boundary === undefined || !typeContainsUnknown(type)) {
		return
	}

	let declaringScope = findDeclaringScope(node.content, scope)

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

	reportError(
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
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): common.typed.ListValueNode {
	// The items are read under the expected List's item Type, so `constant
	// items: List<Box<Integer>> = [Box#Empty]` decides the Case as an
	// annotation would.
	let expectedItemType = expectedListItemType(expectedType)

	let values = node.values.map((expr) =>
		enrichExpression(expr, scope, expectedItemType),
	)

	return {
		nodeType: "ListValue",
		values,
		position: node.position,
		type: {
			type: "List",
			itemType: listItemTypeOf(values.map((value) => value.type)),
		},
	}
}

// `["alex" = 39, "sam" = 25]` and `[=]`. Each slot is decided as a List's item
// Type is, and is Unknown where nothing was written. A Dictionary compares its
// keys, so a literal with entries carries an Equatable witness for the
// construction.
function enrichDictionaryValue(
	node: parser.DictionaryValueNode,
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): common.typed.DictionaryValueNode {
	let expected = expectedDictionarySlots(expectedType)
	let entries = enrichDictionaryEntries(
		node.entries,
		scope,
		expected?.keyType ?? null,
		expected?.valueType ?? null,
	)
	let type: common.DictionaryType = {
		type: "Dictionary",
		keyType: listItemTypeOf(entries.map((entry) => entry.key.type)),
		valueType: listItemTypeOf(entries.map((entry) => entry.value.type)),
	}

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
				: equatableKeyConformance(type.keyType, scope, node.position),
	}
}

// One bracket list's entries, enriched and checked for a key written twice.
// Shared by the literal and by the key list of an update.
function enrichDictionaryEntries(
	entries: Array<parser.DictionaryEntryNode>,
	scope: enricher.Scope,
	expectedKeyType: common.Type | null,
	expectedValueType: common.Type | null,
): Array<common.typed.DictionaryEntryNode> {
	// Each half is read under the expected slot, so a bare `#Red` resolves
	// under a `Dictionary<Suit, Integer>` as under a `List<Suit>`.
	let enriched = entries.map((entry) => ({
		key: enrichExpression(entry.key, scope, expectedKeyType),
		value: enrichExpression(entry.value, scope, expectedValueType),
		position: entry.position,
	}))

	reportDuplicateKeys(enriched)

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
		member.type === "Dictionary" ? [member] : [],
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
function equatableKeyConformance(
	keyType: common.Type,
	scope: enricher.Scope,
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
			scope,
			position,
		)[0] ?? null
	)
}

// Two keys in one bracket list that are the same value. At runtime the later
// one silently wins, so a key written twice loses an entry. Only keys
// comparable as written are reported.
function reportDuplicateKeys(
	entries: Array<common.typed.DictionaryEntryNode>,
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

		reportError("This key is written twice", entry.key.position, {
			code: "duplicate-key",
			labels: [
				primary(entry.key.position, "written a second time here"),
				secondary(first.key.position, "first written here"),
			],
			notes: [
				"A Dictionary holds one value per key, so the second entry would take the first one's place and nothing would say the first was ever there.",
			],
			helps: ["Keep one entry for the key."],
		})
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
			return key.value === null && key.type.type === "Case"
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
	scope: enricher.Scope,
): common.typed.ExpressionNode {
	if (node.base.nodeType !== "Identifier") {
		return enrichExpression(node.base, scope)
	}

	return enrichIdentifierExpression(node.base, scope, {
		readMember: node.member.content,
	})
}

function enrichLookup(
	node: parser.LookupNode,
	scope: enricher.Scope,
	// The Invocation that calls this Lookup. A missing member that is called
	// is a Method call written with another language's separator, and the
	// Diagnostic says so. A provided member's Arguments choose its Protocol.
	call: InvokingCall | null = null,
): common.typed.LookupNode {
	// A base naming a Type, such as a Choice or a bounded Type Parameter, reads
	// its member off a Namespace nobody declared. Asked before enriching the
	// base, which would report `unknown-name`, and only for a member that
	// Namespace offers.
	let named = namespaceNamedByType(node, scope)
	let base: common.typed.ExpressionNode =
		named === null || node.base.nodeType !== "Identifier"
			? enrichLookupBase(node, scope)
			: {
					nodeType: "Identifier",
					content: node.base.content,
					position: node.base.position,
					// Typed as what the author named, not as the fabricated
					// Namespace, whose name Hover would otherwise show.
					type: named.targetType ?? { type: "Error" },
				}
	// A Method a conformance puts in reach is read off the Namespace, as in
	// `Number.isLessThan(a, b)`. Asked before `lookupTypeOf`, and only for a
	// name the Namespace does not declare.
	let provided =
		base.type.type === "Namespace" &&
		!Object.hasOwn(base.type.properties, node.member.content) &&
		!Object.hasOwn(base.type.methods, node.member.content)
			? providedNamespaceMember(base.type, node, scope, call)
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
			memberAccessContext(
				node,
				base.type,
				scope,
				call !== null,
				call?.node.arguments.length ?? 0,
			),
			scope,
		)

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
	scope: enricher.Scope,
	isCalled: boolean,
	writtenArguments: number,
): MemberAccessContext | null {
	if (baseType.type === "Namespace") {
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
					scope,
				),
				baseType,
				scope,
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
		(baseType.type === "Namespace" && memberName === enumerableMethodName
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
		...(namespace.targetType.type === "GenericUse"
			? { conformanceName: namespace.name }
			: {}),
		// A Namespace that writes the Method the derive would answer. The base
		// spells the Choice, so the emission needs the Namespace's name.
		...(namespace.name !== derivedEnumerableNamespaceName &&
		namespace.targetType.type !== "GenericUse"
			? { namespaceName: namespace.name }
			: {}),
	}
}

// `.price` and `.address.city`: the Function the compiler writes for the
// position the path stands in. See "Member paths" in DEVELOPMENT.md.
function enrichMemberPath(
	node: parser.MemberPathNode,
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): common.typed.FunctionValueNode {
	// An Argument is matched in one pass and enriched in another, so a path
	// matched as an Argument reads back what the matching recorded.
	let expected = expectedType ?? recordedMemberPathType(node)
	let rootType = memberPathRootType(expected)

	if (rootType === null) {
		// Silent inside a refused call, and at a position that is itself an
		// Error; see `callRefused` and `positionWasRefused`.
		if (!insideRefusedCall() && !positionWasRefused(expected)) {
			reportPathWithoutContext(node, expected)
		}

		return memberPathFunction(
			node,
			{ type: "Error" },
			node.steps.map(() => ({ type: "Error" })),
		)
	}

	return memberPathFunction(
		node,
		rootType,
		memberPathStepTypes(node, rootType, scope),
	)
}

// What a path reads its first member off: the one Parameter of the Function the
// position expects, and nothing else.
export function memberPathRootType(
	expected: common.Type | null,
): common.Type | null {
	if (
		expected === null ||
		expected.type !== "Function" ||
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
	scope: enricher.Scope,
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
			scope,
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
	scope: enricher.Scope,
): common.Type {
	if (baseType.type === "Record" || baseType.type === "Case") {
		return lookupTypeOf(baseType, step.content, {
			member: step.position,
			base: basePosition,
		})
	}

	// Silent on an Error and an Unknown, which the Invocation reports itself.
	// A Type Parameter the reader wrote has no members.
	if (
		baseType.type === "Error" ||
		baseType.type === "Unknown" ||
		(baseType.type === "GenericUse" &&
			answersStepOffTypeParameter(node, step, baseType, scope))
	) {
		return { type: "Error" }
	}

	reportError("A member path steps through Records only", step.position, {
		code: "path-step-not-a-record",
		labels: [
			primary(
				step.position,
				`read off ${withArticle(describeType(baseType))}`,
			),
		],
		...stepOffValueAdvice(baseType, step.content),
	})

	return { type: "Error" }
}

// How a path is written, for Diagnostics that quote it.
function memberPathSpelling(node: parser.MemberPathNode): string {
	return `.${node.steps.map((step) => step.content).join(".")}`
}

function reportPathWithoutContext(
	node: parser.MemberPathNode,
	expected: common.Type | null,
): void {
	reportError(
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

	if (expected !== null && expected.type !== "Function") {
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

	if (expected.type === "Function") {
		return `This position expects a Function of ${countOf(expected.parameterTypes.length, "Parameter")}, and a path reads its members off exactly one.`
	}

	return `This position expects ${withArticle(describeType(expected))}.`
}

// The one Parameter of the synthesized Function. No source can spell `_0`. See
// "Member paths" in DEVELOPMENT.md.
const memberPathParameterName = "_0"

// `stepTypes[i]` is the Type of the Lookup that reads `steps[i]`. A refused
// path carries Error the whole way down but keeps its shape.
function memberPathFunction(
	node: parser.MemberPathNode,
	rootType: common.Type,
	stepTypes: Array<common.Type>,
): common.typed.FunctionValueNode {
	let returnType = stepTypes[stepTypes.length - 1] ?? rootType
	// The Parameter and the name the body reads it under stand at the first
	// step, so the leading dot is inside the Function's span only.
	let rootPosition = node.steps[0].position
	let expression: common.typed.ExpressionNode = {
		nodeType: "Identifier",
		content: memberPathParameterName,
		position: rootPosition,
		type: rootType,
	}

	for (let [index, step] of node.steps.entries()) {
		let stepType = stepTypes[index] ?? { type: "Error" }

		expression = {
			nodeType: "Lookup",
			base: expression,
			member: {
				nodeType: "Identifier",
				content: step.content,
				position: step.position,
				type: stepType,
			},
			position: { start: rootPosition.start, end: step.position.end },
			type: stepType,
		}
	}

	return {
		nodeType: "FunctionValue",
		value: {
			nodeType: "FunctionDefinition",
			generics: [],
			parameters: [
				{
					nodeType: "Parameter",
					externalName: null,
					internalName: {
						nodeType: "Identifier",
						content: memberPathParameterName,
						position: rootPosition,
						type: rootType,
					},
					position: rootPosition,
					type: rootType,
					// Null: an Inlay Hint draws an `inferredType`, and a path
					// has no annotation slot to draw one into.
					inferredType: null,
					defaultValue: null,
				},
			],
			body: [
				{
					nodeType: "ReturnStatement",
					expression,
					position: node.position,
				},
			],
			returnType,
			inferredReturnType: null,
			parameterListPosition: node.position,
			headPosition: node.position,
		},
		position: node.position,
		type: memberPathSignature(rootType, returnType),
		synthesized: "path",
	}
}

// The Type of the Function a path stands for. The Argument match asks for it
// before any Node is built.
export function memberPathSignature(
	rootType: common.Type,
	returnType: common.Type,
): common.FunctionType {
	return {
		type: "Function",
		generics: [],
		parameterTypes: [{ name: null, type: rootType }],
		returnType,
	}
}

function enrichIdentifier(
	node: parser.IdentifierNode,
	scope: enricher.Scope,
	type: common.Type = resolveIdentifierType(node, scope),
): common.typed.IdentifierNode {
	reportUninferableCapture(node, scope, type)

	// A value read out of a refused capture is refused with it.
	if (carriesRefusedCapture(type)) {
		capturesReportedUndecided.add(node)
	}

	return {
		nodeType: "Identifier",
		content: node.content,
		position: node.position,
		type,
	}
}

// An Identifier may stand for a member of `@`; see `selfMemberAliases`. The
// alias is read off the Scope that declares the name, so an inner binding
// shadows it.
function enrichIdentifierExpression(
	node: parser.IdentifierNode,
	scope: enricher.Scope,
	// What the position knows about the name; see `NameContext`. It only
	// changes what an undeclared name is answered with.
	context: NameContext = {},
): common.typed.ExpressionNode {
	let declaringScope = findDeclaringScope(node.content, scope)
	let alias = declaringScope?.selfMemberAliases?.[node.content]

	if (declaringScope === null || alias === undefined) {
		let type = resolveIdentifierType(node, scope, context)

		noteOuterRead(node, type, scope)

		return valueOf(enrichIdentifier(node, scope, type), context)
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
	scope: enricher.Scope,
	type: common.Type = resolveSelfType(node, scope),
): common.typed.SelfNode {
	// TODO: Can a namespace ever be a valid Type for Self?
	if (type.type === "Namespace") {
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
function resolveWildcardMatcherType(
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
): common.Type {
	let isHandled = (memberType: common.Type) =>
		handledMatchers.some((handledMatcher) =>
			matchesType(handledMatcher, memberType),
		)

	if (valueType.type !== "Union") {
		return isHandled(valueType) ? { type: "Unknown" } : valueType
	}

	// Handling is checked member by member, as the validator's exhaustiveness
	// check does. A named nested Union with no member handled stays whole, so
	// Hover prints its name.
	let remainingTypes: Array<common.Type> = []

	for (let memberType of unionMembersKeepingNames(valueType)) {
		if (memberType.type === "Union") {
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
		return { type: "Unknown" }
	}

	if (remainingTypes.length === 1) {
		return remainingTypes[0]
	}

	return buildUnion(remainingTypes)
}

// A checked refinement can not be tested at runtime, since its predicate
// erases. A Matcher or a Pattern member annotation carrying one at any depth,
// such as `List<NonZero>`, is refused and answers an Error.
export function refuseRefinementMatcher(
	type: common.Type,
	position: common.Position,
): common.Type {
	if (!typeContainsRefinement(type)) {
		return type
	}

	let described = describeType(type)
	let base = describeType(eraseRefinements(type))

	reportError(`A Matcher can not test for '${described}'`, position, {
		code: "refinement-as-matcher",
		labels: [
			primary(
				position,
				type.type === "Refinement"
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
	})

	return { type: "Error" }
}

// Everything a Matcher establishes about its value, worked out once. A `match`
// Handler and an assertion share it, so an assertion never drifts from the arm
// it is spelled like.
type ResolvedMatcher = {
	matcher: common.Type
	literal: common.typed.ExpressionNode | null
	memberLiterals: Record<string, common.typed.ExpressionNode> | null
	memberTypes: Record<string, common.Type> | null
	// What a Case Matcher's payload Pattern requires and proved, which its
	// bindings are read at. Null for other Matchers and for a plain-name
	// payload.
	payload: PayloadRequirements | null
}

// `handledMatchers` is what earlier arms retired, which a wildcard stands for.
// An assertion hands an empty list. A Match's arms share `held`, so a subject
// holding the Choice its Cases name is reported once, by the first.
// `oneShape` is `isOneShapeMatch`, which an assertion never is.
function resolveMatcher(
	node: parser.MatcherNode,
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
	scope: enricher.Scope,
	held = { reported: false },
	oneShape = false,
): ResolvedMatcher {
	if (node.nodeType === "LiteralMatcher") {
		// A literal Matcher types `@` as the literal's Type.
		let literal = enrichExpression(node.value, scope)

		return {
			matcher: literal.type,
			literal,
			memberLiterals: null,
			memberTypes: null,
			payload: null,
		}
	}

	if (node.nodeType === "WildcardMatcher") {
		return {
			matcher: resolveWildcardMatcherType(valueType, handledMatchers),
			literal: null,
			memberLiterals: null,
			memberTypes: null,
			payload: null,
		}
	}

	if (node.nodeType === "CaseMatcher") {
		let literals: Record<string, common.typed.ExpressionNode> = {}
		let matcher = resolveCaseMatcherType(node, valueType, scope, held)
		// The payload Pattern's requirements stand beside the Matcher, so the
		// Case stays the arm and only the Handler becomes conditional.
		let payload = resolvePayloadRequirements(node, matcher, scope, literals)

		return {
			matcher,
			literal: null,
			memberLiterals: Object.keys(literals).length > 0 ? literals : null,
			memberTypes: payload.memberTypes,
			payload,
		}
	}

	if (node.nodeType === "Pattern") {
		let literals: Record<string, common.typed.ExpressionNode> = {}
		let matcher = resolvePatternMatcherType(
			node,
			valueType,
			scope,
			literals,
			[],
			oneShape,
		)

		return {
			matcher,
			literal: null,
			memberLiterals: Object.keys(literals).length > 0 ? literals : null,
			memberTypes: null,
			payload: null,
		}
	}

	return {
		matcher: refuseRefinementMatcher(
			resolveType(node, scope),
			node.position,
		),
		literal: null,
		memberLiterals: null,
		memberTypes: null,
		payload: null,
	}
}

// What `start` and `complete` answer, member by member, as the runtime answers
// each member of a Union of work. One level: anonymous Unions are already flat,
// and a named Union stays whole. Null where no member is work.
function unwrapWork(
	type: common.Type,
	unwrap: (member: common.Type) => common.Type | null,
): common.Type | null {
	if (type.type !== "Union") {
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
	scope: enricher.Scope,
): common.typed.StartNode {
	let expression = enrichExpression(node.expression, scope)
	let type = expression.type
	let started = unwrapWork(type, (member) =>
		member.type === "Future"
			? { type: "Started", valueType: member.valueType }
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
		reportWarning(
			type.type === "Started"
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
					type.type === "Started"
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
	scope: enricher.Scope,
): common.typed.CompleteNode {
	let expression = enrichExpression(node.expression, scope)
	let type = expression.type
	let answered = unwrapWork(type, (member) =>
		member.type === "Future" || member.type === "Started"
			? member.valueType
			: null,
	)
	let notWork = answered === null && !isReportedValue(type)
	// A misplaced `complete` before no work is one mistake, reported once.
	let misplaced = reportMisplacedComplete(node, scope, notWork)

	if (answered !== null) {
		return {
			nodeType: "Complete",
			expression,
			position: node.position,
			type: answered,
		}
	}

	if (notWork && !misplaced) {
		reportWarning("This is not work to wait for", node.position, {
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
		})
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
	scope: enricher.Scope,
	notWork: boolean,
): boolean {
	let context = completionContextOf(scope)

	// The top level and a Future body can wait. An Error is a return annotation
	// already reported.
	if (
		context === "top-level" ||
		context?.type === "Future" ||
		context?.type === "Error"
	) {
		return false
	}

	// A named Function that declared another Type lacks a `Future`. A position
	// that can not suspend, such as a default or a test's name, can only move
	// the word.
	let declared = context === null || context === undefined ? null : context
	let barred = barredCompletion(completionBarrierIn(scope))

	reportError("'complete' waits, and nothing here can wait", node.position, {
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
	})

	return true
}

// The walks live beside `modulePathOf` in `scope.ts`, so the resolver answers
// the same questions the same way.
const completionContextOf = completionContextIn
const findExpectedReturnType = expectedReturnTypeIn

function enrichMatch(
	node: parser.MatchNode,
	scope: enricher.Scope,
): common.typed.MatchNode {
	let value = enrichExpression(node.value, scope)
	let returnType = resolveType(node.returnType, scope)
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

			let { matcher, literal, memberLiterals, memberTypes, payload } =
				resolveMatcher(
					handler.matcher,
					value.type,
					handledMatchers,
					scope,
					held,
					oneShape,
				)

			// Only an unconditional Handler retires a Type for a later
			// wildcard. See "Match Handlers and Guards" in DEVELOPMENT.md.
			if (
				literal === null &&
				memberLiterals === null &&
				memberTypes === null &&
				handler.guard === null
			) {
				handledMatchers.push(matcher)
			}

			// Read from the values earlier Handlers named, so this Handler's
			// own joins the list afterwards.
			declareVariableInScope(
				"@",
				refinedSelfType(matcher, namedValues, literal, scope),
				bodyScope,
				"constant",
			)

			// What this Handler leaves to later ones: nothing where a Guard
			// could decline the value it named.
			let namedValue =
				literal === null || handler.guard !== null
					? null
					: namedValueConjunct(literal)

			if (namedValue !== null) {
				namedValues.push(namedValue)
			}

			// Resolved before the Guard so it can name them, and reported once
			// here.
			let bindings = resolveMatcherBindings(
				handler.matcher,
				matcher,
				payload,
			)

			// A Guard runs before the body, so what it proves holds throughout.
			// It is read in the Scope it was enriched in.
			let guard: common.typed.ExpressionNode | null = null
			let guardNarrowings: Array<Narrowing> = []

			if (handler.guard !== null) {
				// The Guard is enriched in the body Scope so it can use `@`. A
				// Matcher's bindings are lent to it through an alias Scope; see
				// `selfMemberAliases`.
				let guardScope =
					bindings.length === 0
						? bodyScope
						: scopeLendingBindings(bindings, matcher, bodyScope)

				guard = enrichExpression(handler.guard, guardScope)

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
					: scopeShadowing(shadowedNarrowings, bodyScope),
			)

			// Bindings desugar into Constants at the head of the body. `@`
			// still means the narrowed value, so an arm can bind parts and pass
			// the whole value on.
			let bindingStatements = declareMatcherBindings(
				bindings,
				matcher,
				handlerScope,
				bindingNarrowings,
			)

			return {
				body: [
					...bindingStatements,
					...handler.body.flatMap((node) =>
						enrichNode(node, handlerScope),
					),
				],
				literal,
				memberLiterals,
				memberTypes,
				guard,
				matcher,
				matcherPosition: handler.matcher.position,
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
	scope: enricher.Scope,
	expectedType: common.Type | null = null,
): common.typed.DefineNode {
	let declaredType =
		node.returnType === null ? null : resolveType(node.returnType, scope)
	// The Type every arm is read against, which is not necessarily what the
	// `define` answers. `settledAnswerType` settles that off the arms.
	let answerType = declaredType ?? expectedType
	// The Scope the next arm is read in, with every complement earlier arms
	// left.
	let armScope = scope
	let arms: Array<common.typed.DefineArm> = []
	// The first arm that could not decide a Type. Reported after the arm's own
	// Diagnostic, since it is about the `define`.
	let undecided: common.typed.ExpressionNode | null = null

	let enrichAnswer = (
		value: parser.ExpressionNode,
		valueScope: enricher.Scope,
	): common.typed.ExpressionNode => {
		if (answerType !== null) {
			return enrichExpression(value, valueScope, answerType)
		}

		// Watched through the Diagnostics, since an undeclared Case is an Error
		// too and needs a different fix. The Diagnostics are passed on in
		// order.
		let answer = collectDiagnostics(() =>
			enrichExpression(value, valueScope),
		)

		for (let diagnostic of answer.diagnostics) {
			report(diagnostic)
		}

		if (
			undecided === null &&
			answer.diagnostics.some(
				(diagnostic) => diagnostic.code === "undecided-type-arguments",
			)
		) {
			undecided = answer.result
		}

		return answer.result
	}

	for (let arm of node.arms) {
		// The condition is typed before the value, because narrowing reads the
		// typed condition. Its Diagnostics follow the value's, in written
		// order.
		let asked = collectDiagnostics(() =>
			enrichExpression(arm.condition, armScope),
		)
		let condition = asked.result
		let narrowings = trueBranchNarrowings(condition, armScope)
		let value = enrichAnswer(
			arm.value,
			scopeShadowing(narrowings, armScope),
		)

		for (let diagnostic of asked.diagnostics) {
			report(diagnostic)
		}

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

		armScope = scopeShadowing(complements, armScope)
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
		reportUndecidedAnswerType(node, undecided)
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
		expectedType.type === "Union" &&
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
): void {
	reportError("Nothing decides what this 'define' answers", node.position, {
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
	})
}

// #endregion

// #region Assertions

// The two Statements have identical fields, but a `nodeType` typed as their
// Union fits neither, so TypeScript needs the branch.
function assertionNode(
	nodeType: "ExpectStatement" | "RequireStatement",
	value: common.typed.ExpressionNode,
	matcher: common.typed.AssertionMatcherNode | null,
	snapshot: common.typed.SnapshotNode | null,
	position: common.Position,
): common.typed.ImplementationNode {
	return nodeType === "ExpectStatement"
		? { nodeType, value, matcher, snapshot, position }
		: { nodeType, value, matcher, snapshot, position }
}

// The one Parameter a table test should have, spelled from the rows the reader
// wrote. The first row's Type, with refinements erased, is the row Type. A
// Record row also shows the Pattern that takes it apart.
function oneRowParameterHelp(rows: Array<common.typed.ExpressionNode>): string {
	let first = rows[0]
	let rowType =
		first === undefined || typeContainsError(first.type)
			? null
			: eraseRefinements(first.type)

	if (rowType === null) {
		return "Write one Parameter: '(row: <Type>)', filling '<Type>' in with the Type one row has — or take the row apart where it is bound, '({ … }: <Type>)', where a row is a Record."
	}

	let spelled = describeType(rowType)

	if (rowType.type !== "Record") {
		return `Write one Parameter: '(row: ${spelled})'.`
	}

	return `Write one Parameter: '(row: ${spelled})', or take the row apart where it is bound: '({ ${Object.keys(
		rowType.members,
	).join(", ")} }: ${spelled})'.`
}

// The Parameter list as the reader wrote it, for the Help that asks for the
// rows. A schematic `<Type>` where the Parameter has no written Type.
function rowParameterSpelling(
	node: parser.TestTableNode,
	declaredType: common.Type | null,
): string {
	let parameter = node.parameters[0]
	let name =
		parameter?.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: "row"

	return declaredType === null || typeContainsError(declaredType)
		? `(${name}: <Type>)`
		: `(${name}: ${describeType(declaredType)})`
}

// `across [ … ] (row: Row)`: the rows a table test runs for and the name the
// body reads a row under. The rows must be written, since each is a test
// numbered at compile time. A Pattern Parameter's Constants stand on the table,
// since the test's name reads them too.
export function enrichTestTable(
	node: parser.TestTableNode,
	scope: enricher.Scope,
	bodyScope: enricher.Scope,
	// Whether the test is skipped. An empty table is reported unless `skipped
	// "…"` already says why.
	skipped: boolean = false,
	// Whether the test's name reads a row, so the row mismatch Help can say a
	// widened row Type must stay Printable.
	nameReadsTheRow: boolean = false,
): common.typed.TestTableNode {
	let parameter = node.parameters[0]

	// Null where the Parameter list is refused, which silences the row check. A
	// table naming two Parameters has no row Type.
	let declaredType =
		node.parameters.length !== 1 ||
		parameter?.type === undefined ||
		parameter.type === null
			? null
			: resolveType(parameter.type, scope)
	let rows = enrichTableRows(
		node.value,
		declaredType,
		scope,
		skipped,
		nameReadsTheRow,
		rowParameterSpelling(node, declaredType),
	)

	// Reported after the rows are read, because the Help spells the row's Type
	// from them.
	if (node.parameters.length !== 1) {
		reportError(
			node.parameters.length === 0
				? "A table test has to name its row"
				: "A table test takes one row at a time",
			node.parameterListPosition,
			{
				code: "table-parameters",
				labels: [
					primary(
						node.parameterListPosition,
						node.parameters.length === 0
							? "no Parameter to bind a row to"
							: `${node.parameters.length} Parameters for one row`,
					),
					secondary(node.keywordPosition, "the rows are here"),
				],
				notes: [
					"Each item of the List is one row, and one row is one value — a test that wanted several values per row would say so by writing a Record.",
				],
				helps: [oneRowParameterHelp(rows)],
			},
		)
	}
	// Error for the bindings where the list was refused, as for any dropped
	// Declaration, so the body's calls do not report again.
	let type =
		node.parameters.length !== 1
			? ({ type: "Error" } as const)
			: (declaredType ?? listItemTypeOf(rows.map((row) => row.type)))
	let pattern =
		parameter?.internalName?.nodeType === "Pattern"
			? parameter.internalName
			: null
	let binding =
		parameter?.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: synthesizedName("row", node.parameterListPosition)

	declareVariableInScope(
		{
			nodeType: "Identifier",
			content: binding,
			position: parameter?.position ?? node.parameterListPosition,
		},
		type,
		bodyScope,
		"constant",
	)

	// The extra Parameters of a refused list are declared too, binding the row,
	// so no unknown names cascade under the one report.
	for (let extra of node.parameters.slice(1)) {
		if (extra.internalName?.nodeType === "Identifier") {
			declareVariableInScope(
				extra.internalName,
				type,
				bodyScope,
				"constant",
			)
		}
	}

	return {
		nodeType: "TestTable",
		rows,
		binding,
		type,
		bindings:
			pattern === null
				? []
				: declarePatternBindings(
						pattern,
						binding,
						type,
						bodyScope,
						"constant",
					),
		position: node.position,
	}
}

// The items of the written List, each read against the declared Type. A value
// that is no written List is reported and has no rows, and the body is still
// enriched.
function enrichTableRows(
	node: parser.ExpressionNode,
	declaredType: common.Type | null,
	scope: enricher.Scope,
	skipped: boolean,
	nameReadsTheRow: boolean,
	// The Parameter list written after the rows; see `rowParameterSpelling`.
	parameterSpelling: string = "(row: <Type>)",
): Array<common.typed.ExpressionNode> {
	if (node.nodeType === "ListValue") {
		// No rows is no tests, and nothing in a report would show it. A skipped
		// test is left alone, since its reason is what the report shows.
		if (node.values.length === 0 && !skipped) {
			reportError(
				"A table test with no rows in it runs no test",
				node.position,
				{
					code: "table-without-rows",
					labels: [primary(node.position, "no rows to run")],
					notes: [
						"Every row is a test of its own, so a table test with none is nothing at all: it is reported by no line and counted in no total, and nothing would say it had stopped running.",
					],
					helps: [
						"Write the rows the test is for, or say why there are none with 'skipped \"…\"'.",
					],
				},
			)
		}

		return node.values.map((value) => {
			let row = enrichExpression(value, scope, declaredType)

			// The one place a row is checked. The declared Type only hints to
			// `enrichExpression`, which refuses nothing. `fitsWritten` reads a
			// written row's evidence, so `across [1, 2] (n: NonZeroInteger)`
			// decides each predicate. A written row names only declared members.
			if (
				declaredType !== null &&
				!typeContainsError(declaredType) &&
				!typeContainsError(row.type) &&
				(!fitsWritten(declaredType, row) ||
					undeclaredMembers(declaredType, row).length > 0)
			) {
				reportRowTypeMismatch(row, declaredType, nameReadsTheRow)
			}

			return row
		})
	}

	reportError(
		"The rows of a table test have to be written here",
		node.position,
		{
			code: "table-not-written",
			labels: [primary(node.position, "this is not a written List")],
			notes: [
				"Every row is a test of its own — it carries its row number in the identity a stored snapshot and the Editor's own results are keyed by — so the rows have to be countable before anything runs.",
			],
			helps: [
				`Write the rows as a List: 'across [ … ] ${parameterSpelling}'. A row itself can be any Expression.`,
			],
		},
	)

	return []
}

// `for any (a: Integer, b: NonEmptyList<String>)`: the Parameters a property
// test generates per case. Each writes a Type, which says what to generate, and
// a name, which a shrunk counterexample is reported beside.
export function enrichTestProperties(
	node: parser.TestPropertiesNode,
	scope: enricher.Scope,
	bodyScope: enricher.Scope,
): common.typed.TestPropertiesNode {
	if (node.parameters.length === 0) {
		reportPropertyParameters(
			node.parameterListPosition,
			"A property test has to name what it generates",
			"no Parameter to generate a value for",
			"Write a Parameter and its Type: 'for any (n: Integer)'.",
		)
	}

	// The names the Parameters write, which a refused Pattern leaves to them.
	let named = new Set(
		node.parameters.flatMap((parameter) =>
			parameter.internalName?.nodeType === "Identifier"
				? [parameter.internalName.content]
				: [],
		),
	)

	return {
		nodeType: "TestProperties",
		parameters: node.parameters.map((parameter) =>
			enrichTestProperty(parameter, scope, bodyScope, named),
		),
		position: node.position,
	}
}

function enrichTestProperty(
	parameter: parser.ParameterNode,
	scope: enricher.Scope,
	bodyScope: enricher.Scope,
	named: ReadonlySet<string>,
): common.typed.TestPropertyNode {
	let name =
		parameter.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: synthesizedName("any", parameter.position)
	// A Parameter without a Type is still bound, to an Error, so the body does
	// not cascade unknown names. A table binds an unreadable Parameter
	// likewise.
	let type: common.Type =
		parameter.type === null
			? { type: "Error" }
			: resolveType(parameter.type, scope)

	if (parameter.internalName?.nodeType === "Pattern") {
		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to be a name",
			"this takes a value apart",
			`Name the whole value — 'for any (value: ${type.type === "Error" ? "…" : spellType(type, spellingIn(scope))})' — and take it apart inside the body.`,
			"A counterexample is reported beside the name it was generated for, and a Pattern names no value.",
		)

		// Its names are still bound at their members' Types, so the body does
		// not report them again but is still checked. An annotated last step
		// narrows as in a Matcher, and an annotation earlier on binds Error.
		for (let bound of patternBindings(parameter.internalName)) {
			let annotated = bound.steps.findIndex((step) => step.type !== null)
			let boundType: common.Type =
				annotated === -1
					? typeAtPath(type, bound.path)
					: annotated === bound.steps.length - 1 &&
						  bound.type !== null
						? resolveType(bound.type, scope)
						: { type: "Error" }

			if (!named.has(bound.name.content)) {
				declareVariableInScope(
					bound.name,
					boundType,
					bodyScope,
					"constant",
				)
			}
		}
	}

	// `_` binds no name, so a counterexample has nothing to stand beside.
	if (parameter.internalName === null) {
		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to be a name",
			"this binds no name",
			`Name the value — 'for any (value: ${type.type === "Error" ? "…" : spellType(type, spellingIn(scope))})'.`,
			"A counterexample is reported beside the name it was generated for, and '_' names no value.",
		)
	}

	// `a: Integer` records one Identifier as both names, so a label is two
	// different words. `on _` is a label too.
	if (
		parameter.externalName !== null &&
		(parameter.internalName === null ||
			(parameter.internalName.nodeType === "Identifier" &&
				parameter.externalName.content !==
					parameter.internalName.content))
	) {
		reportPropertyParameters(
			parameter.externalName.position,
			"A generated Parameter takes no label",
			"nothing calls this test",
			`Write the name alone: 'for any (${parameter.internalName === null ? "value" : name}: …)'.`,
			"A label is what a caller writes at a call site, and nothing calls a test.",
		)
	}

	if (parameter.defaultValue !== null) {
		reportPropertyParameters(
			parameter.defaultValue.position,
			"A generated Parameter takes no default",
			"this value is never used",
			"Remove the default — every case generates a value of the Type.",
		)
	}

	declareVariableInScope(
		binding(name, parameter.position),
		type,
		bodyScope,
		"constant",
	)

	if (parameter.type === null) {
		// `for any (Integer)` is read with `Integer` as the name. Whether that
		// name resolves to a Type says which half is missing.
		let wroteAType = findTypeInScope(name, scope) !== null

		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to write its Type",
			"nothing here says what to generate",
			wroteAType
				? `Write a name for it: 'for any (value: ${name})'.`
				: `Write the Type: 'for any (${name}: …)'.`,
			"The Type is the whole of what a generator is derived from.",
		)

		return {
			nodeType: "TestProperty",
			name,
			type,
			generator: { kind: "boolean" },
			position: parameter.position,
		}
	}

	return {
		nodeType: "TestProperty",
		name,
		type,
		// The placeholder stands where a Diagnostic was reported, so it is
		// never emitted. A Boolean keeps the Parameter in place for the body.
		generator: deriveGenerator(
			type,
			scope,
			parameter.position,
			[],
			conformableTypeName(parameter.type, type),
		) ?? {
			kind: "boolean",
		},
		position: parameter.position,
	}
}

// The name a `Generatable` conformance could be declared under, or null. A
// Namespace targets a named Type, and only a Record or a Choice has a shape a
// generator can be written against.
function conformableTypeName(
	written: parser.TypeDeclarationNode,
	type: common.Type,
): string | null {
	if (written.nodeType !== "IdentifierTypeDeclaration") {
		return null
	}

	let cases = type.type === "Union" ? flattenUnionMembers(type) : [type]
	let isChoice = cases.length > 0 && cases.every((one) => one.type === "Case")

	return type.type === "Record" || isChoice ? written.type.content : null
}

// An Identifier Node rather than a string, so a duplicate declaration, rename
// and go-to-definition have a position.
function binding(
	name: string,
	position: common.Position,
): parser.IdentifierNode {
	return { nodeType: "Identifier", content: name, position }
}

// What to draw a value of one Type from. A Namespace's own `Generatable`
// conformance comes first, for invariants no structure states. `enclosing`
// holds the Choices being derived, refusing a Choice that contains itself.
export function deriveGenerator(
	type: common.Type,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: Array<string>,
	// The Parameter's own Type as written, which a `Generatable` conformance
	// would be declared for, rather than a nested member the walk refused.
	declared: string | null = null,
): common.typed.TestGenerator | null {
	let conformance = generatableConformance(type, scope, position)

	if (conformance !== null) {
		return conformance
	}

	switch (type.type) {
		case "Boolean":
			return { kind: "boolean" }
		case "Integer":
			return { kind: "integer" }
		case "Rational":
			return { kind: "rational" }
		case "String":
			return { kind: "string" }
		case "List": {
			let item = deriveGenerator(
				type.itemType,
				scope,
				position,
				enclosing,
				declared,
			)

			return item === null ? null : { kind: "list", item }
		}
		// A List with no Type Argument holds what a Type Parameter admits.
		case "GenericList":
			return { kind: "list", item: anyValueGenerator() }
		case "Dictionary": {
			let key = deriveGenerator(
				type.keyType,
				scope,
				position,
				enclosing,
				declared,
			)

			if (key === null) {
				return null
			}

			let value = deriveGenerator(
				type.valueType,
				scope,
				position,
				enclosing,
				declared,
			)

			// Both slots or nothing; the half that answered null already
			// reported.
			if (value === null) {
				return null
			}

			// The key Type's own Equatable, so a drawn Dictionary holds the
			// keys the Program calls distinct. A witness from a Type Parameter
			// is not carried, since no binding of it exists in the tests
			// section.
			let keyConformance = equatableKeyConformance(
				type.keyType,
				scope,
				position,
			)

			return {
				kind: "dictionary",
				key,
				value,
				...(keyConformance === null ||
				keyConformance.source.kind === "parameter"
					? {}
					: { keyConformance }),
			}
		}
		// Both slots of a Dictionary with no Type Arguments hold what a Type
		// Parameter admits.
		case "GenericDictionary":
			return {
				kind: "dictionary",
				key: anyValueGenerator(),
				value: anyValueGenerator(),
			}
		// A Type Parameter draws an Integer, a String and a small Record, which
		// exercise a scalar, a sequence and a structure.
		case "GenericUse":
			return anyValueGenerator()
		case "Record": {
			let members = deriveMembers(
				type.members,
				scope,
				position,
				enclosing,
				declared,
			)

			return members === null ? null : { kind: "record", members }
		}
		case "Case": {
			if (enclosing.includes(type.choice)) {
				return refuseUngeneratableType(
					type,
					position,
					`'${displayChoiceName(type.choice)}' names itself in a payload`,
					declared,
					"A generator is finite, and a Type that contains itself has no smallest value to build.",
				)
			}

			let members = deriveMembers(
				type.members,
				scope,
				position,
				[...enclosing, type.choice],
				declared,
			)

			return members === null
				? null
				: { kind: "case", tag: `${type.choice}#${type.name}`, members }
		}
		case "Union": {
			let members: Array<common.typed.TestGenerator> = []

			for (let member of flattenUnionMembers(type)) {
				let generator = deriveGenerator(
					member,
					scope,
					position,
					enclosing,
					declared,
				)

				if (generator === null) {
					return null
				}

				members.push(generator)
			}

			return members.length === 0 ? null : { kind: "union", members }
		}
		case "Refinement":
			return refinedGenerator(type, scope, position, enclosing, declared)
		// An Error Type has already been reported.
		case "Error":
			return null
		default:
			return refuseUngeneratableType(
				type,
				position,
				`nothing knows how to build ${withArticle(printType(type))}`,
				declared,
			)
	}
}

// What a Type Parameter admits: an Integer, a String, and a Record small enough
// to read in a counterexample.
function anyValueGenerator(): common.typed.TestGenerator {
	return {
		kind: "union",
		members: [
			{ kind: "integer" },
			{ kind: "string" },
			{
				kind: "record",
				members: [
					{ name: "name", generator: { kind: "string" } },
					{ name: "count", generator: { kind: "integer" } },
				],
			},
		],
	}
}

function deriveMembers(
	members: Record<string, common.Type>,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: Array<string>,
	declared: string | null,
): Array<common.typed.TestGeneratorMember> | null {
	let derived: Array<common.typed.TestGeneratorMember> = []

	for (let [name, memberType] of Object.entries(members)) {
		let generator = deriveGenerator(
			memberType,
			scope,
			position,
			enclosing,
			declared,
		)

		if (generator === null) {
			return null
		}

		derived.push({ name, generator })
	}

	return derived
}

// A checked refinement. A recognised conjunct narrows the generator, any other
// is enriched as a filter check, and a conjunct that is neither is refused.
function refinedGenerator(
	type: common.RefinementType,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: Array<string>,
	declared: string | null,
): common.typed.TestGenerator | null {
	let base = deriveGenerator(type.base, scope, position, enclosing, declared)

	if (base === null) {
		return null
	}

	let binding = synthesizedName("candidate", position)
	let narrowing: common.typed.TestNarrowing = {}
	let checks: Array<common.typed.ExpressionNode> = []

	for (let conjunct of type.conjuncts ?? []) {
		if (narrowedBy(conjunct, type.base, narrowing)) {
			continue
		}

		let check = predicateCheck(conjunct, type, binding, scope, position)

		if (check === null) {
			// A refinement names itself as what to declare a conformance for,
			// since a conformance on the base would draw values the predicate
			// refuses.
			return refuseUngeneratableType(
				type,
				position,
				`nothing knows how to hold '@::${conjunct.methodName}(…)'`,
				null,
				`'${type.name}' is a checked refinement, and a generated value has to satisfy its predicate.`,
				`Declare a 'Generatable' conformance for '${type.name}': 'namespace ${type.name} for ${type.name} is Generatable { … }'.`,
			)
		}

		checks.push(check)
	}

	return {
		kind: "refined",
		name: type.name,
		base,
		binding,
		checks,
		narrowing,
	}
}

// The predicates a generator holds by construction. A conjunct arrives
// resolved, so `isZero` is `is(0)` and `hasItems` is `isEmpty` negated, and
// each primitive row reads both polarities. Rational bounds are not built in
// and are filtered. Answering `true` means the narrowing holds the conjunct
// entirely.
function narrowedBy(
	conjunct: common.PredicateConjunct,
	base: common.Type,
	narrowing: common.typed.TestNarrowing,
): boolean {
	let digits = conjunct.args[0]
	let whole =
		typeof digits === "string" && /^-?\d+$/.test(digits) ? digits : null

	// The Namespace must be the base's own, since a Program's own `isPositive`
	// on Integer may mean something else.
	if (conjunct.namespaceName !== base.type) {
		return false
	}

	if (base.type === "Integer" && conjunct.args.length === 1) {
		if (whole === null) {
			return false
		}

		switch (conjunct.methodName) {
			case "is":
				if (!conjunct.negated) {
					return atLeast(narrowing, whole) && atMost(narrowing, whole)
				}

				narrowing.notEqualTo = [...(narrowing.notEqualTo ?? []), whole]

				return true
			case "isGreaterThan":
				return conjunct.negated
					? atMost(narrowing, whole)
					: atLeast(narrowing, step(whole, 1n))
			case "isLessThan":
				return conjunct.negated
					? atLeast(narrowing, whole)
					: atMost(narrowing, step(whole, -1n))
			default:
				return false
		}
	}

	// A Dictionary's length counts entries, so `NonEmptyDictionary` draws a
	// Dictionary that holds something.
	if (
		(base.type === "List" ||
			base.type === "String" ||
			base.type === "Dictionary") &&
		conjunct.args.length === 0 &&
		conjunct.methodName === "isEmpty"
	) {
		if (conjunct.negated) {
			narrowing.minimumLength = Math.max(narrowing.minimumLength ?? 0, 1)
		} else {
			narrowing.maximumLength = 0
		}

		return true
	}

	return false
}

function atLeast(
	narrowing: common.typed.TestNarrowing,
	bound: string,
): boolean {
	narrowing.atLeast =
		narrowing.atLeast === undefined ||
		BigInt(narrowing.atLeast) < BigInt(bound)
			? bound
			: narrowing.atLeast

	return true
}

function atMost(narrowing: common.typed.TestNarrowing, bound: string): boolean {
	narrowing.atMost =
		narrowing.atMost === undefined ||
		BigInt(narrowing.atMost) > BigInt(bound)
			? bound
			: narrowing.atMost

	return true
}

function step(digits: string, by: bigint): string {
	return (BigInt(digits) + by).toString()
}

// A conjunct as the Boolean Expression an author could write, such as
// `<candidate>::isEven()`. It is enriched where the test stands, so it resolves
// and is emitted in the test's Module. Its Diagnostics are dropped, and the
// Type is refused once instead.
export function predicateCheck(
	conjunct: common.PredicateConjunct,
	refinement: common.RefinementType,
	binding: string,
	scope: enricher.Scope,
	position: common.Position,
): common.typed.ExpressionNode | null {
	// Typed as the refinement's base, since the check asks whether a drawn
	// value has earned the refinement.
	let checkScope = childScope(scope, {
		members: { [binding]: refinement.base },
		declarations: { [binding]: position },
		constants: new Set([binding]),
	})

	// A conjunct names no Overload, so every entry of the Method is tried in
	// order. The one that rebuilds into a call this Scope accepts is the one
	// meant.
	for (let signature of predicateSignatures(conjunct, scope)) {
		let call = predicateCall(
			conjunct,
			signature,
			refinement.base,
			binding,
			position,
		)

		if (call === null) {
			continue
		}

		let attempt = collectDiagnostics(() =>
			enrichExpression(call, checkScope),
		)

		if (
			!containsErrors(attempt.diagnostics) &&
			attempt.result.type.type === "Boolean"
		) {
			return attempt.result
		}
	}

	return null
}

// One conjunct rebuilt against one signature, or null where its scalars do not
// fit the signature's Types.
function predicateCall(
	conjunct: common.PredicateConjunct,
	signature: common.BaseFunction,
	base: common.Type,
	binding: string,
	position: common.Position,
): parser.MethodInvocationNode | null {
	// The Parameters the Arguments stand for. A signature with one more
	// Parameter than the conjunct has Arguments carries the receiver first.
	let parameters =
		signature.parameterTypes.length === conjunct.args.length + 1
			? signature.parameterTypes.slice(1)
			: signature.parameterTypes

	if (parameters.length !== conjunct.args.length) {
		return null
	}

	let values: Array<parser.ExpressionNode> = []

	for (let [index, parameter] of parameters.entries()) {
		let value = predicateArgument(
			conjunct.args[index]!,
			parameter.type,
			base,
			position,
		)

		if (value === null) {
			return null
		}

		values.push(value)
	}

	let call: parser.MethodInvocationNode = {
		nodeType: "MethodInvocation",
		base: { nodeType: "Identifier", content: binding, position },
		member: {
			nodeType: "Identifier",
			content: conjunct.methodName,
			position,
		},
		// The Namespace the predicate resolved to, written out, since two
		// Namespaces may answer one Method name for one Type.
		namespaceSpecifier: {
			nodeType: "Identifier",
			content: conjunct.namespaceName,
			position,
		},
		arguments: invocationArguments(parameters, values, position),
		position,
	}

	// A negated leaf is built as `@::isEmpty()::negate()`, the spelling that
	// holds for every leaf.
	return conjunct.negated
		? {
				nodeType: "MethodInvocation",
				base: call,
				member: {
					nodeType: "Identifier",
					content: "negate",
					position,
				},
				namespaceSpecifier: null,
				arguments: [],
				position,
			}
		: call
}

// The Arguments of a call the compiler builds: one per Parameter, in order,
// labelled with the Parameter's external name where it has one. Shared by
// refinement checks and contract goals, so both spell calls alike.
export function invocationArguments(
	parameters: Array<common.Parameter>,
	values: Array<parser.ExpressionNode>,
	position: common.Position,
): Array<parser.ArgumentNode> {
	return parameters.map((parameter, index) => ({
		nodeType: "Argument",
		name:
			parameter.name === null
				? null
				: {
						nodeType: "Identifier",
						content: parameter.name,
						position,
					},
		value: values[index]!,
	}))
}

// The signatures the conjunct's Method could have resolved to: the Namespace's
// own, or the Protocol's where a conformance provides it. They give each
// Argument's label and Type. Every Overload entry comes back, in order.
function predicateSignatures(
	conjunct: common.PredicateConjunct,
	scope: enricher.Scope,
): Array<common.BaseFunction> {
	// The lookup reports a name that is no Namespace here, which suits a
	// written `::<Name>method()`. Nobody wrote this one, so its Diagnostics are
	// dropped.
	let found = collectDiagnostics(() =>
		getAllNamespacesInScope(scope, {
			nodeType: "Identifier",
			content: conjunct.namespaceName,
			position: {
				start: { line: 1, column: 1 },
				end: { line: 1, column: 1 },
			},
		}).get(conjunct.namespaceName),
	)
	let namespace = found.result

	if (namespace === undefined || containsErrors(found.diagnostics)) {
		return []
	}

	let method = namespace.methods[conjunct.methodName]

	if (method === undefined) {
		for (let identity of namespace.conformsTo ?? []) {
			let provided = protocolOf(identity, scope).methods[
				conjunct.methodName
			]

			if (provided !== undefined) {
				method = provided

				break
			}
		}
	}

	if (method === undefined) {
		return []
	}

	return method.type === "OverloadedMethod" ||
		method.type === "OverloadedStaticMethod"
		? method.overloads
		: [method]
}

// What a Type Parameter in a Method's signature stands for, given the
// refinement's base, or null to keep it as declared. `Self` is the base, a List
// has one slot, and a Dictionary's slot is told by name.
function refinementBaseGeneric(
	name: string,
	base: common.Type,
): common.Type | null {
	if (name === "Self") {
		return base
	}

	if (base.type === "List") {
		return base.itemType
	}

	if (base.type === "Dictionary") {
		return name === "KeyType"
			? base.keyType
			: name === "ValueType"
				? base.valueType
				: null
	}

	return null
}

// One stable scalar as the Literal it was written as. Integer digits and String
// characters share one field, so the Parameter's Type says which it is.
function predicateArgument(
	argument: string | boolean,
	declared: common.Type | common.GenericUse,
	base: common.Type,
	position: common.Position,
): parser.ExpressionNode | null {
	let type =
		declared.type === "GenericUse"
			? (refinementBaseGeneric(declared.name, base) ?? declared)
			: declared

	if (typeof argument === "boolean") {
		return type.type === "Boolean"
			? { nodeType: "BooleanValue", value: argument, position }
			: null
	}

	switch (type.type) {
		case "Integer":
			return /^-?\d+$/.test(argument)
				? { nodeType: "IntegerValue", value: argument, position }
				: null
		case "String": {
			// A String scalar arrives as the JSON of its characters, starting
			// with a quote.
			if (!argument.startsWith('"')) {
				return null
			}

			let text: unknown = JSON.parse(argument)

			return typeof text === "string"
				? { nodeType: "StringValue", value: text, position }
				: null
		}
		case "Rational": {
			let [numerator, denominator] = argument.split("/")

			return numerator === undefined || denominator === undefined
				? null
				: {
						nodeType: "RationalValue",
						numerator,
						denominator,
						position,
					}
		}
		default:
			return null
	}
}

// A Namespace conforming to `Generatable`, as the calls an author could write:
// `Team.generate(from <source>)` and `<drawn>::<Team>shrink()`. It replaces the
// structural answer. Both are enriched in the test's Scope; a Namespace that
// writes no `shrink` gets `Generatable`'s provided one.
function generatableConformance(
	type: common.Type,
	scope: enricher.Scope,
	position: common.Position,
): common.typed.TestGenerator | null {
	// Each candidate is specialized against the Type first, as
	// `solveConformance` does, since a generic target such as `Pair<Item>`
	// matches no applied Type. The raw Namespace says whether it was generic.
	let raw = namespacesTargeting(getAllNamespacesInScope(scope, null), type)
	let targeting = specializedNamespacesFor(raw, type)
	let generic: common.NamespaceType | null = null

	for (let [name, namespace] of targeting) {
		if (
			!(namespace.conformsTo ?? []).includes(GENERATABLE_PROTOCOL) ||
			!targetsExactly(namespace, type)
		) {
			continue
		}

		// A generic Namespace's conformance can not be reached from here. It is
		// refused only after the search, since a Namespace for the applied Type
		// may answer.
		let declared = raw.get(name)

		if (declared !== undefined && declared.generics.length > 0) {
			generic ??= declared

			continue
		}

		let source = synthesizedName("source", position)
		let call: parser.FunctionInvocationNode = {
			nodeType: "FunctionInvocation",
			name: {
				nodeType: "Lookup",
				base: { nodeType: "Identifier", content: name, position },
				member: {
					nodeType: "Identifier",
					content: GENERATABLE_METHOD,
					position,
				},
				position,
			},
			arguments: [
				{
					nodeType: "Argument",
					name: {
						nodeType: "Identifier",
						content: GENERATABLE_LABEL,
						position,
					},
					value: {
						nodeType: "Identifier",
						content: source,
						position,
					},
				},
			],
			position,
		}
		let sourceScope = childScope(scope, {
			members: { [source]: { type: "Randomness" } },
			declarations: { [source]: position },
			constants: new Set([source]),
		})
		let attempt = collectDiagnostics(() =>
			enrichExpression(call, sourceScope),
		)

		if (containsErrors(attempt.diagnostics)) {
			continue
		}

		let drawn = synthesizedName("drawn", position)
		// Named at the call, as a predicate's Namespace is, since a second
		// Namespace for the Type may write its own `shrink`.
		let shrinking: parser.MethodInvocationNode = {
			nodeType: "MethodInvocation",
			base: { nodeType: "Identifier", content: drawn, position },
			member: {
				nodeType: "Identifier",
				content: GENERATABLE_SHRINK,
				position,
			},
			namespaceSpecifier: {
				nodeType: "Identifier",
				content: name,
				position,
			},
			arguments: [],
			position,
		}
		let drawnScope = childScope(scope, {
			members: { [drawn]: type },
			declarations: { [drawn]: position },
			constants: new Set([drawn]),
		})
		let shrunk = collectDiagnostics(() =>
			enrichExpression(shrinking, drawnScope),
		)

		// A conformance whose `shrink` does not resolve was already refused by
		// the conformance check, so it is passed over.
		if (containsErrors(shrunk.diagnostics)) {
			continue
		}

		return {
			kind: "generated",
			name,
			binding: source,
			call: attempt.result,
			shrinkBinding: drawn,
			shrink: shrunk.result,
		}
	}

	return generic === null
		? null
		: refuseUnreachableConformance(generic, type, position)
}

// A generic Namespace's `Generatable` conformance, which nothing here can call.
// The static `generate` takes only a `Randomness`, so no Argument decides the
// Namespace's Type Parameters. It is refused rather than silently replaced.
function refuseUnreachableConformance(
	namespace: common.NamespaceType,
	type: common.Type,
	position: common.Position,
): null {
	let parameters = namespace.generics
		.map((generic) => `'${generic.name}'`)
		.join(", ")

	reportError(
		`Namespace '${namespace.name}' is generic, so its '${GENERATABLE_PROTOCOL}' conformance can not be reached`,
		position,
		{
			code: "unreachable-conformance",
			labels: [
				primary(
					position,
					`nothing here binds ${parameters} for the draw`,
				),
			],
			notes: [
				`'${GENERATABLE_METHOD}' is a static taking a 'Randomness' and nothing else, so a call has no Argument to work ${parameters} out from — and a call can not be written with a Type Argument.`,
				`Passed over, the structural generator would draw and shrink ${withArticle(printType(type))} instead, which is what this conformance was written to replace.`,
			],
			helps: [
				`Declare '${GENERATABLE_PROTOCOL}' on a Namespace whose target Type is already applied, rather than on a generic one.`,
			],
		},
	)

	return null
}

// Whether a Namespace targets this Type rather than one it flows into. A
// refinement flows into its base, so only mutual assignability keeps a
// Namespace for Integer from drawing values a refinement refuses.
function targetsExactly(
	namespace: common.NamespaceType,
	type: common.Type,
): boolean {
	let target = namespace.targetType

	return (
		target !== null &&
		matchesType(target, type) &&
		matchesType(type, target)
	)
}

const GENERATABLE_PROTOCOL = "Generatable"
const GENERATABLE_METHOD = "generate"
const GENERATABLE_LABEL = "from"
const GENERATABLE_SHRINK = "shrink"

function refuseUngeneratableType(
	type: common.Type,
	position: common.Position,
	label: string,
	// The Parameter's own Type a conformance would be declared for, or null
	// where there is none, as for a Function or a Type Parameter.
	declared: string | null,
	note = "A property test generates a value of every Parameter's Type, once per case.",
	help = "Write a Type a value can be built of, or declare a 'Generatable' conformance for this one.",
): null {
	reportError(
		`Nothing can generate ${withArticle(printType(type))}`,
		position,
		{
			code: "ungeneratable-type",
			labels: [primary(position, label)],
			notes: [note],
			...(declared === null
				? {}
				: {
						data: {
							kind: "ungeneratable" as const,
							typeName: declared,
						},
					}),
			// `Generatable` provides a `shrink` that answers no candidates, so
			// the second Help asks for one.
			helps: [
				help,
				"Write 'shrink' in the conformance as well: 'Generatable' provides one that answers no candidates, and a counterexample is otherwise reported as it was drawn.",
			],
		},
	)

	return null
}

// What a snapshot records: the value rendered through `Printable`, built as the
// interpolation `"{value}"` an author could write.
function enrichSnapshotValue(
	node: parser.ExpressionNode,
	scope: enricher.Scope,
): common.typed.ExpressionNode {
	let expression = enrichExpression(node, scope)
	let solved = solveConformance(
		expression.type,
		"Printable",
		scope,
		expression.position,
	)

	if (!solved.ok && solved.chain.length > 0) {
		reportError(
			`${describeType(expression.type)} can not be recorded as a snapshot`,
			expression.position,
			{
				code: "snapshot-not-printable",
				labels: [
					primary(
						expression.position,
						`this is ${describeType(expression.type)}, which is not Printable`,
					),
				],
				notes: [
					"A snapshot records what a value LOOKS like, which is what 'Printable::toString' answers — so a value with no such answer has nothing to record.",
					...solved.chain,
				],
				// The conformance comes first, since it works for any value a
				// `for` clause can name. A bare Case is named by its Choice, since
				// a Namespace can not target one Case.
				helps:
					unnameableTarget(expression.type) !== null
						? [
								`Snapshot a String you build yourself — no Namespace can be declared for ${unnameableTarget(expression.type)}.`,
							]
						: expression.type.type === "Case"
							? [
									`Declare a 'Printable' conformance for '${spellChoiceName(expression.type, spellingIn(scope))}' and annotate the value at it — a bare Case binds the Case, not the Choice.`,
									"Or snapshot a String you build yourself.",
								]
							: [
									`Declare a 'Printable' conformance for it — '${namespaceHead(expression.type, "namespace …", spellingIn(scope))} is Printable { … }'.`,
									"Or snapshot a String you build yourself.",
								],
			},
		)
	}

	return {
		nodeType: "InterpolatedStringValue",
		segments: [
			{ kind: "text", value: "" },
			{
				kind: "expression",
				expression,
				conformance: {
					genericName: "$snapshot",
					protocolName: "Printable",
					source: solved.ok
						? solved.source
						: { kind: "parameter", name: "$snapshot" },
				},
			},
			{ kind: "text", value: "" },
		],
		position: expression.position,
		type: { type: "String" },
	}
}

// `expect` and `require` differ only in what a failure does and in whether a
// Matcher may take the value apart. `require MATCHER = EXPR` becomes three
// Statements: the asserted value's Constant, the assertion, and its bindings.
function enrichAssertionStatement(
	node: parser.ExpectStatementNode | parser.RequireStatementNode,
	scope: enricher.Scope,
): Array<common.typed.ImplementationNode> {
	// A snapshot compares the value as it prints, so it binds nothing.
	if (node.snapshot !== null) {
		return [
			assertionNode(
				node.nodeType,
				enrichSnapshotValue(node.value, scope),
				null,
				{
					nodeType: "Snapshot",
					name:
						node.snapshot.name === null
							? null
							: node.snapshot.name.value,
					recorded:
						node.snapshot.value === null
							? null
							: node.snapshot.value.value,
					valuePosition: node.snapshot.valuePosition,
					position: node.snapshot.position,
				},
				node.position,
			),
		]
	}

	// The Boolean form reads its Expression once and binds nothing. The
	// validator refuses a value that is no Boolean with `expect-not-boolean`,
	// offering the questions noted here.
	if (node.matcher === null) {
		let value = enrichExpression(node.value, scope)

		askAssertionQuestions(value, scope)

		return [assertionNode(node.nodeType, value, null, null, node.position)]
	}

	// From here on this is `require MATCHER = EXPR`. The Parser refuses a
	// Matcher on an `expect`, which carries on past a miss and so can bind no
	// names.
	let value = enrichExpression(node.value, scope)
	let resolved = resolveMatcher(node.matcher, value.type, [], scope)
	let baseName = synthesizedName("assertion", node.value.position)

	declareVariableInScope(baseName, value.type, scope, "constant")

	let base: common.typed.ConstantDeclarationStatementNode = {
		nodeType: "ConstantDeclarationStatement",
		name: {
			nodeType: "Identifier",
			content: baseName,
			position: node.value.position,
			type: value.type,
		},
		value,
		position: node.value.position,
		headPosition: node.value.position,
		declaredType: null,
		type: value.type,
		documentation: null,
		synthesized: "subject",
	}

	recordConstantValue(baseName, value, scope)

	let assertion = assertionNode(
		node.nodeType,
		// The name rather than the Expression, so a Method Invocation runs once
		// however many parts the Matcher reads.
		{
			nodeType: "Identifier",
			content: baseName,
			position: node.value.position,
			type: value.type,
		},
		{
			matcher: resolved.matcher,
			matcherPosition: node.matcher.position,
			literal: resolved.literal,
			memberLiterals: resolved.memberLiterals,
			memberTypes: resolved.memberTypes,
		},
		null,
		node.position,
	)

	let bindings = resolveMatcherBindings(
		node.matcher,
		resolved.matcher,
		resolved.payload,
	)

	return [
		base,
		assertion,
		...bindings.map((binding) =>
			declareAssertionBinding(binding, baseName, resolved.matcher, scope),
		),
	]
}

// The Constant a `require` Matcher binds, such as
// `constant row = $assertion.value`, declared in the enclosing block. The base
// is read at the Matcher's Type, since the rest of the block runs only where
// the Matcher matched.
function declareAssertionBinding(
	binding: MatcherBinding,
	baseName: string,
	matcher: common.Type,
	scope: enricher.Scope,
): common.typed.ConstantDeclarationStatementNode {
	declareVariableInScope(binding.name, binding.type, scope, "constant")

	let base: common.typed.ExpressionNode = {
		nodeType: "Identifier",
		content: baseName,
		position: binding.name.position,
		type: matcher,
	}

	let baseType = matcher

	for (let [index, step] of binding.path.entries()) {
		let isLast = index === binding.path.length - 1
		let stepType = isLast ? binding.type : memberTypeOf(baseType, step)

		base = {
			nodeType: "Lookup",
			base,
			member: {
				nodeType: "Identifier",
				content: step,
				// Where each step was written, so the language server joins a
				// Pattern member to its Record member and a rename does not
				// rewrite the binder.
				position: binding.stepPositions[index] ?? binding.name.position,
				type: stepType,
			},
			position: binding.name.position,
			type: stepType,
		}

		baseType = stepType
	}

	return {
		nodeType: "ConstantDeclarationStatement",
		name: {
			nodeType: "Identifier",
			content: binding.name.content,
			position: binding.name.position,
			type: binding.type,
		},
		value: base,
		position: binding.name.position,
		headPosition: binding.name.position,
		declaredType: null,
		type: binding.type,
		documentation: null,
		synthesized: "binding",
	}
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
	>,
	scope: enricher.Scope,
	hoistedTypes?: HoistedTypes,
): common.typed.StatementNode {
	// A hoisted declaration's Type is reused. The casts hold because each entry
	// was produced by the resolver the matching case calls.
	let hoistedType = hoistedTypes?.get(node)

	switch (node.nodeType) {
		case "VariableAssignmentStatement":
			return enrichVariableAssignmentStatement(node, scope)
		case "NamespaceDefinitionStatement":
			return enrichNamespaceDefinitionStatement(
				node,
				scope,
				hoistedType as common.NamespaceType | undefined,
			)
		case "ProtocolDeclarationStatement":
			return enrichProtocolDeclarationStatement(
				node,
				scope,
				hoistedType as common.ProtocolType | undefined,
			)
		case "TypeAliasStatement":
			return enrichTypeAliasStatement(
				node,
				scope,
				hoistedType as common.Type | undefined,
			)
		case "ChoiceDeclarationStatement":
			return enrichChoiceDeclarationStatement(
				node,
				scope,
				hoistedType as
					| common.UnionType
					| common.GenericAliasType
					| undefined,
			)
		case "IfElseStatement":
			return enrichIfElseStatementNode(node, scope)
		case "IfStatement":
			return enrichIfStatement(node, scope)
		case "ReturnStatement":
			return enrichReturnStatement(node, scope)
		case "FunctionStatement":
			return enrichFunctionStatement(
				node,
				scope,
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

// The Parameters a Declaration's value holds, so a `§§` block's `@param` can be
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
): void {
	let parameters = heldParameters(value)

	if (parameters !== null) {
		reportDocumentationParameters(documentation, [parameters])
	}
}

// Several Statements exactly when the name is a Pattern.
function enrichDeclarationStatement(
	node:
		| parser.ConstantDeclarationStatementNode
		| parser.VariableDeclarationStatementNode,
	scope: enricher.Scope,
): Array<common.typed.ImplementationNode> {
	if (node.name.nodeType === "Pattern") {
		return enrichPatternDeclarationStatement(node, node.name, scope)
	}

	markDeclaredValue(node.value)

	return [
		node.nodeType === "ConstantDeclarationStatement"
			? enrichConstantDeclarationStatement(node, node.name, scope)
			: enrichVariableDeclarationStatement(node, node.name, scope),
	]
}

function enrichConstantDeclarationStatement(
	node: parser.ConstantDeclarationStatementNode,
	name: parser.IdentifierNode,
	scope: enricher.Scope,
): common.typed.ConstantDeclarationStatementNode {
	reportUnknownDocumentationOfValue(node.documentation, node.value)

	// The annotation is the value's expected Type, so a bare Case resolves
	// against it.
	let declaredType = node.type !== null ? resolveType(node.type, scope) : null
	let value = enrichExpression(node.value, scope, declaredType)

	declareVariableInScope(name, declaredType ?? value.type, scope, "constant")

	recordConstantValue(name.content, value, scope)
	recordWrittenConstant(name.content, scope)

	return {
		nodeType: "ConstantDeclarationStatement",
		name: enrichIdentifier(name, scope),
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
function recordConstantValue(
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
	scope: enricher.Scope,
): common.typed.VariableDeclarationStatementNode {
	reportUnknownDocumentationOfValue(node.documentation, node.value)

	// The annotation is the value's expected Type, so a bare Case resolves
	// against it.
	let declaredType = node.type !== null ? resolveType(node.type, scope) : null
	let value = enrichExpression(node.value, scope, declaredType)

	declareVariableInScope(name, declaredType ?? value.type, scope)

	return {
		nodeType: "VariableDeclarationStatement",
		name: enrichIdentifier(name, scope, value.type),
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

// Desugars a Pattern Declaration into a base Constant and one Declaration per
// binding. See "Pattern declarations" in DEVELOPMENT.md.
function enrichPatternDeclarationStatement(
	node:
		| parser.ConstantDeclarationStatementNode
		| parser.VariableDeclarationStatementNode,
	pattern: parser.PatternNode,
	scope: enricher.Scope,
): Array<common.typed.ImplementationNode> {
	reportUnknownDocumentationOfValue(node.documentation, node.value)

	refuseRefutablePattern(pattern, "Declaration")

	let declaredType = node.type !== null ? resolveType(node.type, scope) : null
	let value = enrichExpression(node.value, scope, declaredType)

	// Members are read off the declared Type where there is one, so bindings
	// and annotation agree.
	let subjectType = declaredType ?? value.type
	let baseName = synthesizedName("pattern", pattern.position)

	declareVariableInScope(baseName, subjectType, scope, "constant")

	let base: common.typed.ConstantDeclarationStatementNode = {
		nodeType: "ConstantDeclarationStatement",
		name: {
			nodeType: "Identifier",
			content: baseName,
			position: pattern.position,
			type: subjectType,
		},
		value,
		position: pattern.position,
		headPosition: pattern.position,
		declaredType,
		type: value.type,
		documentation: null,
		synthesized: "base",
	}

	recordConstantValue(baseName, value, scope)

	let kind: BindingKind =
		node.nodeType === "ConstantDeclarationStatement"
			? "constant"
			: "variable"
	let bindings = declarePatternBindings(
		pattern,
		baseName,
		subjectType,
		scope,
		kind,
	)

	for (let binding of kind === "constant"
		? irrefutablePatternBindings(pattern)
		: []) {
		recordWrittenConstant(binding.name.content, scope)
	}

	return [base, ...bindings]
}

// The Statements a Pattern in a Declaration or a Parameter desugars into, each
// reading a binding off the base name. `kind` follows the Declaration's
// keyword; a Parameter's bindings are always Constants.
function declarePatternBindings(
	pattern: parser.PatternNode,
	baseName: string,
	subjectType: common.Type,
	scope: enricher.Scope,
	kind: BindingKind,
): Array<common.typed.ImplementationNode> {
	return irrefutablePatternBindings(pattern).map((binding) => {
		let type = memberTypeInIrrefutablePosition(binding, subjectType, scope)
		// Carried as a written annotation, so a mismatch is the validator's
		// `assignment-type-mismatch` at the member's span.
		let declaredType =
			binding.type === null ? null : resolveType(binding.type, scope)

		declareVariableInScope(binding.name, declaredType ?? type, scope, kind)

		let value = memberPathLookup(
			baseName,
			subjectType,
			binding,
			type,
			pattern.position,
		)

		// Recorded like any Constant, so a payload default naming a binding is
		// refused for being no literal rather than for an undeclared name.
		if (kind === "constant") {
			recordConstantValue(binding.name.content, value, scope)
		}

		return {
			nodeType:
				kind === "constant"
					? "ConstantDeclarationStatement"
					: "VariableDeclarationStatement",
			name: {
				nodeType: "Identifier",
				content: binding.name.content,
				position: binding.name.position,
				type,
			},
			value,
			position: binding.name.position,
			headPosition: binding.name.position,
			declaredType,
			type,
			documentation: null,
			synthesized: "binding",
		} as common.typed.ImplementationNode
	})
}

// What a binding reads in a Declaration or a Parameter, through the resolver a
// written Lookup uses. See "Pattern declarations" in DEVELOPMENT.md.
function memberTypeInIrrefutablePosition(
	binding: PatternBinding,
	subjectType: common.Type,
	scope: enricher.Scope,
): common.Type {
	let type = subjectType

	for (let step of binding.steps) {
		type = lookupTypeOf(
			type,
			step.name.content,
			{
				member: step.name.position,
				base: step.name.position,
			},
			null,
			scope,
		)

		// An annotation on an intermediate step constrains that step only, so
		// it is checked here. The validator checks the last one through
		// `declaredType`.
		let annotation = step.type

		if (annotation !== null && step !== binding.steps.at(-1)) {
			let declared = resolveType(annotation, scope)

			if (!matchesType(declared, type)) {
				reportPatternMemberMismatch(step.name, declared, type)
			}

			type = declared
		}
	}

	return type
}

// Reported by hand because an intermediate step becomes no Statement for the
// validator to check.
function reportPatternMemberMismatch(
	name: parser.IdentifierNode,
	declared: common.Type,
	actual: common.Type,
): void {
	// Notes and no labels: the step is a member read off the subject, with no
	// Literal to point into.
	let record = recordMismatchEvidence(declared, actual, null)

	reportError(
		`This value does not fit the declared Type of member '${name.content}'`,
		name.position,
		{
			code: "assignment-type-mismatch",
			labels: [
				primary(
					name.position,
					`this is ${withArticle(describeType(actual))}`,
				),
			],
			notes: [
				`'${name.content}' is declared as ${describeType(declared)}.`,
				...record.notes,
			],
			helps: record.helps,
		},
	)
}

function enrichVariableAssignmentStatement(
	node: parser.VariableAssignmentStatementNode,
	scope: enricher.Scope,
): common.typed.VariableAssignmentStatementNode {
	let declaringScope = findDeclaringScope(node.name.content, scope)

	let declarationPosition =
		declaringScope?.declarations[node.name.content] ?? null

	// A name that can be no Variable at all has no Type to judge the value by.
	let { refused, type } = refuseReassignment(node.name, declaringScope, scope)
	let name = enrichIdentifier(node.name, scope, type)

	noteOuterRead(node.name, name.type, scope, true)

	// The Variable's Type is the value's expected Type, so a bare Case resolves
	// against it.
	let value = enrichExpression(node.value, scope, name.type)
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

	declaringScope.members[name] = narrowed

	return narrowed
}

function enrichNamespaceDefinitionStatement(
	node: parser.NamespaceDefinitionStatementNode,
	scope: enricher.Scope,
	hoistedType?: common.NamespaceType,
): common.typed.NamespaceDefinitionStatementNode {
	// Methods and Properties check their own blocks, so this only checks the
	// Namespace's own `@param` lines.
	reportDocumentationParameters(node.documentation, [])

	// `namespace Self for Integer { … }`: a Namespace is named and reached like
	// a Type, so `Self` is reserved for it too. Reported here because hoisting
	// may resolve a Namespace's Type more than once, and this pass runs once.
	if (node.name.content === "Self") {
		reportReservedTypeName(node.name.position)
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
					: { type: "Error" }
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
			)

			let type: common.Type
			let value: common.typed.ExpressionNode = enrichExpression(
				propertyValue.value,
				selfScope,
			)

			if (propertyValue.type === null) {
				type = value.type
			} else {
				type = resolveType(propertyValue.type, scope)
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
		hoistedType ?? resolveNamespaceDefinitionStatementType(node, scope)

	if (hoistedType === undefined) {
		declareVariableInScope(node.name, type, scope, "constant")
	}

	let checkedConformances = checkProtocolConformance(node, type, scope)

	// A Namespace's Type Parameters can only be worked out from a receiver,
	// which is what `infer` says. Without it the target matches no receiver and
	// the Namespace is never found, so the spelling is refused rather than
	// re-read as `infer`.
	for (let generic of node.generics) {
		if (!generic.inferred) {
			reportError(
				"A Namespace's Type Parameters must be inferred",
				generic.position,
				{
					code: "uninferred-namespace-parameter",
					labels: [
						primary(
							generic.position,
							"nothing can ever bind this Parameter",
						),
					],
					notes: [
						"A Namespace's Type Parameters are worked out from the receiver at every call, which is what 'infer' says.",
					],
					helps: [`Declare it as 'infer ${generic.name.content}'.`],
				},
			)
		}
	}

	// A bound on a Namespace's own Type Parameter would apply to every Method.
	// It belongs on a Method's `<…>`. A Method that fulfils a conformance can
	// carry no bound of its own, so its bound goes on that conformance's
	// `where`. The Help names only conformances this Namespace declares.
	for (let generic of node.generics) {
		if (generic.constraint !== null) {
			let parameter = generic.name.content
			let protocolName = generic.constraint.content

			reportError(
				"A Namespace's Type Parameters can not carry Protocol bounds",
				generic.constraint.position,
				{
					code: "protocol-bound-namespace-generic",
					labels: [
						primary(
							generic.constraint.position,
							"this bound is not supported here",
						),
					],
					notes: [
						`A bound written here would apply to every Method of '${node.name.content}', including the ones that do not need it.`,
						"A 'where' condition reaches the Methods that fulfil its conformance, which is the part a bound on the Namespace itself could never say.",
					],
					helps: [
						`Bound it on each Method that needs it: write '<${parameter} is ${protocolName}>' after that Method's name.`,
						...conformanceBoundHelps(node, parameter, protocolName),
					],
				},
			)
		}
	}

	refuseDuplicateTypeParameters(node.generics)
	refuseMalformedMethodBounds(node, type)

	// Run again on purpose. The hoist wove these bounds into the Namespace Type
	// for earlier use sites. Only this pass makes the typed Generic
	// Declarations the rewriter emits witnesses from.
	let injectedGenerics = weaveMethodBounds(
		node,
		type,
		checkedConformances,
		scope,
		"reported",
	)

	// Namespace Type Parameters are opaque GenericUses in every Method.
	let methodScope = scopeWithGenerics(node.generics, scope)

	// Read by one Diagnostic. A Method body does not see the Namespace's name
	// as a binding; `Clock.noon` resolves through the surrounding Scope. See
	// `Scope.namespace`.
	methodScope.namespace = { name: node.name.content, type }

	return {
		nodeType: "NamespaceDefinitionStatement",
		targetType: type.targetType,
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, scope),
		),
		conformsTo: node.conformsTo.map((clause) => ({
			name: clause.protocol.content,
			position: clause.protocol.position,
			conditions: clause.conditions.map((condition) => ({
				generic: condition.generic.content,
				genericPosition: condition.generic.position,
				protocol: condition.protocol.content,
				protocolPosition: condition.protocol.position,
			})),
		})),
		name: enrichIdentifier(node.name, scope),
		properties: enrichProperties(node.properties, type, scope),
		...enrichMethods(
			node.methods,
			methodScope,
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

// Refuses the two entries a Method may write against a Namespace Type Parameter
// that are no bound. See "Method bounds on Namespace Type Parameters" in
// DEVELOPMENT.md.
function refuseMalformedMethodBounds(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
): void {
	// Every Method, generic Namespace or not, checked per form: two Overloads
	// may each name `Item`.
	for (let method of Object.values(node.methods)) {
		for (let form of methodGenericForms(method)) {
			refuseDuplicateTypeParameters(form)
		}
	}

	if (type.generics.length === 0) {
		return
	}

	let declared = new Map(
		type.generics.map((generic) => [generic.name, generic] as const),
	)

	for (let [methodName, method] of Object.entries(node.methods)) {
		// One report per Parameter per Method, across the forms of an Overload
		// set and across a list that names it twice.
		let reported = new Set<string>()

		for (let entry of methodGenericEntries(method)) {
			let parameter = entry.name.content

			if (!declared.has(parameter) || reported.has(parameter)) {
				continue
			}

			reported.add(parameter)

			// `infer` is asked first, because the word decides which mistake
			// this is. `<infer Item>` is no shadow: the receiver binds it, so
			// it restates the Namespace's own declaration.
			if (entry.inferred) {
				// With a bound the edit keeps the bound and drops `infer`.
				// Without one the edit removes the entry, so `data` names the
				// edit rather than the code.
				let bound = entry.constraint
				let restated =
					bound === null
						? {
								notes: [
									`'${parameter}' is worked out from the receiver at every call to '${methodName}' already, so this entry re-states what '${node.name.content}' declares and adds nothing to it.`,
								],
								helps: [
									`Drop '${parameter}' from '${methodName}'s Type Parameters.`,
								],
								data: {
									kind: "shadowed-type-parameter" as const,
									parameter,
								},
							}
						: {
								notes: [
									`A Method bounds a Type Parameter it shares rather than declaring one of its own, so '<${parameter} is ${bound.content}>' is the whole of what '${methodName}' has to say about it.`,
								],
								helps: [
									`Write '<${parameter} is ${bound.content}>' on '${methodName}'.`,
								],
								data: {
									kind: "restated-inferred-parameter" as const,
									parameter,
									protocol: bound.content,
								},
							}

				reportError(
					`'${parameter}' is already inferred by this Namespace`,
					entry.position,
					{
						code: "restated-inferred-parameter",
						labels: [
							primary(
								entry.position,
								`'infer' belongs on '${node.name.content}'s own declaration, where it is`,
							),
						],
						...restated,
					},
				)

				continue
			}

			if (entry.constraint === null) {
				// Nothing can bind this entry, since the receiver binds the
				// Namespace's Parameter. Where the body needs a bound, dropping
				// the entry raises `unsatisfied-bound`, which names the
				// Protocol.
				reportError(
					`'${parameter}' is already this Namespace's Type Parameter`,
					entry.position,
					{
						code: "shadowed-type-parameter",
						labels: [
							primary(
								entry.position,
								`'${node.name.content}' declares '${parameter}' already`,
							),
						],
						notes: [
							`'${parameter}' is worked out from the receiver at every call to '${methodName}', so a second one here could only shadow it — and nothing would ever bind that.`,
						],
						helps: [
							`Drop '${parameter}' from '${methodName}'s Type Parameters.`,
						],
						data: {
							kind: "shadowed-type-parameter" as const,
							parameter,
						},
					},
				)
			}
		}
	}
}

// Every `<…>` list a Namespace Method writes, one per form.
function methodGenericForms(
	method: parser.NamespaceMethods[string],
): Array<Array<parser.GenericDeclarationNode>> {
	switch (method.nodeType) {
		case "SimpleMethod":
		case "StaticMethod":
			return [method.method.value.generics]
		case "SimpleMethodSignature":
		case "StaticMethodSignature":
			return [method.signature.generics]
		default:
			return method.methods.map((overload) =>
				overload.nodeType === "NativeMethodSignature"
					? overload.generics
					: overload.value.generics,
			)
	}
}

// Every `<…>` entry a Namespace Method writes, across all its forms.
function methodGenericEntries(
	method: parser.NamespaceMethods[string],
): Array<parser.GenericDeclarationNode> {
	switch (method.nodeType) {
		case "SimpleMethod":
		case "StaticMethod":
			return method.method.value.generics
		case "SimpleMethodSignature":
		case "StaticMethodSignature":
			return method.signature.generics
		default:
			return method.methods.flatMap((overload) =>
				overload.nodeType === "NativeMethodSignature"
					? overload.generics
					: overload.value.generics,
			)
	}
}

// Threads per-Method and conditional conformance bounds into the Methods they
// reach, and answers the Generic Declarations to inject into their typed Nodes.
// See "Method bounds on Namespace Type Parameters" in DEVELOPMENT.md.
export function weaveMethodBounds(
	node: parser.NamespaceDefinitionStatementNode,
	type: common.NamespaceType,
	checkedConformances: Array<CheckedConformance>,
	scope: enricher.Scope,
	conflicts: "reported" | "silent",
): Map<string, Array<Array<common.typed.GenericDeclarationNode>>> {
	// Which Namespace Type Parameter each Method treats as bound, one map per
	// Overload, keyed by Method name. The Overload index orders the retained
	// Type, the typed Node and the witness list alike.
	let methodBounds = new Map<string, Array<Map<string, string>>>()
	let splitsOf = new Map<string, Array<MethodGenericSplit>>()

	let boundsFor = (methodName: string): Array<Map<string, string>> => {
		let existing = methodBounds.get(methodName)

		if (existing !== undefined) {
			return existing
		}

		let methodNode = node.methods[methodName]
		let splits =
			methodNode === undefined
				? []
				: methodGenericSplits(methodNode, type.generics, scope)

		splitsOf.set(methodName, splits)

		// Seeded from the Method's own bounds and those its target Type
		// implies, so a conflicting condition is reported rather than
		// overwriting one.
		let implied = impliedTargetBounds(node, scope)
		let bounds = splits.map(
			(split) => new Map([...implied, ...split.bounds]),
		)

		methodBounds.set(methodName, bounds)

		return bounds
	}

	// Per-Method bounds first, since a Method that fulfils no conformance needs
	// them too.
	for (let methodName of Object.keys(node.methods)) {
		boundsFor(methodName)
	}

	let refuseConflict = (
		methodName: string,
		generic: string,
		existing: string,
		wanted: string,
		position: common.Position,
	) => {
		if (conflicts === "silent") {
			return
		}

		reportError(
			`Method '${methodName}' can not satisfy conflicting Protocol bounds`,
			position,
			{
				code: "conflicting-where-condition",
				labels: [
					primary(
						position,
						`Method '${methodName}' would need both '${generic} is ${describeProtocol(existing, scope)}' and '${generic} is ${describeProtocol(wanted, scope)}'`,
					),
				],
				notes: [
					`One hidden conformance Argument stands for '${generic}' in '${methodName}', so it can carry one Protocol.`,
				],
				helps: [
					`Write one bound for '${generic}' on '${methodName}', or split the Method in two.`,
				],
			},
		)
	}

	for (let conformance of checkedConformances) {
		if (conformance.conditions.length === 0) {
			continue
		}

		// The values are emitted names, which carry an overloaded fulfiller's
		// suffix.
		let fulfillingMethods = new Set(
			Object.values(conformance.methodMap).map(withoutOverloadSuffix),
		)

		for (let methodName of fulfillingMethods) {
			let clause = node.conformsTo.find(
				(candidate) =>
					resolveWrittenProtocol(candidate.protocol, scope)
						?.identity === conformance.protocolName,
			)

			for (let bounds of boundsFor(methodName)) {
				for (let condition of conformance.conditions) {
					let existing = bounds.get(condition.generic)

					if (
						existing !== undefined &&
						existing !== condition.protocol
					) {
						refuseConflict(
							methodName,
							condition.generic,
							existing,
							condition.protocol,
							clause?.position ?? node.name.position,
						)

						continue
					}

					bounds.set(condition.generic, condition.protocol)
				}
			}
		}
	}

	// The bounded Namespace Type Parameters to inject per Overload, leading the
	// Method's own so their witness Parameters are emitted first. INVARIANT:
	// the Method Type, the typed Node and the curried witnesses agree. See
	// "Method bounds on Namespace Type Parameters" in DEVELOPMENT.md.
	let injectedGenerics = new Map<
		string,
		Array<Array<common.typed.GenericDeclarationNode>>
	>()

	for (let [methodName, bounds] of methodBounds) {
		let methodNode = node.methods[methodName]
		let methodType = type.methods[methodName]

		if (
			methodNode === undefined ||
			methodType === undefined ||
			bounds.every((entry) => entry.size === 0)
		) {
			continue
		}

		// The names each form declares itself, telling a retained Namespace
		// Type Parameter from a Method one that shadows it.
		let ownGenerics = ownGenericNames(splitsOf.get(methodName) ?? [])

		// Puts bound Namespace Type Parameters back on Overloads that pruned
		// them, on fresh objects so shared ones stay untouched. Idempotent.
		methodType = retainNamespaceBounds(
			methodType,
			ownGenerics,
			bounds,
			type.generics,
		)

		type.methods[methodName] = methodType

		if (conflicts === "silent") {
			continue
		}

		// Read back off the retained Type, so the two views agree by
		// construction.
		let retained =
			methodType.type === "SimpleMethod" ||
			methodType.type === "StaticMethod"
				? [methodType.generics]
				: methodType.overloads.map((overload) => overload.generics)

		let injected = retained.map((generics, index) => {
			let entryBounds = bounds[index] ?? new Map()

			return node.generics
				.filter(
					(generic) =>
						entryBounds.has(generic.name.content) &&
						!(ownGenerics[index] ?? new Set()).has(
							generic.name.content,
						) &&
						generics.some(
							(candidate) =>
								candidate.name === generic.name.content,
						),
				)
				.map((generic): common.typed.GenericDeclarationNode => {
					let identity = entryBounds.get(generic.name.content)!

					return {
						nodeType: "GenericDeclaration",
						name: generic.name.content,
						inferred: generic.inferred,
						defaultType: generic.defaultType
							? resolveType(generic.defaultType, scope)
							: null,
						constraint: identity,
						spelling: describeProtocol(identity, scope),
						position: generic.position,
					}
				})
		})

		if (injected.some((list) => list.length > 0)) {
			injectedGenerics.set(methodName, injected)
		}
	}

	return injectedGenerics
}

// The Type Parameter names each form of a Namespace Method declares for itself,
// one Set per Overload. An entry that only bounds the Namespace's Parameter
// counts as neither.
function ownGenericNames(
	splits: Array<MethodGenericSplit>,
): Array<Set<string>> {
	return splits.map(
		(split) => new Set(split.own.map((generic) => generic.name.content)),
	)
}

// A copy of a Method Type whose every Overload carries the bound Namespace Type
// Parameters its own entry of `bounds` names, re-added where pruned. Fresh
// objects throughout, and idempotent. See "Method bounds on Namespace Type
// Parameters" in DEVELOPMENT.md.
function retainNamespaceBounds(
	method: common.MethodType,
	ownGenerics: Array<Set<string>>,
	bounds: Array<Map<string, string>>,
	namespaceGenerics: Array<common.GenericDeclaration>,
): common.MethodType {
	let apply = (
		generics: Array<common.GenericDeclaration>,
		own: Set<string>,
		entryBounds: Map<string, string>,
	): Array<common.GenericDeclaration> => {
		let leading: Array<common.GenericDeclaration> = []

		for (let namespaceGeneric of namespaceGenerics) {
			// A Method Type Parameter of the same name shadows this one, and
			// re-adding it would duplicate the name.
			if (own.has(namespaceGeneric.name)) {
				continue
			}

			let existing = generics.find(
				(generic) => generic.name === namespaceGeneric.name,
			)
			let constraint = entryBounds.get(namespaceGeneric.name)

			if (existing === undefined && constraint === undefined) {
				continue
			}

			let base = existing ?? namespaceGeneric

			leading.push(
				constraint === undefined ? base : { ...base, constraint },
			)
		}

		return [
			...leading,
			...generics.filter((generic) => own.has(generic.name)),
		]
	}

	if (method.type === "SimpleMethod" || method.type === "StaticMethod") {
		return {
			...method,
			generics: apply(
				method.generics,
				ownGenerics[0] ?? new Set(),
				bounds[0] ?? new Map(),
			),
		}
	}

	return {
		...method,
		overloads: method.overloads.map((overload, index) => ({
			...overload,
			generics: apply(
				overload.generics,
				ownGenerics[index] ?? new Set(),
				bounds[index] ?? new Map(),
			),
		})),
	}
}

function enrichProtocolDeclarationStatement(
	node: parser.ProtocolDeclarationStatementNode,
	scope: enricher.Scope,
	hoistedType?: common.ProtocolType,
): common.typed.ProtocolDeclarationStatementNode {
	// The Protocol's own block. Each Method signature it holds checks
	// its own as its Parameter Types are resolved.
	reportDocumentationParameters(node.documentation, [])

	let protocolType =
		hoistedType ?? resolveProtocolDeclarationStatementType(node, scope)

	if (hoistedType === undefined) {
		declareProtocolInScope(node.name, protocolType, scope)
	}

	// A Protocol is not a Type, so its name carries Unknown rather than a
	// Type borrowed from something else.
	let name = enrichIdentifier(node.name, scope, { type: "Unknown" })

	refuseIncompatibleRestatements(node, protocolType, scope)

	let methods = enrichProvidedMethods(node, protocolType, scope)

	for (let method of Object.values(methods)) {
		if (method.nodeType === "SimpleMethod") {
			reportProvidedBodyReaches(
				typedBodyNamespaceReaches(method.method),
				protocolType.identity,
				scope,
			)
		}
	}

	// Nothing solved before this point reaches a Protocol that did not
	// hoist, so its bodies' typed reads stand in before anything asks.
	if (hoistedType === undefined) {
		Object.assign(
			protocolType.providedReads ?? {},
			narrowedReads(protocolType, methods, scope),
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
	scope: enricher.Scope,
): common.typed.Methods {
	let methods: common.typed.Methods = {}

	for (let [methodName, methodValue] of Object.entries(node.methods)) {
		let body = protocolMethodBody(methodValue)

		if (body === null) {
			refuseUnwritableProvidedMethod(methodValue)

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
			type: "GenericUse",
			name: "Self",
			constraint: protocolType.identity,
		}
		let bodyScope = childScope(scope, {
			types: { Self: boundSelf },
			providedMethodOf: protocolType.identity,
		})
		let type = resolveFunctionValueType(body, bodyScope)

		methods[methodName] = {
			nodeType: "SimpleMethod",
			name: enrichIdentifier(methodValue.name, scope, {
				type: "Unknown",
			}),
			method: {
				nodeType: "FunctionValue",
				value: enrichMethodFunctionDefinition(
					body,
					bodyScope,
					boundSelf,
					type,
					[selfDeclaration],
					false,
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
		let typed = discardingRecordings(() =>
			collectDiagnostics(() =>
				enrichProvidedMethods(node, protocolType, scope),
			),
		)

		return containsErrors(typed.diagnostics)
			? {}
			: narrowedReads(protocolType, typed.result, scope)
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

	reportError(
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
	scope: enricher.Scope,
): void {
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
				inherited.type === "SimpleMethod"

			reportError(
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

		reportError(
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
		method.type === "StaticMethod" ||
		method.type === "OverloadedStaticMethod"
			? "static "
			: ""

	return (signaturesOf(method) ?? [])
		.map(
			(signature) =>
				`'${prefix}${printSignature(signature, methodName)}'`,
		)
		.join(" and ")
}

// `infer` marks a Type Parameter a use works out from its Arguments. A Choice
// and a Type Alias apply theirs at every use, so the marker means nothing
// there. Reported in enrichment rather than resolution, so the Choice still
// hoists.
function reportInferredTypeParameters(
	generics: Array<parser.GenericDeclarationNode>,
	declaration: "Choice" | "Type Alias",
): void {
	for (let generic of generics) {
		if (!generic.inferred) {
			continue
		}

		reportError(
			`A ${declaration}'s Type Parameters can not be inferred`,
			generic.position,
			{
				code: "infer-on-applied-parameter",
				labels: [
					primary(generic.position, "'infer' has nothing to do here"),
				],
				notes: [
					`A ${declaration}'s Type Parameters are applied at every use, never inferred from one.`,
				],
				helps: [`Remove the 'infer' before '${generic.name.content}'.`],
			},
		)
	}
}

function enrichTypeAliasStatement(
	node: parser.TypeAliasStatementNode,
	scope: enricher.Scope,
	hoistedType?: common.Type,
): common.typed.TypeAliasStatementNode {
	reportDocumentationParameters(node.documentation, [])
	reportInferredTypeParameters(node.generics, "Type Alias")
	refuseDuplicateTypeParameters(node.generics)

	let type = hoistedType ?? resolveTypeAliasStatementType(node, scope)

	if (hoistedType === undefined) {
		declareTypeInScope(node.name, type, scope)
	}

	return {
		nodeType: "TypeAliasStatement",
		name: enrichIdentifier(node.name, scope, type),
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, scope),
		),
		type,
		predicate:
			node.predicate === null
				? null
				: enrichAliasPredicate(node, node.predicate, type, scope),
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
	scope: enricher.Scope,
): common.typed.ExpressionNode {
	let refined =
		type.type === "GenericAlias" && type.aliasedType.type === "Refinement"
			? type.aliasedType
			: type

	return collectDiagnostics(() =>
		enrichExpression(
			predicate,
			scopeWithRefinedSelf(
				refined.type === "Refinement" ? refined.base : refined,
				refinementPredicateScope(node, scope),
			),
		),
	).result
}

function enrichChoiceDeclarationStatement(
	node: parser.ChoiceDeclarationStatementNode,
	scope: enricher.Scope,
	hoistedType?: common.UnionType | common.GenericAliasType,
): common.typed.ChoiceDeclarationStatementNode {
	reportDocumentationParameters(node.documentation, [])
	reportInferredTypeParameters(node.generics, "Choice")
	refuseDuplicateTypeParameters(node.generics)

	let type = hoistedType ?? resolveChoiceDeclarationStatementType(node, scope)

	if (hoistedType === undefined) {
		declareTypeInScope(node.name, type, scope)
	}

	// A generic Choice is a Generic Alias over the Union of its Cases.
	let bodyUnion = type.type === "GenericAlias" ? type.aliasedType : type
	let caseTypes =
		bodyUnion.type === "Union"
			? bodyUnion.types.filter(
					(member): member is common.CaseType =>
						member.type === "Case",
				)
			: []
	let isUnitChoice =
		caseTypes.length > 0 &&
		caseTypes.every((member) => member.unitChoice === true)

	return {
		nodeType: "ChoiceDeclarationStatement",
		name: enrichIdentifier(node.name, scope, type),
		generics: node.generics.map((generic) =>
			enrichGenericDeclarationNode(generic, scope),
		),
		// A duplicate Case was reported and dropped from the Union, so its name
		// borrows the surviving Case's Type. The fallback carries `unitChoice`
		// when every Case does.
		cases: node.cases.map((choiceCase) => {
			let caseType = caseTypes.find(
				(candidate) => candidate.name === choiceCase.name.content,
			) ?? {
				type: "Case" as const,
				choice: choiceIdentity(modulePathOf(scope), node.name.content),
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
					scope,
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
	scope: enricher.Scope,
): common.typed.ExpressionNode | null {
	if (choiceCase.defaultValue === null) {
		return null
	}

	let payloadType: common.RecordType = {
		type: "Record",
		members: caseType.members,
	}
	let value = enrichExpression(choiceCase.defaultValue, scope, payloadType)

	// Already reported by the resolver for a generic Choice. Enriched anyway,
	// so the language server answers inside it.
	if (caseType.choiceGenerics !== undefined) {
		return value
	}

	// The resolver registers no default that is not a Record Literal, so it is
	// refused here, and `payloadDefault` is present after this check.
	if (
		value.nodeType !== "RecordValue" ||
		value.type.type !== "Record" ||
		caseType.payloadDefault === undefined
	) {
		reportCaseDefaultNotARecordLiteral(value, caseType)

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

		reportError(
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
		let result = bakeCaseDefaultValue(member, scope, [])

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
	scope: enricher.Scope,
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
				let result = bakeCaseDefaultValue(value, scope, through)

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
				let result = bakeCaseDefaultValue(member, scope, through)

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

			let result = bakeCaseDefaultValue(node.value, scope, through)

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
			return bakeNamedCaseDefaultValue(node, scope, through)
		default:
			if (through.length === 0 && !alreadyReportedAbout(node)) {
				reportCaseDefaultNotWrittenDown(node)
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
	scope: enricher.Scope,
	through: ReadonlyArray<string>,
): BakedCaseDefault {
	let name = node.content
	// The declaring Scope's map, so a binding that shadows a Module Constant
	// answers nothing.
	let declaring = findDeclaringScope(name, scope)
	let value = declaring?.constantValues?.[name]

	// A Constant can only name Constants declared before it, so no cycle
	// arises, but the guard keeps the walk terminating regardless.
	if (value === undefined || through.includes(name)) {
		if (through.length === 0 && !alreadyReportedAbout(node)) {
			reportCaseDefaultNameNotAConstant(node, declaring)
		}

		return { offending: node }
	}

	let result = bakeCaseDefaultValue(value, scope, [...through, name])

	if ("baked" in result || through.length > 0) {
		return result
	}

	reportCaseDefaultConstantNotALiteral(node, declaring, result.offending)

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
): void {
	reportError(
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
): void {
	reportError(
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
): void {
	let name = node.content

	reportError(`'${name}' is not a Constant of this Module`, node.position, {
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
	})
}

function reportCaseDefaultConstantNotALiteral(
	node: common.typed.IdentifierNode,
	declaring: enricher.Scope | null,
	offending: common.typed.ExpressionNode,
): void {
	let name = node.content

	reportError(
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
	scope: enricher.Scope,
): common.typed.IfElseStatementNode {
	let condition = enrichExpression(node.condition, scope)
	let narrowings = trueBranchNarrowings(condition, scope)
	// What the condition leaves its `else`: that branch's Scope, and whether it
	// established anything.
	let complements = falseBranchNarrowings(condition, scope)
	let trueScope = branchScope(narrowings, scope)
	let falseScope = branchScope(complements, scope)
	let trueBody = node.trueBody.flatMap((node) => enrichNode(node, trueScope))

	reportRedundantKeyCheck(condition, trueBody)

	return {
		nodeType: "IfElseStatement",
		condition,
		narrows: narrowings.length > 0,
		narrowsFalse: complements.length > 0,
		trueBody,
		falseBody: node.falseBody.flatMap((node) =>
			enrichNode(node, falseScope),
		),
		position: node.position,
	}
}

function enrichIfStatement(
	node: parser.IfStatementNode,
	scope: enricher.Scope,
): common.typed.IfStatementNode {
	let condition = enrichExpression(node.condition, scope)
	let narrowings = trueBranchNarrowings(condition, scope)
	let bodyScope = branchScope(narrowings, scope)
	let body = node.body.flatMap((node) => enrichNode(node, bodyScope))

	reportRedundantKeyCheck(condition, body)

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

	reportWarning("This key is looked up twice", condition.position, {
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
	})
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
		case "VariableAssignmentStatement":
		case "ExpectStatement":
		case "RequireStatement":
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
	scope: enricher.Scope,
): common.typed.ReturnStatementNode {
	return {
		nodeType: "ReturnStatement",
		// The nearest declared return Type, the Function's or a Handler's
		// Match's, is the expected Type.
		expression: enrichExpression(
			node.expression,
			scope,
			findExpectedReturnType(scope),
		),
		position: node.position,
	}
}

function enrichFunctionStatement(
	node: parser.FunctionStatementNode,
	scope: enricher.Scope,
	hoistedType?: common.FunctionType,
): common.typed.FunctionStatementNode {
	let type = hoistedType ?? resolveFunctionSignatureType(node.value, scope)

	if (hoistedType === undefined) {
		declareVariableInScope(node.name, type, scope, "constant")
	}

	return {
		nodeType: "FunctionStatement",
		name: enrichIdentifier(node.name, scope, type),
		value: enrichFunctionDefinition(node.value, scope),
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
	scope: enricher.Scope,
	hoistedType?: common.Type | common.ProtocolType,
): Array<common.typed.FunctionStatementNode> {
	let overloadedType =
		hoistedType !== undefined &&
		hoistedType.type === "OverloadedStaticMethod"
			? hoistedType
			: resolveOverloadedFunctionStatementType(node, scope)

	let statements: Array<common.typed.FunctionStatementNode> = []

	for (let [index, entry] of node.methods.entries()) {
		if (entry.nodeType === "NativeMethodSignature") {
			continue
		}

		// The hoisted `overloads[index]` as a Function Type, which call sites
		// resolve against.
		let type: common.FunctionType = {
			type: "Function",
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
			value: enrichFunctionDefinition(entry.value, scope),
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
): void {
	let message = `${kind} '${name}' is already declared`

	if (typeof identifier === "string") {
		reportError(message, null, { code, labels: [] })

		return
	}

	reportError(message, identifier.position, {
		code,
		labels: [
			primary(identifier.position, "declared a second time here"),
			...(firstDeclarationPosition === null
				? []
				: [secondary(firstDeclarationPosition, "first declared here")]),
		],
	})
}

// Whether a declared name may be assigned again.
type BindingKind = "constant" | "variable"

export function declareVariableInScope(
	identifier: parser.IdentifierNode | string,
	type: common.Type,
	scope: enricher.Scope,
	binding: BindingKind = "variable",
): enricher.Scope {
	const variableName =
		typeof identifier === "string" ? identifier : identifier.content

	refuseShadowingAfterRead(identifier, scope)

	if (scope.members[variableName] != null) {
		reportDuplicateDeclaration(
			identifier,
			variableName,
			scope.declarations[variableName] ?? null,
			"duplicate-variable",
			"Variable",
		)
	}

	scope.members[variableName] = type

	invalidateNamespacesInScope(scope, variableName, type)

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
	scope: enricher.Scope,
): enricher.Scope {
	const variableName =
		typeof identifier === "string" ? identifier : identifier.content

	if (variableName === "Self") {
		reportReservedTypeName(
			typeof identifier === "string" ? null : identifier.position,
		)
	} else if (scope.types[variableName] != null) {
		reportDuplicateDeclaration(
			identifier,
			variableName,
			null,
			"duplicate-type",
			"Type",
		)
	}

	scope.types[variableName] = type
	countTypeDeclaration()

	return scope
}

function declareProtocolInScope(
	identifier: parser.IdentifierNode,
	protocolType: common.ProtocolType,
	scope: enricher.Scope,
): enricher.Scope {
	if (scope.protocols[identifier.content] != null) {
		reportDuplicateDeclaration(
			identifier,
			identifier.content,
			null,
			"duplicate-protocol",
			"Protocol",
		)
	}

	scope.protocols[identifier.content] = protocolType
	registerProtocol(scope, protocolType)

	return scope
}

function enrichMembers(
	members: Record<string, parser.RecordValueMemberNode>,
	scope: enricher.Scope,
	expectedMemberTypes: Record<string, common.Type> | null = null,
): Record<string, common.typed.ExpressionNode> {
	let result: Record<string, common.typed.ExpressionNode> = {}

	for (let [memberKey, memberValue] of Object.entries(members)) {
		result[memberKey] = enrichMember(
			memberValue,
			scope,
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
	scope: enricher.Scope,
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
		!bindsLastStep(member, scope)
	) {
		return enrichRefusedValue(
			{ nodeType: "RefusedValue", base: value, position: value.position },
			scope,
		)
	}

	if (member.shorthand === true && value.nodeType === "Identifier") {
		return asValue(
			enrichIdentifierExpression(value, scope, { shorthandMember: true }),
		)
	}

	return enrichExpression(value, scope, expectedType)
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
		member.type === "List" ? [member.itemType] : [],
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
		member.type === "Record" ? [member] : [],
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
	scope: enricher.Scope,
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

	let newScope = methodScope(signature.generics, scope, selfType, isStatic)

	// `signaturesOf` already drops the receiver Parameter. An Overload block's
	// entry is its numbered slot; any other Method has one entry.
	let resolved = signaturesOf(methodType ?? { type: "Error" })?.[
		overloadIndex ?? 0
	]

	let { parameters } = enrichParameterList(
		signature.parameters,
		newScope,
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
	scope: enricher.Scope,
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
					scope,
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
			type: methodTypes[memberKey] ?? { type: "Unknown" },
		}

		let injected = injectedGenerics.get(memberKey) ?? []
		let own = methodGenericSplits(
			memberValue,
			namespaceGenerics,
			scope,
		).map((split) => split.own)

		if (memberValue.nodeType === "SimpleMethod") {
			result[memberKey] = {
				nodeType: "SimpleMethod",
				name,
				method: enrichMethodFunctionValue(
					memberValue,
					scope,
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
					scope,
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
					scope,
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
					scope,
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
							scope,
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
					scope,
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

// A Parameter list and the Statements its Patterns desugar into, which belong
// at the head of the body, as a Matcher's bindings do.
export function enrichParameterList(
	nodes: Array<parser.ParameterNode>,
	scope: enricher.Scope,
	contextualParameters?: Array<common.Parameter | undefined>,
): {
	parameters: Array<common.typed.ParameterNode>
	bindings: Array<common.typed.ImplementationNode>
} {
	let parameters: Array<common.typed.ParameterNode> = []
	let bindings: Array<common.typed.ImplementationNode> = []
	// Built once for the whole list, since every default is barred from the
	// same names. A list without defaults builds nothing.
	let barred = nodes.some((node) => node.defaultValue !== null)
		? barredParameterNames(nodes)
		: null

	for (let [index, node] of nodes.entries()) {
		let enriched = enrichParameter(
			node,
			scope,
			contextualParameters?.[index],
			barred === null ? null : { names: barred, index },
		)

		parameters.push(enriched.parameter)
		bindings.push(...enriched.bindings)
	}

	return { parameters, bindings }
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

		// Exactly the bindings `declarePatternBindings` declares.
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
	scope: enricher.Scope,
	// Set for an unannotated Parameter, whose Type and label came from the
	// expected signature.
	contextualParameter?: common.Parameter,
	// The names the list binds and this Parameter's index, so a default is told
	// what it may not read. Null for a list without defaults.
	barrier: enricher.Scope["parameterDefaultBarrier"] | null = null,
): {
	parameter: common.typed.ParameterNode
	bindings: Array<common.typed.ImplementationNode>
} {
	let type =
		contextualParameter?.type ??
		(node.type === null
			? { type: "Error" as const }
			: resolveType(node.type, scope))

	let defaultValue = enrichParameterDefault(node, type, scope, barrier)

	// A Pattern in place of the internal name. The Parameter still needs a name
	// for the Constants to read off. The simplifier's `_0` could collide with a
	// sibling `_: Type`, so one is synthesized from the Pattern's Position.
	if (node.internalName?.nodeType === "Pattern") {
		let pattern = node.internalName
		let internalName = synthesizedName("parameter", pattern.position)

		refuseRefutablePattern(pattern, "Parameter")
		declareVariableInScope(internalName, type, scope, "constant")

		return {
			parameter: {
				nodeType: "Parameter",
				externalName: node.externalName
					? enrichIdentifier(node.externalName, scope, type)
					: null,
				internalName: {
					nodeType: "Identifier",
					content: internalName,
					position: pattern.position,
					type,
				},
				position: node.position,
				type,
				inferredType: node.type === null ? type : null,
				defaultValue,
			},
			bindings: declarePatternBindings(
				pattern,
				internalName,
				type,
				scope,
				"constant",
			),
		}
	}

	// `_: Type` binds no name, which makes the Parameter unreferenceable.
	if (node.internalName !== null) {
		declareVariableInScope(node.internalName, type, scope, "constant")
	}

	return {
		parameter: {
			nodeType: "Parameter",
			externalName: node.externalName
				? enrichIdentifier(node.externalName, scope, type)
				: null,
			internalName: node.internalName
				? enrichIdentifier(node.internalName, scope)
				: null,
			position: node.position,
			type,
			inferredType: node.type === null ? type : null,
			defaultValue,
		},
		bindings: [],
	}
}

// The `= expression` a caller may leave out, read before this Parameter is
// declared and under `parameterDefaultBarrier`. See "Parameter defaults" in
// DEVELOPMENT.md.
function enrichParameterDefault(
	node: parser.ParameterNode,
	type: common.Type,
	scope: enricher.Scope,
	barrier: enricher.Scope["parameterDefaultBarrier"] | null,
): common.typed.ExpressionNode | null {
	if (node.defaultValue === null) {
		return null
	}

	if (barrier !== null) {
		scope.parameterDefaultBarrier = barrier
	}

	let value = enrichExpression(node.defaultValue, scope, type)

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
		type.type === "Record" &&
		valueType.type === "Record" &&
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

		reportError(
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
