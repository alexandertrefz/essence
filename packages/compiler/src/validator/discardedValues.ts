import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { bodyDefinitelyReturns } from "../helpers/returns"
import { isUnitType } from "../types/walks"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// A Statement that is a bare Expression throws its value away. Where that
// value is the unit Type `{}` nothing is lost. Any other value is reported.
// It is an error where computing it has no effect, since the Statement then
// does nothing, and a warning where it has one. See "Discarded values" in
// DEVELOPMENT.md.

type Expression = common.typed.ExpressionNode

type FunctionBody = {
	definition: common.typed.FunctionDefinitionNode
	span: common.Position
}

// The Library Namespaces whose Methods only compute. A call on any other one
// may have an effect. `discardedValues.spec.ts` keeps the list in step with
// the Library.
export const effectFreeNamespaces = new Set([
	"Algebraic",
	"Boolean",
	"CalendarUnit",
	"CaseSensitivity",
	"Date",
	"DateTime",
	"Decoder",
	"Dictionary",
	"Division",
	"Duration",
	"Exact",
	"FileFailure",
	"GroupedList",
	"GroupedNonEmptyList",
	"HttpFailure",
	"HttpMethod",
	"Instant",
	"Integer",
	"IntegerList",
	"Irrational",
	"Json",
	"JsonFailure",
	"KeyedNumberList",
	"List",
	"Month",
	"NestedList",
	"NestedOptional",
	"NestedResult",
	"NonEmptyDictionary",
	"NonEmptyIntegerList",
	"NonEmptyKeyedNumberList",
	"NonEmptyList",
	"NonEmptyNestedList",
	"NonEmptyNumberList",
	"NonEmptyRationalList",
	"NonEmptyString",
	"NonNegativeInteger",
	"NonNegativeRational",
	"NonZeroInteger",
	"NonZeroRational",
	"NormalizationForm",
	"Number",
	"NumberFormat",
	"NumberList",
	"Optional",
	"OptionalList",
	"Ordering",
	"PositiveInteger",
	"PositiveRational",
	"Rational",
	"RationalList",
	"Real",
	"Record",
	"Redirects",
	"Response",
	"Result",
	"ResultList",
	"Rounding",
	"Side",
	"SignStyle",
	"Set",
	"SortOrder",
	"String",
	"Time",
	"TimeUnit",
	"Transcendental",
	"Weekday",
	"Zone",
])

// The Library Functions that only compute, given callbacks that do.
const effectFreeFunctions = new Set(["loop"])

// `Terminal.inspect` hands its Argument back so a Statement can print a value
// in passing. Its answer is meant to be dropped.
function isInspect(node: Expression): boolean {
	return (
		node.nodeType === "FunctionInvocation" &&
		node.name.nodeType === "Lookup" &&
		node.name.base.nodeType === "Identifier" &&
		node.name.base.content === "Terminal" &&
		node.name.member.content === "inspect"
	)
}

function keyOf(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

function holds(span: common.Position, inner: common.Position): boolean {
	let startsAfter =
		inner.start.line > span.start.line ||
		(inner.start.line === span.start.line &&
			inner.start.column >= span.start.column)
	let endsBefore =
		inner.end.line < span.end.line ||
		(inner.end.line === span.end.line &&
			inner.end.column <= span.end.column)

	return startsAfter && endsBefore
}

class EffectJudge {
	private functions = new Map<string, FunctionBody>()
	private namespaces = new Map<string, common.typed.Methods>()
	private judged = new Map<common.typed.FunctionDefinitionNode, boolean>()

	constructor(program: common.typed.Program) {
		let visit = (node: TypedNode): void => {
			this.index(node)
			forEachTypedChild(node, visit)
		}

		visit(program)
	}

	private index(node: TypedNode): void {
		if (node.nodeType === "FunctionStatement") {
			this.functions.set(keyOf(node.name.position), {
				definition: node.value,
				span: node.position,
			})
		} else if (
			node.nodeType === "ConstantDeclarationStatement" &&
			node.value.nodeType === "FunctionValue"
		) {
			this.functions.set(keyOf(node.name.position), {
				definition: node.value.value,
				span: node.value.position,
			})
		} else if (node.nodeType === "NamespaceDefinitionStatement") {
			this.namespaces.set(node.name.content, node.methods)
		}
	}

	// Whether evaluating the Expression may have an effect: print, start a
	// Future, assign a Variable declared outside `span`, or call something
	// that may.
	hasEffect(node: TypedNode, span: common.Position): boolean {
		switch (node.nodeType) {
			case "Start":
			case "Complete":
				return true
			case "FunctionValue":
				return false
			case "VariableAssignmentStatement":
				return (
					node.declarationPosition === null ||
					!holds(span, node.declarationPosition) ||
					this.hasEffect(node.value, span)
				)
			case "FunctionInvocation":
				return (
					this.calleeHasEffect(node.name) ||
					this.hasEffect(node.name, span) ||
					this.argumentsHaveEffect(node.arguments, span)
				)
			case "MethodInvocation":
				return (
					this.methodHasEffect(node) ||
					this.hasEffect(node.base, span) ||
					this.argumentsHaveEffect(node.arguments, span)
				)
			default:
				return this.someChildHasEffect(node, span)
		}
	}

	private someChildHasEffect(
		node: TypedNode,
		span: common.Position,
	): boolean {
		let found = false

		forEachTypedChild(node, (child) => {
			found ||= this.hasEffect(child, span)
		})

		return found
	}

	// An Argument that is a Function may be called by the callee, so its body
	// counts.
	private argumentsHaveEffect(
		parameters: Array<common.typed.ArgumentNode>,
		span: common.Position,
	): boolean {
		return parameters.some(
			({ value }) =>
				this.hasEffect(value, span) || this.functionHasEffect(value),
		)
	}

	// Whether calling the Function an Expression evaluates to may have an
	// effect. A value that is no Function calls nothing.
	private functionHasEffect(node: Expression): boolean {
		if (node.nodeType === "FunctionValue") {
			return this.bodyHasEffect({
				definition: node.value,
				span: node.position,
			})
		}

		if (node.type.kind !== "Function") {
			return false
		}

		return this.calleeHasEffect(node)
	}

	private calleeHasEffect(callee: Expression): boolean {
		if (callee.nodeType === "Identifier") {
			let declared =
				callee.declaration === undefined
					? undefined
					: this.functions.get(keyOf(callee.declaration))

			if (declared !== undefined) {
				return this.bodyHasEffect(declared)
			}

			return !effectFreeFunctions.has(callee.content)
		}

		if (
			callee.nodeType === "Lookup" &&
			callee.base.nodeType === "Identifier"
		) {
			return this.memberHasEffect(
				callee.base.content,
				callee.member.content,
			)
		}

		return (
			callee.nodeType !== "FunctionValue" ||
			this.functionHasEffect(callee)
		)
	}

	private methodHasEffect(node: common.typed.MethodInvocationNode): boolean {
		if (node.dispatch !== null) {
			return node.dispatch.some((entry) =>
				this.memberHasEffect(entry.namespaceName, node.member.name),
			)
		}

		return this.memberHasEffect(node.namespace.name, node.member.name)
	}

	// A Namespace this Program declares is judged by its Methods' bodies, a
	// Library one by `effectFreeNamespaces`.
	private memberHasEffect(namespace: string, member: string): boolean {
		let methods = this.namespaces.get(namespace)

		if (methods === undefined) {
			return !effectFreeNamespaces.has(namespace)
		}

		let method = methods[member]

		if (method === undefined) {
			return true
		}

		let values =
			method.nodeType === "SimpleMethod" ||
			method.nodeType === "StaticMethod"
				? [method.method]
				: method.methods

		return values.some((value) =>
			this.bodyHasEffect({
				definition: value.value,
				span: value.position,
			}),
		)
	}

	// A body judged once. A recursive call met while it is being judged adds
	// nothing the rest of the body does not.
	private bodyHasEffect({ definition, span }: FunctionBody): boolean {
		let known = this.judged.get(definition)

		if (known !== undefined) {
			return known
		}

		this.judged.set(definition, false)

		let found = definition.body.some((statement) =>
			this.hasEffect(statement, span),
		)

		this.judged.set(definition, found)

		return found
	}
}

const statementLists = new Set(["nodes", "body", "trueBody", "falseBody"])

const expressionTypes = new Set<string>([
	"Start",
	"Complete",
	"CaseValue",
	"MethodInvocation",
	"FunctionInvocation",
	"RecordValue",
	"StringValue",
	"InterpolatedStringValue",
	"IntegerValue",
	"RationalValue",
	"BooleanValue",
	"FunctionValue",
	"ListValue",
	"DictionaryValue",
	"Lookup",
	"Identifier",
	"Self",
	"Combination",
	"Match",
	"Define",
])

export function reportDiscardedValues(
	program: common.typed.Program,
	diagnostics: Diagnostics,
): void {
	let judge = new EffectJudge(program)
	let valueCommentLines = new Set(
		(program.tests?.valueComments ?? []).map(
			(position) => position.start.line,
		),
	)

	let visit = (node: TypedNode): void => {
		let unanswered = unansweredLast(node)

		forEachTypedChild(node, (child, _state, field) => {
			if (
				typeof field === "string" &&
				statementLists.has(field) &&
				expressionTypes.has(child.nodeType) &&
				child !== unanswered
			) {
				let expression = child as Expression

				if (!valueCommentLines.has(expression.position.end.line)) {
					reportDiscarded(expression, judge, diagnostics)
				}
			}

			visit(child)
		})
	}

	visit(program)
}

// Whether a value says nothing worth reading. That is `{}`, and a List of
// `{}`. The List is what `items::map` answers where it runs an effect per
// item, which is how a Program runs one over a List.
export function saysNothing(type: common.Type): boolean {
	if (type.kind === "Refinement") {
		return saysNothing(type.base)
	}

	return (
		isUnitType(type) || (type.kind === "List" && saysNothing(type.itemType))
	)
}

// `unused-future` and `unobserved-started` speak for dropped work.
function holdsWork(type: common.Type): boolean {
	let kinds = type.kind === "Union" ? type.types : [type]

	return kinds.some(
		(member) => member.kind === "Future" || member.kind === "Started",
	)
}

// The last Statement of a body that promises a value and never returns one.
// `missing-return` or `uninferable-return-type` speaks for it, since it is
// most often the answer written without its `<-`.
function unansweredLast(node: TypedNode): TypedNode | undefined {
	if (
		node.nodeType !== "FunctionDefinition" ||
		isUnitType(node.returnType) ||
		bodyDefinitelyReturns(node.body)
	) {
		return undefined
	}

	return node.body.at(-1)
}

function reportDiscarded(
	node: Expression,
	judge: EffectJudge,
	diagnostics: Diagnostics,
): void {
	let type = node.type

	if (
		type.kind === "Error" ||
		type.kind === "Unknown" ||
		saysNothing(type) ||
		holdsWork(type) ||
		isInspect(node)
	) {
		return
	}

	let help =
		"Bind it to a name, or discard it on purpose with 'constant _ = …'."

	if (judge.hasEffect(node, node.position)) {
		diagnostics.reportWarning(
			"This Statement's answer is dropped",
			node.position,
			{
				code: "unused-result",
				labels: [primary(node.position, "its answer is never read")],
				notes: [
					"The call has an effect, so the Statement is not useless, but what it answers may say whether that effect worked.",
				],
				helps: [help],
			},
		)

		return
	}

	diagnostics.reportError(
		"This Statement computes a value and drops it",
		node.position,
		{
			code: "unused-value",
			labels: [primary(node.position, "this value is never read")],
			notes: [
				"Computing it has no effect, so the Statement does nothing. A Method such as 'sort' answers a new value and leaves its receiver as it was.",
			],
			helps: [help],
		},
	)
}
