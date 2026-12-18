import type { common } from "@essence-lang/interfaces"

import {
	openArgumentHoles,
	recordDefaultMembers,
	recordDefaultNesting,
} from "../helpers/defaults"
import { eraseRefinements } from "../helpers/eraseRefinements"
import {
	dispatchedLazyIndices,
	lazyIndices,
	methodSignature,
	selectedSignature,
} from "../helpers/lazyParameters"
import {
	conformanceParameterName,
	overloadName,
	writtenName,
} from "../helpers/names"
import {
	parameterBase,
	writtenOutParameterPatterns,
	writtenOutPattern,
} from "../helpers/patterns"
import { samePosition } from "../helpers/positions"
import { bodyDefinitelyReturns } from "../helpers/returns"
import { runsNothing } from "../helpers/runsNothing"
import { relativeIdentityKey, testIdentityKey } from "../testing/identity"
import { isMergedLevel } from "../types/walks"
import { memberPathFunction } from "./memberPaths"

// `source` is the Module's text, read only by a test compile. Its span table
// carries the source of every instrumented point, sliced once here so every
// reader of an event agrees on what was recorded.
export type SimplifyOptions = {
	source?: string
}

// What the simplification of a node knows of where it stands. Each mode holds
// for a stretch of the walk, handed down as a copy that sets it. See "One
// simplification's state" in DEVELOPMENT.md.
type Simplification = {
	// Inside a static Method, emitted without a receiver, so `@` reaching the
	// Simplifier there is a compiler bug.
	inStaticMethod: boolean
	// The lazy Parameters in scope, keyed by where each name was declared. A
	// read of one calls it. See "Lazy Parameters" in
	// packages/compiler/src/parser/DEVELOPMENT.md.
	lazyParameters: ReadonlySet<string>
	// The tests section being lowered, or null outside one.
	testLowering: TestLowering | null
}

const atTopLevel: Simplification = {
	inStaticMethod: false,
	lazyParameters: new Set(),
	testLowering: null,
}

// Refinements are erased last, since a Program has no run-time notion of a
// checked refinement.
// See "Erasing refinements" in packages/compiler/src/helpers/DEVELOPMENT.md.
export const simplify = (
	program: common.typed.Program,
	options: SimplifyOptions = {},
): common.typedSimple.Program => {
	let simplification = atTopLevel

	return eraseRefinements({
		nodeType: "Program",
		imports: simplifyImportSection(program.imports),
		implementation: withExposedMethods(
			simplifyImplementationSection(
				program.implementation,
				simplification,
			),
			program.exports,
		),
		tests:
			program.tests === null
				? null
				: simplifyTestsSection(program.tests, options, simplification),
		// Coverage is instrumentation, not a lowering: only
		// `instrumentCoverage` fills this.
		coverage: null,
		exports: simplifyExportSection(program.exports),
		...(program.definedCapabilities === undefined
			? {}
			: { definedCapabilities: program.definedCapabilities }),
		...(program.javascriptImports === undefined
			? {}
			: { javascriptImports: program.javascriptImports }),
		...(program.travelling === undefined
			? {}
			: {
					travelling: program.travelling.map(
						({ name, declaredName, modulePath }) => ({
							name,
							declaredName,
							modulePath,
						}),
					),
				}),
	})
}

// Both sections keep only what emission reads: names, the canonical path and
// the `runtime` flag the linker set. Positions and written specifiers go.
function simplifyImportSection(
	section: common.typed.ImportSectionNode | null,
): common.typedSimple.ImportSectionNode | null {
	if (section === null) {
		return null
	}

	return {
		nodeType: "ImportSection",
		entries: section.entries.map((entry) => ({
			nodeType: "Import",
			name: entry.name,
			alias: entry.alias,
			modulePath: entry.modulePath,
			runtime: entry.runtime,
		})),
	}
}

function simplifyExportSection(
	section: common.typed.ExportSectionNode | null,
): common.typedSimple.ExportSectionNode | null {
	if (section === null) {
		return null
	}

	return {
		nodeType: "ExportSection",
		entries: section.entries.map((entry) => ({
			nodeType: "Export",
			name: entry.name,
			alias: entry.alias,
			modulePath: entry.modulePath,
			runtime: entry.runtime,
		})),
	}
}

// Each provided Method an exported Namespace offers a host becomes one of its
// emitted Methods. Its Type is left alone, so Essence still reaches the Method
// as provided. See "Provided Methods" in
// packages/compiler/src/embed/DEVELOPMENT.md.
function withExposedMethods(
	implementation: common.typedSimple.ImplementationSectionNode,
	exports: common.typed.ExportSectionNode | null,
): common.typedSimple.ImplementationSectionNode {
	let exposed = new Map<string, Array<common.ExposedMethod>>()

	for (let entry of exports?.entries ?? []) {
		if (entry.exposed !== undefined) {
			exposed.set(entry.name, entry.exposed)
		}
	}

	if (exposed.size === 0) {
		return implementation
	}

	return {
		...implementation,
		nodes: implementation.nodes.map((node) => {
			if (
				node.nodeType !== "NamespaceDefinitionStatement" ||
				!exposed.has(node.name.name)
			) {
				return node
			}

			let added: common.typedSimple.Methods = {}

			for (let method of exposed.get(node.name.name)!) {
				added[method.name] = exposedMethod(node, method)
			}

			return { ...node, methods: { ...node.methods, ...added } }
		}),
	}
}

// `(_self, _1, …) { <- Namespace.member(_self, _1, …) }`, handed the witness the
// linker solved for the Namespace.
function exposedMethod(
	namespace: common.typedSimple.NamespaceDefinitionStatementNode,
	exposed: common.ExposedMethod,
): common.typedSimple.Method {
	let parameters = exposed.type.parameterTypes.map(
		(parameter, index): common.typedSimple.ParameterNode => ({
			nodeType: "Parameter",
			externalName: null,
			internalName: {
				nodeType: "Identifier",
				name: index === 0 ? "_self" : `_${index}`,
				type: parameter.type,
			},
			defaultValue: null,
		}),
	)

	return {
		method: {
			nodeType: "FunctionValue",
			value: {
				nodeType: "FunctionDefinition",
				parameters,
				body: [
					{
						nodeType: "ReturnStatement",
						expression: {
							nodeType: "MethodInvocation",
							base: namespace.name,
							member: { name: exposed.name },
							arguments: [
								...parameters.map(
									(
										parameter,
									): common.typedSimple.ArgumentNode => ({
										nodeType: "Argument",
										name: null,
										value: parameter.internalName,
									}),
								),
								...simplifyConformanceArguments([
									exposed.conformance,
								]),
							],
							providedBy: exposed.providedBy,
							type: exposed.type.returnType,
						},
					},
				],
				returnType: exposed.type.returnType,
			},
			type: { ...exposed.type, kind: "Function" },
		},
		isStatic: false,
	}
}

function simplifyImplementationSection(
	implementation: common.typed.ImplementationSectionNode,
	simplification: Simplification,
): common.typedSimple.ImplementationSectionNode {
	return {
		nodeType: "ImplementationSection",
		nodes: implementation.nodes.flatMap((node) =>
			simplifyStatements(node, simplification),
		),
	}
}

// The Statements a typed one is written out as: several for a Pattern
// Declaration, and one for anything else. Every list of Statements is
// simplified through here.
function simplifyStatements(
	node: common.typed.ImplementationNode,
	simplification: Simplification,
): Array<common.typedSimple.ImplementationNode> {
	return node.nodeType === "PatternDeclarationStatement"
		? writtenOutPattern(node).map((node) =>
				simplifyStatement(node, simplification),
			)
		: [simplifyImplementationNode(node, simplification)]
}

function simplifyImplementationNode(
	node: Exclude<
		common.typed.ImplementationNode,
		common.typed.PatternDeclarationStatementNode
	>,
	simplification: Simplification,
): common.typedSimple.ImplementationNode {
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
		case "RefusedValue":
		case "MemberPath":
		case "ExistentialValue":
			return simplifyExpression(node, simplification)
		// `constant _ = value` is the value evaluated for nothing, as a
		// written Expression Statement is.
		case "ConstantDeclarationStatement":
			return node.name.content === "_"
				? simplifyExpression(node.value, simplification)
				: simplifyStatement(node, simplification)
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
			return simplifyStatement(node, simplification)
		// Only a test body holds an assertion, and only a test compile
		// carries a `tests` section.
		case "ExpectStatement":
		case "RequireStatement":
			return simplifyAssertion(node, simplification)
		case "RefutableConstantStatement":
			return simplifyRefutableConstant(node, simplification)
	}
}

// #region Expressions

function simplifyExpression(
	node: common.typed.ExpressionNode,
	simplification: Simplification,
): common.typedSimple.ExpressionNode {
	switch (node.nodeType) {
		case "MethodInvocation":
			return simplifyMethodInvocation(node, simplification)
		case "FunctionInvocation":
			return simplifyFunctionInvocation(node, simplification)
		case "Combination":
			return simplifyCombination(node, simplification)
		case "RecordValue":
			return simplifyRecordValue(node, simplification)
		case "StringValue":
			return simplifyStringValue(node)
		case "InterpolatedStringValue":
			return simplifyInterpolatedStringValue(node, simplification)
		case "IntegerValue":
			return simplifyIntegerValue(node)
		case "RationalValue":
			return simplifyRationalValue(node)
		case "BooleanValue":
			return simplifyBooleanValue(node)
		case "FunctionValue":
			return simplifyFunctionValue(node, simplification)
		// Written out here, so every stage after reads the Function literal
		// the author could have written.
		case "MemberPath":
			return simplifyFunctionValue(
				memberPathFunction(node),
				simplification,
			)
		case "ListValue":
			return simplifyListValue(node, simplification)
		case "DictionaryValue":
			return simplifyDictionaryValue(node, simplification)
		case "Lookup":
			return simplifyLookup(node, simplification)
		case "ExistentialValue":
			return {
				nodeType: "ExistentialValue",
				value: simplifyExpression(node.value, simplification),
				witness: conformanceExpression(node.conformance),
				...(node.each === undefined ? {} : { each: node.each }),
				type: node.type,
				position: node.position,
			}
		case "Identifier":
			return lazyRead(node, simplification) ?? simplifyIdentifier(node)
		case "Self":
			return simplifySelf(node, simplification)
		case "Match":
			return simplifyMatch(node, simplification)
		case "Define":
			return simplifyDefine(node, simplification)
		case "CaseValue":
			return simplifyCaseValue(node, simplification)
		// Both survive whole. What each becomes depends on the run's context
		// in the emitted JavaScript, which only the Rewriter knows.
		case "Start":
			return {
				nodeType: "Start",
				expression: simplifyExpression(node.expression, simplification),
				type: node.type,
				position: node.position,
			}
		case "Complete":
			return {
				nodeType: "Complete",
				expression: simplifyExpression(node.expression, simplification),
				type: node.type,
				position: node.position,
			}
		// Never reached, since an Error Type stops code generation. The arm
		// answers with what the refusal wraps rather than throw.
		case "RefusedValue":
			return simplifyExpression(node.base, simplification)
	}
}

// The runtime needs only the tag, such as `"CalculatorOperation#Add"`, and the
// payload. The empty tag is for the type checker: no Error Type gets here.
function simplifyCaseValue(
	node: common.typed.CaseValueNode,
	simplification: Simplification,
): common.typedSimple.CaseValueNode {
	return {
		nodeType: "CaseValue",
		tag:
			node.type.kind === "Case"
				? `${node.type.choice}#${node.type.name}`
				: "",
		value:
			node.value === null
				? null
				: fillCasePayloadDefault(
						simplifyExpression(node.value, simplification),
						node.value,
						node.type,
						node.position,
						simplification,
					),
		type: node.type,
		position: node.position,
	}
}

// Writes the members a payload left out into the Record Literal itself, since
// a Case has no callee to fill them in. A payload that is not a Literal is
// complete by rule. See "Payload defaults" in DEVELOPMENT.md.
function fillCasePayloadDefault(
	value: common.typedSimple.ExpressionNode,
	written: common.typed.ExpressionNode,
	caseType: common.Type,
	position: common.Position,
	simplification: Simplification,
): common.typedSimple.ExpressionNode {
	if (caseType.kind !== "Case" || value.nodeType !== "RecordValue") {
		return value
	}

	let values = caseType.payloadDefault?.values
	let payloadType: common.RecordType = {
		kind: "Record",
		members: caseType.members,
	}

	if (values === undefined || values === null) {
		return {
			...value,
			members: inDeclaredOrder(value.members, new Set(), payloadType),
		}
	}

	return filledPayloadLevel(
		value,
		written,
		values,
		payloadType,
		position,
		simplification,
	)
}

// One level of the payload. A member a path key wrote, as in
// `#Get({ limits.calls = 2 })`, is filled in as a level of its own. A member
// written whole is a replacement and is left alone.
function filledPayloadLevel(
	value: common.typedSimple.RecordValueNode,
	written: common.typed.ExpressionNode,
	values: Record<string, common.typed.ExpressionNode>,
	type: common.RecordType,
	position: common.Position,
	simplification: Simplification,
): common.typedSimple.RecordValueNode {
	let members = { ...value.members }
	let filled = false

	if (written.nodeType === "RecordValue") {
		for (let [name, member] of Object.entries(written.members)) {
			let inner = values[name]
			let innerType = type.members[name]
			let simplified = members[name]

			if (
				!isMergedLevel(member) ||
				inner === undefined ||
				inner.nodeType !== "RecordValue" ||
				innerType === undefined ||
				innerType.kind !== "Record" ||
				simplified === undefined ||
				simplified.nodeType !== "RecordValue"
			) {
				continue
			}

			members[name] = filledPayloadLevel(
				simplified,
				member,
				inner.members,
				innerType,
				position,
				simplification,
			)
			filled = true
		}
	}

	let defaulted = new Set<string>()

	for (let [name, member] of Object.entries(values)) {
		if (!Object.hasOwn(members, name)) {
			members[name] = writtenAt(
				simplifyExpression(member, simplification),
				position,
			)
			defaulted.add(name)
			filled = true
		}
	}

	let ordered = inDeclaredOrder(members, defaulted, type)

	return filled
		? { ...value, members: ordered, type }
		: { ...value, members: ordered }
}

// The members in the order the payload declares them. A Record Literal
// evaluates its members as written, so they are all reordered only where no
// written member runs anything. Otherwise each defaulted member stands before
// the first written member declared after it. See "Payload defaults" in
// DEVELOPMENT.md.
function inDeclaredOrder(
	members: Record<string, common.typedSimple.ExpressionNode>,
	defaulted: Set<string>,
	type: common.RecordType,
): Record<string, common.typedSimple.ExpressionNode> {
	let order = declared(type)
	let rank = (name: string) =>
		order.includes(name) ? order.indexOf(name) : order.length

	if (
		Object.entries(members).every(
			([name, member]) => defaulted.has(name) || runsNothing(member),
		)
	) {
		return Object.fromEntries(
			Object.entries(members).sort(([a], [b]) => rank(a) - rank(b)),
		)
	}

	let pending = order.filter((name) => defaulted.has(name))
	let entries: Array<[string, common.typedSimple.ExpressionNode]> = []

	for (let [name, member] of Object.entries(members)) {
		if (defaulted.has(name)) {
			continue
		}

		while (pending.length > 0 && rank(pending[0]!) < rank(name)) {
			let next = pending.shift()!

			entries.push([next, members[next]!])
		}

		entries.push([name, member])
	}

	for (let name of pending) {
		entries.push([name, members[name]!])
	}

	return Object.fromEntries(entries)
}

// A deep copy of a simplified Expression with one Position stamped
// throughout. A `type` is shared rather than copied, since it holds no Position.
function writtenAt<Node>(node: Node, position: common.Position): Node {
	if (Array.isArray(node)) {
		return node.map((entry) => writtenAt(entry, position)) as Node
	}

	if (node === null || typeof node !== "object") {
		return node
	}

	let copy: Record<string, unknown> = {}

	for (let [key, entry] of Object.entries(node)) {
		copy[key] =
			key === "position"
				? position
				: key === "type"
					? entry
					: writtenAt(entry, position)
	}

	return copy as Node
}

function simplifyMethodInvocation(
	node: common.typed.MethodInvocationNode,
	simplification: Simplification,
):
	| common.typedSimple.MethodInvocationNode
	| common.typedSimple.UnionMethodInvocationNode
	| common.typedSimple.OpenedMethodInvocationNode {
	if (node.dispatch !== null) {
		return simplifyUnionMethodInvocation(
			node,
			node.dispatch,
			simplification,
		)
	}

	// The mangled name goes into the new node only. The typed Program is
	// simplified again elsewhere, and a second suffix would name nothing.
	let memberName =
		node.overloadedMethodIndex === null
			? node.member.name
			: overloadName(node.member.name, node.overloadedMethodIndex)
	let existential = node.namespace.type.existential

	// The receiver is the box, and the witness in it answers the call.
	if (existential !== undefined) {
		return {
			nodeType: "OpenedMethodInvocation",
			receiver: simplifyExpression(node.base, simplification),
			member: memberName,
			rewraps: existential.rewraps.includes(memberName),
			arguments: node.arguments.map((arg) =>
				simplifyArgument(arg, simplification),
			),
			type: node.type,
			position: node.position,
		}
	}

	return {
		nodeType: "MethodInvocation",
		base: {
			nodeType: "Identifier",
			name: node.namespace.name,
			type: node.namespace.type,
			position: node.position,
		},
		member: { name: memberName, position: node.member.position },
		...(node.omittedParameterIndices.length === 0
			? {}
			: { omitsArguments: true as const }),
		arguments: withLazyArguments(
			methodSignature(
				node.namespace.type,
				node.member.name,
				node.overloadedMethodIndex,
			),
			expandOmittedArguments(
				[
					{
						nodeType: "Argument",
						name: "@",
						value: simplifyExpression(node.base, simplification),
					},
				],
				node.arguments.map((arg) =>
					simplifyArgument(arg, simplification),
				),
				node.omittedParameterIndices,
				simplifyConformanceArguments(node.conformances),
			),
		),
		derivedDescriptor: node.derivedDescriptor,
		// The routed member names of a Record receiver. They tell the Rewriter
		// to call the member-routing helper rather than the flat native.
		...(node.derivedMembers === undefined
			? {}
			: { derivedMembers: node.derivedMembers }),
		// Set when a Protocol's provided Method answered, which the
		// Namespace's name alone can not tell.
		providedBy: node.namespace.type.providedBy,
		type: node.type,
		position: node.position,
	}
}

// A dispatched Invocation becomes one resolved target per combination of member
// Types. The receiver and shared Arguments are emitted once. Each case carries
// the members it tests, its mangled name, its witnesses and any Argument
// compiled for that branch alone.
function simplifyUnionMethodInvocation(
	node: common.typed.MethodInvocationNode,
	dispatch: Array<common.DispatchCase>,
	simplification: Simplification,
): common.typedSimple.UnionMethodInvocationNode {
	// Every branch holds back the same Arguments, or the validator refused.
	let held = dispatchedLazyIndices(node) ?? new Set<number>()
	let passed = (
		argument: common.typed.ArgumentNode,
		index: number,
	): common.typedSimple.ArgumentNode => {
		let simplified = simplifyArgument(argument, simplification)

		return held.has(index)
			? { ...simplified, value: heldBack(simplified.value) }
			: simplified
	}

	return {
		nodeType: "UnionMethodInvocation",
		base: simplifyExpression(node.base, simplification),
		cases: dispatch.map((dispatchCase) => ({
			memberType: dispatchCase.memberType,
			argumentMembers: dispatchCase.argumentMembers,
			namespaceName: dispatchCase.namespaceName,
			methodName:
				dispatchCase.overloadedMethodIndex !== null
					? overloadName(
							node.member.name,
							dispatchCase.overloadedMethodIndex,
						)
					: node.member.name,
			conformanceArguments: simplifyConformanceArguments(
				dispatchCase.conformances,
			),
			contextualArguments: dispatchCase.contextualArguments.map(
				(contextualArgument) => ({
					index: contextualArgument.index,
					argument: passed(
						contextualArgument.argument,
						contextualArgument.index,
					),
				}),
			),
			omittedParameterIndices: dispatchCase.omittedParameterIndices,
			...(dispatchCase.widenedArguments === undefined
				? {}
				: { widenedArguments: dispatchCase.widenedArguments }),
			...(dispatchCase.boxedArguments === undefined
				? {}
				: {
						boxedArguments: dispatchCase.boxedArguments.map(
							({ index, conformance, lazy }) => ({
								index,
								witness: conformanceExpression(conformance),
								...(lazy === undefined ? {} : { lazy }),
							}),
						),
					}),
			derivedDescriptor: dispatchCase.derivedDescriptor,
			...(dispatchCase.derivedMembers === undefined
				? {}
				: { derivedMembers: dispatchCase.derivedMembers }),
			providedBy: dispatchCase.providedBy,
		})),
		arguments: node.arguments.map(passed),
		type: node.type,
		position: node.position,
	}
}

function simplifyFunctionInvocation(
	node: common.typed.FunctionInvocationNode,
	simplification: Simplification,
): common.typedSimple.ExpressionNode {
	if (node.construction !== undefined) {
		return simplifyConstruction(node, node.construction, simplification)
	}

	// Mangled on the simplified callee, a fresh node, because the typed
	// Program is simplified again elsewhere.
	let name = simplifyExpression(node.name, simplification)

	if (node.overloadedMethodIndex !== null) {
		if (name.nodeType === "Lookup") {
			// A `Namespace.method(…)` call to the Overload the Enricher picked.
			name.member.name = overloadName(
				name.member.name,
				node.overloadedMethodIndex,
			)
		} else if (name.nodeType === "Identifier") {
			// A bare call to an overloaded free Function, such as `loop(…)`,
			// mangled on the Identifier itself.
			name.name = overloadName(name.name, node.overloadedMethodIndex)
		}
	}

	return {
		nodeType: "FunctionInvocation",
		name,
		...(node.omittedParameterIndices.length === 0
			? {}
			: { omitsArguments: true as const }),
		arguments: withLazyArguments(
			selectedSignature(node.name.type, node.overloadedMethodIndex),
			expandOmittedArguments(
				[],
				node.arguments.map((arg) =>
					simplifyArgument(arg, simplification),
				),
				node.omittedParameterIndices,
				simplifyConformanceArguments(node.conformances),
			),
		),
		type: node.type,
		position: node.position,
	}
}

// A distinct Type's construction, written out. Over a Record it tags the
// value with the Type's identity, and over anything else it is the value.
// See "Distinct Types" in packages/compiler/src/enricher/DEVELOPMENT.md.
function simplifyConstruction(
	node: common.typed.FunctionInvocationNode,
	construction: common.typed.DistinctConstruction,
	simplification: Simplification,
): common.typedSimple.ExpressionNode {
	let value = simplifyExpression(node.arguments[0].value, simplification)

	return construction.tags.length > 0
		? {
				nodeType: "DistinctRecord",
				tags: construction.tags,
				value,
				type: node.type,
				position: node.position,
			}
		: value
}

// The hidden trailing Arguments that match a bounded signature's hidden
// trailing Parameters.
function simplifyConformanceArguments(
	conformances: Array<common.Conformance>,
): Array<common.typedSimple.ArgumentNode> {
	return conformances.map((conformance) => ({
		nodeType: "Argument",
		name: null,
		value: conformanceExpression(conformance),
	}))
}

// The witness of each bounded associated Type, which the emitted witness
// holds as `$Item`.
function associatedWitnessesOf(source: {
	associatedWitnesses?: Record<string, common.Conformance>
}): {
	associatedWitnesses?: Record<string, common.typedSimple.ExpressionNode>
} {
	return source.associatedWitnesses === undefined
		? {}
		: {
				associatedWitnesses: Object.fromEntries(
					Object.entries(source.associatedWitnesses).map(
						([member, witness]) => [
							member,
							conformanceExpression(witness),
						],
					),
				),
			}
}

// One conformance witness. A forwarded parameter stays an Identifier; a
// resolved Namespace becomes a `ConformanceValue`, whose `where` conditions are
// witnessed recursively in the order the Enricher fixed.
function conformanceExpression(
	conformance: common.Conformance,
): common.typedSimple.ExpressionNode {
	if (conformance.source.kind === "parameter") {
		return {
			nodeType: "Identifier",
			name: conformance.source.name,
			type: { kind: "Unknown" },
		}
	}

	if (conformance.source.kind === "composition") {
		return {
			nodeType: "ComposedConformance",
			parts: conformance.source.parts.map(conformanceExpression),
			type: { kind: "Unknown" },
		}
	}

	if (conformance.source.kind === "existential") {
		return {
			nodeType: "OpenedConformance",
			methods: conformance.source.methods,
			rewraps: conformance.source.rewraps,
			type: { kind: "Unknown" },
		}
	}

	return {
		nodeType: "ConformanceValue",
		namespaceName: conformance.source.name,
		methodMap: conformance.source.methodMap,
		...(conformance.source.providedMethods === undefined
			? {}
			: { providedMethods: conformance.source.providedMethods }),
		...(conformance.source.curriedWith === undefined
			? {}
			: { curriedWith: conformance.source.curriedWith }),
		...(conformance.source.providedWitnesses === undefined
			? {}
			: {
					providedWitnesses: conformance.source.providedWitnesses.map(
						(witness): common.typedSimple.ConformanceValueNode => ({
							nodeType: "ConformanceValue",
							namespaceName: witness.name,
							methodMap: witness.methodMap,
							...(witness.providedMethods === undefined
								? {}
								: { providedMethods: witness.providedMethods }),
							...(witness.curriedWith === undefined
								? {}
								: { curriedWith: witness.curriedWith }),
							conditionIndices: witness.conditionIndices,
							...associatedWitnessesOf(witness),
							conditions: [],
							derivedDescriptor: witness.derivedDescriptor,
							type: { kind: "Unknown" },
						}),
					),
				}),
		...(conformance.source.groupConditions === undefined
			? {}
			: {
					groupConditions: conformance.source.groupConditions.map(
						conformanceExpression,
					),
				}),
		...(conformance.source.sharedConditions === undefined
			? {}
			: { sharedConditions: conformance.source.sharedConditions }),
		conditions: conformance.source.conditions.map(conformanceExpression),
		...associatedWitnessesOf(conformance.source),
		derivedDescriptor: conformance.source.derivedDescriptor,
		// The routed member names of a Record's conditional witness. The
		// method map names `Record.is`, and only this says to route instead.
		...(conformance.source.derivedMembers === undefined
			? {}
			: { derivedMembers: conformance.source.derivedMembers }),
		// The Case tags of a derived `Enumerable` witness, whose Method no
		// Namespace holds.
		...(conformance.source.derivedCases === undefined
			? {}
			: { derivedCases: conformance.source.derivedCases }),
		type: { kind: "Unknown" },
	}
}

function simplifyCombination(
	node: common.typed.CombinationNode,
	simplification: Simplification,
): common.typedSimple.CombinationNode {
	return {
		nodeType: "Combination",
		lhs: simplifyExpression(node.lhs, simplification),
		rhs: simplifyExpression(node.rhs, simplification),
		// A Dictionary update's key witness. A Record update has none.
		...(node.keyConformance === undefined
			? {}
			: {
					keyConformance: conformanceExpression(node.keyConformance),
				}),
		type: writtenValueType(node.type),
		position: node.position,
	}
}

function simplifyRecordValue(
	node: common.typed.RecordValueNode,
	simplification: Simplification,
): common.typedSimple.RecordValueNode {
	return {
		nodeType: "RecordValue",
		type: node.declaredType !== null ? node.declaredType : node.type,
		members: simplifyMembers(node.members, simplification),
		position: node.position,
	}
}

// A literal's Type without the refinement `writtenReceiver` gave it as a
// receiver. The Invocation already records what that refinement chose; the
// Optimiser erases every other refinement.
function writtenValueType<Kind extends common.Type>(
	type: Kind | common.RefinementType,
): Kind {
	return type.kind === "Refinement" ? (type.base as Kind) : type
}

function simplifyStringValue(
	node: common.typed.StringValueNode,
): common.typedSimple.StringValueNode {
	return {
		nodeType: "StringValue",
		value: node.value,
		type: writtenValueType(node.type),
		position: node.position,
	}
}

// Each hole's `Printable` Conformance becomes a witness Expression, which the
// Rewriter calls as `witness.toString(expression)`.
function simplifyInterpolatedStringValue(
	node: common.typed.InterpolatedStringValueNode,
	simplification: Simplification,
): common.typedSimple.InterpolatedStringValueNode {
	return {
		nodeType: "InterpolatedStringValue",
		segments: node.segments.map((segment) => {
			if (segment.kind === "text") {
				return segment
			}

			return {
				kind: "expression",
				expression: simplifyExpression(
					segment.expression,
					simplification,
				),
				witness: conformanceExpression(segment.conformance),
			}
		}),
		type: node.type,
		position: node.position,
	}
}

function simplifyIntegerValue(
	node: common.typed.IntegerValueNode,
): common.typedSimple.IntegerValueNode {
	return {
		nodeType: "IntegerValue",
		value: node.value,
		type: writtenValueType(node.type),
		position: node.position,
	}
}

function simplifyRationalValue(
	node: common.typed.RationalValueNode,
): common.typedSimple.RationalValueNode {
	return {
		nodeType: "RationalValue",
		numerator: node.numerator,
		denominator: node.denominator,
		type: writtenValueType(node.type),
		position: node.position,
	}
}

function simplifyBooleanValue(
	node: common.typed.BooleanValueNode,
): common.typedSimple.BooleanValueNode {
	return {
		nodeType: "BooleanValue",
		value: node.value,
		type: node.type,
		position: node.position,
	}
}

function simplifyFunctionValue(
	node: common.typed.FunctionValueNode,
	simplification: Simplification,
): common.typedSimple.FunctionValueNode {
	return {
		nodeType: "FunctionValue",
		value: simplifyFunctionDefinition(node.value, simplification),
		type: node.type,
		position: node.position,
	}
}

function simplifyListValue(
	node: common.typed.ListValueNode,
	simplification: Simplification,
): common.typedSimple.ListValueNode {
	return {
		nodeType: "ListValue",
		values: node.values.map((expr) =>
			simplifyExpression(expr, simplification),
		),
		type: writtenValueType(node.type),
		position: node.position,
	}
}

// The key witness travels with the literal. The empty Dictionary has none,
// since it holds no key to compare.
function simplifyDictionaryValue(
	node: common.typed.DictionaryValueNode,
	simplification: Simplification,
): common.typedSimple.DictionaryValueNode {
	return {
		nodeType: "DictionaryValue",
		entries: node.entries.map((entry) => ({
			key: simplifyExpression(entry.key, simplification),
			value: simplifyExpression(entry.value, simplification),
		})),
		keyConformance:
			node.keyConformance === null
				? null
				: conformanceExpression(node.keyConformance),
		type: writtenValueType(node.type),
		position: node.position,
	}
}

function simplifyLookup(
	node: common.typed.LookupNode,
	simplification: Simplification,
): common.typedSimple.LookupNode {
	return {
		nodeType: "Lookup",
		base: simplifyExpression(node.base, simplification),
		member: simplifyIdentifier(node.member),
		type: node.type,
		position: node.position,
		// Set when a Protocol provided the member, which its name can not tell.
		...(node.providedBy === undefined
			? {}
			: { providedBy: node.providedBy }),
		...(node.listStep === undefined ? {} : { listStep: node.listStep }),
		// For a member the base does not spell. These are the tags of a
		// derived `cases`, the hidden Parameter a bounded Type Parameter's
		// member comes from, and the Namespace of a written `cases`.
		...(node.derivedCases === undefined
			? {}
			: { derivedCases: node.derivedCases }),
		...(node.conformanceName === undefined
			? {}
			: { conformanceName: node.conformanceName }),
		...(node.namespaceName === undefined
			? {}
			: { namespaceName: node.namespaceName }),
	}
}

function simplifyIdentifier(
	node: common.typed.IdentifierNode,
): common.typedSimple.IdentifierNode {
	return {
		nodeType: "Identifier",
		name: writtenName(node.content),
		type: node.type,
		position: node.position,
		...(node.host === true ? { host: true as const } : {}),
		...(node.printed === true ? { printed: true as const } : {}),
	}
}

// `@` lowers to `_self`, the receiver of an instance Method. The Enricher
// refuses `@` in a static Method (`at-in-static-method`), so one here is a
// compiler bug, thrown rather than emitted as a dangling name.
function simplifySelf(
	node: common.typed.SelfNode,
	simplification: Simplification,
): common.typedSimple.IdentifierNode {
	if (simplification.inStaticMethod) {
		throw new Error(
			"'@' reached the Simplifier inside a static Method, which is emitted without a receiver",
		)
	}

	return {
		nodeType: "Identifier",
		name: "_self",
		type: node.type,
		position: node.position,
	}
}

function simplifyMatch(
	node: common.typed.MatchNode,
	simplification: Simplification,
): common.typedSimple.MatchNode {
	// `@` in the matched value is the enclosing Method's receiver, so it is
	// simplified before the Handlers lift the static barrier.
	let value = simplifyExpression(node.value, simplification)
	// A Handler is a Function taking the matched value as `_self`, so `@`
	// inside it is bound even within a static Method. The Enricher's Scope
	// lifts the barrier the same way.
	let inHandler = { ...simplification, inStaticMethod: false }

	return {
		nodeType: "Match",
		value,
		// Each alternative is a Handler of its own, with its own bindings
		// ahead of a fresh copy of the shared body.
		// See "Alternatives" in packages/compiler/src/enricher/DEVELOPMENT.md.
		handlers: node.handlers.flatMap((handler) =>
			(handler.alternatives ?? [handler]).map((test) => ({
				...simplifyTest(test, inHandler),
				guard:
					test.guard === null
						? null
						: simplifyExpression(test.guard, inHandler),
				body: simplifyBody(
					"bindings" in test
						? [...test.bindings, ...handler.body]
						: handler.body,
					inHandler,
				),
			})),
		),
		// Every Handler is tested, and the chain ends in a fall-through that
		// reports a compiler bug, until `elide-final-match-test` proves the last.
		finalHandlerIsElse: false,
		type: node.type,
		position: node.position,
	}
}

// The test half of a Handler or an assertion's Matcher: no Guard, no body.
function simplifyTest(
	test: Omit<common.typed.AssertionMatcherNode, "alternatives">,
	simplification: Simplification,
): Omit<common.typedSimple.MatchHandler, "guard" | "body"> {
	return {
		matcher: test.matcher,
		// The Matcher's own descriptor check, until an Optimiser pass finds a
		// cheaper test.
		typeTest: null,
		literal:
			test.literal === null
				? null
				: simplifyExpression(test.literal, simplification),
		memberLiterals:
			test.memberLiterals === null
				? null
				: Object.fromEntries(
						Object.entries(test.memberLiterals).map(
							([name, literal]) => [
								name,
								simplifyExpression(literal, simplification),
							],
						),
					),
		// Types, so nothing to simplify.
		memberTypes: test.memberTypes,
		// Filled by `compile-type-tests`, like `typeTest`.
		memberTests: null,
		listLengths: test.listLengths,
	}
}

// Unlike a Match, no barrier is lifted: `@` in an arm is the surrounding
// receiver. The arms are fresh, since the Simplifier never writes into the
// typed Program; `simplifierInput.spec.ts` checks this.
function simplifyDefine(
	node: common.typed.DefineNode,
	simplification: Simplification,
): common.typedSimple.DefineNode {
	return {
		nodeType: "Define",
		arms: node.arms.map((arm) => ({
			value: simplifyExpression(arm.value, simplification),
			condition: simplifyExpression(arm.condition, simplification),
			// An Essence Boolean, until `unbox-conditions` finds a raw
			// JavaScript one.
			conditionIsRaw: false,
			// Only the Enricher can tell whether a Condition narrowed
			// anything, and the refinement is erased by now, so the claim rides
			// on the node.
			narrows: arm.narrows,
			narrowsBelow: arm.narrowsBelow,
		})),
		otherwise: simplifyExpression(node.otherwise.value, simplification),
		type: node.type,
		position: node.position,
	}
}

// #endregion

// #region Statements

// The assertions are excluded from the parameter Type, so TypeScript checks
// that `simplifyImplementationNode` routes them to `simplifyAssertion`.
function simplifyStatement(
	node: Exclude<
		common.typed.StatementNode,
		| common.typed.ExpectStatementNode
		| common.typed.RequireStatementNode
		| common.typed.RefutableConstantStatementNode
		| common.typed.PatternDeclarationStatementNode
	>,
	simplification: Simplification,
): common.typedSimple.StatementNode {
	switch (node.nodeType) {
		case "ConstantDeclarationStatement":
			return simplifyConstantDeclarationStatement(node, simplification)
		case "VariableDeclarationStatement":
			return simplifyVariableDeclarationStatement(node, simplification)
		case "VariableAssignmentStatement":
			return simplifyVariableAssignmentStatement(node, simplification)
		case "NamespaceDefinitionStatement":
			return simplifyNamespaceDefinitionStatement(node, simplification)
		case "ProtocolDeclarationStatement":
			return simplifyProtocolDeclarationStatement(node, simplification)
		case "TypeAliasStatement":
			return simplifyTypeAliasStatement(node)
		case "ChoiceDeclarationStatement":
			return simplifyChoiceDeclarationStatement(node)
		case "IfElseStatement":
			return simplifyConditional(node, simplification)
		case "IfStatement":
			return simplifyConditional(node, simplification)
		case "ReturnStatement":
			return simplifyReturnStatement(node, simplification)
		case "FunctionStatement":
			return simplifyFunctionStatement(node, simplification)
	}
}

function simplifyConstantDeclarationStatement(
	node: common.typed.ConstantDeclarationStatementNode,
	simplification: Simplification,
): common.typedSimple.VariableDeclarationStatementNode {
	return {
		nodeType: "VariableDeclarationStatement",
		name: simplifyIdentifier(node.name),
		// A Matcher's subject is instrumented whole, so a failing
		// test `constant MATCHER = EXPR` can report what each step answered.
		value:
			node.synthesized === "subject"
				? instrumentAssertion(
						simplifyExpression(node.value, simplification),
						null,
						simplification,
						true,
					).value
				: simplifyExpression(node.value, simplification),
		type: node.type,
		isConstant: true,
		// Every Constant keeps its Position, a Pattern's base included: its
		// value is source the author wrote. The debug adapter steps out of an
		// unmapped statement, so dropping it would end a Step Over early.
		position: node.position,
	}
}

function simplifyVariableDeclarationStatement(
	node: common.typed.VariableDeclarationStatementNode,
	simplification: Simplification,
): common.typedSimple.VariableDeclarationStatementNode {
	return {
		nodeType: "VariableDeclarationStatement",
		name: simplifyIdentifier(node.name),
		value: simplifyExpression(node.value, simplification),
		type: node.type,
		isConstant: false,
		position: node.position,
	}
}

function simplifyVariableAssignmentStatement(
	node: common.typed.VariableAssignmentStatementNode,
	simplification: Simplification,
): common.typedSimple.VariableAssignmentStatementNode {
	return {
		nodeType: "VariableAssignmentStatement",
		name: simplifyIdentifier(node.name),
		value: simplifyExpression(node.value, simplification),
		position: node.position,
	}
}

function simplifyNamespaceDefinitionStatement(
	node: common.typed.NamespaceDefinitionStatementNode,
	simplification: Simplification,
): common.typedSimple.NamespaceDefinitionStatementNode {
	return {
		nodeType: "NamespaceDefinitionStatement",
		name: simplifyIdentifier(node.name),
		properties: Object.fromEntries(
			Object.entries(node.properties).map(([key, value]) => {
				return [key, simplifyExpression(value.value, simplification)]
			}),
		),
		methods: simplifyMethods(node.methods, node.type, simplification),
		nativeShims: node.nativeShims.map((shim) =>
			simplifyNativeShim(
				shim,
				node.type.targetType ?? { kind: "Unknown" },
				simplification,
			),
		),
		type: node.type,
		position: node.position,
	}
}

// The frame a native's default is evaluated in. Like `simplifyMethods`, it
// mangles the name with the Overload slot and gives an instance Method `_self`.
function simplifyNativeShim(
	shim: common.typed.NativeShimNode,
	targetType: common.Type,
	simplification: Simplification,
): common.typedSimple.NativeShimNode {
	let parameters = shim.parameters.map((parameter, index) =>
		simplifyParameter(parameter, index, simplification),
	)

	if (!shim.isStatic) {
		parameters.unshift({
			nodeType: "Parameter",
			externalName: null,
			internalName: {
				nodeType: "Identifier",
				name: "_self",
				type: targetType,
			},
			defaultValue: null,
		})
	}

	// A Record default is merged here as in any Function, so the native gets
	// a whole Record. Built before the witnesses are appended, because the
	// prologue pairs typed and simplified Parameters by position.
	let prologue = recordDefaultPrologue(
		shim.isStatic
			? shim.parameters
			: [receiverPlaceholder(targetType), ...shim.parameters],
		parameters,
		simplification,
	)

	// The hidden trailing witness Parameters, as `simplifyFunctionDefinition`
	// appends them. A call passes its witnesses after the hole it left.
	for (let name of shim.conformances) {
		parameters.push({
			nodeType: "Parameter",
			externalName: null,
			internalName: {
				nodeType: "Identifier",
				name: conformanceParameterName(name),
				type: { kind: "Unknown" },
			},
			defaultValue: null,
		})
	}

	return {
		memberName:
			shim.overloadIndex === null
				? shim.memberName
				: overloadName(shim.memberName, shim.overloadIndex),
		isStatic: shim.isStatic,
		parameters,
		prologue,
	}
}

// The typed counterpart of the unshifted `_self`, so the typed and the
// simplified Parameter lists line up for `recordDefaultPrologue`.
function receiverPlaceholder(
	targetType: common.Type,
): common.typed.ParameterNode {
	return {
		nodeType: "Parameter",
		externalName: null,
		internalName: null,
		position: {
			start: { line: 0, column: 0 },
			end: { line: 0, column: 0 },
		},
		type: targetType,
		inferredType: null,
		defaultValue: null,
	}
}

// A Protocol's requirements erase; the witnesses passed at call sites are
// their whole runtime footprint. Its provided Methods go through
// `simplifyMethods`, which also appends their hidden `Self__conformance`.
function simplifyProtocolDeclarationStatement(
	node: common.typed.ProtocolDeclarationStatementNode,
	simplification: Simplification,
): common.typedSimple.ProtocolDeclarationStatementNode {
	return {
		nodeType: "ProtocolDeclarationStatement",
		name: simplifyIdentifier(node.name),
		identity: node.protocolType.identity,
		// `_self` is the bounded `Self`: whichever conformer called.
		methods: simplifyMethods(
			node.methods,
			{
				kind: "GenericUse",
				name: "Self",
				constraint: node.protocolType.identity,
			},
			simplification,
		),
		position: node.position,
	}
}

function simplifyTypeAliasStatement(
	node: common.typed.TypeAliasStatementNode,
): common.typedSimple.TypeAliasStatementNode {
	return {
		nodeType: "TypeAliasStatement",
		name: simplifyIdentifier(node.name),
		type: node.type,
		position: node.position,
	}
}

// A Choice Declaration erases like a Type Alias; only a Case construction
// reaches the runtime.
function simplifyChoiceDeclarationStatement(
	node: common.typed.ChoiceDeclarationStatementNode,
): common.typedSimple.TypeAliasStatementNode {
	return {
		nodeType: "TypeAliasStatement",
		name: simplifyIdentifier(node.name),
		type: node.type,
		position: node.position,
	}
}

function simplifyConditional(
	node: common.typed.IfElseStatementNode | common.typed.IfStatementNode,
	simplification: Simplification,
): common.typedSimple.ConditionalStatementNode {
	let convertedNode: common.typed.IfElseStatementNode
	if (node.nodeType === "IfStatement") {
		convertedNode = {
			nodeType: "IfElseStatement",
			condition: node.condition,
			narrows: node.narrows,
			// No false body, so nothing reads under the complement and the
			// Enricher never works it out.
			narrowsFalse: false,
			trueBody: node.body,
			falseBody: [],
			position: node.position,
		}
	} else {
		convertedNode = node
	}

	return {
		nodeType: "ConditionalStatement",
		condition: simplifyExpression(convertedNode.condition, simplification),
		// The Enricher's verdicts, whose evidence does not survive
		// simplification.
		narrows: convertedNode.narrows,
		narrowsFalse: convertedNode.narrowsFalse,
		// An Essence Boolean, until `unbox-conditions` finds a raw
		// JavaScript one.
		conditionIsRaw: false,
		trueBody: convertedNode.trueBody.flatMap((node) =>
			simplifyStatements(node, simplification),
		),
		falseBody: convertedNode.falseBody.flatMap((node) =>
			simplifyStatements(node, simplification),
		),
		position: node.position,
	}
}

function simplifyReturnStatement(
	node: common.typed.ReturnStatementNode,
	simplification: Simplification,
): common.typedSimple.ReturnStatementNode {
	return {
		nodeType: "ReturnStatement",
		expression: simplifyExpression(node.expression, simplification),
		position: node.position,
	}
}

function simplifyFunctionStatement(
	node: common.typed.FunctionStatementNode,
	simplification: Simplification,
): common.typedSimple.FunctionStatementNode {
	return {
		nodeType: "FunctionStatement",
		name: simplifyIdentifier(node.name),
		value: simplifyFunctionDefinition(node.value, simplification),
		position: node.position,
	}
}

// #endregion

// #region Helpers

function simplifyMembers(
	members: Record<string, common.typed.ExpressionNode>,
	simplification: Simplification,
): Record<string, common.typedSimple.ExpressionNode> {
	let result: Record<string, common.typedSimple.ExpressionNode> = {}

	for (let [memberKey, memberExpression] of Object.entries(members)) {
		result[memberKey] = simplifyExpression(memberExpression, simplification)
	}

	return result
}

function simplifyMethods(
	methods: common.typed.Methods,
	type: common.Type,
	simplification: Simplification,
): common.typedSimple.Methods {
	let result: common.typedSimple.Methods = {}

	for (let [memberKey, memberValue] of Object.entries(methods)) {
		if (
			memberValue.nodeType === "OverloadedMethod" ||
			memberValue.nodeType === "OverloadedStaticMethod"
		) {
			if (
				memberValue.overloadIndices.length !==
				memberValue.methods.length
			) {
				throw new Error(
					`Overloaded Method '${memberKey}' carries ${memberValue.overloadIndices.length} Overload indices for ${memberValue.methods.length} Overloads`,
				)
			}

			memberValue.methods.forEach((method, index) => {
				// INVARIANT: the `__overload$N` suffix comes from the
				// Overload's slot in the Method Type, not in `methods`, which
				// holds only the bodied Overloads. Call sites resolve against
				// the Type. See "Overload slots" in DEVELOPMENT.md.
				let overloadIndex = memberValue.overloadIndices[index]!
				let newMethod =
					memberValue.nodeType === "OverloadedStaticMethod"
						? simplifyFunctionValue(method, {
								...simplification,
								inStaticMethod: true,
							})
						: simplifyFunctionValue(method, simplification)

				if (memberValue.nodeType === "OverloadedMethod") {
					newMethod.value.parameters.unshift({
						nodeType: "Parameter",
						externalName: null,
						internalName: {
							nodeType: "Identifier",
							name: "_self",
							type,
						},
						defaultValue: null,
					})
				}

				result[overloadName(memberKey, overloadIndex)] = {
					method: newMethod,
					isStatic: memberValue.nodeType === "OverloadedStaticMethod",
				}
			})
		} else {
			let method =
				memberValue.nodeType === "StaticMethod"
					? simplifyFunctionValue(memberValue.method, {
							...simplification,
							inStaticMethod: true,
						})
					: simplifyFunctionValue(memberValue.method, simplification)

			if (memberValue.nodeType === "SimpleMethod") {
				method.value.parameters.unshift({
					nodeType: "Parameter",
					externalName: null,
					internalName: {
						nodeType: "Identifier",
						name: "_self",
						type,
					},
					defaultValue: null,
				})
			}

			result[memberKey] = {
				method,
				isStatic: memberValue.nodeType === "StaticMethod",
			}
		}
	}

	return result
}

// A Parameter that binds no name still needs one in the emitted Function.
// `_0` can not collide with a user Identifier, which never contains `_`.
function simplifyParameter(
	node: common.typed.ParameterNode,
	index: number,
	simplification: Simplification,
): common.typedSimple.ParameterNode {
	let base = parameterBase(node)

	return {
		nodeType: "Parameter",
		externalName: node.externalName
			? simplifyIdentifier(node.externalName)
			: null,
		internalName: base
			? node.lazy === true
				? { ...simplifyIdentifier(base), type: thunkType(node.type) }
				: simplifyIdentifier(base)
			: {
					nodeType: "Identifier",
					name: `_${index}`,
					type: { kind: "Unknown" },
				},
		// A JavaScript default parameter, whose semantics are the language's
		// own. A Record default fills in members of a written Argument, which
		// JavaScript can not, so `recordDefaultPrologue` handles it instead.
		defaultValue:
			node.defaultValue === null || hasRecordDefault(node)
				? null
				: node.lazy === true
					? heldBack(
							simplifyExpression(
								node.defaultValue,
								simplification,
							),
						)
					: simplifyExpression(node.defaultValue, simplification),
	}
}

// A Parameter whose Argument is merged into its default at the callee's
// entry. Asked of the Type, so a complete Record default merges too. See
// "Record defaults" in DEVELOPMENT.md.
function hasRecordDefault(node: common.typed.ParameterNode): boolean {
	return node.defaultValue !== null && node.type.kind === "Record"
}

// The Statements a body opens with, one per Parameter with a Record default:
//
//   options = Record.createRecord({
//     host: options.host,
//     retries: options.retries ?? 3,
//   })
//
// See "Record defaults" in DEVELOPMENT.md.
function recordDefaultPrologue(
	parameters: Array<common.typed.ParameterNode>,
	simplified: Array<common.typedSimple.ParameterNode>,
	simplification: Simplification,
): Array<common.typedSimple.ImplementationNode> {
	if (!parameters.some(hasRecordDefault)) {
		return []
	}

	let prologue: Array<common.typedSimple.ImplementationNode> = []

	for (let [index, parameter] of parameters.entries()) {
		if (!hasRecordDefault(parameter)) {
			continue
		}

		let recordType = parameter.type as common.RecordType
		let defaultValue = parameter.defaultValue!
		// The Parameter and its default, so a coverage point at the merge holds
		// what the default writes.
		let position: common.Position = {
			start: parameter.position.start,
			end: defaultValue.position.end,
		}
		let argument = (): common.typedSimple.IdentifierNode => ({
			nodeType: "Identifier",
			name: simplified[index]!.internalName.name,
			type: recordType,
		})
		// The Argument's own value for a member the default does not supply,
		// which the caller must have written. Only the top level asks, but the
		// path keeps a deeper read correct.
		let read = (path: Array<string>): common.typedSimple.ExpressionNode => {
			let type: common.Type = recordType
			let node: common.typedSimple.ExpressionNode = argument()

			for (let member of path) {
				let memberType: common.Type = (type as common.RecordType)
					.members[member]!

				node = {
					nodeType: "Lookup",
					base: node,
					member: {
						nodeType: "Identifier",
						name: member,
						type: memberType,
					},
					type: memberType,
				}
				type = memberType
			}

			return node
		}

		// The same helpers that give the Parameter's Type its `defaultMembers`
		// and `defaultNesting`, so what a call may leave out and what is filled
		// in agree.
		let supplied = new Set(
			recordDefaultMembers(recordType, defaultValue) ?? [],
		)
		let nesting = recordDefaultNesting(recordType, defaultValue) ?? {}
		let fallbackFor: (
			path: Array<string>,
		) => common.typedSimple.ExpressionNode

		if (defaultValue.nodeType === "RecordValue") {
			fallbackFor = (path) =>
				simplifyExpression(
					defaultMemberAt(defaultValue, path),
					simplification,
				)
		} else {
			let hoisted: common.typedSimple.IdentifierNode = {
				nodeType: "Identifier",
				name: `_default${index}`,
				type: defaultValue.type,
			}

			prologue.push({
				nodeType: "VariableDeclarationStatement",
				name: hoisted,
				value: simplifyExpression(defaultValue, simplification),
				type: defaultValue.type,
				isConstant: true,
				position,
			})

			// One step only: `recordDefaultNesting` names nothing under a
			// default that is not a Literal.
			fallbackFor = (path) => ({
				nodeType: "Lookup",
				base: { ...hoisted },
				member: {
					nodeType: "Identifier",
					name: path[0]!,
					type: recordType.members[path[0]!]!,
				},
				type: recordType.members[path[0]!]!,
			})
		}

		// The Argument itself may be `undefined` only where the default
		// supplies every member. Deeper steps always read optionally.
		let optional = supplied.size === declared(recordType).length

		// One level of the rebuilt Record. A member the default writes as a
		// Record Literal is rebuilt one level in, so a path key merges. See
		// "Record defaults" in DEVELOPMENT.md.
		let rebuild = (
			type: common.RecordType,
			levelSupplied: Set<string>,
			levelNesting: common.DefaultNesting,
			path: Array<string>,
		): common.typedSimple.RecordValueNode => ({
			nodeType: "RecordValue",
			type,
			members: Object.fromEntries(
				declared(type).map((member) => {
					let memberType = type.members[member]!
					let memberPath = [...path, member]

					if (!levelSupplied.has(member)) {
						return [member, read(memberPath)]
					}

					if (Object.hasOwn(levelNesting, member)) {
						let nested = memberType as common.RecordType

						return [
							member,
							rebuild(
								nested,
								new Set(declared(nested)),
								levelNesting[member]!,
								memberPath,
							),
						]
					}

					return [
						member,
						{
							nodeType: "Intrinsic",
							kind: "member-or-default",
							base: argument(),
							path: memberPath,
							fallback: fallbackFor(memberPath),
							optional,
							type: memberType,
							position,
						} satisfies common.typedSimple.MemberOrDefaultNode,
					]
				}),
			),
			position,
		})

		prologue.push({
			nodeType: "VariableAssignmentStatement",
			name: { ...simplified[index]!.internalName },
			value: rebuild(recordType, supplied, nesting, []),
			position,
		})
	}

	return prologue
}

// The members a Record Type declares.
function declared(type: common.RecordType): Array<string> {
	return Object.keys(type.members)
}

// The Expression a Record default writes at one path, such as `server.port`.
// `recordDefaultNesting` makes every step but the last a Record Literal.
function defaultMemberAt(
	value: common.typed.ExpressionNode,
	path: Array<string>,
): common.typed.ExpressionNode {
	let node = value

	for (let member of path) {
		node = (node as common.typed.RecordValueNode).members[member]!
	}

	return node
}

// The holes a call leaves where Parameters took their defaults, through the
// `openArgumentHoles` walk the Rewriter's dispatch branch shares.
function expandOmittedArguments(
	leading: Array<common.typedSimple.ArgumentNode>,
	written: Array<common.typedSimple.ArgumentNode>,
	omittedParameterIndices: Array<number>,
	trailing: Array<common.typedSimple.ArgumentNode>,
): Array<common.typedSimple.ArgumentNode> {
	return openArgumentHoles(
		leading,
		written,
		omittedParameterIndices,
		trailing,
		() => ({
			nodeType: "Argument" as const,
			name: null,
			value: {
				nodeType: "Intrinsic" as const,
				kind: "omitted-argument" as const,
				type: { kind: "Unknown" as const },
			},
		}),
	)
}

// A body that can fall off its end promises unit, or the Validator reported
// `missing-return`. JavaScript would answer `undefined`, which is no Essence
// value, so the empty Record is returned explicitly.
function simplifyBody(
	body: Array<common.typed.ImplementationNode>,
	simplification: Simplification,
): Array<common.typedSimple.ImplementationNode> {
	let simplifiedBody = body.flatMap((node) =>
		simplifyStatements(node, simplification),
	)

	if (bodyDefinitelyReturns(body)) {
		return simplifiedBody
	}

	return [
		...simplifiedBody,
		{
			nodeType: "ReturnStatement",
			expression: {
				nodeType: "RecordValue",
				type: { kind: "Record", members: {} },
				members: {},
			},
		},
	]
}

function simplifyFunctionDefinition(
	node: common.typed.FunctionDefinitionNode,
	simplification: Simplification,
): common.typedSimple.FunctionDefinitionNode {
	// Each Protocol-bounded Type Parameter appends a hidden trailing
	// Parameter, such as `Item__conformance`, in declaration order.
	let conformanceParameters: Array<common.typedSimple.ParameterNode> =
		node.generics
			.filter((generic) => generic.constraint !== null)
			.map((generic) => ({
				nodeType: "Parameter",
				externalName: null,
				internalName: {
					nodeType: "Identifier",
					name: conformanceParameterName(generic.name),
					type: { kind: "Unknown" },
				},
				defaultValue: null,
			}))

	let lazyNames = node.parameters.flatMap((parameter) =>
		parameter.lazy === true && parameter.internalName !== null
			? [positionKey(parameter.internalName.position)]
			: [],
	)

	if (lazyNames.length > 0) {
		return simplifyFunctionDefinitionBody(node, conformanceParameters, {
			...simplification,
			lazyParameters: new Set([
				...simplification.lazyParameters,
				...lazyNames,
			]),
		})
	}

	return simplifyFunctionDefinitionBody(
		node,
		conformanceParameters,
		simplification,
	)
}

function simplifyFunctionDefinitionBody(
	node: common.typed.FunctionDefinitionNode,
	conformanceParameters: Array<common.typedSimple.ParameterNode>,
	simplification: Simplification,
): common.typedSimple.FunctionDefinitionNode {
	let parameters = node.parameters.map((param, index) =>
		simplifyParameter(param, index, simplification),
	)

	return {
		nodeType: "FunctionDefinition",
		parameters: [...parameters, ...conformanceParameters],
		// The prologue opens the body; `simplifyBody` only adds a closing
		// Return.
		// A Parameter's Pattern is written out after it, at the head of
		// the body the author wrote.
		body: [
			...recordDefaultPrologue(
				node.parameters,
				parameters,
				simplification,
			),
			...simplifyBody(
				[...writtenOutParameterPatterns(node.parameters), ...node.body],
				simplification,
			),
		],
		returnType: node.returnType,
		...(node.completing === true ? { completing: true as const } : {}),
	}
}

// #region Lazy Parameters

function positionKey(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

// A read of a lazy Parameter, as the call that evaluates it, or null for any
// other name.
function lazyRead(
	node: common.typed.IdentifierNode,
	simplification: Simplification,
): common.typedSimple.FunctionInvocationNode | null {
	let declaration = node.declaration

	if (
		declaration === undefined ||
		!simplification.lazyParameters.has(positionKey(declaration))
	) {
		return null
	}

	let thunk = { ...simplifyIdentifier(node), type: thunkType(node.type) }
	let read: common.typedSimple.FunctionInvocationNode = {
		nodeType: "FunctionInvocation",
		name: thunk,
		arguments: [],
		type: node.type,
		position: node.position,
	}

	thunkOfRead.set(read, thunk)

	return read
}

// Each read of a lazy Parameter, to the thunk it calls. A read passed on to
// another lazy position hands the thunk itself on, so forwarding costs no
// closure and still evaluates once.
let thunkOfRead = new WeakMap<
	common.typedSimple.ExpressionNode,
	common.typedSimple.ExpressionNode
>()

// What a lazy Parameter holds: a Function of no Parameters answering its Type.
function thunkType(type: common.Type): common.FunctionType {
	return {
		kind: "Function",
		parameterTypes: [],
		generics: [],
		returnType: type,
	}
}

function heldBack(
	expression: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	let thunk = thunkOfRead.get(expression)

	if (thunk !== undefined) {
		return thunk
	}

	return {
		nodeType: "LazyArgument",
		expression,
		type: thunkType(expression.type),
		position: expression.position,
	}
}

// The Arguments with each one at a lazy position held back. A left-out
// Argument stays out, so the callee's default answers.
function withLazyArguments(
	signature: { parameterTypes: Array<common.Parameter> } | null,
	arguments_: Array<common.typedSimple.ArgumentNode>,
	offset = 0,
): Array<common.typedSimple.ArgumentNode> {
	let lazy = lazyIndices(signature)

	if (lazy.size === 0) {
		return arguments_
	}

	return arguments_.map((argument, index) =>
		lazy.has(index + offset) && !isOmitted(argument.value)
			? { ...argument, value: heldBack(argument.value) }
			: argument,
	)
}

function isOmitted(value: common.typedSimple.ExpressionNode): boolean {
	return value.nodeType === "Intrinsic" && value.kind === "omitted-argument"
}

// #endregion

function simplifyArgument(
	node: common.typed.ArgumentNode,
	simplification: Simplification,
): common.typedSimple.ArgumentNode {
	return {
		nodeType: "Argument",
		name: node.name,
		value: simplifyExpression(node.value, simplification),
	}
}
// #endregion

// #region Tests

// One Module's test lowering, installed for the length of
// `simplifyTestsSection` and restored in `finally`. See "Test lowering" in
// DEVELOPMENT.md.
type TestLowering = {
	spans: Array<common.typedSimple.TestSpan>
	lines: Array<string>
	// The lines that end in a `//?` value comment, with the comment's
	// Position, as the tests section carries them.
	valueComments: Map<number, common.Position>
	// The lines already probed, so a Statement the Enricher desugared into
	// several, such as a test's `constant MATCHER = EXPR`, answers once.
	probed: Set<number>
}

function simplifyTestsSection(
	section: common.typed.TestsSectionNode,
	options: SimplifyOptions,
	simplification: Simplification,
): common.typedSimple.TestsSectionNode {
	let lowering: TestLowering = {
		spans: [],
		lines: options.source === undefined ? [] : options.source.split("\n"),
		valueComments: new Map(
			(section.valueComments ?? []).map((position) => [
				position.start.line,
				position,
			]),
		),
		probed: new Set(),
	}

	let tests: Array<common.typedSimple.TestManifestEntry> = []
	let nodes = simplifyTestsNodes(section.nodes, tests, {
		...simplification,
		testLowering: lowering,
	})

	return {
		nodeType: "TestsSection",
		module: modulePathOfTests(section.nodes),
		spans: lowering.spans,
		tests,
		nodes,
	}
}

// The Module path the section's identities are spelled against, read off the
// first item, since all of them carry the same one. Null when there is none.
function modulePathOfTests(
	nodes: Array<common.typed.TestsNode>,
): string | null {
	for (let node of nodes) {
		if (node.nodeType === "Test") {
			return node.identity.modulePath
		}

		if (node.nodeType === "Suite") {
			return node.identity.modulePath
		}
	}

	return null
}

// One Scope's run of Nodes. A test becomes an entry numbered by its place in
// the manifest, and a suite becomes a Scope of its own.
function simplifyTestsNodes(
	nodes: Array<common.typed.TestsNode>,
	tests: Array<common.typedSimple.TestManifestEntry>,
	simplification: Simplification,
): Array<common.typedSimple.TestsNode> {
	return nodes.flatMap<common.typedSimple.TestsNode>((node) => {
		if (node.nodeType === "Test") {
			let index = tests.length
			let interpolated = node.name.nodeType === "InterpolatedStringValue"

			// A table test is one manifest entry per row and one emitted body,
			// which reads whichever row is running.
			if (node.table !== null) {
				for (let row = 0; row < node.table.rows.length; row++) {
					tests.push({
						...manifestEntry(node, interpolated),
						id: testIdentityKey(node.identity, row),
						key: relativeIdentityKey(node.identity, row),
						row,
					})
				}

				return {
					nodeType: "TestRows" as const,
					first: index,
					binding: node.table.binding,
					rows: node.table.rows.map((row) =>
						simplifyExpression(row, simplification),
					),
					bindings: node.table.bindings.flatMap((node) =>
						simplifyStatements(node, simplification),
					),
					name: interpolated
						? simplifyExpression(node.name, simplification)
						: null,
					benchmark: node.form === "benchmark",
					host: simplifyTestHost(node.host, simplification),
					body: probeTestBody(node.body, simplification),
					position: node.position,
				}
			}

			tests.push({
				...manifestEntry(node, interpolated),
				id: testIdentityKey(node.identity),
				key: relativeIdentityKey(node.identity),
				row: null,
			})

			// A property test is one manifest entry and one body, which the
			// runtime runs once per generated case.
			if (node.properties !== null) {
				return {
					nodeType: "TestProperties" as const,
					index,
					name: interpolated
						? simplifyExpression(node.name, simplification)
						: null,
					parameters: node.properties.parameters.map((parameter) => ({
						name: parameter.name,
						generator: simplifyTestGenerator(
							parameter.generator,
							simplification,
						),
					})),
					host: simplifyTestHost(node.host, simplification),
					body: probeTestBody(node.body, simplification),
					position: node.position,
				}
			}

			return {
				nodeType: "TestEntry" as const,
				index,
				// Only an interpolated name; a plain one is in the manifest.
				name: interpolated
					? simplifyExpression(node.name, simplification)
					: null,
				benchmark: node.form === "benchmark",
				host: simplifyTestHost(node.host, simplification),
				body: probeTestBody(node.body, simplification),
				position: node.position,
			}
		}

		if (node.nodeType === "Suite") {
			// Read off the manifest as it fills, since a table test pushes
			// one entry per row.
			let first = tests.length
			let nodes = simplifyTestsNodes(node.nodes, tests, simplification)

			return {
				nodeType: "TestScope" as const,
				first,
				last: tests.length,
				host: simplifyTestHost(node.host, simplification),
				nodes,
				position: node.position,
			}
		}

		return simplifyStatements(node, simplification).map((statement) =>
			probeStatement(statement, simplification),
		)
	})
}

function simplifyTestHost(
	host: Array<common.typed.TestHostBinding>,
	simplification: Simplification,
): Array<common.typedSimple.TestHostBinding> {
	return host.map((binding) => ({
		name: binding.name,
		value: simplifyExpression(binding.value, simplification),
	}))
}

// A Constant the test wrote is probed even without a `//?`, so an editor can
// show each named step's value. A Matcher's subject is reported by its
// assertion instead, and a Pattern Declaration is probed only where a `//?`
// asks.
function probeTestBody(
	body: Array<common.typed.ImplementationNode>,
	simplification: Simplification,
): Array<common.typedSimple.ImplementationNode> {
	return body.flatMap((child) =>
		simplifyStatements(child, simplification).map((statement) =>
			probeStatement(
				statement,
				simplification,
				child.nodeType === "ConstantDeclarationStatement" &&
					child.synthesized === undefined,
			),
		),
	)
}

// A generator with its Expression leaves lowered: a refinement's checks and
// a `Generatable` call.
function simplifyTestGenerator(
	generator: common.typed.TestGenerator,
	simplification: Simplification,
): common.typedSimple.TestGenerator {
	switch (generator.kind) {
		case "list":
			return {
				kind: "list",
				item: simplifyTestGenerator(generator.item, simplification),
			}
		case "dictionary":
			return {
				kind: "dictionary",
				key: simplifyTestGenerator(generator.key, simplification),
				value: simplifyTestGenerator(generator.value, simplification),
				...(generator.keyConformance === undefined
					? {}
					: {
							keyConformance: conformanceExpression(
								generator.keyConformance,
							),
						}),
			}
		case "record":
			return {
				kind: "record",
				members: simplifyGeneratorMembers(
					generator.members,
					simplification,
				),
			}
		case "case":
			return {
				kind: "case",
				tag: generator.tag,
				members: simplifyGeneratorMembers(
					generator.members,
					simplification,
				),
			}
		case "union":
			return {
				kind: "union",
				members: generator.members.map((member) =>
					simplifyTestGenerator(member, simplification),
				),
			}
		case "recursive":
			return {
				kind: "recursive",
				name: generator.name,
				body: simplifyTestGenerator(generator.body, simplification),
			}
		case "refined":
			return {
				kind: "refined",
				name: generator.name,
				base: simplifyTestGenerator(generator.base, simplification),
				binding: generator.binding,
				checks: generator.checks.map((check) =>
					simplifyExpression(check, simplification),
				),
				narrowing: generator.narrowing,
			}
		case "generated":
			return {
				kind: "generated",
				name: generator.name,
				binding: generator.binding,
				call: simplifyExpression(generator.call, simplification),
				shrinkBinding: generator.shrinkBinding,
				shrink: simplifyExpression(generator.shrink, simplification),
			}
		default:
			return generator
	}
}

function simplifyGeneratorMembers(
	members: Array<common.typed.TestGeneratorMember>,
	simplification: Simplification,
): Array<common.typedSimple.TestGeneratorMember> {
	return members.map((member) => ({
		name: member.name,
		generator: simplifyTestGenerator(member.generator, simplification),
	}))
}

// Everything a manifest entry says about a test but its identity, which is
// all a table test's rows share.
function manifestEntry(
	node: common.typed.TestNode,
	interpolated: boolean,
): Omit<common.typedSimple.TestManifestEntry, "id" | "key" | "row"> {
	return {
		name: node.identity.name,
		interpolated,
		suitePath: node.identity.suitePath,
		tags: node.tags,
		focused: node.focused !== null,
		skipped: node.skipped === null ? null : node.skipped.reason,
		benchmark: node.form === "benchmark",
		cases: node.cases,
		position: node.position,
		keywordPosition: node.keywordPosition,
	}
}

// Applies the Module's `//?` value comments to simplified Statements. A probe
// reaches into a Conditional's bodies but not a Function literal's, since it
// promises one value per line.
function probeStatements(
	nodes: Array<common.typedSimple.ImplementationNode>,
	simplification: Simplification,
): Array<common.typedSimple.ImplementationNode> {
	return nodes.map((node) => probeStatement(node, simplification))
}

// `always` probes a written Constant of a test body even without a value
// comment.
function probeStatement(
	node: common.typedSimple.ImplementationNode,
	simplification: Simplification,
	always = false,
): common.typedSimple.ImplementationNode {
	let lowering = simplification.testLowering

	if (lowering === null || (!always && lowering.valueComments.size === 0)) {
		return node
	}

	if (node.nodeType === "ConditionalStatement") {
		return {
			...node,
			trueBody: probeStatements(node.trueBody, simplification),
			falseBody: probeStatements(node.falseBody, simplification),
		}
	}

	// A `//?` stands behind a Statement's last line.
	let line = node.position?.end.line

	if (line === undefined || !(always || lowering.valueComments.has(line))) {
		return node
	}

	if (
		node.nodeType === "VariableDeclarationStatement" ||
		node.nodeType === "VariableAssignmentStatement"
	) {
		let point = probePoint(
			lowering,
			line,
			node.value.position,
			simplification,
		)

		return point === null
			? node
			: {
					...node,
					value: {
						nodeType: "TestTrace",
						kind: "probe",
						point,
						value: node.value,
						type: node.value.type,
						position: node.value.position,
					},
				}
	}

	// Otherwise only an Expression Statement has a value to probe.
	if (isSimpleExpression(node)) {
		let point = probePoint(lowering, line, node.position, simplification)

		return point === null
			? node
			: {
					nodeType: "TestTrace",
					kind: "probe",
					point,
					value: node,
					type: node.type,
					position: node.position,
				}
	}

	return node
}

// One point per value comment, for whichever piece of the line asks first.
function probePoint(
	lowering: TestLowering,
	line: number,
	position: common.Position | undefined,
	simplification: Simplification,
): number | null {
	if (position === undefined || lowering.probed.has(line)) {
		return null
	}

	lowering.probed.add(line)

	return testPoint(position, simplification)
}

function isSimpleExpression(
	node: common.typedSimple.ImplementationNode,
): node is common.typedSimple.ExpressionNode {
	switch (node.nodeType) {
		case "VariableDeclarationStatement":
		case "VariableAssignmentStatement":
		case "NamespaceDefinitionStatement":
		case "ProtocolDeclarationStatement":
		case "TypeAliasStatement":
		case "ConditionalStatement":
		case "ReturnStatement":
		case "FunctionStatement":
		case "TestAssertionStatement":
		case "IntrinsicStatement":
			return false
		default:
			return true
	}
}

// The span from whichever of two positions starts first to the later end.
// `require entry: Integer` writes its Matcher after the value.
function spanOver(
	one: common.Position,
	other: common.Position,
): common.Position {
	let [first, second] =
		one.start.line < other.start.line ||
		(one.start.line === other.start.line &&
			one.start.column <= other.start.column)
			? [one, other]
			: [other, one]

	return { start: first.start, end: second.end }
}

// One instrumented point in the Module's span table, with the source it
// covers, so no reader has to open the file again.
function testPoint(
	position: common.Position,
	simplification: Simplification,
): number {
	let lowering = simplification.testLowering

	// Unreachable outside a tests section. A compiler bug here costs a point
	// with no span rather than the compile.
	if (lowering === null) {
		return -1
	}

	lowering.spans.push({
		position,
		source: sourceOfSpan(lowering.lines, position),
	})

	return lowering.spans.length - 1
}

// Essence Positions are 1-based, and the end column is one past the last
// character.
function sourceOfSpan(lines: Array<string>, position: common.Position): string {
	let { start, end } = position

	if (start.line === end.line) {
		return (lines[start.line - 1] ?? "").slice(
			start.column - 1,
			end.column - 1,
		)
	}

	return [
		(lines[start.line - 1] ?? "").slice(start.column - 1),
		...lines.slice(start.line, end.line - 1),
		(lines[end.line - 1] ?? "").slice(0, end.column - 1),
	].join("\n")
}

// `expect EXPR`, `require EXPR` and the Matcher and snapshot forms. Only the
// Boolean form is instrumented here; a Matcher's subject was instrumented as
// the Constant in front of it.
function simplifyAssertion(
	node: common.typed.ExpectStatementNode | common.typed.RequireStatementNode,
	simplification: Simplification,
): common.typedSimple.TestAssertionStatementNode {
	let form =
		node.nodeType === "ExpectStatement"
			? ("expect" as const)
			: node.fromConstant === true
				? ("constant" as const)
				: ("require" as const)
	// Asked of the typed node, where an overloaded `is` is not yet mangled.
	let operands = comparedOperands(node.value)
	// What a failure underlines: the asserted Expression, or the span over
	// the Matcher and the value, in either order, or to the snapshot's end.
	let point = testPoint(
		node.matcher !== null
			? spanOver(node.matcher.matcherPosition, node.value.position)
			: node.snapshot !== null
				? {
						start: node.value.position.start,
						end: node.snapshot.position.end,
					}
				: node.value.position,
		simplification,
	)

	// A snapshot records the rendered value, which the Enricher already
	// built. Its `slot` point is where a run writes the recorded value.
	if (node.snapshot !== null) {
		return {
			nodeType: "TestAssertionStatement",
			form,
			point,
			value: simplifyExpression(node.value, simplification),
			matcher: null,
			snapshot: {
				name: node.snapshot.name,
				recorded: node.snapshot.recorded,
				slot: testPoint(node.snapshot.valuePosition, simplification),
			},
			comparison: null,
			position: node.position,
		}
	}

	if (node.matcher !== null) {
		return {
			nodeType: "TestAssertionStatement",
			form,
			point,
			value: simplifyExpression(node.value, simplification),
			matcher: assertionHandler(node.matcher, simplification),
			...(node.matcher.alternatives === undefined
				? {}
				: {
						alternatives: node.matcher.alternatives.map((matcher) =>
							assertionHandler(matcher, simplification),
						),
					}),
			snapshot: null,
			comparison: null,
			position: node.position,
		}
	}

	let instrumented = instrumentAssertion(
		simplifyExpression(node.value, simplification),
		operands,
		simplification,
	)

	return {
		nodeType: "TestAssertionStatement",
		form,
		point,
		value: instrumented.value,
		matcher: null,
		snapshot: null,
		comparison: instrumented.comparison,
		position: node.position,
	}
}

// An assertion's Matcher as a `match` Handler, so one emission serves both.
// `compile-type-tests` fills `typeTest` and `memberTests` later.
// `constant MATCHER = EXPR else { … }`, whose test is a Match Handler's.
function simplifyRefutableConstant(
	node: common.typed.RefutableConstantStatementNode,
	simplification: Simplification,
): common.typedSimple.RefutableConstantStatementNode {
	return {
		nodeType: "RefutableConstantStatement",
		value: simplifyExpression(node.value, simplification),
		matcher: assertionHandler(node.matcher, simplification),
		...(node.matcher.alternatives === undefined
			? {}
			: {
					alternatives: node.matcher.alternatives.map((matcher) =>
						assertionHandler(matcher, simplification),
					),
				}),
		otherwise: simplifyBody(node.otherwise, simplification),
		position: node.position,
	}
}

function assertionHandler(
	matcher: Omit<common.typed.AssertionMatcherNode, "alternatives">,
	simplification: Simplification,
): common.typedSimple.MatchHandler {
	return { ...simplifyTest(matcher, simplification), guard: null, body: [] }
}

// Where the two operands of an asserted comparison were written. Any
// one-Argument `is` or `isNot` that answers a Boolean counts as an equality.
function comparedOperands(
	node: common.typed.ExpressionNode,
): TestOperands | null {
	if (
		node.nodeType !== "MethodInvocation" ||
		(node.member.name !== "is" && node.member.name !== "isNot") ||
		node.type.kind !== "Boolean" ||
		node.arguments.length !== 1
	) {
		return null
	}

	return {
		kind: node.member.name,
		left: node.base.position,
		right: node.arguments[0]!.value.position,
	}
}

type TestOperands = {
	kind: "is" | "isNot"
	left: common.Position
	right: common.Position
}

// Wraps every call and member read in a point, so a failure reports what each
// part answered. A comparison's operands are wrapped whatever they are, since
// the diff needs both values.
function instrumentAssertion(
	value: common.typedSimple.ExpressionNode,
	operands: TestOperands | null,
	// Whether the outermost Expression gets a point. An asserted Boolean's
	// value is the assertion's own answer; a Matcher's subject needs one.
	simplification: Simplification,
	traceRoot = false,
): {
	value: common.typedSimple.ExpressionNode
	comparison: common.typedSimple.TestComparison | null
} {
	let left: number | null = null
	let right: number | null = null

	let walk = (
		node: common.typedSimple.ExpressionNode,
		isRoot: boolean,
	): common.typedSimple.ExpressionNode => {
		let walked = instrumentChildren(node, (child) => walk(child, false))
		let side =
			operands === null || node.position === undefined
				? null
				: samePosition(node.position, operands.left)
					? "left"
					: samePosition(node.position, operands.right)
						? "right"
						: null

		if (
			side === null &&
			((isRoot && !traceRoot) || (!isRoot && !isTraceable(node)))
		) {
			return walked
		}

		let point = testPoint(node.position ?? emptyPosition, simplification)

		if (side === "left") {
			left = point
		} else if (side === "right") {
			right = point
		}

		return {
			nodeType: "TestTrace",
			kind: "trace",
			point,
			value: walked,
			type: node.type,
			position: node.position,
		}
	}

	let instrumented = walk(value, true)

	return {
		value: instrumented,
		comparison:
			operands === null || left === null || right === null
				? null
				: { kind: operands.kind, left, right },
	}
}

const emptyPosition: common.Position = {
	start: { line: 0, column: 0 },
	end: { line: 0, column: 0 },
}

// A call's answer, a completed one included, and a member read are worth a
// point. A literal or a bare name shows nothing a report does not.
function isTraceable(node: common.typedSimple.ExpressionNode): boolean {
	return (
		node.nodeType === "MethodInvocation" ||
		node.nodeType === "UnionMethodInvocation" ||
		node.nodeType === "FunctionInvocation" ||
		node.nodeType === "Lookup" ||
		node.nodeType === "Complete"
	)
}

// `Number.pi`, as the callee of `Number.pi()`.
function isStaticMethodName(node: common.typedSimple.ExpressionNode): boolean {
	return (
		node.nodeType === "Lookup" &&
		node.base.nodeType === "Identifier" &&
		node.base.type.kind === "Namespace"
	)
}

// The Expression positions an asserted Expression evaluates, and only those.
// A `match` is left whole. See "Assertion tracing" in DEVELOPMENT.md.
function instrumentChildren(
	node: common.typedSimple.ExpressionNode,
	walk: (
		child: common.typedSimple.ExpressionNode,
	) => common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	switch (node.nodeType) {
		case "MethodInvocation":
			return { ...node, arguments: walkArguments(node.arguments, walk) }
		case "UnionMethodInvocation":
			return {
				...node,
				base: walk(node.base),
				arguments: walkArguments(node.arguments, walk),
			}
		case "FunctionInvocation":
			return {
				...node,
				// A static Method's name stays bare. The Rewriter reads it to
				// pick the shim that fills in a left-out Argument.
				name: isStaticMethodName(node.name)
					? node.name
					: walk(node.name),
				arguments: walkArguments(node.arguments, walk),
			}
		case "Lookup":
			return { ...node, base: walk(node.base) }
		case "Combination":
			return { ...node, lhs: walk(node.lhs), rhs: walk(node.rhs) }
		case "RecordValue":
			return {
				...node,
				members: Object.fromEntries(
					Object.entries(node.members).map(([name, member]) => [
						name,
						walk(member),
					]),
				),
			}
		case "ListValue":
			return { ...node, values: node.values.map((value) => walk(value)) }
		case "DictionaryValue":
			return {
				...node,
				entries: node.entries.map((entry) => ({
					key: walk(entry.key),
					value: walk(entry.value),
				})),
			}
		case "CaseValue":
			return node.value === null
				? node
				: { ...node, value: walk(node.value) }
		case "DistinctRecord":
			return { ...node, value: walk(node.value) }
		// A `define` is Expressions throughout, so each Condition and answer
		// is traced. An arm that was not taken records nothing.
		case "Define":
			return {
				...node,
				arms: node.arms.map((arm) => ({
					...arm,
					condition: walk(arm.condition),
					value: walk(arm.value),
				})),
				otherwise: walk(node.otherwise),
			}
		case "InterpolatedStringValue":
			return {
				...node,
				segments: node.segments.map((segment) =>
					segment.kind === "expression"
						? { ...segment, expression: walk(segment.expression) }
						: segment,
				),
			}
		// The operand answers a Future, which a report can not show, so only
		// what it is built from is traced.
		case "Start":
		case "Complete":
			return {
				...node,
				expression: instrumentChildren(node.expression, walk),
			}
		default:
			return node
	}
}

function walkArguments(
	args: Array<common.typedSimple.ArgumentNode>,
	walk: (
		child: common.typedSimple.ExpressionNode,
	) => common.typedSimple.ExpressionNode,
): Array<common.typedSimple.ArgumentNode> {
	return args.map((argument) => ({
		...argument,
		value: walk(argument.value),
	}))
}

// #endregion
