import type { common } from "@essence-lang/interfaces"

import type { FieldsHolding, MapChoice } from "../visitor/table"
import { simpleChildMap, type SimpleNode } from "../visitor/typedSimple"

// The one bottom-up walk every pass shares. It never mutates, and hands back
// an unchanged Node as itself. See "The shared walk" in DEVELOPMENT.md.

type ExpressionNode = common.typedSimple.ExpressionNode
type ImplementationNode = common.typedSimple.ImplementationNode

// One Expression in, its replacement out. Answering the argument leaves it
// alone.
type ExpressionRewrite = (node: ExpressionNode) => ExpressionNode

// One Node in a Statement position, which an Expression written for its
// effects also stands in. Such a Node is offered to both hooks.
type StatementRewrite = (node: ImplementationNode) => ImplementationNode

// A whole body, after each Statement in it was walked. The one hook that may
// change how many Statements there are. Answer the given array to change
// nothing.
type BodyRewrite = (
	nodes: Array<ImplementationNode>,
) => Array<ImplementationNode>

// The hooks a pass asks for, all offered by one walk. See "Hooks" in
// DEVELOPMENT.md.
type NodeRewrites = {
	expression?: ExpressionRewrite
	statement?: StatementRewrite
	body?: BodyRewrite
	// Whether to descend into a Parameter's default, which has no Statement
	// before it to lift work into. A pass that rewrites in place, or only
	// reads, asks.
	parameterDefaults?: true
	// Offered each whole default after it was walked, where a walk descends
	// into defaults.
	parameterDefault?: ExpressionRewrite
}

// What the walk does with the nodes a field holds. See "Positions" in
// DEVELOPMENT.md.
type Role =
	// Walked, then offered to the `expression` hook.
	| "expression"
	// Walked, then offered to the `statement` hook. An Expression standing
	// there is offered to the `expression` hook first.
	| "statement"
	// Each walked as a Statement, then the whole run offered to `body`.
	| "body"
	// A run of tests: a test is walked as its parts, anything else as a
	// Statement, and no hook sees the run whole.
	| "tests"
	// A Parameter's default, walked only where a pass asked for defaults.
	| "default"
	// Walked, but not offered, since it is no value of its own.
	| "through"
	// Never walked, since it is no value.
	| "skip"

// Every field of every kind that holds a node, as the type checker reads the
// simplified tree.
type PositionField = FieldsHolding<SimpleNode, SimpleNode>

type PositionRoles = {
	[Kind in PositionField["kind"]]: Record<
		Extract<Extract<PositionField, { kind: Kind }>["field"], string>,
		Role
	>
}

// The role of every field that holds a node, per kind. The type checker
// refuses a kind or a field left out, so a new position is placed here
// before any pass can miss it. A field inside a container is named as the
// container's own, as a Handler's `guard`.
const positionRoles: PositionRoles = {
	// The import and export sections and the coverage table are emitted as
	// written.
	Program: {
		imports: "skip",
		implementation: "through",
		exports: "skip",
		tests: "through",
		coverage: "skip",
	},
	ImplementationSection: { nodes: "body" },
	ImportSection: { entries: "skip" },
	ExportSection: { entries: "skip" },
	// Not `body`, so no hook can drop a test. Each test's own body is one.
	TestsSection: { nodes: "tests" },
	// A `with`'s values, read as the container's own `value`, are Expressions
	// of the Module.
	TestScope: { value: "expression", nodes: "tests" },
	TestEntry: { name: "expression", value: "expression", body: "body" },
	// The bindings are Statements, but not a body, which could part them from
	// their row.
	TestRows: {
		name: "expression",
		rows: "expression",
		bindings: "statement",
		value: "expression",
		body: "body",
	},
	// A generator's Expressions are ordinary Expressions of the Module.
	TestProperties: {
		name: "expression",
		keyConformance: "expression",
		checks: "expression",
		call: "expression",
		shrink: "expression",
		value: "expression",
		body: "body",
	},
	Start: { expression: "expression" },
	Complete: { expression: "expression" },
	// Evaluated when the callee reads it, never before. No pass lifts an
	// Expression out of it, since only Statement positions are lifted from.
	LazyArgument: { expression: "expression" },
	// An instrumented point is offered as the Expression it wraps, and a
	// coverage counter likewise.
	TestTrace: { value: "expression" },
	CoverageCounter: { value: "expression" },
	CaseValue: { value: "expression" },
	DistinctRecord: { value: "expression" },
	// A witness of the group is no value of its own, and its conditions stand
	// in the group's.
	ConformanceValue: {
		conditions: "expression",
		groupConditions: "expression",
		providedWitnesses: "skip",
		associatedWitnesses: "expression",
	},
	ComposedConformance: { parts: "expression" },
	ExistentialValue: { value: "expression", witness: "expression" },
	OpenedMethodInvocation: { receiver: "expression", arguments: "through" },
	FunctionInvocation: { name: "expression", arguments: "through" },
	// The base names the Namespace, and is no value.
	MethodInvocation: { base: "skip", arguments: "through" },
	// A dispatch case's own Arguments, its witnesses, the Function literals
	// compiled for its Method and the witnesses it boxes with are Expressions
	// the Program evaluates.
	UnionMethodInvocation: {
		base: "expression",
		arguments: "through",
		conformanceArguments: "through",
		argument: "through",
		witness: "expression",
	},
	RecordValue: { members: "expression" },
	InterpolatedStringValue: {
		expression: "expression",
		witness: "expression",
	},
	FunctionValue: { value: "through" },
	ListValue: { values: "expression" },
	DictionaryValue: {
		key: "expression",
		value: "expression",
		keyConformance: "expression",
	},
	Lookup: { base: "expression", member: "skip" },
	Combination: {
		lhs: "expression",
		rhs: "expression",
		keyConformance: "expression",
	},
	// `memberTypes` holds Types, but `memberTests`, which `compile-type-tests`
	// compiled them into, holds Expressions.
	Match: {
		value: "expression",
		typeTest: "expression",
		literal: "expression",
		memberLiterals: "expression",
		memberTests: "expression",
		guard: "expression",
		body: "body",
	},
	Define: {
		condition: "expression",
		value: "expression",
		otherwise: "expression",
	},
	// A lowered operation's operands are the Invocation's Arguments, in their
	// order. An inlined loop's Parameters are bindings.
	Intrinsic: {
		value: "expression",
		descriptor: "expression",
		operand: "expression",
		other: "expression",
		left: "expression",
		right: "expression",
		members: "expression",
		payload: "expression",
		values: "expression",
		receiver: "expression",
		arguments: "expression",
		test: "expression",
		conformanceArguments: "expression",
		from: "expression",
		through: "expression",
		items: "expression",
		seed: "expression",
		parameters: "skip",
		body: "body",
		lhs: "expression",
		rhs: "expression",
		base: "expression",
		fallback: "expression",
	},
	VariableDeclarationStatement: { name: "skip", value: "expression" },
	VariableAssignmentStatement: { name: "skip", value: "expression" },
	// A Method's Function literal is emitted as a class member, not a value,
	// so it is walked but not offered. A native shim's prologue merges a
	// Record default.
	NamespaceDefinitionStatement: {
		name: "skip",
		properties: "expression",
		method: "through",
		parameters: "through",
		prologue: "body",
	},
	ProtocolDeclarationStatement: { name: "skip", method: "through" },
	TypeAliasStatement: { name: "skip" },
	ConditionalStatement: {
		condition: "expression",
		trueBody: "body",
		falseBody: "body",
	},
	ReturnStatement: { expression: "expression" },
	FunctionStatement: { name: "skip", value: "through" },
	// Walked as the Handler it holds.
	TestAssertionStatement: {
		value: "expression",
		typeTest: "expression",
		literal: "expression",
		memberLiterals: "expression",
		memberTests: "expression",
		guard: "expression",
		body: "body",
	},
	// Walked as the Handler it holds, then the block that runs where it fails.
	RefutableConstantStatement: {
		value: "expression",
		typeTest: "expression",
		literal: "expression",
		memberLiterals: "expression",
		memberTests: "expression",
		guard: "expression",
		body: "body",
		otherwise: "body",
	},
	// The Arguments a turn evaluates, then the values it assigns. None is a
	// Statement, which a pass could move.
	TailCallStatement: { value: "expression" },
	IntrinsicStatement: {
		name: "skip",
		value: "expression",
		typeTest: "expression",
		literal: "expression",
		memberLiterals: "expression",
		memberTests: "expression",
		guard: "expression",
		body: "body",
		expression: "expression",
		from: "expression",
		through: "expression",
		items: "expression",
		seed: "expression",
		parameters: "skip",
	},
	FunctionDefinition: { parameters: "through", body: "body" },
	// A Parameter is a binding, not a value.
	Parameter: {
		externalName: "skip",
		internalName: "skip",
		defaultValue: "default",
	},
	Argument: { value: "expression" },
}

// The Statement kinds, which stand only where a Statement may.
const statementKinds: Record<
	common.typedSimple.StatementNode["nodeType"],
	true
> = {
	VariableDeclarationStatement: true,
	VariableAssignmentStatement: true,
	NamespaceDefinitionStatement: true,
	ProtocolDeclarationStatement: true,
	TypeAliasStatement: true,
	ConditionalStatement: true,
	ReturnStatement: true,
	FunctionStatement: true,
	TestAssertionStatement: true,
	RefutableConstantStatement: true,
	TailCallStatement: true,
	IntrinsicStatement: true,
}

const testKinds: Record<
	Exclude<common.typedSimple.TestsNode, ImplementationNode>["nodeType"],
	true
> = {
	TestEntry: true,
	TestRows: true,
	TestProperties: true,
	TestScope: true,
}

const roleMaps: Record<Role, MapChoice> = {
	expression: { child: walkExpression },
	statement: { child: walkImplementation },
	body: { list: walkBody },
	tests: { child: walkTestsNode },
	default: { child: walkDefault },
	through: { child: walkThrough },
	skip: null,
}

const mapChildren = simpleChildMap<NodeRewrites>((kind, place) => {
	let roles = positionRoles as Record<string, Record<string, Role>>
	let role = roles[kind]?.[place.field]

	if (role === undefined) {
		throw new Error(`No position role for '${kind}.${place.field}'.`)
	}

	return roleMaps[role]
})

// Bottom-up for Statements too: a Statement's Expressions and bodies are
// rewritten before it is offered.
export function rewriteNodes(
	program: common.typedSimple.Program,
	rewrites: NodeRewrites,
): common.typedSimple.Program {
	return mapChildren(program, rewrites)
}

export function rewriteExpressions(
	program: common.typedSimple.Program,
	rewrite: ExpressionRewrite,
	options: { parameterDefaults?: true } = {},
): common.typedSimple.Program {
	return rewriteNodes(program, { ...options, expression: rewrite })
}

export function rewriteStatements(
	program: common.typedSimple.Program,
	rewrite: StatementRewrite,
): common.typedSimple.Program {
	return rewriteNodes(program, { statement: rewrite })
}

// One Expression, walked as a Program's Expressions are. See "Positions" in
// DEVELOPMENT.md.
export function rewriteExpressionsIn(
	node: ExpressionNode,
	rewrite: ExpressionRewrite,
): ExpressionNode {
	return walkExpression(node, { expression: rewrite })
}

function walkExpression(
	node: ExpressionNode,
	rewrites: NodeRewrites,
): ExpressionNode {
	let walked = mapChildren(node, rewrites)

	return rewrites.expression === undefined
		? walked
		: rewrites.expression(walked)
}

// Every Statement position, offered once, after its children.
function walkImplementation(
	node: ImplementationNode,
	rewrites: NodeRewrites,
): ImplementationNode {
	let walked =
		node.nodeType in statementKinds
			? mapChildren(node, rewrites)
			: walkExpression(node as ExpressionNode, rewrites)

	return rewrites.statement === undefined
		? walked
		: rewrites.statement(walked)
}

// One run of Statements, walked and then offered whole. Every body goes
// through this, once.
function walkBody(
	nodes: Array<ImplementationNode>,
	rewrites: NodeRewrites,
): Array<ImplementationNode> {
	let walked: Array<ImplementationNode> | undefined

	for (let index = 0; index < nodes.length; index++) {
		let node = nodes[index]!
		let result = walkImplementation(node, rewrites)

		if (walked === undefined) {
			if (result === node) {
				continue
			}

			walked = nodes.slice(0, index)
		}

		walked.push(result)
	}

	let run = walked ?? nodes

	return rewrites.body === undefined ? run : rewrites.body(run)
}

function walkTestsNode(
	node: common.typedSimple.TestsNode,
	rewrites: NodeRewrites,
): common.typedSimple.TestsNode {
	return node.nodeType in testKinds
		? mapChildren(node, rewrites)
		: walkImplementation(node as ImplementationNode, rewrites)
}

// The one place a default is walked, for a Function, a Method, and the
// bodiless frame synthesized for a native's defaults.
function walkDefault(
	node: ExpressionNode,
	rewrites: NodeRewrites,
): ExpressionNode {
	if (rewrites.parameterDefaults === undefined) {
		return node
	}

	let walked = walkExpression(node, rewrites)

	return rewrites.parameterDefault?.(walked) ?? walked
}

function walkThrough(node: SimpleNode, rewrites: NodeRewrites): SimpleNode {
	return mapChildren(node, rewrites)
}
