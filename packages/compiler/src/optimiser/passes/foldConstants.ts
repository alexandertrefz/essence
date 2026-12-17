import type { common } from "@essence-lang/interfaces"

import {
	evaluatePrimitive,
	integerLiteral,
	type Literal,
	rationalLiteral,
} from "../../helpers/literalPrimitives"
import { withoutOverloadSuffix } from "../../helpers/names"
import type { OptimiserPass } from "../index"
import { isPureExpression, printingNamespaceOf } from "../purity"
import { rewriteExpressions } from "../walk"

// Replaces an operation on literals with its answer, computed as the Program
// would compute it by `evaluatePrimitive`. This pass decides only which
// operations fold. See "fold-constants" in DEVELOPMENT.md.

export const foldConstants: OptimiserPass = {
	name: "fold-constants",
	run: (program, namespaces) => {
		// A nested Namespace named after a builtin may answer anything.
		let shadowed = namespaces.nested

		// A fold answers an Expression with an Expression, so defaults are
		// safe.
		return rewriteExpressions(program, (node) => fold(node, shadowed), {
			parameterDefaults: true,
		})
	},
}

// The most decimal digits a folded number may have. A larger answer is left to
// run. Sums and products stay within the digits written. Concatenation never
// outgrows its literals.
const MAXIMUM_FOLDED_DIGITS = 4096
const MAXIMUM_FOLDED_MAGNITUDE = 10n ** BigInt(MAXIMUM_FOLDED_DIGITS)

// A known condition is folded, but its `define` or `if` keeps every arm, in
// which a coverage counter may stand.
function fold(
	node: common.typedSimple.ExpressionNode,
	shadowed: ReadonlySet<string>,
): common.typedSimple.ExpressionNode {
	switch (node.nodeType) {
		case "MethodInvocation":
			return foldInvocation(node, shadowed)
		case "InterpolatedStringValue":
			return foldInterpolation(node, shadowed)
		case "Intrinsic":
			return foldIntrinsic(node)
		default:
			return node
	}
}

// The intrinsics `lower-scalar-operations` leaves, each Integer's Method on
// raw numbers. A raw test is never folded, since a `BooleanValue` in a
// JavaScript `if` is always true.
function foldIntrinsic(
	node: common.typedSimple.IntrinsicNode,
): common.typedSimple.ExpressionNode {
	if (node.kind === "raw-arithmetic") {
		return answerNode(
			evaluateOn("Integer", RAW_METHODS[node.operator], [
				node.left,
				node.right,
			]),
			node,
		)
	}

	if (
		node.kind !== "essence-boolean" ||
		node.value.nodeType !== "Intrinsic"
	) {
		return node
	}

	let test = node.value

	if (test.kind === "raw-compare") {
		return answerNode(
			evaluateOn("Integer", RAW_METHODS[test.operator], [
				test.left,
				test.right,
			]),
			node,
		)
	}

	// Integers alone. String equality depends on Unicode tables, which the
	// compiler's JavaScript need not share with the Program's.
	if (test.kind === "raw-equals" && test.scalar === "Integer") {
		return answerNode(
			evaluateOn("Integer", test.negated ? "isNot" : "is", [
				test.left,
				test.right,
			]),
			node,
		)
	}

	return node
}

const RAW_METHODS = {
	"+": "add",
	"-": "subtract",
	"*": "multiply",
	"<": "isLessThan",
	">": "isGreaterThan",
	"<=": "isLessThanOrEqualTo",
	">=": "isGreaterThanOrEqualTo",
} as const

// The Methods each Namespace folds, and the kind every operand must be. `divide`
// and `quotient` answer an Optional, `compare` a Case, and `raise` may outgrow
// the Program, so none folds. String equality is left to run, for the reason
// `foldIntrinsic` gives.
type FoldedMethods = {
	kind: "Integer" | "Rational" | "String"
	members: ReadonlySet<string>
}

const ARITHMETIC_AND_COMPARISONS = new Set([
	"negate",
	"absolute",
	"add",
	"subtract",
	"multiply",
	"is",
	"isNot",
	"isLessThan",
	"isGreaterThan",
	"isLessThanOrEqualTo",
	"isGreaterThanOrEqualTo",
])

// A refinement's Method keeps its Namespace's name. A non-zero number's
// `multiply`, `negate` and `absolute`, and a non-negative or positive one's
// sums and products, are its base's own. `reciprocal` is not folded.
const NON_ZERO = new Set(["multiply", "negate", "absolute"])
const SUMS_AND_PRODUCTS = new Set(["add", "multiply"])

const FOLDED_METHODS: Record<string, FoldedMethods> = {
	Integer: { kind: "Integer", members: ARITHMETIC_AND_COMPARISONS },
	NonZeroInteger: { kind: "Integer", members: NON_ZERO },
	NonNegativeInteger: { kind: "Integer", members: SUMS_AND_PRODUCTS },
	PositiveInteger: { kind: "Integer", members: SUMS_AND_PRODUCTS },
	Rational: { kind: "Rational", members: ARITHMETIC_AND_COMPARISONS },
	// A written `1/2` is a `NonZeroRational`.
	NonZeroRational: { kind: "Rational", members: NON_ZERO },
	NonNegativeRational: { kind: "Rational", members: SUMS_AND_PRODUCTS },
	PositiveRational: { kind: "Rational", members: SUMS_AND_PRODUCTS },
	// Concatenation, JavaScript's `+` on what the values hold.
	String: { kind: "String", members: new Set(["append", "prepend"]) },
}

function foldInvocation(
	node: common.typedSimple.MethodInvocationNode,
	shadowed: ReadonlySet<string>,
): common.typedSimple.ExpressionNode {
	if (
		shadowed.has(node.base.name) ||
		!Object.hasOwn(FOLDED_METHODS, node.base.name)
	) {
		return node
	}

	let folded = FOLDED_METHODS[node.base.name]!
	let member = withoutOverloadSuffix(node.member.name)

	if (!folded.members.has(member)) {
		return node
	}

	let operands = foldableOperands(node, folded.kind, shadowed)

	return operands === null
		? node
		: answerNode(evaluateOn(folded.kind, member, operands), node)
}

// A hole whose value is a literal and whose `toString` can be carried out
// becomes text. All text is a String literal.
function foldInterpolation(
	node: common.typedSimple.InterpolatedStringValueNode,
	shadowed: ReadonlySet<string>,
): common.typedSimple.ExpressionNode {
	let changed = false
	let segments: Array<common.typedSimple.InterpolationSegmentNode> = []

	for (let segment of node.segments) {
		let text =
			segment.kind === "text"
				? segment.value
				: renderedHole(segment, shadowed)

		if (text === null) {
			segments.push(segment)

			continue
		}

		if (segment.kind === "expression") {
			changed = true
		}

		// Adjacent text pieces are joined.
		let previous = segments.at(-1)

		if (previous !== undefined && previous.kind === "text") {
			changed = true
			segments[segments.length - 1] = {
				kind: "text",
				value: previous.value + text,
			}

			continue
		}

		segments.push({ kind: "text", value: text })
	}

	if (!changed) {
		return node
	}

	let only = segments[0]

	if (segments.length <= 1 && (only === undefined || only.kind === "text")) {
		return stringNode(only?.value ?? "", node)
	}

	return { ...node, segments }
}

// What one hole renders to, or null, as the standard library's `toString`
// answers.
function renderedHole(
	segment: {
		kind: "expression"
		expression: common.typedSimple.ExpressionNode
		witness: common.typedSimple.ExpressionNode
	},
	shadowed: ReadonlySet<string>,
): string | null {
	let namespaceName = printingNamespaceOf(segment.witness)

	if (namespaceName === null || shadowed.has(namespaceName)) {
		return null
	}

	let value = segment.expression

	if (
		value.type.kind !== namespaceName ||
		!isPureExpression(value, shadowed)
	) {
		return null
	}

	let answer = evaluateOn(namespaceName, "toString", [value])

	return answer?.kind === "String" ? answer.value : null
}

// The receiver and Parameters, all exactly of `kind`, as
// `lower-scalar-operations` asks.
function foldableOperands(
	node: common.typedSimple.MethodInvocationNode,
	kind: "Integer" | "Rational" | "String",
	shadowed: ReadonlySet<string>,
): Array<common.typedSimple.ExpressionNode> | null {
	let [receiver] = node.arguments

	if (receiver === undefined || receiver.name !== "@") {
		return null
	}

	for (let argument of node.arguments) {
		if (argument.value.type.kind !== kind) {
			return null
		}

		if (!isPureExpression(argument.value, shadowed)) {
			return null
		}
	}

	return node.arguments.map((argument) => argument.value)
}

// The answer of `Namespace::method` on these operands, where each is a
// literal.
function evaluateOn(
	namespaceName: string,
	methodName: string,
	nodes: Array<common.typedSimple.ExpressionNode>,
): Literal | null {
	let operands: Array<Literal> = []

	for (let node of nodes) {
		let operand = literalOf(node)

		if (operand === null) {
			return null
		}

		operands.push(operand)
	}

	return evaluatePrimitive(namespaceName, methodName, operands)
}

// A literal read as the value the rewriter would emit.
function literalOf(node: common.typedSimple.ExpressionNode): Literal | null {
	switch (node.nodeType) {
		case "IntegerValue":
			return integerLiteral(node.value)
		case "RationalValue":
			return rationalLiteral(node.numerator, node.denominator)
		case "StringValue":
			return { kind: "String", value: node.value }
		case "BooleanValue":
			return { kind: "Boolean", value: node.value }
		default:
			return null
	}
}

// The answer as a literal Node, with the Type and Position of the Node it
// replaces. That Node stays where the answer is of another kind or too large.
function answerNode(
	answer: Literal | null,
	node: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	switch (answer?.kind) {
		case "Integer":
			return integerNode(answer.value, node)
		case "Rational":
			return rationalNode(answer, node)
		case "Boolean":
			return booleanNode(answer.value, node)
		case "String":
			return stringNode(answer.value, node)
		default:
			return node
	}
}

function withinCap(value: bigint): boolean {
	let magnitude = value < 0n ? -value : value

	return magnitude < MAXIMUM_FOLDED_MAGNITUDE
}

// Each answer keeps the Type and Position of the Node it replaces.
function integerNode(
	value: bigint,
	node: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	if (node.type.kind !== "Integer" || !withinCap(value)) {
		return node
	}

	return {
		nodeType: "IntegerValue",
		value: value.toString(),
		type: node.type,
		position: node.position,
	}
}

function rationalNode(
	value: { numerator: bigint; denominator: bigint },
	node: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	if (
		node.type.kind !== "Rational" ||
		!withinCap(value.numerator) ||
		!withinCap(value.denominator)
	) {
		return node
	}

	return {
		nodeType: "RationalValue",
		numerator: value.numerator.toString(),
		denominator: value.denominator.toString(),
		type: node.type,
		position: node.position,
	}
}

function booleanNode(
	value: boolean,
	node: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	if (node.type.kind !== "Boolean") {
		return node
	}

	return {
		nodeType: "BooleanValue",
		value,
		type: node.type,
		position: node.position,
	}
}

function stringNode(
	value: string,
	node: common.typedSimple.ExpressionNode,
): common.typedSimple.ExpressionNode {
	if (node.type.kind !== "String") {
		return node
	}

	return {
		nodeType: "StringValue",
		value,
		type: node.type,
		position: node.position,
	}
}
