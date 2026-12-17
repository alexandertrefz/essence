import type { common, parser } from "@essence-lang/interfaces"

import { conformanceParameterName, overloadName } from "../helpers/names"
import { forEachHeldRecord } from "../helpers/nodes"
import { boundNames } from "../helpers/patterns"
import { typeMentionsGeneric } from "../types/walks"
import {
	findParserChild,
	forEachParserChild,
	forEachTypedChild,
	type ParserNode,
	type TypedNode,
} from "../visitor/index"

// How much of `Self` a value may hold: none of it, exactly `Self`, or
// `Self` somewhere inside it.
type Reach = "none" | "self" | "holds"

// Whether the place a value goes may take a value of `Self`, and so be handed
// the witness.
type Destination = "may-take-self" | "takes-no-self"

let destinationFor = (takesSelf: boolean): Destination =>
	takesSelf ? "may-take-self" : "takes-no-self"

// The entries of its Protocol's witness a provided body reads: the Methods it
// names after `::` or on `Self`. Where `@` or a value of `Self` may reach
// anything else, that hands the witness on, and the body reads every entry.
export function providedBodyReads(
	body: parser.FunctionDefinitionNode,
	signature: common.MethodType,
	methods: Record<string, common.MethodType>,
): Array<string> {
	let named = new Set<string>()
	let whole = false

	// A Type annotation naming `Self` is read too, since the visitor reaches
	// the parser's Type declarations.
	let noteReads = (node: ParserNode): void => {
		if (node.nodeType === "MethodInvocation") {
			noteNamed(node.member.content)
		} else if (node.nodeType === "Lookup") {
			if (namesSelf(node.base)) {
				noteNamed(node.member.content)
			}
		} else if (
			node.nodeType === "IdentifierTypeDeclaration" &&
			node.type.content === "Self"
		) {
			whole = true
		}

		forEachParserChild(node, noteReads)
	}

	for (let node of [...body.body, ...defaultsOf(body)]) {
		noteReads(node)
	}

	function noteNamed(name: string): void {
		if (Object.hasOwn(methods, name)) {
			named.add(name)
		}
	}

	let reaches = new Map<string, Reach>()
	let heldBy = (name: string): Reach => reaches.get(name) ?? "none"
	let hold = (name: string, reach: Reach): void => {
		let held = reaches.get(name)

		if (reach !== "none") {
			reaches.set(name, held === undefined ? reach : join(held, reach))
		}
	}
	let receiverReach: Reach = "self"
	let parameterTypes =
		signature.type === "SimpleMethod"
			? signature.parameterTypes.slice(1)
			: []

	for (let [index, parameter] of body.parameters.entries()) {
		let reach = reachOfType(parameterTypes[index]?.type)

		if (reach === "none" || parameter.internalName === null) {
			continue
		}

		if (parameter.internalName.nodeType === "Identifier") {
			hold(parameter.internalName.content, reach)
		} else {
			whole = true
		}
	}

	let callOf = (
		method: common.MethodType,
		written: Array<parser.ArgumentNode>,
	): Reach => {
		let overloads = signaturesOf(method).map((overload) =>
			overload.parameterTypes.slice(isInstanceMethod(method) ? 1 : 0),
		)
		let wantsSelf = overloads.some((parameters) =>
			parameters.some(
				(parameter) => reachOfType(parameter.type) !== "none",
			),
		)

		for (let [index, argument] of written.entries()) {
			// A requirement carries no default, so an Overload of the
			// written arity pairs its Parameters with the Arguments by position.
			let expected = overloads.flatMap((parameters) =>
				parameters.length === written.length
					? [parameters[index]!.type]
					: [],
			)

			reachOf(
				argument.value,
				destinationFor(
					expected.length === 0
						? wantsSelf
						: expected.some((type) => reachOfType(type) !== "none"),
				),
				expected,
			)
		}

		return signaturesOf(method)
			.map((overload) => reachOfType(overload.returnType))
			.reduce(join)
	}

	// Anything else that takes a value of `Self` may be handed the witness.
	// So may a call where one is expected, since it may infer its Type
	// Parameters from that.
	let otherCall = (
		destination: Destination,
		callee: Reach,
		written: Array<parser.ArgumentNode>,
	): Reach => {
		let handed = [
			callee,
			...written.map((argument) => reachOf(argument.value)),
		]

		if (
			destination === "may-take-self" ||
			handed.some((reach) => reach !== "none")
		) {
			whole = true
		}

		return "none"
	}

	// A Function literal takes each Type it leaves out from the Function Type
	// it is handed as. So a Parameter at a requirement's `Self` holds `Self`.
	let reachOfLiteral = (
		literal: parser.FunctionDefinitionNode,
		destination: Destination,
		expected: Array<common.Type>,
	): Reach => {
		let inferred = (pick: (type: common.FunctionType) => common.Type) =>
			inferredReach(literal, destination, expected, pick)

		for (let [index, parameter] of literal.parameters.entries()) {
			let reach =
				parameter.type === null
					? inferred((type) => type.parameterTypes[index]!.type)
					: "none"

			if (reach === "none" || parameter.internalName === null) {
				continue
			}

			if (parameter.internalName.nodeType === "Identifier") {
				hold(parameter.internalName.content, reach)
			} else {
				whole = true
			}
		}

		return holding([
			reachOfBody(
				literal.body,
				destinationFor(
					literal.returnType === null &&
						inferred((type) => type.returnType) !== "none",
				),
			),
			...literal.parameters.map((parameter) =>
				parameter.defaultValue === null
					? "none"
					: reachOf(parameter.defaultValue),
			),
		])
	}

	let reachOf = (
		expression: parser.ExpressionNode,
		destination: Destination = "takes-no-self",
		expected: Array<common.Type> = [],
	): Reach => {
		switch (expression.nodeType) {
			case "Self":
				return receiverReach
			case "Identifier":
				return heldBy(expression.content)
			case "StringValue":
			case "IntegerValue":
			case "RationalValue":
			case "BooleanValue":
			case "MemberPath":
				return "none"
			case "InterpolatedStringValue":
				for (let segment of expression.segments) {
					if (
						segment.kind === "expression" &&
						reachOf(segment.expression) !== "none"
					) {
						whole = true
					}
				}

				return "none"
			case "ListValue":
				return holding(
					expression.values.map((value) =>
						reachOf(value, destination),
					),
				)
			case "RecordValue":
				return holding(
					Object.values(expression.members).map((member) =>
						member.value !== null
							? reachOf(member.value, destination)
							: member.group === undefined
								? "none"
								: reachOf(member.group, destination),
					),
				)
			case "CaseValue":
				return expression.value === null
					? "none"
					: holding([reachOf(expression.value, destination)])
			case "DictionaryValue": {
				let values: Array<Reach> = []

				for (let entry of expression.entries) {
					if (reachOf(entry.key) !== "none") {
						whole = true
					}

					values.push(reachOf(entry.value, destination))
				}

				return holding(values)
			}
			case "Combination": {
				let parts = [
					reachOf(expression.lhs, destination),
					reachOf(expression.rhs, destination),
				]

				if (
					expression.brackets === true &&
					parts.some((reach) => reach !== "none")
				) {
					whole = true
				}

				return holding(parts)
			}
			case "FunctionValue":
				return reachOfLiteral(expression.value, destination, expected)
			case "Lookup":
				if (namesSelf(expression.base)) {
					return "holds"
				}

				return holding([reachOf(expression.base)])
			case "MethodInvocation": {
				let receiver = reachOf(expression.base)
				let method =
					expression.namespaceSpecifier === null
						? selfMethod(
								methods,
								receiver,
								expression.member.content,
								"instance",
							)
						: null

				return method === null
					? otherCall(destination, receiver, expression.arguments)
					: callOf(method, expression.arguments)
			}
			case "FunctionInvocation": {
				let callee = expression.name
				let method =
					callee.nodeType === "Lookup" && namesSelf(callee.base)
						? selfMethod(
								methods,
								"self",
								callee.member.content,
								"static",
							)
						: null

				return method === null
					? otherCall(
							destination,
							reachOf(callee),
							expression.arguments,
						)
					: callOf(method, expression.arguments)
			}
			case "Match": {
				let scrutinee = reachOf(expression.value)

				if (scrutinee !== "none") {
					whole = true
				}

				let outer = receiverReach
				let answers: Array<Reach> = []

				receiverReach = scrutinee

				for (let handler of expression.handlers) {
					if (handler.guard !== null) {
						reachOf(handler.guard)
					}

					answers.push(reachOfBody(handler.body, destination))
				}

				receiverReach = outer

				return holding(answers)
			}
			case "Define":
				for (let arm of expression.arms) {
					reachOf(arm.condition)
				}

				return [
					...expression.arms.map((arm) =>
						reachOf(arm.value, destination),
					),
					reachOf(expression.otherwise.value, destination),
				].reduce(join)
			case "Start":
			case "Complete":
				return holding([reachOf(expression.expression, destination)])
			case "RefusedValue":
				return reachOf(expression.base, destination)
		}
	}

	// What the `<-` of a body answers with, joined.
	let reachOfBody = (
		statements: Array<parser.ImplementationNode>,
		destination: Destination,
	): Reach => {
		let answers: Array<Reach> = []

		for (let statement of statements) {
			switch (statement.nodeType) {
				case "ConstantDeclarationStatement":
				case "VariableDeclarationStatement": {
					let reach = reachOf(statement.value)

					if (statement.name.nodeType === "Identifier") {
						hold(statement.name.content, reach)
					} else if (reach !== "none") {
						for (let name of boundNames(statement.name)) {
							hold(name, "holds")
						}
					}

					break
				}
				case "VariableAssignmentStatement":
					hold(statement.name.content, reachOf(statement.value))
					break
				case "IfStatement":
					reachOf(statement.condition)
					answers.push(reachOfBody(statement.body, destination))
					break
				case "IfElseStatement":
					reachOf(statement.condition)
					answers.push(
						reachOfBody(statement.trueBody, destination),
						reachOfBody(statement.falseBody, destination),
					)
					break
				case "ReturnStatement":
					answers.push(reachOf(statement.expression, destination))
					break
				case "NamespaceDefinitionStatement":
				case "ProtocolDeclarationStatement":
				case "TypeAliasStatement":
				case "ChoiceDeclarationStatement":
				case "FunctionStatement":
				case "OverloadedFunctionStatement":
				case "ExpectStatement":
				case "RequireStatement":
				case "RefutableConstantStatement":
					if (reachesAnything(statement) === true) {
						whole = true
					}

					break
				default:
					reachOf(statement)
			}
		}

		return answers.length === 0 ? "none" : answers.reduce(join)
	}

	// `@` or a name holding `Self` anywhere inside a declaration or an
	// assertion, which are not read closely.
	let reachesAnything = (node: ParserNode): true | undefined =>
		node.nodeType === "Self" ||
		(node.nodeType === "Identifier" && heldBy(node.content) !== "none")
			? true
			: findParserChild(node, reachesAnything)

	// A name may come to hold `Self` after it is first read, so the body is
	// read again until no name holds more.
	let settled = ""

	while (!whole) {
		reachOfBody(
			body.body,
			destinationFor(
				reachOfType(signaturesOf(signature)[0]?.returnType) !== "none",
			),
		)

		for (let defaultValue of defaultsOf(body)) {
			reachOf(defaultValue)
		}

		let now = JSON.stringify([...reaches].sort())

		if (now === settled) {
			break
		}

		settled = now
	}

	return Object.entries(methods).flatMap(([name, method]) =>
		whole || named.has(name) ? witnessEntries(name, method) : [],
	)
}

// Whether a body reads every entry of its witness, which is what
// `providedBodyReads` answers wherever it loses sight of `Self`.
export function readsEveryEntry(
	reads: Array<string>,
	methods: Record<string, common.MethodType>,
): boolean {
	return (
		reads.length ===
		Object.entries(methods).flatMap(([name, method]) =>
			witnessEntries(name, method),
		).length
	)
}

// The Methods of a Protocol a body reads an entry of.
export function methodsRead(
	reads: Array<string>,
	methods: Record<string, common.MethodType>,
): Record<string, common.MethodType> {
	let read = new Set(reads)

	return Object.fromEntries(
		Object.entries(methods).filter(([name, method]) =>
			witnessEntries(name, method).some((entry) => read.has(entry)),
		),
	)
}

// The entries a typed provided body reads: the Methods it calls through its
// witness, and those of a Protocol it hands the witness on as. Where the
// witness is named anywhere else, every entry.
export function typedBodyReads(
	body: common.typed.FunctionDefinitionNode,
	methods: Record<string, common.MethodType>,
	methodsOf: (identity: string) => Record<string, common.MethodType> | null,
): Array<string> {
	let witness = conformanceParameterName("Self")
	let named = new Set<string>()
	let whole = false

	let noteHandedOn = (identity: string): void => {
		let handed = methodsOf(identity)

		if (handed === null) {
			whole = true

			return
		}

		for (let [name, method] of Object.entries(handed)) {
			for (let entry of witnessEntries(name, method)) {
				named.add(entry)
			}
		}
	}

	let noteCall = (name: string, overloadIndex: number | null): void => {
		let method = Object.hasOwn(methods, name) ? methods[name]! : null

		if (method === null) {
			whole = true
		} else if (overloadIndex === null || !isOverloaded(method)) {
			for (let entry of witnessEntries(name, method)) {
				named.add(entry)
			}
		} else {
			named.add(overloadName(name, overloadIndex))
		}
	}

	// The witness named in any other field hands it on.
	let readFields = (record: object, skipped?: string): void => {
		for (let field in record) {
			if (
				field !== skipped &&
				(record as Record<string, unknown>)[field] === witness
			) {
				whole = true
			}
		}
	}

	let readHeld = (
		record: Record<string, unknown>,
		field: string,
		holder: Record<string, unknown>,
	): boolean => {
		if (
			field === "source" &&
			typeof holder.protocolName === "string" &&
			handsOn(record, witness)
		) {
			noteHandedOn(holder.protocolName)

			return false
		}

		// A call through the witness, which `visit` noted.
		if (
			field === "namespace" &&
			holder.nodeType === "MethodInvocation" &&
			record.name === witness
		) {
			return false
		}

		readFields(record, field === "dispatch" ? "namespaceName" : undefined)

		return true
	}

	let visit = (node: TypedNode): void => {
		if (whole) {
			return
		}

		let skipped: string | undefined

		if (node.nodeType === "MethodInvocation") {
			if (node.namespace.name === witness) {
				noteCall(node.member.name, node.overloadedMethodIndex)
			}

			for (let branch of node.dispatch ?? []) {
				if (branch.namespaceName === witness) {
					noteCall(node.member.name, branch.overloadedMethodIndex)
				}

				// A branch types its Function literal Arguments anew.
				for (let contextual of branch.contextualArguments) {
					visit(contextual.argument)
				}
			}
		} else if (
			node.nodeType === "Lookup" &&
			node.conformanceName === witness
		) {
			noteCall(node.member.content, null)
			skipped = "conformanceName"
		}

		readFields(node, skipped)
		forEachHeldRecord(node, readHeld)
		forEachTypedChild(node, visit)
	}

	visit(body)

	return Object.entries(methods).flatMap(([name, method]) =>
		witnessEntries(name, method).filter(
			(entry) => whole || named.has(entry),
		),
	)
}

// Whether a Conformance's source is the witness itself, handed on as the
// witness for the Protocol that Conformance names.
function handsOn(source: unknown, witness: string): boolean {
	let parameter = source as common.ConformanceSource | null | undefined

	return parameter?.kind === "parameter" && parameter.name === witness
}

function isOverloaded(
	method: common.MethodType,
): method is common.OverloadedMethodType | common.OverloadedStaticMethodType {
	return (
		method.type === "OverloadedMethod" ||
		method.type === "OverloadedStaticMethod"
	)
}

// The witness entries one Method is read under: one per Overload.
function witnessEntries(
	name: string,
	method: common.MethodType,
): Array<string> {
	return isOverloaded(method)
		? method.overloads.map((_, index) => overloadName(name, index))
		: [name]
}

function signaturesOf(method: common.MethodType): Array<common.BaseFunction> {
	return isOverloaded(method) ? method.overloads : [method]
}

function isInstanceMethod(method: common.MethodType): boolean {
	return method.type === "SimpleMethod" || method.type === "OverloadedMethod"
}

function reachOfType(type: common.Type | undefined): Reach {
	if (type === undefined) {
		return "none"
	}

	if (type.type === "GenericUse" && type.name === "Self") {
		return "self"
	}

	return typeMentionsGeneric(type, "Self") ? "holds" : "none"
}

function join(one: Reach, other: Reach): Reach {
	return one === other ? one : "holds"
}

// A value built from others holds `Self` where any of them does.
function holding(parts: Array<Reach>): Reach {
	return parts.some((reach) => reach !== "none") ? "holds" : "none"
}

function defaultsOf(
	body: parser.FunctionDefinitionNode,
): Array<parser.ExpressionNode> {
	return body.parameters.flatMap((parameter) =>
		parameter.defaultValue === null ? [] : [parameter.defaultValue],
	)
}

function namesSelf(expression: parser.ExpressionNode): boolean {
	return expression.nodeType === "Identifier" && expression.content === "Self"
}

// A call of one of the Protocol's own Methods on a value that is exactly
// `Self` dispatches through the witness, and hands it to nobody.
function selfMethod(
	methods: Record<string, common.MethodType>,
	receiver: Reach,
	name: string,
	kind: "instance" | "static",
): common.MethodType | null {
	let method = Object.hasOwn(methods, name) ? methods[name]! : null

	return receiver === "self" &&
		method !== null &&
		isInstanceMethod(method) === (kind === "instance")
		? method
		: null
}

// What a Function literal's left-out Type takes from the Function Types it is
// handed as, picked by `pick`. Handed as nothing known, it holds `Self` where
// its place may take one.
function inferredReach(
	literal: parser.FunctionDefinitionNode,
	destination: Destination,
	expected: Array<common.Type>,
	pick: (type: common.FunctionType) => common.Type,
): Reach {
	if (expected.length === 0) {
		return destination === "may-take-self" ? "holds" : "none"
	}

	return expected
		.map((type): Reach => {
			if (
				type.type === "Function" &&
				type.parameterTypes.length === literal.parameters.length
			) {
				return reachOfType(pick(type))
			}

			return reachOfType(type) === "none" ? "none" : "holds"
		})
		.reduce(join)
}
