import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { countOf, describeType, withArticle } from "../helpers/describe"
import { type ArgumentPosition } from "../types/inference"
import { applyGenericBindings } from "../types/substitution"
import { positionWasRefused } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { insideRefusedCall, underRefusedCall } from "./refusedCalls"
import { lookupTypeOf } from "./resolvers"
import {
	answersStepOffTypeParameter,
	stepOffValueAdvice,
	stopsAtUndecidedStep,
} from "./typeParameterSteps"

// `.price` and `.address.city`: the Function the compiler writes for the
// position the path stands in. See "Member paths" in DEVELOPMENT.md.
export function enrichMemberPath(
	node: parser.MemberPathNode,
	enrichment: Enrichment,
	expected: common.Type | null = null,
): common.typed.MemberPathNode {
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
function memberPathRootType(expected: common.Type | null): common.Type | null {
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
function memberPathStepTypes(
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
function memberPathSignature(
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

// What one candidate's Parameter Type makes of a member path. See
// "Arguments that read their position" in DEVELOPMENT.md.
export function probedMemberPathType(
	node: parser.MemberPathNode,
	expectedType: common.Type,
	enrichment: Enrichment,
): common.Type {
	let rootType = memberPathRootType(expectedType)

	if (rootType === null) {
		return { kind: "Error" }
	}

	let stepTypes = memberPathStepTypes(node, rootType, enrichment.trial())
	let returnType = stepTypes[stepTypes.length - 1] ?? { kind: "Error" }

	if (stepTypes.some((stepType) => stepType.kind === "Error")) {
		return { kind: "Error" }
	}

	return memberPathSignature(rootType, returnType)
}

// The Function a member path stands for at its position: its Parameter under
// the call's bindings. A path the match stopped at an undecided Type Parameter
// reads the Parameter as the match did. That step then reports, rather than
// the Error its own hole bound. A position that is no Function of one
// Parameter gives the path nothing to read.
function memberPathTypeAt(
	node: parser.MemberPathNode,
	position: ArgumentPosition,
	enrichment: Enrichment,
): common.Type | null {
	let { expectedType, bindings } = position
	let rootType = memberPathRootType(expectedType)

	if (rootType === null) {
		return null
	}

	let stepTypes = memberPathStepTypes(node, rootType, enrichment.trial())

	if (bindings === null || stopsAtUndecidedStep(rootType, stepTypes)) {
		return expectedType
	}

	return applyGenericBindings(expectedType, bindings)
}

// A member path Argument, read at the position its call read it at. Read at
// none, as a refused call's reports read it, it says nothing.
export function enrichMemberPathArgument(
	node: parser.MemberPathNode,
	enrichment: Enrichment,
	position: ArgumentPosition | null,
): common.typed.MemberPathNode {
	if (position === null) {
		return underRefusedCall(() => enrichMemberPath(node, enrichment))
	}

	return enrichMemberPath(
		node,
		enrichment,
		memberPathTypeAt(node, position, enrichment),
	)
}
