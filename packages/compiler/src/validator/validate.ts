import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	containsErrors,
	Diagnostics,
	primary,
	secondary,
} from "../diagnostics/index"
import { caseDefaults, parameterDefaults } from "../helpers/defaults"
import {
	asynchronyData,
	asynchronyHelps,
	countOf,
	describeDispatchCase,
	describeParameter,
	describeArity,
	describeType,
	displayProtocolName,
	recordMismatchEvidence,
	returnAsynchronyHelps,
	spellType,
	undecidedSlotEvidence,
	undispatchableHelps,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { conformanceParameterName, projectionWitness } from "../helpers/names"
import { reportPathKeyStep } from "../helpers/pathKeys"
import {
	parameterBase,
	writtenOutParameterPatterns,
	writtenOutPattern,
} from "../helpers/patterns"
import { admittedMergeValue, admittedTypeOf } from "../helpers/predicateEval"
import { bodyDefinitelyReturns } from "../helpers/returns"
import { isWrittenLiteral } from "../helpers/undeclaredMembers"
import {
	buildUnion,
	isPartialOf,
	matchesType,
	mergedRecordType,
} from "../types/algebra"
import { unboxedAdmission } from "../types/existentialAdmission"
import {
	type ArgumentMatchResult,
	type ArgumentMismatch,
	createFreshenedInference,
	type MatchableArgument,
	matchFreshened,
} from "../types/inference"
import {
	flattenUnionMembers,
	holdsFunctionRefusedAsValue,
	isMergedLevel,
	isUnitType,
	measuredValue,
	missingRecordMembers,
	refusedFunctionsAsHoles,
	returnedTypeOf,
	typeContainsError,
	typeContainsUnknown,
	withoutUndeclaredMembers,
} from "../types/walks"
import {
	reportApplicationOverlap,
	reportNestedApplicationOverlap,
} from "./applicationOverlap"
import { expectNotBooleanHelps } from "./booleanAssertions"
import { reportCapturedVariables } from "./capturedVariables"
import { type Claim, claimedCaseReport } from "./claimedCases"
import { reportConditionNotBoolean } from "./conditions"
import { reportNamespaceUse, reportReachedNamespaces } from "./declarationOrder"
import { reportDiscardedValues, saysNothing } from "./discardedValues"
import { validateDispatchCases } from "./dispatchOverlap"
import { reportEmptyContainerOverlap } from "./emptyOverlap"
import { declaredReturnType, fitsExpectedType } from "./expectedTypes"
import {
	claimsWhatItsTestAccepts,
	type HandlerTest,
	isUnconditionalHandler,
	type MatchHandler,
	namesOnlyValues,
	testsOf,
} from "./handlerTests"
import { holesShiftTheCall } from "./holes"
import { reportLazyParameters } from "./lazyParameters"
import { reportMissingCases, reportMissingCombinations } from "./missingCases"
import { reportNegativePositions } from "./negativePositions"
import {
	checksBelowTop,
	judgeCoverage,
	patternHoldsError,
} from "./patternCoverage"
import {
	payloadNamesUndeclared,
	payloadWritesTheCasesRecord,
} from "./payloadRecords"
import { argumentEvidence, refinementEvidence } from "./refinementEvidence"
import {
	rememberRefusedValue,
	validateNoBoundFunctionValue,
} from "./refusedValues"
import { freshRun, type ValidationRun } from "./run"
import {
	acceptsAllAtRuntime,
	emptyCrossover,
	overlapsAtRuntime,
} from "./runtimeOverlap"
import { reportUnassertedTests } from "./unassertedTests"
import { reportUntypedReads } from "./untypedReads"
import { reportUnusedNames } from "./unusedNames"

type CurrentFunctionContext = common.typed.FunctionDefinitionNode | null

function bodyCanWait(run: ValidationRun): boolean {
	return (run.waitingBodies.at(-1) ?? true) === true
}

// The barrier that refused, for a Help naming the edit it leaves. Null for a
// body that answers something other than a Future.
function completionBarrier(
	run: ValidationRun,
): enricher.CompletionBarrier | null {
	let top = run.waitingBodies.at(-1)

	return top === undefined || top === true || top === "plain-body"
		? null
		: top
}

// Runs `walk` with one more body on `waitingBodies`, popped in a `finally`.
function insideBody(
	state: true | enricher.CompletionBarrier | "plain-body",
	walk: () => void,
	run: ValidationRun,
): void {
	run.waitingBodies.push(state)

	try {
		walk()
	} finally {
		run.waitingBodies.pop()
	}
}

export type ValidateOptions = {
	// What the parser abandoned on its way to this Program. The typed Program
	// does not carry it.
	recovery?: parser.Recovery
	// Whether the parser or the enricher reported an Error about this Program.
	reported?: boolean
	// The names the export block publishes. The typed Program carries them
	// only once the linker attached it.
	exported?: Array<string>
}

export const validate = (
	program: common.typed.Program,
	options: ValidateOptions = {},
): Array<common.Diagnostic> => {
	let run = freshRun(program, options)

	for (let [index, node] of program.implementation.nodes.entries()) {
		run.executingTopLevelIndex = index

		// A throw here is a compiler bug, reported at the Statement so the
		// rest of the Program is still validated.
		try {
			validateImplementationNode(node, null, run)
			reportReachedNamespaces(
				run.declarationOrder,
				index,
				run.diagnostics,
			)
		} catch (error) {
			run.diagnostics.reportInternalError(error, node.position)
		}

		raiseTopLevelStatementFloor(node, run)
	}

	// Only a compile that asked for the tests carries a section here. A
	// test's body stands in no Function, so a `<-` there is a
	// `top-level-return`.
	for (let node of program.tests?.nodes ?? []) {
		try {
			validateTestsNode(node, run)
		} catch (error) {
			run.diagnostics.reportInternalError(error, node.position)
		}

		raiseTopLevelStatementFloor(node, run)
	}

	reportUntypedReads(run.declarationOrder, run.diagnostics)
	reportCapturedVariables(program, run.diagnostics)
	reportLazyParameters(program, run.diagnostics)
	reportDiscardedValues(program, run.diagnostics)
	reportUnassertedTests(
		program,
		(position) => partiallyRead(position, run),
		run.diagnostics,
	)
	reportNegativePositions(program, run.diagnostics)

	let diagnostics = [...run.diagnostics.reported]

	// Unused names wait until the Program compiles. A read a stage refused
	// never reached the tree, and a half-written body reads little yet.
	if (railsStandDown(run) || containsErrors(diagnostics)) {
		return diagnostics
	}

	let unused = new Diagnostics()

	reportUnusedNames(program, { exported: new Set(options.exported) }, unused)

	return [...diagnostics, ...unused.reported]
}

// Raises `topLevelStatementFloor` past a walked Statement other than a `<-`.
function raiseTopLevelStatementFloor(
	node: common.typed.ImplementationNode | common.typed.TestsNode,
	run: ValidationRun,
): void {
	if (node.nodeType === "ReturnStatement") {
		return
	}

	run.topLevelStatementFloor = Math.max(
		run.topLevelStatementFloor,
		node.position.end.line,
	)
}

// Whether the parser abandoned text on any line the construct spans. Asked
// by every check about a construct being whole. See "After a parse recovery" in
// DEVELOPMENT.md.
function partiallyRead(position: common.Position, run: ValidationRun): boolean {
	if (run.abandonedLines.size === 0) {
		return false
	}

	for (let line = position.start.line; line <= position.end.line; line++) {
		if (run.abandonedLines.has(line)) {
			return true
		}
	}

	return false
}

function validateTestsNode(
	node: common.typed.TestsNode,
	run: ValidationRun,
): void {
	if (node.nodeType === "Test" || node.nodeType === "Suite") {
		for (let binding of node.host) {
			validateExpression(binding.value, run)
		}
	}

	if (node.nodeType === "Test") {
		// The rows and what a Pattern Parameter binds off them are part of
		// the test like its body.
		for (let row of node.table?.rows ?? []) {
			validateExpression(row, run)
		}

		for (let binding of node.table?.bindings ?? []) {
			validateImplementationNode(binding, null, run)
		}

		// A generator's own Expressions are emitted into this test too,
		// though the compiler wrote them.
		for (let parameter of node.properties?.parameters ?? []) {
			validateGenerator(parameter.generator, run)
		}

		// A `test` body may wait. A property body and a benchmark body may
		// not, as the enricher's barriers say.
		insideBody(
			node.form === "benchmark"
				? "benchmark-body"
				: node.properties === null
					? true
					: "property-body",
			() => {
				for (let child of node.body) {
					validateImplementationNode(child, null, run)
				}
			},
			run,
		)

		return
	}

	if (node.nodeType === "Suite") {
		for (let child of node.nodes) {
			validateTestsNode(child, run)
		}

		return
	}

	validateImplementationNode(node, null, run)
}

function validateGenerator(
	generator: common.typed.TestGenerator,
	run: ValidationRun,
): void {
	switch (generator.kind) {
		case "list":
			validateGenerator(generator.item, run)

			return
		case "dictionary":
			validateGenerator(generator.key, run)
			validateGenerator(generator.value, run)

			return
		case "record":
		case "case":
			for (let member of generator.members) {
				validateGenerator(member.generator, run)
			}

			return
		case "union":
			for (let member of generator.members) {
				validateGenerator(member, run)
			}

			return
		case "recursive":
			validateGenerator(generator.body, run)

			return
		case "refined":
			validateGenerator(generator.base, run)

			for (let check of generator.checks) {
				validateExpression(check, run)
			}

			return
		case "generated":
			validateExpression(generator.call, run)
			validateExpression(generator.shrink, run)

			return
		default:
			return
	}
}

function validateImplementationNode(
	node: common.typed.ImplementationNode,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.ImplementationNode {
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
		case "Identifier":
		case "Self":
		case "Match":
		case "Define":
		case "CaseValue":
		case "Start":
		case "Complete":
		case "MemberPath":
		case "ExistentialValue":
		// Only in a Program the Parser or the enricher already reported on.
		case "RefusedValue":
			// A Statement drops its Expression's value, which is a mistake for
			// work. The same Expression inside another one is fine.
			reportDiscardedWork(node, run)

			return validateExpression(node, run)
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
		case "PatternDeclarationStatement":
		case "VariableAssignmentStatement":
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
		case "ProtocolDeclarationStatement":
		case "NamespaceDefinitionStatement":
		case "IfElseStatement":
		case "IfStatement":
		case "ReturnStatement":
		case "FunctionStatement":
			return validateStatement(node, currentFunctionContext, run)
		case "ExpectStatement":
		case "RequireStatement":
			return validateAssertion(node, run)
		case "RefutableConstantStatement":
			return validateRefutableConstant(node, currentFunctionContext, run)
	}
}

// #region Expressions

function validateExpression(
	node: common.typed.ExpressionNode,
	run: ValidationRun,
): common.typed.ExpressionNode {
	switch (node.nodeType) {
		case "MethodInvocation":
			return validateMethodInvocation(node, run)
		case "FunctionInvocation":
			return validateFunctionInvocation(node, run)
		case "Lookup":
			return validateLookup(node, run)
		case "Identifier":
			return validateIdentifier(node, run)
		case "Match":
			return validateMatch(node, run)
		case "Define":
			return validateDefine(node, run)
		case "CaseValue":
			return validateCaseValue(node, run)
		case "FunctionValue":
			return validateFunctionValue(node, run)
		case "RationalValue":
			return validateRationalValue(node, run)
		case "RecordValue":
			return validateRecordValue(node, run)
		case "ListValue":
			return validateListValue(node, run)
		case "DictionaryValue":
			return validateDictionaryValue(node, run)
		case "InterpolatedStringValue":
			return validateInterpolatedStringValue(node, run)
		case "Combination":
			return validateCombination(node, run)
		case "Start":
		case "Complete":
			validateValue(node.expression, run)

			return node
		case "ExistentialValue":
			validateValue(node.value, run)

			return node
		case "StringValue":
		case "IntegerValue":
		case "BooleanValue":
		case "Self":
		// The enricher reported every step it could not read.
		case "MemberPath":
		// Refused where it was written, so there is nothing to validate.
		case "RefusedValue":
			return node
	}
}

// A Union holding work is work, one level deep, as `unwrapWork` in the
// enricher reads it.
function holdsWork(type: common.Type, kind: "Future" | "Started"): boolean {
	return (
		type.kind === kind ||
		(type.kind === "Union" &&
			type.types.some((member) => member.kind === kind))
	)
}

// An Expression Statement whose value is work. A dropped `Future` runs
// nothing, so it is an Error. A dropped `Started` runs unobserved, which may be
// meant, so it is an Information. The Type decides, not the Keywords.
function reportDiscardedWork(
	node: common.typed.ExpressionNode,
	run: ValidationRun,
): void {
	let type = node.type

	if (holdsWork(type, "Future")) {
		run.diagnostics.reportError("Nothing here runs", node.position, {
			code: "unused-future",
			data: {
				kind: "dropped-future",
				answers: type.kind !== "Future" || !saysNothing(type.valueType),
			},
			labels: [
				primary(
					node.position,
					`this is ${withArticle(describeType(type))}, and its value goes nowhere`,
				),
			],
			notes: [
				"A Future describes work. Building one runs none of it — 'start' puts it in flight and 'complete' waits for what it answers with.",
			],
			// A call written for its effect, such as `Terminal.inspect(work)`,
			// wants a name rather than a Keyword.
			helps: [
				"Did you mean 'complete', to wait for it — or 'start', to put it in flight and carry on?",
				"Or, where the call was written for what it does rather than for what it answers, hold its answer in a Constant.",
			],
		})

		return
	}

	if (holdsWork(type, "Started")) {
		// The label tells a `start` from a call that answered a Started.
		let started = node.nodeType === "Start"

		run.diagnostics.reportInformation(
			"Nothing waits for this",
			node.position,
			{
				code: "unobserved-started",
				labels: [
					primary(
						node.position,
						started
							? "this runs, and nobody reads its answer"
							: "this answers a run, and nobody reads what it answers with",
					),
				],
				notes: [
					"A Started can be completed any number of times, from anywhere — holding it under a name is what makes that possible later.",
				],
				helps: [
					"Hold it in a Constant and 'complete' it where the answer is wanted, if the answer is wanted at all.",
				],
			},
		)
	}
}

// An Expression written where a value stands, which a Function refused as a
// value can not be.
function validateValue(
	node: common.typed.ExpressionNode,
	run: ValidationRun,
): void {
	validateExpression(node, run)
	validateNoBoundFunctionValue(node, run.refusedValues, run.diagnostics)
}

// Whether the invariant rails stand down. See "Compiler invariant rails" in
// DEVELOPMENT.md.
function railsStandDown(run: ValidationRun): boolean {
	return run.alreadyReported
}

// The Type Parameters of the Signature an Invocation resolved to, or null
// where there is none, which the enricher has already reported.
function invokedSignatureGenerics(
	calleeType: common.Type,
	overloadedMethodIndex: number | null,
): Array<common.GenericDeclaration> | null {
	if (
		calleeType.kind === "Function" ||
		calleeType.kind === "SimpleMethod" ||
		calleeType.kind === "StaticMethod"
	) {
		return calleeType.generics
	}

	if (
		calleeType.kind === "OverloadedMethod" ||
		calleeType.kind === "OverloadedStaticMethod"
	) {
		return overloadedMethodIndex === null
			? null
			: (calleeType.overloads[overloadedMethodIndex]?.generics ?? null)
	}

	return null
}

// INVARIANT: a call passes one witness per bounded Type Parameter of its
// callee. See "Compiler invariant rails" in DEVELOPMENT.md.
function checkConformanceArity(
	node:
		| common.typed.MethodInvocationNode
		| common.typed.FunctionInvocationNode,
	calleeType: common.Type | undefined,
	describeCallee: () => string,
	run: ValidationRun,
): void {
	if (
		railsStandDown(run) ||
		calleeType === undefined ||
		typeContainsError(calleeType)
	) {
		return
	}

	if (
		typeContainsError(node.type) ||
		node.arguments.some(
			(argumentNode) =>
				typeContainsError(argumentNode.type) ||
				holdsFunctionRefusedAsValue(argumentNode.type),
		) ||
		(node.nodeType === "MethodInvocation" &&
			typeContainsError(node.base.type))
	) {
		return
	}

	let generics = invokedSignatureGenerics(
		calleeType,
		node.overloadedMethodIndex,
	)

	if (generics === null) {
		return
	}

	let bounded = generics.filter(
		(generic) => generic.constraint != null,
	).length

	// A Record routing declared members passes one witness per member in
	// `derivedMembers`, which the Signature does not count.
	let expected =
		node.nodeType === "MethodInvocation" &&
		node.derivedMembers !== undefined
			? node.derivedMembers.length
			: bounded

	if (expected === node.conformances.length) {
		return
	}

	throw new Error(
		`${describeCallee()} was given ${countOf(node.conformances.length, "conformance Argument")} for a Signature with ${countOf(expected, "Protocol-bounded Type Parameter")}. This is a bug in the Compiler.`,
	)
}

// INVARIANT: the Overload the enricher committed to accepts the call's
// Arguments. See "Compiler invariant rails" in DEVELOPMENT.md.
function checkCommittedOverload(
	node: common.typed.FunctionInvocationNode,
	functionType:
		| common.OverloadedMethodType
		| common.OverloadedStaticMethodType,
	describeCallee: () => string,
	run: ValidationRun,
): void {
	if (
		railsStandDown(run) ||
		node.overloadedMethodIndex === null ||
		typeContainsError(node.type) ||
		node.arguments.some((argumentNode) =>
			typeContainsError(argumentNode.type),
		)
	) {
		return
	}

	let overload = functionType.overloads[node.overloadedMethodIndex]

	if (overload === undefined) {
		throw new Error(
			`${describeCallee()} was committed to overload ${node.overloadedMethodIndex} of a callee that has ${countOf(functionType.overloads.length, "overload")}. This is a bug in the Compiler.`,
		)
	}

	let matched = matchCommittedArguments(overload, node.arguments)

	// A decision filled from the position or a literal body is not re-derived
	// from the Nodes, so a generic call holding a blank stands down.
	if (
		matched.type !== "Match" &&
		overload.generics.length > 0 &&
		node.arguments.some((argumentNode) =>
			typeContainsUnknown(argumentNode.type),
		)
	) {
		return
	}

	if (matched.type !== "Match") {
		throw new Error(
			`${describeCallee()} was committed to the overload that ${describeArity(overload.parameterTypes)}, which does not accept the Arguments it passes. This is a bug in the Compiler.`,
		)
	}

	// The omitted Parameters must agree too, since the simplifier places the
	// emitted Arguments by them. `defaultMembers` moves no position.
	if (
		matched.omittedParameterIndices.join() !==
		node.omittedParameterIndices.join()
	) {
		throw new Error(
			`${describeCallee()} was committed to the overload that ${describeArity(overload.parameterTypes)}, leaving out different Parameters than a re-match of its Arguments does. This is a bug in the Compiler.`,
		)
	}
}

// INVARIANT: a `parameter` witness names a hidden conformance Parameter of an
// enclosing Function, by its emitted name. See "Compiler invariant rails" in
// DEVELOPMENT.md.
function checkWitnessScope(
	conformances: Array<common.Conformance>,
	describeSite: () => string,
	run: ValidationRun,
): void {
	if (railsStandDown(run)) {
		return
	}

	for (let conformance of conformances) {
		if (conformance.source.kind === "namespace") {
			checkWitnessScope(
				witnessConditionsOf(conformance.source),
				describeSite,
				run,
			)

			continue
		}

		if (conformance.source.kind === "composition") {
			checkWitnessScope(conformance.source.parts, describeSite, run)

			continue
		}

		// Built where it is passed, out of the box it opens.
		if (conformance.source.kind === "existential") {
			continue
		}

		// A bounded associated Type's witness is read off its base's.
		let name =
			projectionWitness(conformance.source.name)?.base ??
			conformance.source.name

		if (!run.witnessScopes.some((scope) => scope.has(name))) {
			throw new Error(
				`${describeSite()} forwards the conformance Parameter '${name}', which no enclosing Function declares. This is a bug in the Compiler.`,
			)
		}
	}
}

// The conditions of a witness and of every witness built together with it.
function witnessConditionsOf(
	source: Extract<common.ConformanceSource, { kind: "namespace" }>,
): Array<common.Conformance> {
	return [...source.conditions, ...(source.groupConditions ?? [])]
}

// A `namespace` witness is spelled into the call, as `things::sort()` emits
// `{ compare: Thing.compare }`, so the call must not run before that Namespace
// is declared. Each Namespace is reported once.
function checkWitnessNamespacesAreDeclared(
	conformances: Array<common.Conformance>,
	position: common.Position,
	describeUse: (protocolName: string) => string,
	run: ValidationRun,
): void {
	let protocolsByNamespace = new Map<string, string>()

	let collect = (candidates: Array<common.Conformance>): void => {
		for (let conformance of candidates) {
			if (conformance.source.kind === "composition") {
				collect(conformance.source.parts)

				continue
			}

			if (conformance.source.kind !== "namespace") {
				continue
			}

			if (!protocolsByNamespace.has(conformance.source.name)) {
				protocolsByNamespace.set(
					conformance.source.name,
					conformance.protocolName,
				)
			}

			collect(witnessConditionsOf(conformance.source))
		}
	}

	collect(conformances)

	for (let [namespaceName, protocolName] of protocolsByNamespace) {
		checkNamespaceIsDeclared(
			namespaceName,
			position,
			describeUse(displayProtocolName(protocolName)),
			run,
		)
	}
}

function validateMethodInvocation(
	node: common.typed.MethodInvocationNode,
	run: ValidationRun,
): common.typed.MethodInvocationNode {
	for (let argumentNode of node.arguments) {
		validateValue(argumentNode.value, run)
	}

	validateValue(node.base, run)

	if (node.dispatch !== null) {
		// Each dispatch branch carries its own compilation of a contextually
		// typed Argument, which is emitted, so each copy is checked too.
		for (let dispatchCase of node.dispatch) {
			for (let { argument } of dispatchCase.contextualArguments) {
				validateValue(argument.value, run)
			}
		}

		validateDispatchCases(
			node,
			node.dispatch,
			run.readerSpelling,
			run.diagnostics,
		)
	}

	let describeCallee = () => `'${node.namespace.name}::${node.member.name}'`

	// A dispatch branch names its target without a Type to read a Signature
	// off, so only its witnesses' scopes are checked, not their count.
	if (node.dispatch === null) {
		checkConformanceArity(
			node,
			node.namespace.type.methods[node.member.name],
			describeCallee,
			run,
		)
		checkWitnessScope(node.conformances, describeCallee, run)
		checkNamespaceIsDeclared(
			node.namespace.name,
			node.member.position,
			"this Method comes from it",
			run,
		)
		checkWitnessNamespacesAreDeclared(
			node.conformances,
			node.member.position,
			(protocolName) =>
				`this call's ${protocolName} conformance comes from it`,
			run,
		)
	} else {
		for (let dispatchCase of node.dispatch) {
			let branch = `the branch for ${describeDispatchCase(dispatchCase)}`

			checkWitnessScope(
				dispatchCase.conformances,
				() =>
					`'${dispatchCase.namespaceName}::${node.member.name}', ${branch},`,
				run,
			)
			checkNamespaceIsDeclared(
				dispatchCase.namespaceName,
				node.member.position,
				`${branch} takes this Method from it`,
				run,
			)
			checkWitnessNamespacesAreDeclared(
				dispatchCase.conformances,
				node.member.position,
				(protocolName) =>
					`${branch} takes its ${protocolName} conformance from it`,
				run,
			)
		}
	}

	return node
}

function validateFunctionInvocation(
	node: common.typed.FunctionInvocationNode,
	run: ValidationRun,
): common.typed.FunctionInvocationNode {
	const functionType = node.name.type

	for (let argumentNode of node.arguments) {
		validateValue(argumentNode.value, run)
	}

	// A name or a static path is the Function called, so it is not walked as an
	// Expression. A static call's Namespace and Property are checked here. A
	// Lookup's base is a value read, and any other callee is walked.
	if (
		node.name.nodeType === "Lookup" &&
		node.name.base.nodeType === "Identifier" &&
		node.name.base.type.kind === "Namespace"
	) {
		checkNamespaceIsDeclared(
			node.name.base.content,
			node.name.base.position,
			"this names it",
			run,
		)
		checkPropertyIsBound(node.name, run)
	} else if (node.name.nodeType === "Lookup") {
		validateValue(node.name.base, run)
	} else if (node.name.nodeType !== "Identifier") {
		validateExpression(node.name, run)
	}

	// Only an Identifier callee has a name to give.
	let describeCallee = () =>
		node.name.nodeType === "Identifier"
			? `'${node.name.content}'`
			: "This call"

	checkConformanceArity(node, functionType, describeCallee, run)
	checkWitnessScope(node.conformances, describeCallee, run)
	checkWitnessNamespacesAreDeclared(
		node.conformances,
		node.name.position,
		(protocolName) =>
			`this call's ${protocolName} conformance comes from it`,
		run,
	)

	if (
		functionType.kind !== "Function" &&
		functionType.kind !== "SimpleMethod" &&
		functionType.kind !== "StaticMethod" &&
		functionType.kind !== "OverloadedMethod" &&
		functionType.kind !== "OverloadedStaticMethod"
	) {
		// The enricher reports a call of anything but a Function, and types
		// the call an Error.
		return node
	}

	// A Signature holding an Error measures nothing. See "Holes" in
	// DEVELOPMENT.md.
	if (typeContainsError(functionType)) {
		return node
	}

	// A hole in a positional Argument moves every Argument after it, so the
	// call stands down. A labelled hole moves nothing, and the rest is measured.
	if (holesShiftTheCall(node.arguments, functionType)) {
		return node
	}

	if (
		functionType.kind === "Function" ||
		functionType.kind === "StaticMethod"
	) {
		validateSimpleFunctionInvocation(functionType, node, run)
	} else {
		// A Method called through `.`, as `Namespace.method(…)`, or an
		// Overload set.
		if (
			functionType.kind === "OverloadedMethod" ||
			functionType.kind === "OverloadedStaticMethod"
		) {
			checkCommittedOverload(node, functionType, describeCallee, run)
		} else {
			reportArgumentRefusal(functionType, node, run)
		}
	}

	return node
}

function validateFunctionDefinition(
	node: common.typed.FunctionDefinitionNode,
	position: common.Position,
	run: ValidationRun,
): common.typed.FunctionDefinitionNode {
	// A written Type is never a refused Function, so a Parameter holding one
	// took it from a value refused where it was written.
	for (let parameter of node.parameters) {
		let name = parameterBase(parameter)

		if (name !== null) {
			rememberRefusedValue(
				run.refusedValues,
				name.content,
				parameter.type,
			)
		}
	}

	// The hidden conformance Parameters this Function is emitted with, read off
	// the Generics as the simplifier reads them.
	run.witnessScopes.push(
		new Set(
			node.generics
				.filter((generic) => generic.constraint !== null)
				.map((generic) => conformanceParameterName(generic.name)),
		),
	)
	run.writtenBounds.push(
		new Map(
			node.generics.flatMap((generic) =>
				generic.constraint === null
					? []
					: [
							[
								generic.name,
								generic.spelling ??
									displayProtocolName(generic.constraint),
							],
						],
			),
		),
	)

	// A body runs when called, so nothing in it is a top-level use. See "Use
	// before declaration" in DEVELOPMENT.md.
	let enclosingIndex = run.executingTopLevelIndex
	let enclosingProperty = run.initialisingProperty

	run.executingTopLevelIndex = null
	run.initialisingProperty = null
	// The declared Type rather than the parser's `completing` mark, so a
	// `-> Future<…>` body that has not written a `complete` yet may.
	run.waitingBodies.push(
		node.returnType.kind === "Future" ? true : "plain-body",
	)

	try {
		// A default runs in the body's frame when the Function is called. It is
		// held to the body's rules, except that it may not wait.
		insideBody(
			"parameter-default",
			() => {
				for (let defaultValue of parameterDefaults(node.parameters)) {
					validateValue(defaultValue, run)
				}
			},
			run,
		)

		// A Parameter's Pattern is judged as the Constants it is written out
		// as, as a Pattern Declaration is.
		;[...writtenOutParameterPatterns(node.parameters), ...node.body].map(
			(bodyNode) => validateImplementationNode(bodyNode, node, run),
		)
	} finally {
		run.executingTopLevelIndex = enclosingIndex
		run.initialisingProperty = enclosingProperty
		run.waitingBodies.pop()
		run.witnessScopes.pop()
		run.writtenBounds.pop()
	}

	validateDefiniteReturn(node, position, run)

	return node
}

function writtenBoundOf(
	parameter: common.GenericUse & { constraint: string },
	run: ValidationRun,
): string {
	for (let index = run.writtenBounds.length - 1; index >= 0; index -= 1) {
		let written = run.writtenBounds[index].get(parameter.name)

		if (written !== undefined) {
			return written
		}
	}

	return displayProtocolName(parameter.constraint)
}

// A native Method has no body, so only its synthesized frame for defaults is
// checked.
function validateNativeShim(
	shim: common.typed.NativeShimNode,
	run: ValidationRun,
): void {
	let enclosingIndex = run.executingTopLevelIndex
	let enclosingProperty = run.initialisingProperty

	run.executingTopLevelIndex = null
	run.initialisingProperty = null
	run.witnessScopes.push(new Set())

	try {
		for (let defaultValue of parameterDefaults(shim.parameters)) {
			validateValue(defaultValue, run)
		}
	} finally {
		run.executingTopLevelIndex = enclosingIndex
		run.initialisingProperty = enclosingProperty
		run.witnessScopes.pop()
	}
}

function validateLookup(
	node: common.typed.LookupNode,
	run: ValidationRun,
): common.typed.LookupNode {
	validateExpression(node.base, run)
	checkPropertyIsBound(node, run)

	return node
}

// A static Property initialiser reading a Property of its own Namespace not
// yet bound. See "Use before declaration" in DEVELOPMENT.md.
function checkPropertyIsBound(
	node: common.typed.LookupNode,
	run: ValidationRun,
): void {
	if (
		run.initialisingProperty === null ||
		node.base.nodeType !== "Identifier" ||
		node.base.type.kind !== "Namespace" ||
		node.base.content !== run.initialisingProperty.namespaceName
	) {
		return
	}

	let declaration = run.initialisingProperty.unbound.get(node.member.content)

	if (declaration === undefined) {
		return
	}

	run.diagnostics.reportError(
		`Property '${run.initialisingProperty.namespaceName}.${node.member.content}' is read before it has a value`,
		node.member.position,
		{
			code: "use-before-declaration",
			labels: [
				primary(node.member.position, "this reads it"),
				secondary(declaration, "it is given its value here"),
			],
			notes: [
				"A static Property is given its value where it is written, in order, so one written above it has nothing to read yet.",
			],
			helps: ["Move this Declaration below the one it reads."],
		},
	)
}

// The one thing a name can be wrong about on its own is naming a Namespace
// before its Declaration.
function validateIdentifier(
	node: common.typed.IdentifierNode,
	run: ValidationRun,
): common.typed.IdentifierNode {
	if (node.type.kind === "Namespace") {
		checkNamespaceIsDeclared(
			node.content,
			node.position,
			"this names it",
			run,
		)
	}

	return node
}

// Whether a verdict about this Match means anything: neither its value nor a
// runtime Matcher is a hole, and the parser read it whole. See "Holes" in
// DEVELOPMENT.md.
function matchIsJudgeable(
	node: common.typed.MatchNode,
	run: ValidationRun,
): boolean {
	// The runtime Matchers, where a requirement naming an undeclared member
	// leaves its hole.
	let holes = node.handlers.map(runtimeMatcherOf).filter(typeContainsError)

	// A Pattern's hole leaves a Match over no Union, and no literal Match, to
	// its own refusal. A Case Matcher's hole does not.
	return (
		!typeContainsError(node.value.type) &&
		(holes.length === 0 ||
			(node.value.type.kind !== "Union" &&
				!isLiteralMatch(node) &&
				holes.some((hole) => hole.kind !== "Error"))) &&
		!partiallyRead(node.position, run)
	)
}

function validateMatch(
	node: common.typed.MatchNode,
	run: ValidationRun,
): common.typed.MatchNode {
	validateExpression(node.value, run)

	if (!matchIsJudgeable(node, run)) {
		// The Handlers' bodies are still walked.
		validateMatchHandlers(node, run)

		return node
	}

	if (node.handlers.some((handler) => checksBelowTop(handler.pattern))) {
		validatePatternTreeMatch(node, run)
	} else if (node.value.type.kind === "Union") {
		// Flattened, so a nested Union is discharged by Handlers for its
		// members. See "Match" in DEVELOPMENT.md.
		let memberTypes = flattenUnionMembers(node.value.type)
		let unhandledTypes = memberTypes.filter(
			(memberType) =>
				!node.handlers.some(
					(handler) =>
						isUnconditionalHandler(handler) &&
						matchesType(handler.matcher, memberType),
				),
		)

		if (unhandledTypes.length > 0) {
			reportMissingCases(
				node,
				memberTypes,
				unhandledTypes,
				run.readerSpelling,
				run.boundSpelling,
				run.diagnostics,
			)
		}

		judgeUnionClaims(node, node.value.type, run)
	} else if (isLiteralMatch(node)) {
		validateLiteralMatchShape(node, run)
	} else if (node.value.type.kind !== "Error") {
		run.diagnostics.reportError(
			"Match Expressions require a Union Type",
			node.value.position,
			{
				code: "match-on-non-union",
				labels: [
					primary(
						node.value.position,
						`this is ${withArticle(describeType(node.value.type))}`,
					),
				],
				notes: [
					"Matching a Type with only one possible shape has only one outcome.",
				],
				// The forms that ask about a value with one shape.
				helps: [
					"Ask about the value with an 'if', or choose between answers with a 'define'.",
				],
			},
		)
	}

	validateMatchHandlers(node, run)

	return node
}

// A Match some Matcher of which checks a value below its top, judged on the
// Pattern trees. A Union's members are still claimed as for any Match, so the
// erasure reports hold. See "Pattern trees" in DEVELOPMENT.md.
function validatePatternTreeMatch(
	node: common.typed.MatchNode,
	run: ValidationRun,
): void {
	// A hole was reported where it was left, and any verdict would guess.
	if (node.handlers.some((handler) => patternHoldsError(handler.pattern))) {
		return
	}

	let reported =
		node.value.type.kind === "Union"
			? judgeUnionClaims(node, node.value.type, run)
			: new Set<number>()
	let coverage = judgeCoverage(
		node.value.type,
		node.handlers.map((handler) => ({
			pattern: handler.pattern,
			guarded: handler.guard !== null,
		})),
	)

	if (coverage.missing.length > 0 || coverage.more) {
		reportMissingCombinations(
			node,
			coverage,
			run.readerSpelling,
			run.diagnostics,
		)
	}

	for (let index of coverage.unreachable) {
		let handler = node.handlers[index]!

		if (reported.has(index)) {
			continue
		}

		run.diagnostics.reportWarning(
			`This Case can never match`,
			handler.matcherPosition,
			{
				code: "unreachable-case",
				tags: ["unnecessary"],
				labels: [
					primary(
						handler.matcherPosition,
						"earlier Cases already answer for every value this one matches",
					),
				],
				notes: [
					"Cases are tried in order, and the first one that fits wins.",
				],
				helps: [
					"Remove this Case — the Cases above it already take every value it matches.",
				],
			},
		)
	}
}

// What `judgeUnionClaims` keeps about a Match's Union across its Handlers.
type UnionClaims = {
	memberTypes: Array<common.Type>
	// The index of the Handler that claimed each Union member.
	claimedBy: Array<number | null>
	// The members an erasure Warning was given for, one Warning each.
	reported: Set<number>
	runtimeMatchers: Array<common.Type>
}

// Which Handlers each member of a Union reaches, reporting a Handler none
// reaches, or one whose members earlier Handlers all claim. Answers the
// indices of the Handlers it reported. See "Match" in DEVELOPMENT.md.
function judgeUnionClaims(
	node: common.typed.MatchNode,
	subject: common.UnionType,
	run: ValidationRun,
): Set<number> {
	let memberTypes = flattenUnionMembers(subject)
	let dead = new Set<number>()
	let union: UnionClaims = {
		memberTypes,
		claimedBy: memberTypes.map(() => null),
		reported: new Set(),
		runtimeMatchers: node.handlers.map(runtimeMatcherOf),
	}
	let { claimedBy, runtimeMatchers } = union

	for (
		let handlerIndex = 0;
		handlerIndex < node.handlers.length;
		handlerIndex++
	) {
		let handler = node.handlers[handlerIndex]
		let runtimeMatcher = runtimeMatchers[handlerIndex]
		// A member no candidate declares may still be carried, since Records
		// are open, so the arm's reach is judged without it.
		let reach = withoutUndeclaredMembers(runtimeMatcher, memberTypes)
		// The members some value of which passes this Handler's test.
		// Overlap, since a narrowing test still runs for what passes it.
		let matchedMemberIndices: Array<number> = []

		for (
			let memberIndex = 0;
			memberIndex < memberTypes.length;
			memberIndex++
		) {
			if (overlapsAtRuntime(reach, memberTypes[memberIndex])) {
				matchedMemberIndices.push(memberIndex)
			}
		}

		if (matchedMemberIndices.length === 0) {
			dead.add(handlerIndex)
			// Tagged `unnecessary`, so editors grey out the dead Matcher.
			run.diagnostics.reportWarning(
				`This Case can never match`,
				handler.matcherPosition,
				{
					code: "unreachable-case",
					tags: ["unnecessary"],
					labels: [
						primary(
							handler.matcherPosition,
							handler.memberTypes === null
								? `${describeType(handler.matcher)} is not a member of the matched Union`
								: `no value of the matched Union passes ${describeType(runtimeMatcher)}`,
						),
						secondary(
							node.value.position,
							`this is ${withArticle(describeType(node.value.type))}`,
						),
					],
					// Removal is safe, since the Case overlaps no member. A
					// Matcher naming something the Union lacks may be misspelt.
					helps: [
						handler.memberTypes === null
							? `Remove this Case, or name a member of ${describeType(node.value.type)}.`
							: "Remove this Case — no value this Match can be given passes it.",
					],
				},
			)

			continue
		}

		let claims: Array<Claim> = []

		for (let memberIndex of matchedMemberIndices) {
			let claimingHandlerIndex = claimedBy[memberIndex]

			if (claimingHandlerIndex !== null) {
				claims.push({
					index: claimingHandlerIndex,
					handler: node.handlers[claimingHandlerIndex],
					matcher: runtimeMatchers[claimingHandlerIndex],
					member: memberTypes[memberIndex],
				})
			}
		}

		// Every Type this Handler could match is claimed, so it never runs.
		if (claims.length === matchedMemberIndices.length) {
			dead.add(handlerIndex)
			reportClaimedCase(node, handler, runtimeMatcher, claims, run)
		} else {
			reportErasedOverlap(
				node,
				handlerIndex,
				matchedMemberIndices,
				union,
				run,
			)

			if (claimsWhatItsTestAccepts(handler)) {
				for (let memberIndex of matchedMemberIndices) {
					if (
						claimedBy[memberIndex] === null &&
						acceptsAllAtRuntime(
							runtimeMatcher,
							memberTypes[memberIndex],
						)
					) {
						claimedBy[memberIndex] = handlerIndex
					}
				}
			}
		}
	}

	return dead
}

// A Handler every member of which earlier Handlers claimed.
function reportClaimedCase(
	node: common.typed.MatchNode,
	handler: MatchHandler,
	runtimeMatcher: common.Type,
	claims: Array<Claim>,
	run: ValidationRun,
): void {
	// Covered through erasure, the Program answers with the wrong value, so the
	// report is an Error.
	let { erased, labels, notes, helps } = claimedCaseReport(
		handler,
		runtimeMatcher,
		claims,
		// Two Generic Cases accept the same values in either order, so the Help
		// addresses the signature, as `undispatchable-method` does.
		(claimer) =>
			handler.matcher.kind === "GenericUse"
				? undispatchableHelps(
						[claimer.matcher, handler.matcher],
						node.value.nodeType === "Identifier"
							? node.value.content
							: null,
						(parameter) => writtenBoundOf(parameter, run),
					)
				: [
						`Write this Case above 'case ${spellType(claimer.matcher, run.readerSpelling)}', which can only ever be the last one.`,
					],
		(matcher) => spellType(matcher, run.readerSpelling),
	)

	if (erased) {
		run.diagnostics.reportError(
			`This Case can never match`,
			handler.matcherPosition,
			{
				code: "erased-case-conflict",
				labels,
				notes,
				helps,
			},
		)
	} else {
		// Tagged `unnecessary`: dead, not wrong.
		run.diagnostics.reportWarning(
			`This Case can never match`,
			handler.matcherPosition,
			{
				code: "unreachable-case",
				tags: ["unnecessary"],
				labels,
				notes,
				helps,
			},
		)
	}
}

// Validates every Handler's Guard, literals and body, whatever the verdict on
// the Match.
function validateMatchHandlers(
	node: common.typed.MatchNode,
	run: ValidationRun,
): void {
	for (let handler of node.handlers) {
		// A Guard is a Condition like any other.
		if (handler.guard !== null) {
			validateCondition(handler.guard, "A Case Guard", run)
		}

		// A Matcher's literals are Expressions too, such as `case 1/0`.
		for (let test of testsOf(handler)) {
			validateTestLiterals(test, run)
		}

		// A Handler is validated as a Function body, so its `<-` Statements
		// are checked against the Match's Type.
		let handlerContext: common.typed.FunctionDefinitionNode = {
			nodeType: "FunctionDefinition",
			generics: [],
			parameters: [],
			body: handler.body,
			returnType: node.type,
			inferredReturnType: null,
			parameterListPosition: node.position,
			headPosition: node.position,
		}

		for (let bodyNode of handler.body) {
			validateImplementationNode(bodyNode, handlerContext, run)
		}

		validateDefiniteReturn(handlerContext, node.position, run)
	}
}

// Validates both halves of every arm. The validator recurs by hand, so an arm
// not visited here is not validated at all.
function validateDefine(
	node: common.typed.DefineNode,
	run: ValidationRun,
): common.typed.DefineNode {
	reportCaselessDefine(node, run)

	for (let arm of node.arms) {
		checkDefineAnswer(node, arm.value, run)

		// An arm's Condition must be a Boolean, as an `if`'s must.
		validateCondition(arm.condition, "A Define Condition", run)
	}

	checkDefineAnswer(node, node.otherwise.value, run)

	return node
}

// A `define` whose only arm is the `otherwise` one asks nothing. A Warning
// tagged `unnecessary`, since a ladder being written has this shape.
function reportCaselessDefine(
	node: common.typed.DefineNode,
	run: ValidationRun,
): void {
	// Silent where the parser dropped the arms. See `partiallyRead`.
	if (node.arms.length > 0 || partiallyRead(node.position, run)) {
		return
	}

	run.diagnostics.reportWarning("This 'define' has no cases", node.position, {
		code: "define-without-cases",
		labels: [primary(node.position, "nothing here is decided by cases")],
		tags: ["unnecessary"],
		notes: [
			"A 'define' answers with the value of the first arm whose Condition holds — and the 'otherwise' arm is the one that holds when none of them did.",
		],
		helps: [
			"Write the 'otherwise' value on its own, or add the arms this 'define' was going to ask.",
		],
	})
}

// Every arm is held to the `define`'s answer Type, and reported at its value
// with the code a `<-` gets. An arm is a value, so it is validated as one
// here.
function checkDefineAnswer(
	node: common.typed.DefineNode,
	value: common.typed.ExpressionNode,
	run: ValidationRun,
): void {
	validateValue(value, run)

	let measured = measuredValue(value)

	if (
		fitsExpectedType(node.type, measured, node.declared ? node.type : null)
	) {
		return
	}

	let evidence = refinementEvidence(node.type, measured)
	let undecided = undecidedSlotEvidence(node.type, measured.type, null)
	let record = recordMismatchEvidence(node.type, measured.type, measured, {
		subject: "the Type this 'define' has",
	})

	run.diagnostics.reportError(
		"This arm does not answer with the Type this 'define' has",
		record.lead?.position ?? value.position,
		{
			code: "return-type-mismatch",
			labels: [
				record.lead ??
					primary(
						value.position,
						`this is ${withArticle(describeType(measured.type))}`,
					),
				...record.labels,
				...evidence.labels,
			],
			notes: [
				`This 'define' answers ${describeType(node.type)}.`,
				...record.notes,
				...evidence.notes,
				...undecided.notes,
			],
			helps: [
				...asynchronyHelps(
					node.type,
					measured.type,
					bodyCanWait(run),
					completionBarrier(run),
				),
				...record.helps,
				...evidence.helps,
				...undecided.helps,
			],
			data:
				asynchronyData(node.type, measured.type, bodyCanWait(run)) ??
				record.data,
		},
	)
}

// A Case whose values an earlier Case takes through erasure: a Case of
// another application, or an empty container. One Diagnostic per Handler.
// See "Runtime overlap" in DEVELOPMENT.md.
function reportErasedOverlap(
	node: common.typed.MatchNode,
	handlerIndex: number,
	matchedMemberIndices: Array<number>,
	union: UnionClaims,
	run: ValidationRun,
): void {
	let { memberTypes, runtimeMatchers, claimedBy, reported } = union
	let handler = node.handlers[handlerIndex]
	// A Case taking every value of the matched Type binds no member in place
	// of the Cases. A crossing inside a member is not its to report.
	let reports = acceptsAllAtRuntime(
		runtimeMatchers[handlerIndex],
		node.value.type,
	)
		? [reportApplicationOverlap]
		: [reportApplicationOverlap, reportNestedApplicationOverlap]

	for (let earlierIndex = 0; earlierIndex < handlerIndex; earlierIndex++) {
		let earlierHandler = node.handlers[earlierIndex]
		let earlierMatcher = runtimeMatchers[earlierIndex]

		if (!claimsWhatItsTestAccepts(earlierHandler)) {
			continue
		}

		// A member a Handler before `earlierHandler` claimed never reaches it,
		// and one an earlier Case was told about is not told about again.
		let reaching = matchedMemberIndices.filter(
			(memberIndex) =>
				!reported.has(memberIndex) &&
				(claimedBy[memberIndex] ?? earlierIndex) >= earlierIndex,
		)

		let reachingTypes = reaching.map(
			(memberIndex) => memberTypes[memberIndex],
		)

		for (let report of reports) {
			let crossed = report(
				{ handler, matcher: runtimeMatchers[handlerIndex] },
				{ handler: earlierHandler, matcher: earlierMatcher },
				reachingTypes,
				memberTypes,
				run.readerSpelling,
				run.diagnostics,
			)

			if (crossed.length > 0) {
				for (let memberType of crossed) {
					reported.add(memberTypes.indexOf(memberType))
				}

				return
			}
		}

		for (let memberIndex of reaching) {
			let memberType = memberTypes[memberIndex]

			let crossover =
				acceptsAllAtRuntime(earlierMatcher, memberType) ||
				!overlapsAtRuntime(earlierMatcher, memberType)
					? null
					: emptyCrossover(
							earlierMatcher,
							memberType,
							runtimeMatchers[handlerIndex],
						)

			if (crossover !== null) {
				reportEmptyContainerOverlap(
					handler,
					earlierHandler,
					memberType,
					crossover,
					run.diagnostics,
				)
				reported.add(memberIndex)

				return
			}
		}
	}
}

// A Match on an Integer or a String whose Cases name values.
// See "Literal Matches" in DEVELOPMENT.md.
function isLiteralMatch(node: common.typed.MatchNode): boolean {
	let scrutinee = eraseRefinements(node.value.type)

	return (
		(scrutinee.kind === "Integer" || scrutinee.kind === "String") &&
		node.handlers.some((handler) =>
			testsOf(handler).some((test) => test.literal !== null),
		)
	)
}

// One Diagnostic per misplaced Case, and one for a missing last Case.
function validateLiteralMatchShape(
	node: common.typed.MatchNode,
	run: ValidationRun,
): void {
	let scrutinee = eraseRefinements(node.value.type)
	let matchedValue = () =>
		secondary(
			node.value.position,
			`this is ${withArticle(describeType(node.value.type))}`,
		)
	let takesValuesApart = `A Match on ${withArticle(describeType(scrutinee))} takes the VALUE apart: every Case names a value, and the last one answers for every value the Cases above it did not name.`
	let lastIndex = node.handlers.length - 1
	let last = node.handlers[lastIndex]
	// Asked once, for the Help and the final check alike.
	let endsInACaseForTheRest =
		last !== undefined &&
		isUnconditionalHandler(last) &&
		acceptsAllAtRuntime(last.matcher, node.value.type)

	for (let index = 0; index < lastIndex; index++) {
		let handler = node.handlers[index]

		if (!namesOnlyValues(handler)) {
			run.diagnostics.reportError(
				"This Case does not name a value",
				handler.matcherPosition,
				{
					code: "literal-match-shape",
					labels: [
						primary(
							handler.matcherPosition,
							"only a written value can stand here",
						),
						matchedValue(),
					],
					notes: [takesValuesApart],
					// Moving it to the end helps only where no last Case exists.
					helps: [
						endsInACaseForTheRest
							? "Write the value this Case is about, or remove it — the last Case already answers for every value the Cases above it do not name."
							: "Write the value this Case is about, or move it to the end, where it answers for every value the Cases above it do not name.",
					],
				},
			)

			continue
		}

		if (handler.guard !== null) {
			run.diagnostics.reportError(
				"This Case names a value and can still decline it",
				handler.matcherPosition,
				{
					code: "literal-match-shape",
					labels: [
						primary(
							handler.guard.position,
							"this decides after the value already matched",
						),
						secondary(
							handler.matcherPosition,
							"this Case names the value",
						),
					],
					notes: [
						takesValuesApart,
						"So the last Case is reached only by a value none of the Cases above named — and a Guard would let one of them through, which makes that untrue.",
					],
					helps: [
						"Take the Guard off, and ask its question inside the Handler with an 'if'.",
					],
				},
			)

			continue
		}

		// A Case naming a value of another Type is a comparison that is never
		// true.
		for (let { literal, matcherPosition } of testsOf(handler)) {
			if (literal === null || matchesType(scrutinee, literal.type)) {
				continue
			}

			run.diagnostics.reportError(
				"This Case names a value the Match can never be given",
				matcherPosition,
				{
					code: "literal-match-shape",
					labels: [
						primary(
							matcherPosition,
							`this is ${withArticle(describeType(literal.type))}`,
						),
						matchedValue(),
					],
					notes: [
						"A Case of such a Match is compared to the matched value, and a comparison across Types can never be true.",
					],
					// Removal is always safe, since the Case is never true.
					helps: [
						`Name ${withArticle(describeType(scrutinee))}, or remove this Case.`,
					],
				},
			)
		}
	}

	// A `case _`, or a Case naming the matched Type, ends a Match on values.
	if (last === undefined || endsInACaseForTheRest) {
		return
	}

	run.diagnostics.reportError(
		"This Match has no Case for the rest of the values",
		node.position,
		{
			code: "literal-match-shape",
			labels: [finalHandlerLabel(last), matchedValue()],
			notes: [
				takesValuesApart,
				`There are more values of ${describeType(scrutinee)} than a Match can write down, so the last Case is what makes it answer for all of them.`,
			],
			helps: [
				"Add a 'case _' below, for every value the Cases above miss.",
			],
		},
	)
}

// Why the last Handler does not end a Match on values, underlining the part
// that decides.
function finalHandlerLabel(handler: MatchHandler): common.DiagnosticLabel {
	let tests = testsOf(handler)

	if (
		tests.some(
			(test) => test.literal !== null || test.memberLiterals !== null,
		)
	) {
		return primary(
			handler.matcherPosition,
			"this Case names a value, not the rest of them",
		)
	}

	if (tests.some((test) => test.listLengths !== null)) {
		return primary(
			handler.matcherPosition,
			"this Case asks for a number of items, so it can decline a List",
		)
	}

	if (tests.some((test) => test.memberTypes !== null)) {
		return primary(
			handler.matcherPosition,
			"this Case asks something of the payload, so it can decline one",
		)
	}

	if (handler.guard !== null) {
		return primary(
			handler.guard.position,
			"this decides after the value already matched",
		)
	}

	return primary(
		handler.matcherPosition,
		"this Case does not accept every value that reaches it",
	)
}

// The question a Handler's emitted test asks, as one Type: the Matcher with
// its payload requirements grafted on, joined across its alternatives.
function runtimeMatcherOf(handler: MatchHandler): common.Type {
	if (handler.alternatives !== undefined) {
		return buildUnion(handler.alternatives.map(runtimeMatcherOfTest))
	}

	return runtimeMatcherOfTest(handler)
}

function runtimeMatcherOfTest(test: HandlerTest): common.Type {
	if (test.memberTypes === null) {
		return test.matcher
	}

	let matcher = test.matcher

	for (let [path, requiredType] of Object.entries(test.memberTypes)) {
		matcher = graftRequirement(matcher, path.split("."), requiredType)
	}

	return matcher
}

function graftRequirement(
	type: common.Type,
	path: Array<string>,
	requiredType: common.Type,
): common.Type {
	let step = path[0]

	if (step === undefined) {
		return requiredType
	}

	if (type.kind !== "Record" && type.kind !== "Case") {
		return type
	}

	let members = {
		...type.members,
		[step]: graftRequirement(
			Object.hasOwn(type.members, step)
				? type.members[step]!
				: { kind: "Unknown" },
			path.slice(1),
			requiredType,
		),
	}

	// A grafted Record drops its Alias name, since its shape is no longer the
	// Alias's and it is printed. A Case keeps its name, which the tag asks.
	return type.kind === "Record"
		? { kind: "Record", members }
		: { ...type, members }
}

// The payload is checked here rather than in the enricher, since the Case's
// Type resolves either way and a wrong payload stays one Diagnostic.
function validateCaseValue(
	node: common.typed.CaseValueNode,
	run: ValidationRun,
): common.typed.CaseValueNode {
	if (node.value !== null) {
		validateValue(node.value, run)
	}

	if (node.type.kind !== "Case") {
		return node
	}

	// A hole in the Case's members or the payload stands every check down.
	if (
		typeContainsError(node.type) ||
		(node.value !== null && typeContainsError(node.value.type))
	) {
		return node
	}

	let payloadType: common.RecordType = {
		kind: "Record",
		members: node.type.members,
	}

	if (Object.keys(node.type.members).length === 0) {
		if (node.value !== null) {
			run.diagnostics.reportError(
				`Case '#${node.type.name}' does not carry a payload`,
				node.value.position,
				{
					code: "unexpected-payload",
					labels: [primary(node.value.position, "nothing goes here")],
					helps: [`Write '#${node.type.name}' on its own.`],
				},
			)
		}
	} else if (node.value === null) {
		run.diagnostics.reportError(
			`Case '#${node.type.name}' requires a payload`,
			node.position,
			{
				code: "missing-payload",
				labels: [primary(node.position, "no payload was given")],
				notes: [
					`'#${node.type.name}' carries ${withArticle(describeType(payloadType))}.`,
				],
				// A bare `#Case` always spells a unit Case, so a fully defaulted
				// payload is written `({})`. Otherwise the Help spells the shape.
				helps:
					node.type.payloadDefault?.members.length ===
					Object.keys(node.type.members).length
						? [
								`Its default fills every member in — write '#${node.type.name}({})'.`,
							]
						: [
								`Write the payload, filling each member in: '#${node.type.name}({ ${Object.keys(
									node.type.members,
								)
									.map((member) => `${member} = …`)
									.join(", ")} })'.`,
							],
			},
		)
	} else if (
		reportUnmergedPayloadPathKey(payloadType, node.type, node.value, run)
	) {
		// Reported already, at the path key the default does not reach.
	} else if (casePayloadIsPartial(node.type, node.value)) {
		let missing = missingRecordMembers(
			payloadType,
			node.type.payloadDefault!.members,
			casePayloadType(node.type, node.value) as common.RecordType,
		)

		if (missing.length > 0) {
			reportIncompleteCasePayload(node.type, missing, node.value, run)
		}
	} else if (
		!matchesType(payloadType, casePayloadType(node.type, node.value)) ||
		payloadNamesUndeclared(node.type, node.value)
	) {
		// An undecided Type Argument can be what refuses the payload.
		let undecided = undecidedSlotEvidence(
			payloadType,
			casePayloadType(node.type, node.value),
			null,
		)
		// The payload shape is named after its Case, and the members its default
		// fills in are not missing.
		let record = recordMismatchEvidence(
			payloadType,
			casePayloadType(node.type, node.value),
			node.value,
			{
				filled: node.type.payloadDefault?.members,
				subject: `'#${node.type.name}'`,
			},
		)

		run.diagnostics.reportError(
			`This payload does not fit Case '#${node.type.name}'`,
			record.lead?.position ?? node.value.position,
			{
				code: "payload-type-mismatch",
				labels: [
					record.lead ??
						primary(
							node.value.position,
							`this is ${withArticle(describeType(measuredValue(node.value).type))}`,
						),
					...record.labels,
				],
				notes: [
					`'#${node.type.name}' carries ${withArticle(describeType(payloadType))}.`,
					...record.notes,
					...undecided.notes,
				],
				helps: [
					...record.helps,
					// The shorthand hint, only for a multi-member Case whose
					// payload is not a Record it wrote, nor one a Help mends.
					...(Object.keys(node.type.members).length > 1 &&
					record.helps.length === 0 &&
					!payloadWritesTheCasesRecord(node.type, node.value)
						? [
								"The one-member shorthand '#Case(value)' only applies to single-member Cases.",
							]
						: []),
					...undecided.helps,
				],
				data: record.data,
			},
		)
	}

	return node
}

// A Record Literal payload for a Case with a payload default is measured as a
// partial. A payload value may carry more than its Type names, so it is held
// to the whole payload, as a Record Argument value is.
function casePayloadIsPartial(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode,
): boolean {
	return (
		caseType.payloadDefault !== undefined &&
		value.nodeType === "RecordValue" &&
		value.type.kind === "Record" &&
		isPartialOf(
			{ kind: "Record", members: caseType.members },
			casePayloadType(caseType, value) as common.RecordType,
		)
	)
}

// The payload's Type once the default fills in what a path key reaches, or
// its own Type where it wrote no path key. A written member carries its own
// evidence for a refinement, binding no Type Parameter: an enclosing
// Function's own are fixed. A Function refused as a value is a hole.
function casePayloadType(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode,
): common.Type {
	let payload: common.RecordType = {
		kind: "Record",
		members: caseType.members,
	}
	let written =
		admittedMergeValue(payload, value, unboxedAdmission, false) ?? value

	return refusedFunctionsAsHoles(
		mergedRecordType(payload, caseType.payloadDefault?.nesting, written) ??
			written.type,
	)
}

function reportIncompleteCasePayload(
	caseType: common.CaseType,
	missing: Array<string>,
	value: common.typed.ExpressionNode,
	run: ValidationRun,
): void {
	let filled = caseType.payloadDefault?.members ?? []

	run.diagnostics.reportError(
		`This payload is missing ${countOf(missing.length, "member")} the default does not fill in`,
		value.position,
		{
			code: "incomplete-record-argument",
			labels: [
				primary(
					value.position,
					`${quotedNames(missing)} not written here`,
				),
			],
			notes: [
				`'#${caseType.name}' carries ${withArticle(describeType({ kind: "Record", members: caseType.members }))}.`,
				filled.length === 0
					? "Its default fills in nothing; every member must be written."
					: `Its default fills in ${quotedNames(filled)}; every other member must be written.`,
			],
			helps: [`Write ${quotedNames(missing)} into this payload.`],
			// The data an incomplete Record Argument carries.
			data: { kind: "missing-members", names: missing },
		},
	)
}

function validateFunctionValue(
	node: common.typed.FunctionValueNode,
	run: ValidationRun,
): common.typed.FunctionValueNode {
	validateFunctionDefinition(node.value, node.position, run)

	return node
}

function validateRationalValue(
	node: common.typed.RationalValueNode,
	run: ValidationRun,
): common.typed.RationalValueNode {
	if (BigInt(node.denominator) === 0n) {
		run.diagnostics.reportError(
			"A Rational can not have a denominator of zero",
			node.position,
			{
				code: "zero-denominator",
				labels: [primary(node.position, "this divides by zero")],
			},
		)
	}

	return node
}

// Each member is walked as an Expression. The Record's shape is the
// enricher's business.
function validateRecordValue(
	node: common.typed.RecordValueNode,
	run: ValidationRun,
): common.typed.RecordValueNode {
	for (let member of Object.values(node.members)) {
		validateValue(member, run)
	}

	return node
}

function validateListValue(
	node: common.typed.ListValueNode,
	run: ValidationRun,
): common.typed.ListValueNode {
	for (let value of node.values) {
		validateValue(value, run)
	}

	return node
}

// Both halves of every entry, held to what a List's items are.
function validateDictionaryValue(
	node: common.typed.DictionaryValueNode,
	run: ValidationRun,
): common.typed.DictionaryValueNode {
	for (let entry of node.entries) {
		validateValue(entry.key, run)
		validateValue(entry.value, run)
	}

	return node
}

// Each hole is a value. Any other Function value in a hole is refused by the
// enricher as not Printable.
function validateInterpolatedStringValue(
	node: common.typed.InterpolatedStringValueNode,
	run: ValidationRun,
): common.typed.InterpolatedStringValueNode {
	for (let segment of node.segments) {
		if (segment.kind === "expression") {
			validateValue(segment.expression, run)
		}
	}

	return node
}

// Both sides are walked as Expressions. Whether the shapes combine is the
// enricher's business.
function validateCombination(
	node: common.typed.CombinationNode,
	run: ValidationRun,
): common.typed.CombinationNode {
	validateExpression(node.lhs, run)
	validateExpression(node.rhs, run)

	return node
}

// #endregion

// #region Statements

// The assertions are excluded from the parameter Type, since
// `validateImplementationNode` routes them to `validateAssertion`.
function validateStatement(
	node: Exclude<
		common.typed.StatementNode,
		| common.typed.ExpectStatementNode
		| common.typed.RequireStatementNode
		| common.typed.RefutableConstantStatementNode
	>,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.StatementNode {
	switch (node.nodeType) {
		case "ConstantDeclarationStatement":
			return validateConstantDeclarationStatement(node, run)
		case "VariableDeclarationStatement":
			return validateVariableDeclarationStatement(node, run)
		case "PatternDeclarationStatement":
			return validatePatternDeclarationStatement(node, run)
		case "VariableAssignmentStatement":
			return validateVariableAssignmentStatement(node, run)
		case "TypeAliasStatement":
			return validateTypeAliasStatement(node, run)
		case "ChoiceDeclarationStatement":
			return validateChoiceDeclarationStatement(node, run)
		case "ProtocolDeclarationStatement":
			return validateProtocolDeclarationStatement(node, run)
		case "NamespaceDefinitionStatement":
			return validateNamespaceDefinitionStatement(node, run)
		case "IfElseStatement":
			return validateIfElseStatementNode(
				node,
				currentFunctionContext,
				run,
			)
		case "IfStatement":
			return validateIfStatement(node, currentFunctionContext, run)
		case "ReturnStatement":
			return validateReturnStatement(node, currentFunctionContext, run)
		case "FunctionStatement":
			return validateFunctionStatement(node, run)
	}
}

// Only an admitted predicate is kept on the node. It is asked of a value, not
// run where it is written, so like a body it may name a Namespace declared
// below it.
function validateTypeAliasStatement(
	node: common.typed.TypeAliasStatementNode,
	run: ValidationRun,
): common.typed.TypeAliasStatementNode {
	let enclosingIndex = run.executingTopLevelIndex

	run.executingTopLevelIndex = null

	try {
		if (node.predicate !== null) {
			validateExpression(node.predicate, run)
		}
	} finally {
		run.executingTopLevelIndex = enclosingIndex
	}

	return node
}

function validateConstantDeclarationStatement(
	node: common.typed.ConstantDeclarationStatementNode,
	run: ValidationRun,
): common.typed.ConstantDeclarationStatementNode {
	if (node.declaredType !== null) {
		if (!fitsExpectedType(node.declaredType, node.value)) {
			reportDeclarationMismatch(
				"Constant",
				node.synthesized === "subject" ? null : node.name.content,
				node.declaredType,
				measuredValue(node.value),
				run,
			)
		}
	}

	validateValue(node.value, run)
	rememberRefusedValue(run.refusedValues, node.name.content, node.value.type)

	return node
}

function validateVariableDeclarationStatement(
	node: common.typed.VariableDeclarationStatementNode,
	run: ValidationRun,
): common.typed.VariableDeclarationStatementNode {
	if (node.declaredType !== null) {
		if (!fitsExpectedType(node.declaredType, node.value)) {
			reportDeclarationMismatch(
				"Variable",
				node.name.content,
				node.declaredType,
				measuredValue(node.value),
				run,
			)
		}
	}

	validateValue(node.value, run)
	rememberRefusedValue(run.refusedValues, node.name.content, node.value.type)

	return node
}

// The value is judged against the annotation as the Pattern's. Each binding is
// judged as the Declaration the Simplifier writes it out as. So a binding read
// off a value holding a refused Function stands down like any other read.
function validatePatternDeclarationStatement(
	node: common.typed.PatternDeclarationStatementNode,
	run: ValidationRun,
): common.typed.PatternDeclarationStatementNode {
	if (
		node.declaredType !== null &&
		!fitsExpectedType(node.declaredType, node.value)
	) {
		reportDeclarationMismatch(
			"Constant",
			null,
			node.declaredType,
			measuredValue(node.value),
			run,
		)
	}

	validateValue(node.value, run)

	let [base, ...bindings] = writtenOutPattern(node)

	rememberRefusedValue(run.refusedValues, base.name.content, node.value.type)

	for (let binding of bindings) {
		if (binding.nodeType === "ConstantDeclarationStatement") {
			validateConstantDeclarationStatement(binding, run)
		} else {
			validateVariableDeclarationStatement(binding, run)
		}
	}

	return node
}

// A Type Annotation has no Position, so the declared Type is a Note and the
// value gets the arrow. `name` is null for a Pattern Declaration's value or a
// `require` subject, and the report names the Pattern.
function reportDeclarationMismatch(
	kind: "Constant" | "Variable" | "Property",
	name: string | null,
	declaredType: common.Type,
	value: common.typed.ExpressionNode,
	run: ValidationRun,
): void {
	let evidence = refinementEvidence(declaredType, value)
	let subject = name === null ? "the Pattern" : `${kind} '${name}'`
	let record = recordMismatchEvidence(declaredType, value.type, value, {
		subject: "the declared Type",
	})

	run.diagnostics.reportError(
		`This value does not fit the declared Type of ${subject}`,
		record.lead?.position ?? value.position,
		{
			code: "assignment-type-mismatch",
			labels: [
				record.lead ??
					primary(
						value.position,
						`this is ${withArticle(describeType(value.type))}`,
					),
				...record.labels,
				...evidence.labels,
			],
			notes: [
				`${name === null ? "The Pattern" : `'${name}'`} is declared as ${describeType(declaredType)}.`,
				...record.notes,
				...evidence.notes,
			],
			helps: [
				...asynchronyHelps(
					declaredType,
					value.type,
					bodyCanWait(run),
					completionBarrier(run),
				),
				...record.helps,
				...evidence.helps,
			],
			data:
				asynchronyData(declaredType, value.type, bodyCanWait(run)) ??
				record.data,
		},
	)
}

function validateVariableAssignmentStatement(
	node: common.typed.VariableAssignmentStatementNode,
	run: ValidationRun,
): common.typed.VariableAssignmentStatementNode {
	let assigned = measuredValue(node.value)

	if (node.refused !== true && !fitsExpectedType(node.name.type, assigned)) {
		let declaredType = describeType(node.name.type)
		let evidence = refinementEvidence(node.name.type, assigned)
		// A Variable declared from an empty Literal can be undecided, as in
		// `List<Unknown>`, which the report explains.
		let undecided = undecidedSlotEvidence(
			node.name.type,
			assigned.type,
			node.name.content,
		)

		let record = recordMismatchEvidence(
			node.name.type,
			assigned.type,
			assigned,
			{ subject: `Variable '${node.name.content}'` },
		)

		run.diagnostics.reportError(
			`This value does not fit Variable '${node.name.content}'`,
			record.lead?.position ?? assigned.position,
			{
				code: "assignment-type-mismatch",
				labels: [
					record.lead ??
						primary(
							assigned.position,
							`this is ${withArticle(describeType(assigned.type))}`,
						),
					...record.labels,
					// Null for a builtin, which has no Essence source.
					...(node.declarationPosition === null
						? []
						: [
								secondary(
									node.declarationPosition,
									`declared as ${declaredType} here`,
								),
							]),
				],
				notes: [
					...(node.declarationPosition === null
						? [
								`'${node.name.content}' is declared as ${declaredType}.`,
							]
						: []),
					...record.notes,
					...undecided.notes,
					...evidence.notes,
				],
				helps: [
					...asynchronyHelps(
						node.name.type,
						assigned.type,
						bodyCanWait(run),
						completionBarrier(run),
					),
					...record.helps,
					...undecided.helps,
					...evidence.helps,
				],
				data:
					asynchronyData(
						node.name.type,
						assigned.type,
						bodyCanWait(run),
					) ?? record.data,
			},
		)
	}

	validateValue(node.value, run)

	return node
}

// A Method whose every returning path returns a direct call to itself has no
// base case and never returns. A call that only might recurse is not judged.
type MethodIdentity = {
	namespaceName: string
	methodName: string
	// Null for a non-overloaded Method. A call to a sibling Overload is not
	// self-recursion.
	overloadIndex: number | null
}

// The returns at the body's own level, through `if` and `else`. A `match`
// Case or a nested literal may resolve `@::method()` to another Method.
function collectTopLevelReturns(
	body: Array<common.typed.ImplementationNode>,
): Array<common.typed.ReturnStatementNode> {
	let returns: Array<common.typed.ReturnStatementNode> = []

	for (let node of body) {
		if (node.nodeType === "ReturnStatement") {
			returns.push(node)
		} else if (node.nodeType === "IfStatement") {
			returns.push(...collectTopLevelReturns(node.body))
		} else if (node.nodeType === "IfElseStatement") {
			returns.push(...collectTopLevelReturns(node.trueBody))
			returns.push(...collectTopLevelReturns(node.falseBody))
		}
	}

	return returns
}

function isDirectSelfCall(
	expression: common.typed.ExpressionNode,
	identity: MethodIdentity,
): boolean {
	return (
		expression.nodeType === "MethodInvocation" &&
		expression.base.nodeType === "Self" &&
		expression.member.name === identity.methodName &&
		expression.namespace.name === identity.namespaceName &&
		expression.overloadedMethodIndex === identity.overloadIndex
	)
}

function checkInfiniteRecursion(
	name: common.typed.IdentifierNode,
	definition: common.typed.FunctionDefinitionNode,
	position: common.Position,
	identity: MethodIdentity,
	run: ValidationRun,
): void {
	let returns = collectTopLevelReturns(definition.body)

	// Silent without returns of its own, or where the parser dropped part of
	// the Method, which may have been the base case.
	if (returns.length === 0 || partiallyRead(position, run)) {
		return
	}

	let selfCalls = returns.filter((returnNode) =>
		isDirectSelfCall(returnNode.expression, identity),
	)

	if (selfCalls.length !== returns.length) {
		return
	}

	run.diagnostics.reportError(
		"This Method calls itself on every path, so it can never return",
		name.position,
		{
			code: "infinite-recursion",
			labels: [
				primary(name.position, "this Method"),
				...selfCalls.map((returnNode) =>
					secondary(
						returnNode.expression.position,
						"returns a call to the same Method",
					),
				),
			],
			notes: [
				"Every returning path hands back another call to it, so there is no base case to stop the recursion.",
			],
			helps: [
				"Give it a path that returns without calling itself — a 'match' Case that dispatches to a different Method, or a guard that answers a base value.",
			],
		},
	)
}

// A Choice's only Expressions are its payload defaults, held to what every
// Expression is.
function validateChoiceDeclarationStatement(
	node: common.typed.ChoiceDeclarationStatementNode,
	run: ValidationRun,
): common.typed.ChoiceDeclarationStatementNode {
	for (let defaultValue of caseDefaults(node.cases)) {
		validateValue(defaultValue, run)
	}

	return node
}

// A Protocol's provided Methods are held to what a Namespace's Methods are.
function validateProtocolDeclarationStatement(
	node: common.typed.ProtocolDeclarationStatementNode,
	run: ValidationRun,
): common.typed.ProtocolDeclarationStatementNode {
	for (let methodName in node.methods) {
		let method = node.methods[methodName]

		if (
			method.nodeType !== "SimpleMethod" &&
			method.nodeType !== "StaticMethod"
		) {
			continue
		}

		validateFunctionDefinition(
			method.method.value,
			method.method.position,
			run,
		)
		checkInfiniteRecursion(
			method.name,
			method.method.value,
			method.method.position,
			{
				namespaceName: node.name.content,
				methodName: method.name.content,
				overloadIndex: null,
			},
			run,
		)
	}

	return node
}

function validateNamespaceDefinitionStatement(
	node: common.typed.NamespaceDefinitionStatementNode,
	run: ValidationRun,
): common.typed.NamespaceDefinitionStatementNode {
	// A static Property's initialiser is held to what a Constant's value is.
	// Walked in written order, so `unbound` shrinks as each is passed.
	// See "Use before declaration" in DEVELOPMENT.md.
	let unbound = new Map(
		Object.entries(node.properties).map(([name, property]) => [
			name,
			property.name.position,
		]),
	)

	for (let propertyName in node.properties) {
		let property = node.properties[propertyName]
		let qualifiedName = `${node.name.content}.${property.name.content}`

		if (!fitsExpectedType(property.type, property.value)) {
			reportDeclarationMismatch(
				"Property",
				qualifiedName,
				property.type,
				measuredValue(property.value),
				run,
			)
		}

		run.initialisingProperty = { namespaceName: node.name.content, unbound }

		try {
			validateValue(property.value, run)
			rememberRefusedValue(
				run.refusedValues,
				qualifiedName,
				property.value.type,
			)
		} finally {
			run.initialisingProperty = null
		}

		unbound.delete(propertyName)
	}

	for (let methodName in node.methods) {
		let method = node.methods[methodName]

		if (
			method.nodeType === "SimpleMethod" ||
			method.nodeType === "StaticMethod"
		) {
			validateFunctionDefinition(
				method.method.value,
				method.method.position,
				run,
			)
			checkInfiniteRecursion(
				method.name,
				method.method.value,
				method.method.position,
				{
					namespaceName: node.name.content,
					methodName: method.name.content,
					overloadIndex: null,
				},
				run,
			)
		} else {
			for (let index = 0; index < method.methods.length; index++) {
				let overloadedMethod = method.methods[index]

				validateFunctionDefinition(
					overloadedMethod.value,
					overloadedMethod.position,
					run,
				)
				checkInfiniteRecursion(
					method.name,
					overloadedMethod.value,
					overloadedMethod.position,
					{
						namespaceName: node.name.content,
						methodName: method.name.content,
						overloadIndex: method.overloadIndices[index],
					},
					run,
				)
			}
		}
	}

	for (let shim of node.nativeShims) {
		validateNativeShim(shim, run)
	}

	return node
}

function validateIfElseStatementNode(
	node: common.typed.IfElseStatementNode,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.IfElseStatementNode {
	validateCondition(node.condition, "An If Condition", run)

	node.trueBody.map((node) =>
		validateImplementationNode(node, currentFunctionContext, run),
	)
	node.falseBody.map((node) =>
		validateImplementationNode(node, currentFunctionContext, run),
	)

	return node
}

function validateIfStatement(
	node: common.typed.IfStatementNode,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.IfStatementNode {
	validateCondition(node.condition, "An If Condition", run)

	node.body.map((node) =>
		validateImplementationNode(node, currentFunctionContext, run),
	)

	return node
}

// Whether a head was abandoned after `topLevelStatementFloor` and at or
// before `line`. See "Top-level returns" in DEVELOPMENT.md.
function aHeadWasAbandonedAbove(line: number, run: ValidationRun): boolean {
	for (let headLine of run.abandonedHeadLines) {
		if (headLine > run.topLevelStatementFloor && headLine <= line) {
			return true
		}
	}

	return false
}

function validateReturnStatement(
	node: common.typed.ReturnStatementNode,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.ReturnStatementNode {
	if (currentFunctionContext === null) {
		// Silent where the parser could have dropped the body this `<-`
		// belongs in. See "Top-level returns" in DEVELOPMENT.md.
		if (
			!partiallyRead(node.position, run) &&
			!aHeadWasAbandonedAbove(node.position.start.line, run)
		) {
			run.diagnostics.reportError(
				"There is nothing here to return from",
				node.position,
				{
					code: "top-level-return",
					labels: [
						primary(node.position, "this is outside any Function"),
					],
					// A top-level `<-` is a value to keep or a body without a head.
					helps: [
						"Drop the '<-' and hold the value in a 'constant'.",
						"Or move the Statement into a Function, which is the only thing a '<-' answers for.",
					],
				},
			)
		}
	} else if (
		!fitsExpectedType(
			returnedTypeOf(
				currentFunctionContext.returnType,
				currentFunctionContext.completing === true,
			),
			node.expression,
			declaredReturnType(currentFunctionContext),
		)
	) {
		let returned = measuredValue(node.expression)
		// A completing body's `<-` is held to the inner Type of its declared
		// `Future<T>`, which the emission wraps.
		let expected = returnedTypeOf(
			currentFunctionContext.returnType,
			currentFunctionContext.completing === true,
		)
		let evidence = refinementEvidence(expected, returned)
		// An inferred return Type can be undecided, as in `List<Unknown>`,
		// which the report explains.
		let undecided = undecidedSlotEvidence(expected, returned.type, null)
		let record = recordMismatchEvidence(expected, returned.type, returned, {
			subject: "the declared return Type",
		})

		run.diagnostics.reportError(
			"This value does not fit the declared return Type",
			// The refused member of a written Record Literal, or the whole
			// value.
			record.lead?.position ?? returned.position,
			{
				code: "return-type-mismatch",
				// The declared return Type has no Position, so it is a Note.
				labels: [
					record.lead ??
						primary(
							returned.position,
							`this is ${withArticle(describeType(returned.type))}`,
						),
					...record.labels,
					...evidence.labels,
				],
				notes: [
					`The Function returns ${describeType(expected)}.`,
					...record.notes,
					...evidence.notes,
					...undecided.notes,
				],
				helps: [
					...returnAsynchronyHelps(
						expected,
						returned.type,
						currentFunctionContext.completing === true,
					),
					...record.helps,
					...evidence.helps,
					...undecided.helps,
				],
				// Unlike elsewhere, `complete` is offered even where the body
				// can not wait yet: the fixes that follow converge.
				data: asynchronyData(expected, returned.type) ?? record.data,
			},
		)
	}

	validateValue(node.expression, run)

	return node
}

function validateFunctionStatement(
	node: common.typed.FunctionStatementNode,
	run: ValidationRun,
): common.typed.FunctionStatementNode {
	validateFunctionDefinition(node.value, node.position, run)

	return node
}

// #endregion

// #region Helpers

// Reports a use of a top-level Namespace that runs before its Declaration.
// `useLabel` is the use's Label. See "Use before declaration" in DEVELOPMENT.md.
function checkNamespaceIsDeclared(
	namespaceName: string,
	position: common.Position,
	useLabel: string,
	run: ValidationRun,
): void {
	if (run.executingTopLevelIndex !== null) {
		reportNamespaceUse(
			run.declarationOrder,
			run.executingTopLevelIndex,
			{
				kind: "namespace",
				name: namespaceName,
				position,
				label: useLabel,
				home: null,
			},
			run.diagnostics,
		)
	}
}

// An assertion without a Matcher or a snapshot must be a Boolean, as an `if`
// Condition must. A Matcher was checked where it was resolved.
function validateAssertion(
	node: common.typed.ExpectStatementNode | common.typed.RequireStatementNode,
	run: ValidationRun,
): common.typed.ImplementationNode {
	// A snapshot compares the rendered value, which the enricher required to
	// be Printable.
	if (
		node.matcher === null &&
		node.snapshot === null &&
		node.value.type.kind !== "Boolean" &&
		node.value.type.kind !== "Error"
	) {
		run.diagnostics.reportError(
			"An assertion has to be a Boolean",
			node.value.position,
			{
				code: "expect-not-boolean",
				labels: [
					primary(
						node.value.position,
						`this is ${withArticle(describeType(node.value.type))}`,
					),
				],
				notes: [
					"Essence has no truthiness — an assertion is a Boolean Expression, and the standard library's own Methods are the vocabulary it is written in.",
				],
				helps: expectNotBooleanHelps(
					node.value,
					node.answeredQuestions,
				),
			},
		)
	}

	validateExpression(node.value, run)

	for (let test of node.matcher === null
		? []
		: (node.matcher.alternatives ?? [node.matcher])) {
		validateTestLiterals(test, run)
	}

	return node
}

// `constant MATCHER = EXPR else { … }`: the Matcher's literals, then the block
// that runs where it declines.
function validateRefutableConstant(
	node: common.typed.RefutableConstantStatementNode,
	currentFunctionContext: CurrentFunctionContext,
	run: ValidationRun,
): common.typed.RefutableConstantStatementNode {
	validateExpression(node.value, run)

	for (let test of node.matcher.alternatives ?? [node.matcher]) {
		validateTestLiterals(test, run)
	}

	for (let statement of node.otherwise) {
		validateImplementationNode(statement, currentFunctionContext, run)
	}

	return node
}

// The literals a Matcher compares against, each an Expression of its own.
function validateTestLiterals(
	test: Pick<HandlerTest, "literal" | "memberLiterals">,
	run: ValidationRun,
): void {
	if (test.literal !== null) {
		validateExpression(test.literal, run)
	}

	for (let literal of Object.values(test.memberLiterals ?? {})) {
		validateExpression(literal, run)
	}
}

// `description` names the Condition in the message.
function validateCondition(
	condition: common.typed.ExpressionNode,
	description: string,
	run: ValidationRun,
): void {
	if (condition.type.kind !== "Boolean" && condition.type.kind !== "Error") {
		reportConditionNotBoolean(
			condition,
			description,
			{
				canWait: bodyCanWait(run),
				barrier: completionBarrier(run),
				spell: run.boundSpelling,
			},
			run.diagnostics,
		)
	}

	validateExpression(condition, run)
}

function validateDefiniteReturn(
	definition: common.typed.FunctionDefinitionNode,
	position: common.Position,
	run: ValidationRun,
): void {
	// The inner Type for a completing body, so `-> Future<{}>` needs no `<-`.
	let returnType = returnedTypeOf(
		definition.returnType,
		definition.completing === true,
	)

	if (
		isUnitType(returnType) ||
		returnType.kind === "Unknown" ||
		returnType.kind === "Error"
	) {
		return
	}

	// A body the parser did not read whole may have lost its `<-`.
	if (partiallyRead(position, run)) {
		return
	}

	if (!bodyDefinitelyReturns(definition.body)) {
		run.diagnostics.reportError(
			"Not every path through this Function returns",
			position,
			{
				code: "missing-return",
				labels: [primary(position, "this path falls off the end")],
				// A completing body answers its Future's inner Type, which its
				// signature does not spell.
				notes: [
					definition.completing === true
						? `This body waits, so its '<-' answers with ${describeType(returnType)}; every path must yield one.`
						: `The declared return Type is ${describeType(returnType)}, so every path must yield one.`,
				],
				// A final `<-` or an `else`, which are different Programs.
				helps: [
					`Write a '<-' answering ${withArticle(describeType(returnType))} at the end of the body.`,
					"Or give every branch one — an 'if' with no 'else' leaves the path around it falling through.",
				],
			},
		)
	}
}

// Arguments are asked exactly what the enricher asked them, literals and
// `refinementDecidedBy` included. A Function refused as a value is a hole in
// one. A committed Overload that fails to match is an internal error here.
function matchableArgumentsFromTypedNodes(
	argumentNodes: Array<common.typed.ArgumentNode>,
): Array<MatchableArgument<null>> {
	return argumentNodes.map((argumentNode) => ({
		name: argumentNode.name,
		mergedValue: ({ expectedType }) =>
			admittedMergeValue(
				expectedType,
				argumentNode.value,
				unboxedAdmission,
			),
		spellsItsMembers: argumentNode.value.nodeType === "RecordValue",
		writtenLiteral: isWrittenLiteral(argumentNode.value),
		// An Argument with an undecided slot binds nothing and is matched after
		// the Arguments that decide a Type Parameter.
		// See "Re-matching a committed Overload" in DEVELOPMENT.md.
		bindsNothing: typeContainsUnknown(argumentNode.type),
		getType: ({ expectedType }) => {
			let measured = measuredValue(argumentNode.value)

			return (
				admittedTypeOf(expectedType, measured, unboxedAdmission) ??
				measured.type
			)
		},
	}))
}

// Matches the Arguments against the committed Signature, for the Overload rail.
// See "Re-matching a committed Overload" in DEVELOPMENT.md.
function matchCommittedArguments(
	signature: common.BaseFunction,
	argumentNodes: Array<common.typed.ArgumentNode>,
): ArgumentMatchResult {
	// A typed Node reports nothing, so its reading needs no Enrichment.
	return matchFreshened(
		createFreshenedInference(signature),
		matchableArgumentsFromTypedNodes(argumentNodes),
		null,
		false,
	)
}

function reportArityMismatch(
	parameterTypes: Array<common.Parameter>,
	argumentCount: number,
	position: common.Position,
	run: ValidationRun,
): void {
	run.diagnostics.reportError(
		"This call passes the wrong number of Arguments",
		position,
		{
			code: "argument-count-mismatch",
			labels: [
				primary(
					position,
					`passes ${countOf(argumentCount, "Argument")}`,
				),
			],
			notes: [`The signature ${describeArity(parameterTypes)}.`],
		},
	)
}

// A wrong label gives `matchArguments` the same mismatching index a wrong
// Type does, so the report names the label rather than the Type.
function reportArgumentLabelMismatch(
	parameterTypes: Array<common.Parameter>,
	parameter: common.Parameter,
	index: number,
	argumentNode: common.typed.ArgumentNode,
	run: ValidationRun,
): void {
	let carried =
		argumentNode.name === null
			? "this Argument carries no label"
			: `this is labelled '${argumentNode.name}'`

	run.diagnostics.reportError(
		parameter.name === null
			? `This Argument is labelled where ${describeParameter(parameter, index)} takes no label`
			: `This Argument is not labelled '${parameter.name}'`,
		argumentNode.value.position,
		{
			code: "argument-label-mismatch",
			labels: [primary(argumentNode.value.position, carried)],
			notes: [`The signature ${describeArity(parameterTypes)}.`],
			helps: [
				parameter.name === null
					? "Pass the value with no label."
					: `Write '${parameter.name}' before the value.`,
			],
			// Both labels, since the pair decides whether the Quick Fix drops,
			// changes or inserts one.
			data: {
				kind: "expected-label",
				label: parameter.name,
				written: argumentNode.name,
			},
		},
	)
}

// The members a written Record literal Argument lacks that the Parameter's
// default does not fill in, where nothing else is wrong. Otherwise null, and
// the call is an `argument-type-mismatch`.
function missingMembersOf(
	parameter: common.Parameter,
	argumentNode: common.typed.ArgumentNode,
): Array<string> | null {
	let argumentType = argumentRecordType(parameter, argumentNode)

	if (
		parameter.defaultMembers === undefined ||
		parameter.type.kind !== "Record" ||
		argumentType.kind !== "Record" ||
		argumentNode.value.nodeType !== "RecordValue" ||
		!isPartialOf(parameter.type, argumentType)
	) {
		return null
	}

	let missing = missingRecordMembers(
		parameter.type,
		parameter.defaultMembers,
		argumentType,
	)

	return missing.length === 0 ? null : missing
}

// The Argument's Type once the default fills in what a path key reaches, or
// its own Type where it wrote no path key. Each written member is as admitted.
function argumentRecordType(
	parameter: common.Parameter,
	argumentNode: common.typed.ArgumentNode,
): common.Type {
	let written =
		admittedMergeValue(
			parameter.type,
			argumentNode.value,
			unboxedAdmission,
		) ?? argumentNode.value

	return refusedFunctionsAsHoles(
		mergedRecordType(parameter.type, parameter.defaultNesting, written) ??
			written.type,
	)
}

function reportIncompleteRecordArgument(
	parameter: common.Parameter,
	name: string,
	missing: Array<string>,
	argumentNode: common.typed.ArgumentNode,
	run: ValidationRun,
): void {
	let filled = parameter.defaultMembers ?? []

	run.diagnostics.reportError(
		`This Argument is missing ${countOf(missing.length, "member")} the default does not fill in`,
		argumentNode.value.position,
		{
			code: "incomplete-record-argument",
			labels: [
				primary(
					argumentNode.value.position,
					`${quotedNames(missing)} not written here`,
				),
			],
			notes: [
				`${name} is ${describeType(parameter.type)}.`,
				filled.length === 0
					? "Its default fills in nothing; every member must be written."
					: `Its default fills in ${quotedNames(filled)}; every other member must be written.`,
			],
			helps: [`Write ${quotedNames(missing)} into this Record.`],
			// In declaration order, as the Label and the Help name them.
			data: { kind: "missing-members", names: missing },
		},
	)
}

// "'host', 'retries'", the spelling every Diagnostic uses for a list of names.
function quotedNames(names: ReadonlyArray<string>): string {
	return names.map((name) => `'${name}'`).join(", ")
}

// A path key must reach into a member the default merge rebuilds. Into any
// other member it would drop every member it did not write. Reports the first
// failing step by name and answers whether it reported.
function reportUnmergedPathKey(
	into: common.Type | common.GenericUse,
	filled: ReadonlyArray<string> | undefined,
	nesting: common.DefaultNesting | undefined,
	value: common.typed.ExpressionNode,
	subject: string,
	run: ValidationRun,
): boolean {
	if (into.kind !== "Record" || value.nodeType !== "RecordValue") {
		return false
	}

	for (let [name, member] of Object.entries(value.members)) {
		if (!isMergedLevel(member)) {
			continue
		}

		let position = value.memberPositions?.[name] ?? member.position

		// An undeclared member is the business of the Type mismatch reports.
		if (!Object.hasOwn(into.members, name)) {
			continue
		}

		let declaredType = into.members[name]!

		if (declaredType.kind !== "Record") {
			reportPathKeyStep(position, name, declaredType, run.diagnostics)

			return true
		}

		if (!(filled ?? []).includes(name)) {
			run.diagnostics.reportError(
				"A path key reaches into a member no default fills in",
				position,
				{
					code: "path-key-without-default",
					labels: [primary(position, `nothing fills in '${name}'`)],
					notes: [
						`${subject} is ${describeType(into)}.`,
						(filled ?? []).length === 0
							? "Its default fills in nothing, so every member has to be written out here."
							: `Its default fills in ${quotedNames(filled!)}, and '${name}' is not one of them — so there is nothing under this key to merge with.`,
					],
					helps: [`Write the whole member: '${name} = { … }'.`],
				},
			)

			return true
		}

		if (!Object.hasOwn(nesting ?? {}, name)) {
			run.diagnostics.reportError(
				"A path key reaches into a member the default does not write out",
				position,
				{
					code: "path-key-without-default",
					labels: [primary(position, `'${name}' is filled in whole`)],
					notes: [
						`The default names a value for '${name}' rather than writing its members out, and a value can not be taken apart without being worked out — so '${name}' is filled in whole or not at all.`,
					],
					helps: [
						`Write the whole member: '${name} = { … }'.`,
						`Or write the default's '${name}' out as a Record Literal, member by member.`,
					],
				},
			)

			return true
		}

		// One level down, every member of the default's Literal is written
		// out, and the same rules apply.
		if (
			reportUnmergedPathKey(
				declaredType,
				Object.keys(declaredType.members),
				nesting?.[name],
				member,
				`'${name}'`,
				run,
			)
		) {
			return true
		}
	}

	return false
}

// The same question about a Case's payload and its payload default.
function reportUnmergedPayloadPathKey(
	payloadType: common.RecordType,
	caseType: common.CaseType,
	value: common.typed.ExpressionNode,
	run: ValidationRun,
): boolean {
	return reportUnmergedPathKey(
		payloadType,
		caseType.payloadDefault?.members,
		caseType.payloadDefault?.nesting,
		value,
		`Case '#${caseType.name}'`,
		run,
	)
}

function reportArgumentMismatch(
	callee: common.BaseFunction,
	mismatch: ArgumentMismatch,
	argumentIndex: number,
	argumentNodes: Array<common.typed.ArgumentNode>,
	run: ValidationRun,
): void {
	let index = mismatch.parameterForArgument[argumentIndex]
	let argumentNode = argumentNodes[argumentIndex]
	let parameter = callee.parameterTypes[index]

	if (parameter !== undefined && parameter.name !== argumentNode.name) {
		reportArgumentLabelMismatch(
			callee.parameterTypes,
			parameter,
			index,
			argumentNode,
			run,
		)

		return
	}

	// A Function refused as a value is reported where it stands, by
	// `validateNoBoundFunctionValue`, so the mismatch is measured around it.
	let value = measuredValue(argumentNode.value)

	argumentNode = { ...argumentNode, value, type: value.type }

	let name = describeParameter(parameter, index)

	if (parameter !== undefined) {
		// A path key the default does not reach is reported first, by name.
		if (
			reportUnmergedPathKey(
				parameter.type,
				parameter.defaultMembers,
				parameter.defaultNesting,
				argumentNode.value,
				name,
				run,
			)
		) {
			return
		}

		let missing = missingMembersOf(parameter, argumentNode)

		if (missing !== null) {
			reportIncompleteRecordArgument(
				parameter,
				name,
				missing,
				argumentNode,
				run,
			)

			return
		}
	}

	let evidence = argumentEvidence(parameter, argumentNode, callee, mismatch)
	let spelling = partialSpellingEvidence(parameter, argumentNode)
	// The members the default fills in are not missing from the Argument.
	let record =
		parameter === undefined
			? null
			: recordMismatchEvidence(
					parameter.type,
					argumentNode.value.type,
					argumentNode.value,
					{
						filled: parameter.defaultMembers,
						subject: "the Parameter's Type",
					},
				)

	run.diagnostics.reportError(
		`This Argument does not fit ${name}`,
		record?.lead?.position ?? argumentNode.value.position,
		{
			code: "argument-type-mismatch",
			labels: [
				record?.lead ??
					primary(
						argumentNode.value.position,
						`this is ${withArticle(describeType(argumentNode.value.type))}`,
					),
				...(record?.labels ?? []),
				...evidence.labels,
			],
			notes: [
				...(parameter === undefined
					? []
					: [`${name} is ${describeType(parameter.type)}.`]),
				...(record?.notes ?? []),
				...spelling.notes,
				...evidence.notes,
			],
			helps: [
				...spelling.helps,
				...(parameter === undefined
					? []
					: asynchronyHelps(
							parameter.type,
							argumentNode.value.type,
							bodyCanWait(run),
							completionBarrier(run),
						)),
				...(record?.helps ?? []),
				...evidence.helps,
			],
			data:
				parameter === undefined
					? undefined
					: (asynchronyData(
							parameter.type,
							argumentNode.value.type,
							bodyCanWait(run),
						) ?? record?.data),
		},
	)
}

// Names the rule for an Argument the default would have completed, refused
// only for not being written as a Record literal.
function partialSpellingEvidence(
	parameter: common.Parameter | undefined,
	argumentNode: common.typed.ArgumentNode,
): { notes: Array<string>; helps: Array<string> } {
	let argumentType =
		parameter === undefined
			? argumentNode.value.type
			: argumentRecordType(parameter, argumentNode)

	if (
		parameter?.defaultMembers === undefined ||
		parameter.type.kind !== "Record" ||
		argumentType.kind !== "Record" ||
		argumentNode.value.nodeType === "RecordValue" ||
		!isPartialOf(parameter.type, argumentType) ||
		missingRecordMembers(
			parameter.type,
			parameter.defaultMembers,
			argumentType,
		).length !== 0
	) {
		return { notes: [], helps: [] }
	}

	return {
		notes: [
			`Its default fills in ${quotedNames(parameter.defaultMembers)}, which only an Argument WRITTEN as a Record literal may leave out — every other Record carries whatever its value holds, not only what its Type names.`,
		],
		helps: [
			`Write the Record at the call, or pass a value of Type ${describeType(parameter.type)}.`,
		],
	}
}

function validateSimpleFunctionInvocation(
	functionType: common.FunctionType | common.StaticMethodType,
	node: common.typed.FunctionInvocationNode,
	run: ValidationRun,
) {
	for (let argumentNode of node.arguments) {
		validateExpression(argumentNode.value, run)
	}

	reportArgumentRefusal(functionType, node, run)
}

// Reports why a lone signature refused this call's Arguments, as the enricher
// recorded it. See "Argument refusals" in DEVELOPMENT.md.
function reportArgumentRefusal(
	callee: common.BaseFunction,
	node: common.typed.FunctionInvocationNode,
	run: ValidationRun,
): void {
	let refusal = node.refusal

	if (refusal?.type === "ArityMismatch") {
		reportArityMismatch(
			callee.parameterTypes,
			node.arguments.length,
			node.position,
			run,
		)
	} else if (refusal?.type === "ArgumentMismatch") {
		let mismatch: ArgumentMismatch = {
			...refusal,
			decided: new Map(refusal.decided),
		}

		for (let i of refusal.mismatchedArgumentIndices) {
			reportArgumentMismatch(callee, mismatch, i, node.arguments, run)
		}
	}
}

// #endregion
