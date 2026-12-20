import type { common } from "@essence-lang/interfaces"

import { dispatchedLazyIndices } from "../helpers/lazyParameters"
import { fitsWritten } from "../helpers/predicateEval"
import { buildUnion, matchesTypeWithBindings } from "../types/algebra"
import {
	Admission,
	type BoxedItems,
	Conforms,
	boxedExistentialType,
	boxedItemsOf,
} from "../types/existentialAdmission"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { genericNamesMentioned, returnedTypeOf } from "../types/walks"
import { isIntegerKind, widenedIntegerType } from "../types/widening"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"
import { findDeclaringScope } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { admissionIn, boxedValue, boxWitness } from "./existentials"

// A value admitted at a Type it is not is converted where it is admitted. An
// Integer where a Rational is declared becomes a Rational. A written Integer
// becomes a written Rational. Any other value is wrapped in a call to
// `Integer::toRational`. See "Integers where a Rational is declared" in
// DEVELOPMENT.md. A value where an `any P` is declared goes in a box. See
// "Existentials" in DEVELOPMENT.md. The pass reads committed calls, where
// every widening stands.
export function convertAdmittedValues(
	program: common.typed.Program,
	enrichment: Enrichment,
): void {
	let member = findDeclaringScope("Integer", enrichment.scope)?.members
		.Integer
	let integers = member?.kind === "Namespace" ? member : null
	let convert: Converter = {
		integers,
		admission: admissionIn(enrichment, "all"),
		box: (value, existential) => boxedValue(value, existential, enrichment),
		boxEach: (value, items, type) =>
			boxedValue(value, items.existential, enrichment, {
				...items,
				type,
			}),
		witness: (type, existential, position) =>
			boxWitness(type, existential, enrichment, position),
	}

	// A Type Parameter left in the expected Type is skipped where it stands,
	// as `{ item: T, weight: Rational }` still widens its `weight`.
	let widen = (
		value: common.typed.ExpressionNode,
		expected: common.Type | common.GenericUse | null | undefined,
	): common.typed.ExpressionNode =>
		expected === null ||
		expected === undefined ||
		expected.kind === "GenericUse"
			? value
			: widenedValue(value, expected, convert)

	let visit = (node: TypedNode, returns: common.Type | null): void => {
		switch (node.nodeType) {
			case "ConstantDeclarationStatement":
			case "VariableDeclarationStatement":
			case "PatternDeclarationStatement":
				node.value = widen(node.value, node.declaredType)
				break
			case "VariableAssignmentStatement":
				node.value = widen(node.value, node.name.type)
				break
			case "ReturnStatement":
				node.expression = widen(node.expression, returns)
				break
			case "Parameter":
				if (node.defaultValue !== null) {
					node.defaultValue = widen(node.defaultValue, node.type)
				}
				break
			case "FunctionInvocation":
			case "MethodInvocation":
				widenArguments(node, widen, convert)
				break
			case "CaseValue":
				if (node.value !== null && node.type.kind === "Case") {
					node.value = widenPayload(node.value, node.type, widen)
				}
				break
			case "FunctionDefinition": {
				let declared = declaredReturnType(node)

				forEachTypedChild(node, (child) => visit(child, declared))

				return
			}
			// A `<-` in an arm answers the `match`, not the Function around it.
			case "Match":
				forEachTypedChild(node, (child, _state, field) =>
					visit(child, field === "value" ? returns : node.type),
				)

				return
			case "Combination":
				node.rhs = widen(node.rhs, updatedShape(node.lhs.type))
				break
			case "ChoiceDeclarationStatement":
				for (let declared of node.cases) {
					let members = declared.type.members

					if (declared.defaultValue !== null) {
						declared.defaultValue = widen(declared.defaultValue, {
							kind: "Record",
							members,
						})
					}

					// The values a construction copies in where it leaves a member
					// out, baked onto the Case.
					let baked = declared.type.payloadDefault?.values ?? null

					for (let [name, value] of Object.entries(baked ?? {})) {
						if (baked !== null && Object.hasOwn(members, name)) {
							baked[name] = widen(value, members[name])
						}
					}
				}
				break
			case "TestTable":
				node.rows = node.rows.map((row) => widen(row, node.type))
				break
			case "NamespaceDefinitionStatement":
				for (let property of Object.values(node.properties)) {
					property.value = widen(property.value, property.type)
				}
				break
			default:
				break
		}

		forEachTypedChild(node, (child) => visit(child, returns))
	}

	visit(program, null)
}

// What an update writes into: a Record's members or a Dictionary's slots.
function updatedShape(base: common.Type): common.Type | null {
	let shape = base

	while (shape.kind === "Refinement") {
		shape = shape.base
	}

	return shape.kind === "Record" || shape.kind === "Dictionary" ? shape : null
}

// The Type a `<-` is admitted at: the written return Type, or the one an
// expected signature gave. A completing body answers what its Future holds.
function declaredReturnType(
	definition: common.typed.FunctionDefinitionNode,
): common.Type | null {
	let declared =
		definition.inferredReturnType === null
			? definition.returnType
			: (definition.returnShape ?? null)

	return declared === null
		? null
		: returnedTypeOf(declared, definition.completing === true)
}

type Widen = (
	value: common.typed.ExpressionNode,
	expected: common.Type | common.GenericUse | null | undefined,
) => common.typed.ExpressionNode

// A written payload is a Record of the Case's members, or a lone value where
// the Case has one member.
function widenPayload(
	payload: common.typed.ExpressionNode,
	caseType: common.CaseType,
	widen: Widen,
): common.typed.ExpressionNode {
	let members = Object.values(caseType.members)

	if (payload.nodeType !== "RecordValue" && members.length === 1) {
		return widen(payload, members[0])
	}

	return widen(payload, { kind: "Record", members: caseType.members })
}

// Each written Argument against the Parameter it fills, in the committed
// signature, read at what the call bound. A call that dispatches per member of
// a Union widens per branch.
function widenArguments(
	node:
		| common.typed.FunctionInvocationNode
		| common.typed.MethodInvocationNode,
	widen: Widen,
	convert: Converter,
): void {
	if (node.nodeType === "MethodInvocation" && node.dispatch !== null) {
		widenDispatchedArguments(node, node.dispatch, widen, convert)

		return
	}

	let signature =
		node.nodeType === "FunctionInvocation"
			? signatureOf(node.name.type, node.overloadedMethodIndex)
			: signatureOf(
					node.namespace.type.methods[node.member.name],
					node.overloadedMethodIndex,
				)

	if (signature === null) {
		return
	}

	let parameters = writtenParameters(
		signature,
		node.omittedParameterIndices,
		node.nodeType === "MethodInvocation",
	)
	let bindings: GenericBindings =
		node.nodeType === "MethodInvocation"
			? receiverBindings(node.namespace.type, node.base.type)
			: new Map()

	// What the call solved, as `put(halves, 3)` binds `T` to Rational.
	for (let [name, type] of Object.entries(node.bindings ?? {})) {
		bindings.set(name, type)
	}

	for (let [index, argument] of node.arguments.entries()) {
		let parameter = parameters[index]

		if (parameter !== undefined) {
			argument.value = widen(
				argument.value,
				parameter.kind === "GenericUse" && !bindings.has(parameter.name)
					? parameter
					: applyGenericBindings(parameter, bindings),
			)
			argument.type = argument.value.type
		}
	}
}

// The Parameters the written Arguments fill, in order.
function writtenParameters(
	signature: common.BaseFunction,
	omittedParameterIndices: Array<number>,
	hasReceiver: boolean,
): Array<common.Type | common.GenericUse> {
	let omitted = new Set(omittedParameterIndices)

	return signature.parameterTypes
		.filter(
			(_, index) => !omitted.has(index) && !(hasReceiver && index === 0),
		)
		.map((parameter) => parameter.type)
}

// What a branch converts a whole Argument to: the Rational an Integer
// widens to, or the `any P` a value is boxed at.
type CaseConversion = common.RationalType | common.ExistentialType

// A dispatched call shares its Arguments, and only a whole one is converted.
// One every branch converts alike is converted where it is written. One only
// some branches convert is listed on each, for the runtime to convert as that
// branch is taken. See "Integers where a Rational is declared" in
// DEVELOPMENT.md.
function widenDispatchedArguments(
	node: common.typed.MethodInvocationNode,
	dispatch: Array<common.DispatchCase>,
	widen: Widen,
	convert: Converter,
): void {
	let converted = dispatch.map((dispatchCase) =>
		convertedByCase(node, dispatchCase, convert.admission.conforms),
	)

	for (let [index, argument] of node.arguments.entries()) {
		let conversions = converted.map((byIndex) => byIndex.get(index))
		let shared = conversions[0]

		if (
			shared === undefined ||
			!conversions.every(
				(each) => each !== undefined && sameConversion(each, shared),
			) ||
			dispatch.some((dispatchCase) =>
				dispatchCase.argumentMembers.some(
					(member) => member.index === index,
				),
			)
		) {
			continue
		}

		argument.value = widen(argument.value, shared)
		argument.type = argument.value.type

		for (let byIndex of converted) {
			byIndex.delete(index)
		}
	}

	let lazy = dispatchedLazyIndices(node) ?? new Set<number>()

	for (let [caseIndex, dispatchCase] of dispatch.entries()) {
		let entries = [...converted[caseIndex]!].toSorted(
			([left], [right]) => left - right,
		)
		let widened = entries.flatMap(([index, conversion]) =>
			conversion.kind === "Rational" ? [index] : [],
		)
		let boxed = entries.flatMap(([index, conversion]) => {
			let conformance =
				conversion.kind === "Existential"
					? convert.witness(
							caseArgumentType(node, dispatchCase, index),
							conversion,
							node.arguments[index]!.value.position,
						)
					: null

			return conformance === null
				? []
				: [
						{
							index,
							conformance,
							...(lazy.has(index) ? { lazy: true as const } : {}),
						},
					]
		})

		if (widened.length > 0) {
			dispatchCase.widenedArguments = widened
		}

		if (boxed.length > 0) {
			dispatchCase.boxedArguments = boxed
		}
	}
}

function sameConversion(left: CaseConversion, right: CaseConversion): boolean {
	return left.kind === "Existential" && right.kind === "Existential"
		? left.constraint === right.constraint
		: left.kind === right.kind
}

// A split Argument is measured as the member the branch tests.
function caseArgumentType(
	node: common.typed.MethodInvocationNode,
	dispatchCase: common.DispatchCase,
	index: number,
): common.Type {
	return (
		dispatchCase.argumentMembers.find((member) => member.index === index)
			?.memberType ?? node.arguments[index]!.value.type
	)
}

// The Arguments a branch converts, by index. One typed for the branch alone
// is left as it is.
function convertedByCase(
	node: common.typed.MethodInvocationNode,
	dispatchCase: common.DispatchCase,
	conforms: Conforms,
): Map<number, CaseConversion> {
	let converted = new Map<number, CaseConversion>()
	let signature = signatureOf(
		dispatchCase.namespaceType.methods[node.member.name],
		dispatchCase.overloadedMethodIndex,
	)

	if (signature === null) {
		return converted
	}

	let parameters = writtenParameters(
		signature,
		dispatchCase.omittedParameterIndices,
		true,
	)
	let bindings = receiverBindings(
		dispatchCase.namespaceType,
		dispatchCase.memberType ?? node.base.type,
	)

	for (let [name, type] of Object.entries(dispatchCase.bindings ?? {})) {
		bindings.set(name, type)
	}

	let contextual = new Set(
		dispatchCase.contextualArguments.map(({ index }) => index),
	)

	for (let [index] of node.arguments.entries()) {
		let parameter = parameters[index]

		if (
			parameter === undefined ||
			contextual.has(index) ||
			(parameter.kind === "GenericUse" && !bindings.has(parameter.name))
		) {
			continue
		}

		let expected = applyGenericBindings(parameter, bindings)
		let actual = caseArgumentType(node, dispatchCase, index)
		let conversion =
			genericNamesMentioned(expected).size > 0
				? null
				: (widenedIntegerType(expected, actual, "all") ??
					boxedExistentialType(expected, actual, conforms))

		if (conversion !== null) {
			converted.set(index, conversion)
		}
	}

	return converted
}

// What the receiver binds of its Namespace's Type Parameters, as
// `Optional<Rational>` binds `ItemType`. A Method's own Type Parameters are
// bound by its Arguments, and an Integer Argument binds them to Integer.
function receiverBindings(
	namespace: common.NamespaceType,
	receiver: common.Type,
): GenericBindings {
	let bindings: GenericBindings = new Map()

	if (namespace.generics.length > 0 && namespace.targetType !== null) {
		matchesTypeWithBindings(namespace.targetType, receiver, {
			bindableNames: new Set(namespace.generics.map(({ name }) => name)),
			bindings,
		})
	}

	return bindings
}

function signatureOf(
	type: common.Type | common.MethodType | undefined,
	overloadIndex: number | null,
): common.BaseFunction | null {
	if (type === undefined) {
		return null
	}

	if ("overloads" in type) {
		return type.overloads[overloadIndex ?? 0] ?? null
	}

	return "parameterTypes" in type ? type : null
}

// What a leaf is converted with: the Namespace `Integer::toRational` is read
// off, and the boxing of a value admitted at an `any P`.
type Converter = {
	integers: common.NamespaceType | null
	// How a value is admitted where it was not declared: every Integer widens.
	admission: Admission
	box: (
		value: common.typed.ExpressionNode,
		existential: common.ExistentialType,
	) => common.typed.ExpressionNode
	boxEach: (
		value: common.typed.ExpressionNode,
		items: BoxedItems,
		type: common.Type,
	) => common.typed.ExpressionNode
	witness: (
		type: common.Type,
		existential: common.ExistentialType,
		position: common.Position,
	) => common.Conformance | null
}

// The value converted where an Integer meets a Rational or a value meets an
// `any P`. A written List, Dictionary, Record or `define` is converted part by
// part.
function widenedValue(
	value: common.typed.ExpressionNode,
	expected: common.Type,
	convert: Converter,
): common.typed.ExpressionNode {
	let rational =
		widenedIntegerType(expected, value.type, "all") ??
		refinedRational(expected, value, convert.admission)

	if (rational !== null) {
		return convertedInteger(value, rational, convert.integers)
	}

	let existential = boxedExistentialType(
		expected,
		value.type,
		convert.admission.conforms,
	)

	if (existential !== null) {
		return convert.box(value, existential)
	}

	let items =
		value.nodeType === "ListValue" ||
		value.nodeType === "DictionaryValue" ||
		value.nodeType === "Define"
			? null
			: boxedItemsOf(expected, value.type, convert.admission.conforms)

	if (items !== null) {
		return convert.boxEach(value, items, expected)
	}

	let shape = expected.kind === "Refinement" ? expected.base : expected
	let inner = (
		part: common.typed.ExpressionNode,
		type: common.Type | common.GenericUse | undefined,
	) =>
		type === undefined || type.kind === "GenericUse"
			? part
			: widenedValue(part, type, convert)

	switch (value.nodeType) {
		case "ListValue": {
			if (shape.kind !== "List") {
				return value
			}

			let values = value.values.map((item) => inner(item, shape.itemType))

			return values.every((item, index) => item === value.values[index])
				? value
				: {
						...value,
						values,
						type: {
							kind: "List",
							itemType: buildUnion(
								values.map((item) => item.type),
							),
						},
					}
		}
		case "DictionaryValue": {
			if (shape.kind !== "Dictionary") {
				return value
			}

			let entries = value.entries.map((entry) => ({
				...entry,
				key: inner(entry.key, shape.keyType),
				value: inner(entry.value, shape.valueType),
			}))

			return entries.every(
				(entry, index) =>
					entry.key === value.entries[index]?.key &&
					entry.value === value.entries[index]?.value,
			)
				? value
				: {
						...value,
						entries,
						type: {
							kind: "Dictionary",
							keyType: buildUnion(
								entries.map((entry) => entry.key.type),
							),
							valueType: buildUnion(
								entries.map((entry) => entry.value.type),
							),
						},
					}
		}
		case "RecordValue": {
			if (shape.kind !== "Record") {
				return value
			}

			let members = Object.fromEntries(
				Object.entries(value.members).map(([name, member]) => [
					name,
					inner(
						member,
						Object.hasOwn(shape.members, name)
							? shape.members[name]
							: undefined,
					),
				]),
			)

			return Object.entries(members).every(
				([name, member]) => member === value.members[name],
			)
				? value
				: {
						...value,
						members,
						type: {
							...value.type,
							members: {
								...value.type.members,
								...Object.fromEntries(
									Object.entries(members).map(
										([name, member]) => [name, member.type],
									),
								),
							},
						},
					}
		}
		case "Define":
			for (let arm of value.arms) {
				arm.value = inner(arm.value, expected)
			}

			value.otherwise.value = inner(value.otherwise.value, expected)

			return value
		default:
			return value
	}
}

// A refinement of Rational, such as `NonNegativeRational`, where an Integer
// was admitted. Only a written Integer gets there, by deciding the predicate.
// The pass runs before the validator, so it asks the predicate again. A value
// that does not answer it stays an Integer, for the validator to refuse.
function refinedRational(
	expected: common.Type,
	value: common.typed.ExpressionNode,
	admission: Admission,
): common.RefinementType | null {
	if (expected.kind !== "Refinement" || !isIntegerKind(value.type)) {
		return null
	}

	let base = expected.base

	while (base.kind === "Refinement") {
		base = base.base
	}

	return base.kind === "Rational" && fitsWritten(expected, value, admission)
		? expected
		: null
}

// A written Integer is rewritten as the Rational it spells. Any other value
// is handed to `Integer::toRational`.
function convertedInteger(
	value: common.typed.ExpressionNode,
	rational: common.RationalType | common.RefinementType,
	integers: common.NamespaceType | null,
): common.typed.ExpressionNode {
	if (value.nodeType === "IntegerValue") {
		return {
			nodeType: "RationalValue",
			numerator: value.value.replaceAll("_", ""),
			denominator: "1",
			position: value.position,
			type: rational,
			widened: true,
		}
	}

	if (integers === null) {
		return value
	}

	return {
		nodeType: "MethodInvocation",
		base: value,
		member: { name: "toRational", position: value.position },
		arguments: [],
		position: value.position,
		namespace: { name: "Integer", type: integers },
		type: rational,
		overloadedMethodIndex: null,
		conformances: [],
		omittedParameterIndices: [],
		dispatch: null,
		widened: true,
	}
}
