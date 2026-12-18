import { isDeepStrictEqual } from "util"

import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	countOf,
	describeType,
	displayChoiceName,
	withArticle,
} from "../helpers/describe"
import {
	type ListLength,
	type ListStep,
	listStepOf,
	listStepType,
	takesEveryList,
} from "../helpers/listSteps"
import {
	listPatternBindings,
	type PatternBinding,
	patternBindings,
	refutablePatternMembers,
	valuePatternBindings,
} from "../helpers/patterns"
import { admittedMergeValue, admittedTypeOf } from "../helpers/predicateEval"
import { closestMatch } from "../helpers/suggest"
import {
	buildUnion,
	caseWithBlanks,
	isPartialOf,
	matchesType,
	mergedRecordType,
} from "../types/algebra"
import { isOpaque, memberView } from "../types/distinct"
import type { Admission } from "../types/existentialAdmission"
import { flattenUnionMembers, typeContainsError } from "../types/walks"
import { aliasTypeParameters, offeredCases, payloadCase } from "./aliasCases"
import {
	declareVariableInScope,
	enrichExpression,
	type PayloadReadings,
	positionWasRefused,
	refuseRefinementMatcher,
} from "./enrichers"
import { type Enrichment } from "./enrichment"
import { admissionIn } from "./existentials"
import { heldValuesOf } from "./invocationRefusals"
import { listBindingsOf, resolveListPattern } from "./listPatterns"
import { refusedOpaqueReach } from "./opaqueTypes"
import {
	isUnknownMember,
	misspellsPayloadMember,
	unresolvedCaseBindings,
} from "./patternMembers"
import { resolveWrittenTypeName } from "./resolvedNames"
import {
	applyTypeArguments,
	findCaseTypesInScope,
	resolveType,
} from "./resolvers"
import { bodyCanWait, childScope, declarationWasAbandoned } from "./scope"
import {
	choiceCasesShared,
	type ForeignChoice,
	declaredCaseOf,
	opaqueForeignChoice,
	reportAmbiguousCase,
	suggestionData,
	unboundForeignChoice,
	unknownTypeRemedy,
} from "./spelling"
import { literalPredicateArgument } from "./typeDeclarations"
import {
	reportUndecidedBareCase,
	reportUndecidedTypeArguments,
} from "./undecidedCases"

// Resolves `ChoiceName#CaseName` to the Case's Type. The Choice's name resolves
// through the Type scope, so `type Op = CalculatorOperation` admits `Op#Add`.
export function resolveCaseReference(
	choice: parser.IdentifierNode,
	caseName: parser.IdentifierNode,
	enrichment: Enrichment,
): common.CaseType | common.ErrorType {
	let { scope } = enrichment

	let choiceType = resolveWrittenTypeName(choice.content, scope)

	if (choiceType === null) {
		// Silent for a Choice whose Declaration the Parser dropped; see
		// `declarationWasAbandoned`.
		if (declarationWasAbandoned(scope, choice.content, choice.position)) {
			return { kind: "Error" }
		}

		enrichment.diagnostics.reportError(
			`Type '${choice.content}' is not declared`,
			choice.position,
			{
				code: "unknown-type",
				labels: [primary(choice.position, "no such Type")],
				...unknownTypeRemedy(choice.content, scope),
			},
		)

		return { kind: "Error" }
	}

	if (choiceType.kind === "Error") {
		return { kind: "Error" }
	}

	// A generic Choice is a Generic Alias over the Union of its Cases, and the
	// declared Case comes from that Union.
	let members =
		choiceType.kind === "Union"
			? flattenUnionMembers(choiceType)
			: choiceType.kind === "GenericAlias" &&
				  choiceType.aliasedType.kind === "Union"
				? flattenUnionMembers(choiceType.aliasedType)
				: [choiceType]

	let caseType = members.find(
		(member): member is common.CaseType =>
			member.kind === "Case" && member.name === caseName.content,
	)

	if (caseType === undefined) {
		reportUnknownCase(
			caseName,
			`'${choice.content}'`,
			members.flatMap((member) =>
				member.kind === "Case" ? [member.name] : [],
			),
			enrichment.diagnostics,
		)

		return { kind: "Error" }
	}

	return caseType
}

// Every Type a bare Case was measured against without resolving, each once,
// read only by its `unknown-case` report. A call keeps one list per Argument,
// so the report names what every candidate offered. Any other reading keeps
// its own.
export type OfferedChoices = Array<common.Type>

function noteOfferedChoice(
	offered: OfferedChoices,
	expectedType: common.Type,
): void {
	if (
		!offered.some((recorded) => isDeepStrictEqual(recorded, expectedType))
	) {
		offered.push(expectedType)
	}
}

// What a call's probes share about a Case construction it passes: the payload
// readings, and the Types each candidate offered it.
export type CaseArgument = {
	payload: PayloadReadings
	offered: OfferedChoices
}

// The Choices a position accepts, grouped by Choice, each with the Cases the
// position accepts rather than the Choice's whole declaration.
function expectedChoicesOf(
	offered: OfferedChoices,
): Map<string, Array<common.CaseType>> {
	let choices = new Map<string, Array<common.CaseType>>()

	for (let expectation of offered) {
		for (let member of unionArmsOf(expectation)) {
			if (member.kind !== "Case") {
				continue
			}

			let choiceName = displayChoiceName(member.choice)
			let declared = choices.get(choiceName)

			if (declared === undefined) {
				choices.set(choiceName, [member])
			} else if (
				!declared.some((candidate) => candidate.name === member.name)
			) {
				declared.push(member)
			}
		}
	}

	return choices
}

// A Case as a reader would write it at a construction, payload included.
// Several payload members are a Record, `'#Rect({ width, height })'`, since the
// pattern form `'#Rect(width, height)'` is refused there.
const CASE_LIST_CAP = 8
function spelledCases(cases: Array<common.CaseType>): string {
	let spelled = cases.slice(0, CASE_LIST_CAP).map((candidate) => {
		let members = Object.keys(candidate.members)

		return members.length === 0
			? `'#${candidate.name}'`
			: members.length === 1
				? `'#${candidate.name}(${members[0]})'`
				: `'#${candidate.name}({ ${members.join(", ")} })'`
	})

	return cases.length > CASE_LIST_CAP
		? `${spelled.join(", ")} and ${cases.length - CASE_LIST_CAP} more`
		: spelled.join(", ")
}

// A `match` written one level out, whose subject holds the Choice, as a Future
// answering one does. Answered through `heldValuesOf`, as a Method call is, and
// only where the held Type declares the written Case.
function heldCaseSubject(
	valueType: common.Type,
	caseName: string,
	scope: enricher.Scope,
): { notes: Array<string>; helps: Array<string> } {
	for (let held of heldValuesOf(valueType)) {
		let declares = unionArmsOf(held.type).some(
			(member) => member.kind === "Case" && member.name === caseName,
		)

		if (!declares) {
			continue
		}

		// Only a body that may wait can write the `complete` the Help asks for;
		// otherwise the Help first declares a `Future` return Type.
		let waits = held.kind !== "future" && held.kind !== "started"

		return {
			notes: [
				`'#${caseName}' is a Case of ${describeType(held.type)}, which is what ${withArticle(describeType(valueType))} holds.`,
			],
			helps: waits
				? [
						`Match what it holds rather than the ${describeType(valueType)} around it.`,
					]
				: bodyCanWait(scope)
					? [
							`Wait for it first — 'constant answered = complete …' — and match 'answered'.`,
						]
					: [
							`Declare the enclosing Function '-> Future<…>', which is what lets its body wait, then wait for it first — 'constant answered = complete …' — and match 'answered'.`,
						],
		}
	}

	return { notes: [], helps: [] }
}

// Whether the subject holds a Union declaring this Case, the rule that decides
// which arm reports and which stay silent.
function holdsCaseNamed(valueType: common.Type, caseName: string): boolean {
	return heldValuesOf(valueType).some((held) =>
		unionArmsOf(held.type).some(
			(member) => member.kind === "Case" && member.name === caseName,
		),
	)
}

export function resolveBareCaseReference(
	caseName: parser.IdentifierNode,
	enrichment: Enrichment,
	// See `positionWasRefused`. A refused position reports no ambiguity, but a
	// name no Choice declares still reports.
	refusedPosition: boolean = false,
	offered: OfferedChoices = [],
): common.CaseType | common.ErrorType {
	let { scope } = enrichment

	let casesInScope = findCaseTypesInScope(scope)
	let candidates = casesInScope.filter(
		(candidate) => candidate.name === caseName.content,
	)

	if (candidates.length === 1) {
		return declaredCaseOf(candidates[0], scope)
	}

	// A Case dropped with its `choice` block is declared, so writing it is no
	// mistake; see `declarationWasAbandoned`.
	if (declarationWasAbandoned(scope, caseName.content, caseName.position)) {
		return { kind: "Error" }
	}

	if (candidates.length === 0) {
		reportUnknownBareCase(
			caseName,
			casesInScope,
			offered,
			enrichment.diagnostics,
		)
	} else if (!refusedPosition) {
		reportAmbiguousCase(caseName, candidates, "in scope", enrichment)
	}

	return { kind: "Error" }
}

// Where the position names the Choice, the report is about that Choice: its
// Cases as a note, and the near miss among them. Otherwise it names the Choices
// that declare the near miss.
function reportUnknownBareCase(
	caseName: parser.IdentifierNode,
	casesInScope: Array<common.CaseType>,
	offered: OfferedChoices,
	diagnostics: Diagnostics,
): void {
	let expected = expectedChoicesOf(offered)

	if (expected.size > 0) {
		let choiceNames = [...expected.keys()]
		let accepted = [...expected.values()].flat()

		diagnostics.reportError(
			// One Choice is named outright. Several come from Overload
			// candidates that disagree, so each is a note.
			choiceNames.length === 1
				? `'${choiceNames[0]}' declares no Case '#${caseName.content}'`
				: `No Choice this position accepts declares a Case '#${caseName.content}'`,
			caseName.position,
			{
				code: "unknown-case",
				labels: [primary(caseName.position, "no such Case")],
				notes: [...expected].map(
					([choiceName, cases]) =>
						`This position takes ${withArticle(choiceName)}: ${spelledCases(cases)}.`,
				),
				...caseSuggestion(
					caseName.content,
					accepted.map((candidate) => candidate.name),
				),
			},
		)

		return
	}

	let suggestion = caseSuggestion(
		caseName.content,
		casesInScope.map((candidate) => candidate.name),
	)
	// Which Choices declare the near miss. The Cases themselves are not listed,
	// since the scan covers the whole prelude.
	let declaring =
		suggestion.data?.kind === "suggestion"
			? [
					...new Set(
						casesInScope
							.filter(
								(candidate) =>
									candidate.name ===
									(suggestion.data as { suggestion: string })
										.suggestion,
							)
							.map((candidate) =>
								displayChoiceName(candidate.choice),
							),
					),
				]
			: []

	diagnostics.reportError(
		`No Choice in scope declares a Case '#${caseName.content}'`,
		caseName.position,
		{
			code: "unknown-case",
			labels: [primary(caseName.position, "no such Case")],
			notes: declaring.map(
				(choiceName) =>
					`'${choiceName}' declares '#${(suggestion.data as { suggestion: string }).suggestion}'.`,
			),
			...suggestion,
			helps: [
				...suggestion.helps,
				"Annotate the value, or pass it where a Choice is expected, so the Case resolves against that Choice's own Cases.",
			],
		},
	)
}

// A bare Case resolved against the expected Type of its position, before the
// scope scan. `null` where the position does not decide it.
function resolveCaseInExpectedType(
	caseName: parser.IdentifierNode,
	expectedType: common.Type,
	enrichment: Enrichment,
): common.CaseType | common.ErrorType | null {
	let members =
		expectedType.kind === "Union"
			? flattenUnionMembers(expectedType)
			: [expectedType]

	let candidates = members.filter(
		(member): member is common.CaseType =>
			member.kind === "Case" && member.name === caseName.content,
	)

	if (candidates.length === 0) {
		return null
	}

	if (candidates.length > 1) {
		reportAmbiguousCase(
			caseName,
			candidates,
			"in the expected Type",
			enrichment,
		)

		return { kind: "Error" }
	}

	return candidates[0]
}

// A Case of a Choice another Module declares and keeps private, or exports
// only `opaque`. Only that Module builds and matches its Cases, so a value of
// the Choice can't be forged from outside it. A prefixed Case needs the
// Choice's name, which a private Choice never binds elsewhere. See "Private
// Cases" in DEVELOPMENT.md.
function refusePrivateCase(
	caseName: parser.IdentifierNode,
	resolved: common.CaseType | common.ErrorType,
	enrichment: Enrichment,
	matched = false,
): common.CaseType | common.ErrorType {
	let { scope } = enrichment

	if (resolved.kind !== "Case") {
		return resolved
	}

	let foreign = unboundForeignChoice(resolved, scope)
	let opaque =
		foreign === null
			? opaqueForeignChoice(resolved, scope)
			: foreign.exportedAs !== null && !choiceCasesShared(foreign, scope)
				? foreign
				: null

	// A refused Matcher binds `@` to an Error, so the arm's reads of its
	// payload are not refused a second time.
	if (opaque !== null) {
		reportOpaqueCase(caseName, opaque, enrichment.diagnostics)

		return matched ? { kind: "Error" } : resolved
	}

	if (foreign === null || choiceCasesShared(foreign, scope)) {
		return resolved
	}

	enrichment.diagnostics.reportError(
		`'${foreign.name}' keeps its Case '#${caseName.content}' to ${foreign.fileName}`,
		caseName.position,
		{
			code: "cases-not-exported",
			labels: [primary(caseName.position, "a Case of a private Choice")],
			notes: [
				`${foreign.fileName} does not export '${foreign.name}', so only ${foreign.fileName} builds and matches its Cases.`,
			],
			helps: [
				`Export '${foreign.name}' from ${foreign.fileName} to share its Cases, or call a Function ${foreign.fileName} exports to build or read the value.`,
			],
		},
	)

	// The Case stays resolved, so the call or Match around it still types and
	// this is its one report.
	return resolved
}

// A Case of a Choice its Module exports `opaque`, reached by a name this Module
// imported. See "Opaque exports" in packages/compiler/src/modules/DEVELOPMENT.md.
function reportOpaqueCase(
	caseName: parser.IdentifierNode,
	opaque: ForeignChoice,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`'${opaque.name}' keeps its Case '#${caseName.content}' to ${opaque.fileName}`,
		caseName.position,
		{
			code: "cases-not-exported",
			labels: [primary(caseName.position, "a Case of an opaque Choice")],
			notes: [
				`${opaque.fileName} exports '${opaque.exportedAs ?? opaque.name}' opaque, so only ${opaque.fileName} builds and matches its Cases.`,
			],
			helps: [
				`Call a Function ${opaque.fileName} exports to build or read the value.`,
			],
		},
	)
}

// The payload is read per candidate Case rather than handed over. It is kept
// per candidate, so the winner is committed without a second reading.
export type PayloadReader = (
	under: common.Type,
) => common.typed.ExpressionNode | null
export function resolveCaseValueType(
	node: parser.CaseValueNode,
	enrichment: Enrichment,
	expectedType: common.Type | null = null,
	payloadUnder: PayloadReader = () => null,
	offered: OfferedChoices = [],
): common.CaseType | common.ErrorType {
	if (node.choice === null) {
		let refused = positionWasRefused(expectedType)

		if (expectedType !== null && !refused) {
			let contextual = resolveCaseInExpectedType(
				node.caseName,
				expectedType,
				enrichment,
			)

			if (contextual !== null) {
				return refusePrivateCase(node.caseName, contextual, enrichment)
			}

			// Kept for the report, which a call may make at another
			// candidate's position; see `OfferedChoices`.
			noteOfferedChoice(offered, expectedType)
		}

		let bareCase = refusePrivateCase(
			node.caseName,
			resolveBareCaseReference(
				node.caseName,
				enrichment,
				refused,
				offered,
			),
			enrichment,
		)

		// A unit Case of a generic Choice has no payload to decide its Type
		// Arguments, so an undecided bare `#Bare` reports as `Holder#Bare`
		// does. A bare form with a payload still decides through it, as in `<-
		// #Done(item)`.
		if (
			bareCase.kind === "Case" &&
			bareCase.choiceGenerics !== undefined &&
			Object.keys(bareCase.members).length === 0
		) {
			if (refused) {
				return { kind: "Error" }
			}

			return reportUndecidedBareCase(
				`#${node.caseName.content}`,
				bareCase,
				bareCase.choiceGenerics,
				node,
				false,
				enrichment,
			)
		}

		return bareCase
	}

	return resolvePrefixedCaseValueType(
		node,
		node.choice,
		enrichment,
		expectedType,
		payloadUnder,
	)
}

// A prefixed construction is decided by its written Type Arguments, then by its
// position. See "Resolving a Case" in DEVELOPMENT.md.
function resolvePrefixedCaseValueType(
	node: parser.CaseValueNode,
	choice: parser.IdentifierNode,
	enrichment: Enrichment,
	expectedType: common.Type | null,
	payloadUnder: PayloadReader,
): common.CaseType | common.ErrorType {
	let declaredCase = refusePrivateCase(
		node.caseName,
		resolveCaseReference(choice, node.caseName, enrichment),
		enrichment,
	)

	if (declaredCase.kind === "Error") {
		return declaredCase
	}

	if (node.typeArguments !== null) {
		return resolveAppliedCase(
			node.typeArguments,
			declaredCase,
			choice,
			enrichment,
		)
	}

	let aliasGenerics = aliasTypeParameters(
		choice.content,
		declaredCase,
		enrichment.scope,
	)
	let generics = aliasGenerics ?? declaredCase.choiceGenerics

	if (generics === undefined) {
		return declaredCase
	}

	if (expectedType !== null) {
		let decided = decideCaseFromExpectedType(
			declaredCase,
			expectedType,
			payloadUnder,
			aliasGenerics,
			admissionIn(enrichment),
		)

		if (decided !== null) {
			return decided
		}
	}

	if (positionWasRefused(expectedType)) {
		return caseWithBlanks(declaredCase, generics)
	}

	return reportUndecidedTypeArguments(
		`${choice.content}#${node.caseName.content}`,
		choice.content,
		generics,
		node,
		Object.keys(declaredCase.members).length > 0,
		enrichment.diagnostics,
	)
}

// `Holder<Integer>#Full(…)`: Type Arguments written at the value, applied as an
// annotation's are, then the Case picked out. `null` from the lookup means the
// application failed and reported.
function resolveAppliedCase(
	typeArguments: Array<parser.TypeDeclarationNode>,
	declaredCase: common.CaseType,
	choice: parser.IdentifierNode,
	enrichment: Enrichment,
): common.CaseType | common.ErrorType {
	// Looked up raw, so a Generic Alias does not apply its defaults before
	// these Arguments, as in `resolveGenericTypeDeclarationType`.
	let baseType = resolveWrittenTypeName(choice.content, enrichment.scope) ?? {
		kind: "Error" as const,
	}

	let applied = applyTypeArguments(
		baseType,
		typeArguments,
		enrichment,
		choice.position,
	)

	return instantiatedCaseOf(declaredCase, applied) ?? { kind: "Error" }
}

// The instantiation the position decides for a prefixed construction, or `null`
// where it says nothing about this Choice. Several instantiations are chosen
// between by the payload, and the first stands where none fits. Through an
// Alias that writes none of them, it is the Case the payload writes.
function decideCaseFromExpectedType(
	declaredCase: common.CaseType,
	expectedType: common.Type,
	payloadUnder: PayloadReader,
	// Set where the Case is written through a generic Alias of an application.
	aliasGenerics: Array<common.GenericDeclaration> | null,
	admission: Admission,
): common.CaseType | null {
	let candidates = offeredCases(declaredCase, expectedType, aliasGenerics)

	if (candidates.length <= 1) {
		return (
			candidates[0] ??
			payloadCase(declaredCase, expectedType, payloadUnder, aliasGenerics)
		)
	}

	return (
		candidates.find((candidate) => {
			let payload = payloadUnder(candidate)

			if (payload === null) {
				return true
			}

			// A payload that could not be read under a candidate does not fit
			// it, although an Error matches everything elsewhere.
			return (
				!typeContainsError(payload.type) &&
				payloadFitsCase(candidate, payload.type, payload, admission)
			)
		}) ?? candidates[0]
	)
}

// Whether a payload stands for an instantiated Case's Record, as written or
// through the one-member shorthand, so `Box#Full("hello")` picks `Box<String>`.
export function payloadFitsCase(
	caseType: common.CaseType,
	payloadType: common.Type,
	// The payload as written, so path keys are measured by the merge and a
	// written member answers a refinement.
	payloadValue: common.typed.ExpressionNode | null,
	admission: Admission,
): boolean {
	let recordShape: common.RecordType = {
		kind: "Record",
		members: caseType.members,
	}
	// Each written member is typed as it is admitted, a partial's included.
	let written = admittedMergeValue(
		recordShape,
		payloadValue,
		admission,
		false,
	)
	let effectiveType =
		mergedRecordType(
			recordShape,
			caseType.payloadDefault?.nesting,
			written,
		) ??
		written?.type ??
		payloadType

	if (matchesType(recordShape, effectiveType)) {
		return true
	}

	// A Case that defaults its payload is fitted as a partial, judged on the
	// payload's Type. Whether the spelling may be partial is
	// `casePayloadIsPartial`'s question.
	if (
		caseType.payloadDefault !== undefined &&
		effectiveType.kind === "Record" &&
		isPartialOf(recordShape, effectiveType)
	) {
		return true
	}

	let memberNames = Object.keys(caseType.members)

	if (memberNames.length !== 1) {
		return false
	}

	return (
		matchesType(recordShape, {
			kind: "Record",
			members: { [memberNames[0]]: payloadType },
		}) ||
		(payloadValue !== null &&
			admittedTypeOf(
				caseType.members[memberNames[0]]!,
				payloadValue,
				admission,
				false,
			) !== null)
	)
}

// What a Type offers as its arms, nested Unions spelled out. A Type that is no
// Union is its own only arm.
export function unionArmsOf(type: common.Type): Array<common.Type> {
	return type.kind === "Union" ? flattenUnionMembers(type) : [type]
}

// The subject's own member for a declared Case, with the applied Type Arguments
// substituted, or `null`. The declared Case can not stand in, since its members
// are still the Choice's bounded Type Parameters.
function instantiatedCaseOf(
	declaredCase: common.CaseType,
	valueType: common.Type,
): common.CaseType | null {
	return joinCaseInstantiations(
		unionArmsOf(valueType).filter(
			(member): member is common.CaseType =>
				member.kind === "Case" &&
				member.name === declaredCase.name &&
				member.choice === declaredCase.choice,
		),
	)
}

// One Matcher for several instantiations of the same Case: each member is
// joined across them, so `@.value` in `Box<Integer> | Box<String>` is
// `Integer | String`. The join keeps no `typeArguments`.
function joinCaseInstantiations(
	instantiations: Array<common.CaseType>,
): common.CaseType | null {
	if (instantiations.length === 0) {
		return null
	}

	if (instantiations.length === 1) {
		return instantiations[0]
	}

	let members: Record<string, common.Type> = {}

	for (let name of Object.keys(instantiations[0].members)) {
		members[name] = buildUnion(
			instantiations.flatMap((instantiation) => {
				let member = instantiation.members[name]

				return member === undefined ? [] : [member]
			}),
		)
	}

	return {
		kind: "Case",
		choice: instantiations[0].choice,
		name: instantiations[0].name,
		members,
		// `unitChoice` is a fact about the declaration, so it survives the
		// join.
		...(instantiations[0].unitChoice === true
			? { unitChoice: true as const }
			: {}),
	}
}

// The Type a value has for one member, asked silently, since a Pattern on a
// Union names members only some arms carry. No arm carrying it answers
// `Unknown`, which `resolvePatternMatcherType` reports as `unknown-member`. A
// List Pattern's step reads an item or the rest instead.
export function memberTypeOf(type: common.Type, name: string): common.Type {
	let step = listStepOf(name)

	if (step !== null) {
		return listStepTypeOf(type, step)
	}

	let found: Array<common.Type> = []

	for (let arm of unionArmsOf(type).map(memberView)) {
		// `Object.hasOwn`, so a member named like a prototype property is not
		// read off the prototype.
		if (
			(arm.kind === "Record" || arm.kind === "Case") &&
			Object.hasOwn(arm.members, name)
		) {
			found.push(arm.members[name]!)
		}
	}

	return found.length === 0 ? { kind: "Unknown" } : buildUnion(found)
}

// What a List step reads off each List arm, or `Unknown` where no arm is one.
function listStepTypeOf(type: common.Type, step: ListStep): common.Type {
	let found = unionArmsOf(type).flatMap(
		(arm) => listStepType(arm, step) ?? [],
	)

	return found.length === 0 ? { kind: "Unknown" } : buildUnion(found)
}

// The Type at the end of a Pattern binding's path, such as
// `["state", "total"]`, walked from the value the Pattern took apart. A bare
// member no arm carries is reported at the member, so it binds the Error Type.
export function typeAtPath(
	type: common.Type,
	path: Array<string>,
): common.Type {
	let reached = path.reduce(memberTypeOf, type)

	return reached.kind === "Unknown" ? { kind: "Error" } : reached
}

// What a value proves by passing a Pattern: each arm that could pass, with the
// required members merged over its own. The emitted test and the bindings both
// read it, so an `as` binder keeps every member the arm proved.
export function provenPatternType(
	valueType: common.Type,
	required: common.Type,
): common.Type {
	if (required.kind !== "Record") {
		return required
	}

	// A narrowed Record is one the Pattern built, so it drops the Alias
	// spelling the arm had: a shape with extra members is no `Standing`. A Case
	// is nominal and keeps its name.
	let narrowed = unionArmsOf(valueType).flatMap<common.Type>((arm) => {
		if (arm.kind === "Record") {
			return [
				{
					kind: "Record",
					members: { ...arm.members, ...required.members },
				},
			]
		}

		if (arm.kind === "Case") {
			return [
				{ ...arm, members: { ...arm.members, ...required.members } },
			]
		}

		return []
	})

	return narrowed.length === 0 ? required : buildUnion(narrowed)
}

// What a Matcher's parts ask beyond its Type. Each is keyed by its dotted
// path from the matched value, which the rewriter reads down to build a test.
export type PatternTests = {
	// The members and items checked against a written value.
	literals: Record<string, common.typed.ExpressionNode>
	// How many items each List Pattern asks for.
	lengths: Record<string, ListLength>
	// What a List Pattern's item has to be, where its own Pattern asks more
	// than the List's item Type promises.
	items: Record<string, common.Type>
}

export function emptyPatternTests(): PatternTests {
	return { literals: {}, lengths: {}, items: {} }
}

// What a part of a Matcher establishes, and the tree it was written as.
export type ResolvedPattern = {
	type: common.Type
	tree: common.typed.MatcherPattern
}

type RecordPattern = Extract<common.typed.MatcherPattern, { kind: "record" }>

// What a Pattern in Matcher position establishes: every member contributes a
// Type, so `@.name` works in the Handler. `tests.literals` collects the members
// checked against a written value, keyed by their dotted path, which the
// rewriter walks to build its test. A Case below a member stands in the Record
// as the Case it proves. A member no arm declares is refused only when bare.
// See "Matcher Patterns" in DEVELOPMENT.md.
export function resolvePatternMatcherType(
	pattern: parser.PatternNode,
	valueType: common.Type,
	enrichment: Enrichment,
	tests: PatternTests,
	path: Array<string> = [],
	oneShape = false,
): { type: common.RecordType; tree: RecordPattern } {
	let members: Record<string, common.Type> = {}
	let trees: Record<string, common.typed.MatcherPattern> = {}

	if (refusedOpaqueArm(valueType, pattern.position, enrichment)) {
		for (let name of Object.keys(pattern.members)) {
			members[name] = { kind: "Error" }
			trees[name] = { kind: "type", type: { kind: "Error" } }
		}

		return {
			type: { kind: "Record", members },
			tree: { kind: "record", members: trees, within: null },
		}
	}

	for (let [name, member] of Object.entries(pattern.members)) {
		let memberPath = [...path, name]
		let carried = memberTypeOf(valueType, name)
		// Decided before a nested Pattern is walked, which would otherwise report
		// its own members against `Unknown`.
		let unknown = isUnknownMember(
			member,
			carried,
			valueType,
			oneShape,
			path,
			enrichment.diagnostics,
		)

		if (member.kind === "Value") {
			let checked = resolveValuePattern(
				member.value,
				unknown ? { kind: "Error" } : carried,
				enrichment,
				tests,
				memberPath,
			)

			members[name] = checked.type
			trees[name] = checked.tree

			continue
		}

		let declaredType =
			member.type === null
				? null
				: refuseRefinementMatcher(
						resolveType(member.type, enrichment),
						member.type.position,
						enrichment.diagnostics,
					)
		let memberType: common.Type = unknown
			? { kind: "Error" }
			: (declaredType ?? carried)
		// A hole stands as one in the tree too, so no verdict reads it.
		let tested: common.typed.MatcherPattern =
			declaredType === null && !unknown
				? { kind: "any" }
				: { kind: "type", type: memberType }

		if (member.binder?.nodeType === "ListPattern") {
			let nested = resolveListPattern(
				member.binder,
				memberType,
				enrichment,
				tests,
				memberPath,
				oneShape,
			)

			members[name] = nested.type
			trees[name] =
				tested.kind === "any"
					? nested.tree
					: { ...nested.tree, within: memberType }

			continue
		}

		if (member.binder?.nodeType === "Pattern") {
			// A written annotation is what the arm narrows to. The nested
			// Pattern's requirements are merged over it, so the arm never runs
			// for a value without the members it reads.
			let nested = resolvePatternMatcherType(
				member.binder,
				memberType,
				enrichment,
				tests,
				memberPath,
				oneShape,
			)

			members[name] = provenPatternType(memberType, nested.type)
			trees[name] =
				tested.kind === "any"
					? nested.tree
					: { ...nested.tree, within: memberType }

			continue
		}

		members[name] = memberType
		trees[name] = tested
	}

	return {
		type: { kind: "Record", members },
		tree: { kind: "record", members: trees, within: null },
	}
}

// Whether a Pattern would take apart an opaque arm of the value. Its Module
// keeps the members, and even a test of one would read inside, so the Pattern
// is refused at any depth.
// See "Opaque exports" in packages/compiler/src/modules/DEVELOPMENT.md.
function refusedOpaqueArm(
	valueType: common.Type,
	position: common.Position,
	enrichment: Enrichment,
): boolean {
	let hidden = unionArmsOf(valueType).find(isOpaque)

	return (
		hidden !== undefined &&
		refusedOpaqueReach(
			hidden,
			position,
			"take apart",
			enrichment.scope,
			enrichment.diagnostics,
		)
	)
}

// What a value Pattern establishes at its place: a written value's Type, or
// the Case it proves. The value is read against `valueType`, the Type the
// place has.
export function resolveValuePattern(
	node: parser.ValuePatternNode,
	valueType: common.Type,
	enrichment: Enrichment,
	tests: PatternTests,
	path: Array<string>,
): ResolvedPattern {
	if (node.nodeType === "CaseMatcher") {
		return resolveNestedCase(node, valueType, enrichment, tests, path)
	}

	// `resolveMatcher` writes alternatives out before anything resolves, so
	// one left here is a hole.
	if (node.nodeType === "OrPattern") {
		return {
			type: { kind: "Error" },
			tree: { kind: "value", key: "", type: { kind: "Error" } },
		}
	}

	let enrichedValue = enrichExpression(node, enrichment)

	tests.literals[path.join(".")] = enrichedValue

	return { type: enrichedValue.type, tree: literalPattern(enrichedValue) }
}

// A Case below another Matcher, as in `{ light = #Red }` or
// `#Failure(#Cycle)`. It resolves against the value at its place. What its own
// parentheses require is merged into the Case it proves, and the emitted test
// checks that one Type. See "Nested Cases" in DEVELOPMENT.md.
function resolveNestedCase(
	node: parser.CaseMatcherNode,
	valueType: common.Type,
	enrichment: Enrichment,
	tests: PatternTests,
	path: Array<string>,
): ResolvedPattern {
	let caseType = resolveCaseMatcherType(node, valueType, enrichment, {
		reported: false,
	})

	if (caseType.kind !== "Case") {
		// An earlier reading of the same text may have resolved it, as a body
		// read twice for its return Type is.
		payloadReadings.delete(node)

		// Still a value check in the tree, so the validator stands down rather
		// than judging the Match as one with no value below its top.
		return {
			type: caseType,
			tree: { kind: "value", key: "", type: caseType },
		}
	}

	let payload = readCasePayload(node, caseType, enrichment, tests, path)

	return {
		type: payload.provenCase,
		tree: { kind: "case", type: caseType, members: payload.trees },
	}
}

// A written value as the tree's leaf, keyed by its spelling. Strings compare
// normalised at runtime, so their keys are normalised too.
export function literalPattern(
	literal: common.typed.ExpressionNode,
): common.typed.MatcherPattern {
	let spelled =
		literal.nodeType === "StringValue"
			? JSON.stringify(literal.value.normalize("NFC"))
			: String(literalPredicateArgument(literal))

	return {
		kind: "value",
		key: `${literal.type.kind}:${spelled}`,
		type: literal.type,
	}
}

// A Pattern member constrained by value can decline, and only a Matcher has a
// next arm to fall through to. A member constrained by Type is an annotation
// and fails as `assignment-type-mismatch`. A Constant may add an `else`.
export function refuseRefutablePattern(
	pattern: parser.PatternNode | parser.ListPatternNode,
	kind: string,
	diagnostics: Diagnostics,
	takesElse = false,
): void {
	let elseHelp = takesElse
		? [
				"Or add 'else { <- … }' after the value, a block that leaves where the Pattern declines.",
			]
		: []

	if (pattern.nodeType === "ListPattern") {
		if (!takesEveryList(pattern)) {
			reportRefutableListPattern(pattern, kind, elseHelp, diagnostics)
		}

		return
	}

	for (let { member } of refutablePatternMembers(pattern)) {
		diagnostics.reportError(
			`A ${kind} can not match a value against a Pattern`,
			member.position,
			{
				code: "refutable-pattern",
				labels: [
					primary(member.position, "this can decline the value"),
				],
				notes: [
					`A Matcher may constrain a member by value, because an arm that declines falls through to the next one. A ${kind} has nowhere to fall through to.`,
				],
				helps: [
					`Write only '${member.name.content}' to bind it, and ask about its value with 'match'.`,
					...elseHelp,
				],
			},
		)
	}
}

// A List Pattern asking for items can decline a List that has other counts.
// A lone rest takes every List, so it is the one a Declaration may write.
function reportRefutableListPattern(
	pattern: parser.ListPatternNode,
	kind: string,
	elseHelp: Array<string>,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`A ${kind} can not match a value against a List Pattern`,
		pattern.position,
		{
			code: "refutable-pattern",
			labels: [primary(pattern.position, "this can decline the value")],
			notes: [
				`A List Pattern asks for a number of items, which a List may not have. A Matcher that declines falls through to the next arm, and a ${kind} has nowhere to fall through to.`,
			],
			helps: [
				"Bind the List to one name, and take it apart with 'match', which can answer for each number of items.",
				...elseHelp,
			],
		},
	)
}

// What a Pattern binds in a Declaration or Parameter, refused members included,
// so a body reading them is not told again that they are undeclared. A refused
// value Pattern is recovered as its member written bare. A refused Case
// recovers the names its parentheses bind instead, each with no step. Refused
// alternatives after `as` already bind their names through the member.
export function irrefutablePatternBindings(
	pattern: parser.PatternNode | parser.ListPatternNode,
): Array<PatternBinding> {
	// A refused List Pattern recovers a Case's names the way a member does.
	if (pattern.nodeType === "ListPattern") {
		return listPatternBindings(pattern).map((binding) =>
			binding.throughCase === true
				? { ...binding, path: [], steps: [], type: null, member: null }
				: binding,
		)
	}

	return [
		...patternBindings(pattern).filter(
			(binding) => binding.throughCase !== true,
		),
		...refutablePatternMembers(pattern).flatMap<PatternBinding>(
			({ member, path }) =>
				member.kind !== "Value"
					? []
					: holdsCase(member.value)
						? valuePatternBindings(member.value).map((binding) => ({
								...binding,
								path: [],
								steps: [],
								type: null,
								member: null,
								throughCase: true as const,
							}))
						: [
								{
									name: member.name,
									path,
									// Recovered as if written bare: the path ends at its own
									// name, with no Type.
									steps: path.map((step, index) => ({
										name:
											index === path.length - 1
												? member.name
												: {
														nodeType:
															"Identifier" as const,
														content: step,
														position:
															member.name
																.position,
													},
										type: null,
									})),
									type: null,
									member: member.name,
								},
							],
		),
	]
}

// Whether a value Pattern is a Case, or alternatives one of which is.
function holdsCase(node: parser.ValuePatternNode): boolean {
	return node.nodeType === "OrPattern"
		? node.alternatives.some(
				(alternative) => alternative.nodeType === "CaseMatcher",
			)
		: node.nodeType === "CaseMatcher"
}

// One name a Matcher brings into scope, with the path from `@` and the Type at
// its end. An empty path is `@` itself, which only a payload's `as` binder is.
export type MatcherBinding = {
	name: parser.IdentifierNode
	member: parser.IdentifierNode | null
	path: Array<string>
	// Where each step of the path was written; see `selfPathLookup`.
	stepPositions: Array<common.Position>
	type: common.Type
}

// One step of a binding's path and where it stands. A step the source does
// not write, such as the shorthand's member, stands at what implies it.
export type WrittenStep = { content: string; position: common.Position }

// Every name a Handler's Matcher binds, at any depth: a Pattern's member names,
// and what each Case Matcher's parentheses bind.
export function resolveMatcherBindings(
	node: parser.MatcherNode,
	matcher: common.Type,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	if (node.nodeType === "Pattern") {
		return bindingsOf(node, matcher, [], diagnostics)
	}

	if (node.nodeType === "ListPattern") {
		return listBindingsOf(node, [], diagnostics)
	}

	if (node.nodeType !== "CaseMatcher" || node.binding === null) {
		return []
	}

	// An unresolved Case was already reported, so what it binds is a hole.
	if (matcher.kind !== "Case") {
		return unresolvedCaseBindings(node.binding)
	}

	return caseBindingsOf(node, [], diagnostics)
}

// The Type of each name a Pattern binds, read at `subjectType`, which is what
// the arm proved at the end of `prefix`.
export function bindingsOf(
	pattern: parser.PatternNode,
	subjectType: common.Type,
	prefix: Array<WrittenStep>,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	let bindings: Array<MatcherBinding> = []
	let bind = (
		name: parser.IdentifierNode,
		member: parser.IdentifierNode | null,
		steps: Array<WrittenStep>,
		type: common.Type,
	) => {
		bindings.push({
			name,
			member,
			path: steps.map((step) => step.content),
			stepPositions: steps.map((step) => step.position),
			type,
		})
	}

	if (pattern.binder !== null) {
		bind(pattern.binder, null, prefix, subjectType)
	}

	for (let member of Object.values(pattern.members)) {
		let steps = [
			...prefix,
			{ content: member.name.content, position: member.name.position },
		]
		let memberType = typeAtPath(subjectType, [member.name.content])

		if (member.kind === "Value") {
			if (member.value.nodeType === "CaseMatcher") {
				bindings.push(
					...caseBindingsOf(member.value, steps, diagnostics),
				)
			}

			continue
		}

		if (member.binder === null) {
			bind(member.name, member.name, steps, memberType)
		} else if (member.binder.nodeType === "Pattern") {
			bindings.push(
				...bindingsOf(member.binder, memberType, steps, diagnostics),
			)
		} else if (member.binder.nodeType === "ListPattern") {
			bindings.push(...listBindingsOf(member.binder, steps, diagnostics))
		} else if (member.binder.nodeType === "Identifier") {
			bind(member.binder, member.name, steps, memberType)
		}
		// Alternatives are written out before a Matcher's bindings are read.
	}

	return bindings
}

// What a Case Matcher's parentheses bind, read where its payload reading put
// them. A Case that did not resolve binds each name as a hole.
export function caseBindingsOf(
	node: parser.CaseMatcherNode,
	prefix: Array<WrittenStep>,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	let binding = node.binding
	let reading = payloadReadings.get(node)

	if (binding === null) {
		return []
	}

	if (reading === undefined) {
		return unresolvedCaseBindings(binding)
	}

	if (binding.nodeType === "Pattern") {
		// The shorthand's step is not written, so it stands at the Matcher.
		return bindingsOf(
			binding,
			reading.subjectType,
			[
				...prefix,
				...reading.path.map((step) => ({
					content: step,
					position: node.position,
				})),
			],
			diagnostics,
		)
	}

	if (binding.nodeType === "ListPattern") {
		let [memberName] = reading.path

		return memberName === undefined
			? unresolvedCaseBindings(binding)
			: listBindingsOf(
					binding,
					[
						...prefix,
						{ content: memberName, position: binding.position },
					],
					diagnostics,
				)
	}

	if (binding.nodeType === "CaseMatcher") {
		let [memberName] = reading.path

		return memberName === undefined
			? unresolvedCaseBindings(binding)
			: caseBindingsOf(
					binding,
					[
						...prefix,
						{ content: memberName, position: binding.position },
					],
					diagnostics,
				)
	}

	if (binding.nodeType !== "Identifier") {
		return []
	}

	let caseType = reading.caseType
	let memberNames = Object.keys(caseType.members)

	// A binder that is one name names a one-member Case's value. A Case with no
	// members or several has no single value; the Help offers the Pattern form.
	if (memberNames.length !== 1) {
		reportNoSingleValue(node, caseType, binding, "bind", diagnostics)

		return []
	}

	let memberName = memberNames[0]!

	return [
		{
			name: binding,
			member: null,
			path: [...prefix.map((step) => step.content), memberName],
			// The shorthand's step is not written, so it stands at the binder.
			stepPositions: [
				...prefix.map((step) => step.position),
				binding.position,
			],
			type: caseType.members[memberName]!,
		},
	]
}

// A Case Matcher whose parentheses read its one value, on a Case that carries
// none or several. The Help offers the Pattern form.
function reportNoSingleValue(
	node: parser.CaseMatcherNode,
	caseType: common.CaseType,
	binding: parser.CaseBinderNode,
	verb: "bind" | "match",
	diagnostics: Diagnostics,
): void {
	let memberNames = Object.keys(caseType.members)

	diagnostics.reportError(
		`'${describeType(caseType)}' has no single value to ${verb}`,
		binding.position,
		{
			code: "unbindable-case-payload",
			labels: [
				primary(
					binding.position,
					memberNames.length === 0
						? "this Case carries no value"
						: `this Case carries ${countOf(memberNames.length, "value")}`,
				),
			],
			notes: [
				memberNames.length === 0
					? `A ${verb === "bind" ? "binding names" : "Pattern here checks"} the value a Case carries, and this one carries none.`
					: `Its values are ${memberNames.map((name) => `'${name}'`).join(", ")}.`,
			],
			helps:
				memberNames.length === 0
					? [
							verb === "bind"
								? "Drop the binding — the Matcher alone is the test."
								: "Drop the parentheses — the Case alone is the test.",
						]
					: [
							verb === "bind"
								? `Take the payload apart instead: '#${node.caseName.content}({ ${memberNames.join(", ")} })'.`
								: `Name the member to check: '#${node.caseName.content}({ ${memberNames[0]} = … })'.`,
						],
		},
	)
}

// How a Case Matcher's parentheses read its payload: the path their bindings
// start at, and the Type the arm proved there. Recorded as each Case Matcher
// resolves, and read back by `resolveMatcherBindings`.
type PayloadReading = {
	caseType: common.CaseType
	path: Array<string>
	subjectType: common.Type
}

const payloadReadings = new WeakMap<parser.CaseMatcherNode, PayloadReading>()

// What a Case Matcher's parentheses establish about its payload.
// See "Matcher Patterns" in DEVELOPMENT.md.
export type CasePayload = {
	// What the Handler tests beyond the Case, keyed by dotted path from it.
	// It stands beside the Matcher, so the Case stays the arm.
	memberTypes: Record<string, common.Type> | null
	// The Case with what its parentheses require merged in, which a Case
	// nested below another Matcher is tested as.
	provenCase: common.CaseType
	// What each payload member they name has to match.
	trees: Record<string, common.typed.MatcherPattern>
}

export function readCasePayload(
	node: parser.CaseMatcherNode,
	caseType: common.CaseType,
	enrichment: Enrichment,
	tests: PatternTests,
	// The path from `@` to the Case, under which its literals are keyed.
	prefix: Array<string> = [],
): CasePayload {
	let binding = node.binding

	payloadReadings.set(node, { caseType, path: [], subjectType: caseType })

	if (binding === null || binding.nodeType === "Identifier") {
		return { memberTypes: null, provenCase: caseType, trees: {} }
	}

	if (binding.nodeType === "Pattern") {
		return readPayloadPattern(
			node,
			binding,
			caseType,
			enrichment,
			tests,
			prefix,
		)
	}

	// A value Pattern or a List Pattern in the parentheses reads the Case's one
	// value.
	let memberNames = Object.keys(caseType.members)

	if (memberNames.length !== 1) {
		reportNoSingleValue(
			node,
			caseType,
			binding,
			"match",
			enrichment.diagnostics,
		)

		return { memberTypes: null, provenCase: caseType, trees: {} }
	}

	let memberName = memberNames[0]!
	let declared = caseType.members[memberName]!
	let checked =
		binding.nodeType === "ListPattern"
			? resolveListPattern(
					binding,
					declared,
					enrichment,
					tests,
					[...prefix, memberName],
					false,
				)
			: resolveValuePattern(binding, declared, enrichment, tests, [
					...prefix,
					memberName,
				])

	payloadReadings.set(node, {
		caseType,
		path: [memberName],
		subjectType: checked.type,
	})

	return {
		// A written value is compared through `literals`, so only a Case or a
		// List is a requirement. It is one only where the declared Type leaves it
		// open.
		memberTypes:
			(binding.nodeType === "CaseMatcher" ||
				binding.nodeType === "ListPattern") &&
			!matchesType(checked.type, declared)
				? { [memberName]: checked.type }
				: null,
		provenCase: {
			...caseType,
			members: { ...caseType.members, [memberName]: checked.type },
		},
		trees: { [memberName]: checked.tree },
	}
}

// A payload Pattern, read as the payload Record or as the one member's value.
function readPayloadPattern(
	node: parser.CaseMatcherNode,
	pattern: parser.PatternNode,
	caseType: common.CaseType,
	enrichment: Enrichment,
	tests: PatternTests,
	prefix: Array<string>,
): CasePayload {
	let subject = payloadPatternSubject(pattern, caseType)
	let required = resolvePatternMatcherType(
		pattern,
		typeAtPath(caseType, subject.path),
		enrichment,
		tests,
		[...prefix, ...subject.path],
	)

	// The shorthand reading requires its one member to be the Pattern's Record;
	// the Record reading requires each named member. A requirement the declared
	// Type already guarantees is dropped, so naming declared members stays
	// unconditional.
	let requirements: Record<string, common.Type> = {}
	// A member the Case does not declare is always required, since nothing
	// guarantees a payload carries it.
	let require = (path: string, requiredType: common.Type) => {
		let declared = path.split(".").reduce(memberTypeOf, caseType)

		if (
			declared.kind === "Unknown" ||
			!matchesType(requiredType, declared)
		) {
			requirements[path] = requiredType
		}
	}

	if (subject.path.length > 0) {
		require(subject.path.join("."), required.type)
	} else {
		for (let [name, memberType] of Object.entries(required.type.members)) {
			require(name, memberType)
		}
	}

	// What the arm proved about the payload. The bindings read the narrowed
	// Types, and an `as` binder keeps the members the Pattern did not name.
	let subjectType = provenPatternType(subject.type, required.type)
	let [memberName] = subject.path

	payloadReadings.set(node, { caseType, path: subject.path, subjectType })

	return {
		memberTypes: Object.keys(requirements).length > 0 ? requirements : null,
		provenCase: {
			...caseType,
			members:
				memberName === undefined
					? { ...caseType.members, ...required.type.members }
					: { ...caseType.members, [memberName]: subjectType },
		},
		trees:
			memberName === undefined
				? required.tree.members
				: { [memberName]: required.tree },
	}
}

// Which reading a payload Pattern is: the payload Record where the Case carries
// every member the Pattern names, else the one-member shorthand. A misspelt
// payload member keeps the Record. See "Matcher Patterns" in DEVELOPMENT.md.
function payloadPatternSubject(
	pattern: parser.PatternNode,
	matcher: common.CaseType,
): { path: Array<string>; type: common.Type } {
	let [memberName, ...others] = Object.keys(matcher.members)
	let fitsPayloadRecord = Object.keys(pattern.members).every((name) =>
		Object.hasOwn(matcher.members, name),
	)
	let value = memberName === undefined ? null : matcher.members[memberName]!

	if (
		fitsPayloadRecord ||
		value === null ||
		others.length > 0 ||
		misspellsPayloadMember(pattern, matcher, value)
	) {
		return { path: [], type: matcher }
	}

	return { path: [memberName!], type: value }
}

// The Scope a Guard is enriched in when its Handler binds anything. Each name
// is declared, but resolves through `selfMemberAliases` to its path off `@`,
// since the body's Constants do not exist where a Guard runs.
export function scopeLendingBindings(
	bindings: Array<MatcherBinding>,
	matcher: common.Type,
	enrichment: Enrichment,
): enricher.Scope {
	let guardScope = childScope(enrichment.scope, {
		selfMemberAliases: Object.fromEntries(
			bindings.map((binding) => [
				binding.name.content,
				{
					path: binding.path,
					stepPositions: binding.stepPositions,
					selfType: matcher,
				},
			]),
		),
	})

	for (let binding of bindings) {
		declareVariableInScope(
			binding.name,
			binding.type,
			enrichment.within(guardScope),
			"constant",
		)
	}

	return guardScope
}

// Desugared into the Constants an author could write, such as
// `constant item = @.item` at the head of the arm. The Scope holds the Guard's
// narrowings, while the Statement keeps the Matcher's Type, since refinements
// never reach the emitted Program.
export function declareMatcherBindings(
	bindings: Array<MatcherBinding>,
	matcher: common.Type,
	enrichment: Enrichment,
	narrowings: Map<string, common.Type>,
): Array<common.typed.ImplementationNode> {
	declareBindingNames(bindings, enrichment, narrowings)

	return matcherBindingStatements(bindings, matcher)
}

// Each name in the body's Scope, at the Type the Guard narrowed it to.
export function declareBindingNames(
	bindings: Array<MatcherBinding>,
	enrichment: Enrichment,
	narrowings: Map<string, common.Type>,
): void {
	for (let binding of bindings) {
		declareVariableInScope(
			binding.name,
			narrowings.get(binding.name.content) ?? binding.type,
			enrichment,
			"constant",
		)
	}
}

// The Constants a Matcher's bindings desugar into, declared in no Scope. The
// later alternatives of a Handler bind names the first already declared.
export function matcherBindingStatements(
	bindings: Array<MatcherBinding>,
	matcher: common.Type,
): Array<common.typed.ImplementationNode> {
	return bindings.map((binding) => {
		return {
			nodeType: "ConstantDeclarationStatement",
			name: {
				nodeType: "Identifier",
				content: binding.name.content,
				position: binding.name.position,
				type: binding.type,
			},
			value: selfPathLookup(
				binding.path,
				binding.type,
				matcher,
				binding.name.position,
				binding.stepPositions,
			),
			position: binding.name.position,
			headPosition: binding.name.position,
			declaredType: null,
			type: binding.type,
			documentation: null,
			synthesized: "binding",
		} satisfies common.typed.ConstantDeclarationStatementNode
	})
}

// A `Self` Node at the bottom, not an Identifier spelled `@`: inside a lifted
// Handler the subject is the `_self` Parameter.
export function selfPathLookup(
	path: Array<string>,
	type: common.Type,
	selfType: common.Type,
	position: common.Position,
	// Where each step was written, where the caller knows. A Guard's lent alias
	// stands for a Lookup nobody wrote, so it has none.
	stepPositions?: Array<common.Position>,
): common.typed.ExpressionNode {
	let base: common.typed.ExpressionNode = {
		nodeType: "Self",
		position,
		type: selfType,
	}

	let baseType = selfType

	for (let [index, step] of path.entries()) {
		let isLast = index === path.length - 1
		let stepType = isLast ? type : memberTypeOf(baseType, step)
		let listStep = listStepOf(step)

		base = {
			nodeType: "Lookup",
			base,
			member: {
				nodeType: "Identifier",
				content: step,
				position: stepPositions?.[index] ?? position,
				type: stepType,
			},
			position,
			type: stepType,
			...(listStep === null ? {} : { listStep }),
		}

		baseType = stepType
	}

	return base
}

// A bare Case Matcher, `case #Add`, resolves against the matched value's own
// Union, so the Case need not be in scope. Two Choices sharing the name ask for
// the prefixed form.
export function resolveCaseMatcherType(
	node: parser.CaseMatcherNode,
	valueType: common.Type,
	enrichment: Enrichment,
	heldSubject: { reported: boolean },
): common.Type {
	if (node.choice !== null) {
		let declaredCase = refusePrivateCase(
			node.caseName,
			resolveCaseReference(node.choice, node.caseName, enrichment),
			enrichment,
			true,
		)

		if (declaredCase.kind === "Error") {
			return declaredCase
		}

		// The prefix names the Choice, never its Type Arguments. `@` binds to
		// the matching member of the subject's Union, as the bare form does, so
		// `case Walk#Done` types `@.value` like `case #Done`.
		let instantiated = instantiatedCaseOf(declaredCase, valueType)

		if (instantiated !== null) {
			return instantiated
		}

		// The prefix names a Case the value can not be. Only the name is
		// underlined, so the Quick Fix replaces just the name, and the near
		// miss comes from this Choice's Cases in the Union. A value holding an
		// Error elsewhere may carry no report, so only the Error itself is
		// silent.
		if (valueType.kind !== "Error") {
			enrichment.diagnostics.reportError(
				`The matched value has no Case '${node.choice.content}#${node.caseName.content}'`,
				node.caseName.position,
				{
					code: "unknown-case",
					labels: [
						primary(
							node.caseName.position,
							"no such Case in this Union",
						),
					],
					notes: [`The matched value is ${describeType(valueType)}.`],
					...caseSuggestion(
						node.caseName.content,
						unionArmsOf(valueType).flatMap((member) =>
							member.kind === "Case" &&
							member.choice === declaredCase.choice
								? [member.name]
								: [],
						),
					),
				},
			)
		}

		return { kind: "Error" }
	}

	if (valueType.kind === "Error") {
		return { kind: "Error" }
	}

	let members = unionArmsOf(valueType)

	let candidates = members.filter(
		(member): member is common.CaseType =>
			member.kind === "Case" && member.name === node.caseName.content,
	)

	// Several candidates of one Choice are instantiations of one Case, which no
	// Matcher tells apart at runtime, so they are joined. Only different
	// Choices are ambiguous.
	if (
		candidates.length > 0 &&
		new Set(candidates.map((candidate) => candidate.choice)).size === 1
	) {
		return refusePrivateCase(
			node.caseName,
			joinCaseInstantiations(candidates) ?? { kind: "Error" },
			enrichment,
			true,
		)
	}

	if (candidates.length === 0) {
		// De-duplicated by name, since `A | B` may both declare one Case.
		let memberCaseNames = [
			...new Set(
				members.flatMap((member) =>
					member.kind === "Case" ? [member.name] : [],
				),
			),
		]

		// A subject that holds the Choice, as a Future answering one does, is
		// one mistake about the whole Match. The first Case Matcher naming such
		// a Case reports it.
		let held = heldSubject.reported
			? null
			: heldCaseSubject(
					valueType,
					node.caseName.content,
					enrichment.scope,
				)

		if (held === null && holdsCaseNamed(valueType, node.caseName.content)) {
			return { kind: "Error" }
		}

		heldSubject.reported ||= (held?.notes.length ?? 0) > 0

		let suggestion = caseSuggestion(node.caseName.content, memberCaseNames)

		// Only the name is underlined, so a Quick Fix replaces just the name.
		enrichment.diagnostics.reportError(
			`The matched value has no Case '#${node.caseName.content}'`,
			node.caseName.position,
			{
				code: "unknown-case",
				labels: [
					primary(
						node.caseName.position,
						"no such Case in this Union",
					),
				],
				notes: [
					...(held?.notes ?? []),
					...(memberCaseNames.length === 0
						? []
						: [
								`The matched value declares ${memberCaseNames
									.map((name) => `'#${name}'`)
									.join(", ")}.`,
							]),
				],
				...suggestion,
				helps: [...(held?.helps ?? []), ...suggestion.helps],
			},
		)
	} else {
		reportAmbiguousCase(
			node.caseName,
			candidates,
			"in the matched Union",
			enrichment,
		)
	}

	return { kind: "Error" }
}

// The near miss for an unknown Case, computed once for every reporting site, so
// the Help and the Quick Fix title agree.

export function caseSuggestion(
	name: string,
	candidateNames: Array<string>,
): { helps: Array<string>; data?: common.DiagnosticData } {
	let suggestion = closestMatch(name, candidateNames)

	return {
		helps: suggestion === null ? [] : [`Did you mean '#${suggestion}'?`],
		// The bare name, since the Quick Fix replaces only the underlined name.
		...suggestionData(suggestion),
	}
}

export function reportUnknownCase(
	caseName: parser.IdentifierNode,
	choiceDescription: string,
	declaredCaseNames: Array<string>,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`${choiceDescription} has no Case '#${caseName.content}'`,
		caseName.position,
		{
			code: "unknown-case",
			labels: [primary(caseName.position, "no such Case")],
			notes:
				declaredCaseNames.length === 0
					? []
					: [
							`${choiceDescription} declares ${declaredCaseNames
								.map((name) => `'#${name}'`)
								.join(", ")}.`,
						],
			...caseSuggestion(caseName.content, declaredCaseNames),
		},
	)
}
