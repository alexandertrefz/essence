import type { common, enricher, parser } from "@essence-lang/interfaces"

import { collectDiagnostics, containsErrors } from "../diagnostics/index"
import { providedMethodProtocol } from "../helpers/conformance"
import { parameterInternalName } from "../helpers/names"
import { reducedRationalSpelling } from "../helpers/predicateEval"
import { applyGenericBindings, type GenericBindings } from "../types/algebra"
import {
	answersForBase,
	namespaceAnswersForBase,
	refinableBaseTag,
} from "../types/predicates"
import { caseTestOf, choiceCaseNames } from "./caseTests"
import {
	declareVariableInScope,
	enrichExpression,
	findDeclaringScope,
} from "./enrichers"
import { NotHoistedYet } from "./hoisting"
import { protocolMethodBody } from "./resolvers"
import { childScope } from "./scope"
import { literalPredicateArgument } from "./typeDeclarations"

// One predicate leaf as the question it asks, with the call's Arguments
// substituted into an alias template. See "Predicate aliases" in
// DEVELOPMENT.md.
export function resolvedConjunct(
	invocation: common.typed.MethodInvocationNode,
	args: Array<string | boolean>,
	scope: enricher.Scope,
): common.PredicateConjunct {
	let spelling: common.PredicateSpelling = {
		methodName: invocation.member.name,
		// The label rides with its scalar for printing only, since a guard is
		// written as the text reads; the conjunct's `args` are the key.
		args: args.map((value, index) => {
			let label = invocation.arguments[index]?.name

			return label == null ? value : { label, value }
		}),
	}
	let alias = predicateAliasOf(invocation)
	// The receiver's base Type, unwrapped, decides how a bound is spelled, so a
	// `where` clause and an `if` key alike.
	let tag = refinableBaseTag(invocation.base.type)
	// A Method whose body says nothing is its own leaf.
	let written: common.PredicateConjunct = {
		namespaceName: invocation.namespace.name,
		methodName: spelling.methodName,
		args,
		negated: false,
	}
	let resolved =
		alias === undefined
			? null
			: aliasLeafOf(alias, invocation.namespace.name, args)

	// The leaf is followed further here: a Protocol requirement may have a
	// conformer's body, and a body read before its target recorded only the
	// name.
	if (resolved !== null) {
		resolved = collapsedLeaf(resolved, scope)
	}

	return { ...forNumericBase(resolved ?? written, tag), spelling }
}

// A leaf followed to the end of what it names. A leaf coming back round is
// returned as it arrived, since two Methods written as each other's contraries
// say nothing.
function collapsedLeaf(
	leaf: common.PredicateConjunct,
	scope: enricher.Scope,
): common.PredicateConjunct {
	let current = leaf
	let seen = new Set<string>([`${leaf.namespaceName}::${leaf.methodName}`])

	for (;;) {
		let next = throughWitness(current, scope)

		if (next === null) {
			return current
		}

		let key = `${next.namespaceName}::${next.methodName}`

		if (seen.has(key)) {
			return leaf
		}

		seen.add(key)
		current = next
	}
}

// The leaf one Method's own reading names, or null: `Ranked::isAtMost` is
// written on `Self::isAbove`, which a conformer writes. An Overloaded Method
// ends the walk, since a leaf's scalars can not choose an entry.
function throughWitness(
	leaf: common.PredicateConjunct,
	scope: enricher.Scope,
): common.PredicateConjunct | null {
	let namespaceType = namespaceNamedInScope(leaf.namespaceName, scope)
	let method = namespaceType?.methods[leaf.methodName]

	if (
		method?.type !== "SimpleMethod" ||
		method.predicateAlias === undefined
	) {
		return null
	}

	let resolved = aliasLeafOf(
		method.predicateAlias,
		leaf.namespaceName,
		leaf.args,
	)

	return resolved === null
		? null
		: { ...resolved, negated: resolved.negated !== leaf.negated }
}

// The Cases a leaf proves the receiver is, or null where its Method is no
// Case test. `isEmpty` reaches here as `hasValue` negated, so it proves the
// Cases `hasValue` answers `false` for. See "Case tests" in DEVELOPMENT.md.
export function casesProvenBy(
	leaf: common.PredicateConjunct,
	receiverType: common.Type,
	scope: enricher.Scope,
): Set<string> | null {
	let caseNames = choiceCaseNames(receiverType)
	let method = namespaceNamedInScope(leaf.namespaceName, scope)?.methods[
		leaf.methodName
	]
	let entries =
		method?.type === "SimpleMethod"
			? [method]
			: method?.type === "OverloadedMethod"
				? method.overloads
				: []
	// A Case test takes nothing but `@`.
	let caseTest = entries.find(
		(entry) => entry.parameterTypes.length === 1,
	)?.caseTest

	if (caseNames === null || caseTest === undefined || leaf.args.length > 0) {
		return null
	}

	return new Set(
		caseNames.filter((name) => caseTest.includes(name) !== leaf.negated),
	)
}

// The Namespace a name stands for, or null. A Namespace is declared as a
// member.
function namespaceNamedInScope(
	name: string,
	scope: enricher.Scope,
): common.NamespaceType | null {
	let declaring = findDeclaringScope(name, scope)
	let member = declaring?.members[name]

	return member?.type === "Namespace" ? member : null
}

// The leaf an alias stands for at this call: the template with the caller's
// Arguments in its slots. `null` where a slot has no Argument, which can not
// happen, since defaulted Methods are never read.
function aliasLeafOf(
	alias: common.PredicateAlias,
	witnessName: string,
	args: Array<string | boolean>,
): common.PredicateConjunct | null {
	let resolved: Array<string | boolean> = []

	for (let slot of alias.args) {
		if (slot.kind === "Literal") {
			resolved.push(slot.value)

			continue
		}

		let given = args[slot.index]

		if (given === undefined) {
			return null
		}

		resolved.push(given)
	}

	return {
		namespaceName: alias.namespaceName ?? witnessName,
		methodName: alias.methodName,
		args: resolved,
		negated: alias.negated,
	}
}

// The leaf a Rational receiver asks, spelled one way. A Program's own
// Namespace, such as a `Frac::isHalf`, keeps its spelling. See "Predicate
// aliases" in DEVELOPMENT.md.
function forNumericBase(
	leaf: common.PredicateConjunct,
	tag: string,
): common.PredicateConjunct {
	if (tag !== "Rational" || !answersForBase(leaf, tag)) {
		return leaf
	}

	return {
		...leaf,
		namespaceName: "Rational",
		args: leaf.args.map(rationalBound),
	}
}

// A bare run of digits as its Rational; anything else as written.
function rationalBound(scalar: string | boolean): string | boolean {
	return typeof scalar === "string" && /^-?\d+$/.test(scalar)
		? reducedRationalSpelling(scalar, "1")
		: scalar
}

// The alias recorded on the entry this call resolved to. The Namespace Type on
// the Invocation is the object hoisting registered, so it carries the
// annotation.
function predicateAliasOf(
	invocation: common.typed.MethodInvocationNode,
): common.PredicateAlias | undefined {
	return resolvedEntryOf(invocation)?.predicateAlias
}

// The one signature a Method call settled on.
function resolvedEntryOf(
	invocation: common.typed.MethodInvocationNode,
): common.BaseFunction | undefined {
	let method = invocation.namespace.type.methods[invocation.member.name]

	if (method === undefined) {
		return undefined
	}

	if (method.type === "SimpleMethod") {
		return method
	}

	if (method.type !== "OverloadedMethod") {
		return undefined
	}

	return invocation.overloadedMethodIndex === null
		? undefined
		: method.overloads[invocation.overloadedMethodIndex]
}

// The converse of each ordering, so `<- other::isGreaterThanOrEqualTo(@)` reads
// as `@::isLessThanOrEqualTo(other)`. Believed only under the guard
// `impliedConjunctKeys` uses.
const CONVERSE_COMPARISONS: ReadonlyMap<string, string> = new Map([
	["is", "is"],
	["isNot", "isNot"],
	["isLessThan", "isGreaterThan"],
	["isGreaterThan", "isLessThan"],
	["isLessThanOrEqualTo", "isGreaterThanOrEqualTo"],
	["isGreaterThanOrEqualTo", "isLessThanOrEqualTo"],
])
// An Argument slot while a body is read. `Self` is `@` handed on, which only a
// converse can turn back into a slot.
type DerivedArgument = common.PredicateAliasArgument | { kind: "Self" }
// One step of the reading: the call a body makes, before its target is folded
// in.
type AliasStep = {
	namespaceName: string | null
	methodName: string
	args: Array<DerivedArgument>
	negated: boolean
}

// One Method read as an alias. `target` is the entry the body's call resolved
// to, and `converse` the Parameter a flipped call was made on.
type AliasCandidate = {
	methodName: string
	entry: common.BaseFunction
	step: AliasStep
	target: common.BaseFunction | null
	converse: number | null
	converseTrusted: boolean
}

// What the reading needs of the declaring Namespace or Protocol.
// `selfNamespaceName` is null for a Protocol, whose witness fills it in.
type AliasContainer = {
	selfNamespaceName: string | null
	trustsOrdering: boolean
	// `Self` while a Protocol's provided body is read: the Type Parameter
	// bounded by the Protocol.
	selfType?: common.Type
	canonicalTarget?: (methodName: string) => common.BaseFunction | null
}

// What one body came to. `Unresolved` is offered again in a later round; `None`
// is settled.
type AliasReading =
	| { kind: "Alias"; candidate: AliasCandidate }
	| { kind: "None" }
	| { kind: "Unresolved" }
const NO_ALIAS: AliasReading = { kind: "None" }
const UNRESOLVED_ALIAS: AliasReading = { kind: "Unresolved" }
// Reads a Namespace's predicate aliases as it reaches Scope. See "Predicate
// aliases" in DEVELOPMENT.md.

export function derivePredicateAliases(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	scope: enricher.Scope,
): boolean {
	let targetType = namespaceType.targetType

	if (targetType === null) {
		return true
	}

	let container: AliasContainer = {
		selfNamespaceName: namespaceType.name,
		// The ordering is the base's promise, believed only where the Namespace
		// is the base's own or `Number`.
		trustsOrdering: namespaceAnswersForBase(
			namespaceType.name,
			refinableBaseTag(targetType),
		),
	}
	let candidates: Array<AliasCandidate> = []
	let complete = true

	for (let [methodName, method] of Object.entries(node.methods)) {
		for (let [index, value] of methodEntries(method).entries()) {
			// A body-less entry of a mixed `overload` block keeps its position.
			if (value === null) {
				continue
			}

			let entry = booleanEntryOf(namespaceType, methodName, index)

			if (entry === null) {
				continue
			}

			let caseTest = caseTestOf(value.value, targetType)

			if (caseTest !== null) {
				entry.caseTest = caseTest
			}

			let body = aliasBodyOf(value.value)

			if (body === null) {
				continue
			}

			let reading = aliasCandidateOf(
				body,
				value.value,
				entry,
				methodName,
				scope,
				container,
			)

			if (reading.kind === "Alias") {
				candidates.push(reading.candidate)
			} else if (reading.kind === "Unresolved") {
				complete = false
			}
		}
	}

	writePredicateAliases(candidates, container)

	return complete
}

// Reads a Protocol's provided predicate aliases as it reaches Scope. See
// "Predicate aliases" in DEVELOPMENT.md.

export function deriveProvidedPredicateAliases(
	node: parser.ProtocolDeclarationStatementNode,
	protocolType: common.ProtocolType,
	scope: enricher.Scope,
): boolean {
	let selfType: common.GenericUse = {
		type: "GenericUse",
		name: "Self",
		constraint: protocolType.identity,
	}
	let container: AliasContainer = {
		selfNamespaceName: null,
		selfType,
		// A Protocol's `Self` is no base, so no ordering is trusted.
		trustsOrdering: false,
		canonicalTarget: (methodName) => {
			let target = protocolType.methods[methodName]

			return target?.type === "SimpleMethod" ? target : null
		},
	}
	let bodyScope: enricher.Scope | null = null
	let candidates: Array<AliasCandidate> = []
	let complete = true

	for (let [methodName, method] of Object.entries(node.methods)) {
		let body = protocolMethodBody(method)
		let entry = protocolType.methods[methodName]

		if (
			body === null ||
			entry?.type !== "SimpleMethod" ||
			entry.returnType.type !== "Boolean" ||
			providedMethodProtocol(protocolType, methodName) !==
				protocolType.identity
		) {
			continue
		}

		let shape = aliasBodyOf(body.value)

		if (shape === null) {
			continue
		}

		bodyScope ??= childScope(scope, {
			types: { Self: selfType },
			providedMethodOf: protocolType.identity,
		})

		let reading = aliasCandidateOf(
			shape,
			body.value,
			entry,
			methodName,
			bodyScope,
			container,
		)

		if (reading.kind === "Alias") {
			candidates.push(reading.candidate)
		} else if (reading.kind === "Unresolved") {
			complete = false
		}
	}

	writePredicateAliases(candidates, container)

	return complete
}

// A Method's bodied entries in Overload order, null for an entry without a
// body. In a `declarations { … }` Program an `overload` block parses as
// signatures, so its bodied entries are read here. Static Methods are skipped.
function methodEntries(
	method: parser.NamespaceMethods[string],
): Array<parser.FunctionValueNode | null> {
	switch (method.nodeType) {
		case "SimpleMethod":
			return [method.method]
		case "OverloadedMethod":
			return method.methods
		case "OverloadedMethodSignatures":
			return method.methods.map((entry) =>
				entry.nodeType === "FunctionValue" ? entry : null,
			)
		default:
			return []
	}
}

// The resolved entry at this position, where it answers a Boolean.
function booleanEntryOf(
	namespaceType: common.NamespaceType,
	methodName: string,
	index: number,
): common.BaseFunction | null {
	let method = namespaceType.methods[methodName]
	let entry =
		method === undefined
			? undefined
			: method.type === "SimpleMethod"
				? method
				: method.type === "OverloadedMethod"
					? method.overloads[index]
					: undefined

	return entry !== undefined && entry.returnType.type === "Boolean"
		? entry
		: null
}

// The call an alias body makes and whether it is negated: a `<-` of a Method
// call, or the `if` spelling one. A chain is a leaf of its own. The receiver
// may be a name where the ordering is written backwards.
function aliasBodyOf(
	definition: parser.FunctionDefinitionNode,
): AliasBody | null {
	if (definition.body.length !== 1) {
		return null
	}

	let statement = definition.body[0]!

	if (statement.nodeType === "ReturnStatement") {
		return aliasCallOf(statement.expression)
	}

	return statement.nodeType === "IfElseStatement"
		? aliasIfShapeOf(statement)
		: null
}

// A body as the reading enriches it, `::negate()` included. `peeled` records
// that a trailing `negate` was found by shape; whose it is is settled later.
type AliasBody = {
	expression: parser.ExpressionNode
	peeled: boolean
	negated: boolean
}

// A Method call with an outermost `::negate()` found by shape. The Expression
// is kept whole, so a Program's own `negate` is not taken for Boolean's.
function aliasCallOf(expression: parser.ExpressionNode): AliasBody | null {
	let call = expression
	let peeled = false

	if (
		call.nodeType === "MethodInvocation" &&
		call.member.content === "negate" &&
		call.arguments.length === 0
	) {
		peeled = true
		call = call.base
	}

	return call.nodeType === "MethodInvocation" &&
		(call.base.nodeType === "Self" || call.base.nodeType === "Identifier")
		? { expression, peeled, negated: peeled }
		: null
}

// `if @::is(other) { <- false } else { <- true }`, a call spelled as its two
// answers, which is how `Equatable::isNot` is written. See "The shape of the
// graph is frozen" in packages/standard-library/DEVELOPMENT.md.
function aliasIfShapeOf(
	statement: parser.IfElseStatementNode,
): AliasBody | null {
	let answered = returnedBooleanOf(statement.trueBody)
	let otherwise = returnedBooleanOf(statement.falseBody)

	if (answered === null || otherwise === null || answered === otherwise) {
		return null
	}

	let call = aliasCallOf(statement.condition)

	return call === null
		? null
		: { ...call, negated: call.negated !== !answered }
}

// The one written Boolean a branch answers, or null.
function returnedBooleanOf(
	body: Array<parser.ImplementationNode>,
): boolean | null {
	let statement = body.length === 1 ? body[0]! : null

	if (statement === null || statement.nodeType !== "ReturnStatement") {
		return null
	}

	return statement.expression.nodeType === "BooleanValue"
		? statement.expression.value
		: null
}

// One Method read as an alias of another, or a reason it can not be. Enriched
// silently, since the real enrichment reports later. The Parameters come from
// the resolved signature.
function aliasCandidateOf(
	body: AliasBody,
	definition: parser.FunctionDefinitionNode,
	entry: common.BaseFunction,
	methodName: string,
	scope: enricher.Scope,
	container: AliasContainer,
): AliasReading {
	// A Parameter list the signature disagrees with was never resolved.
	if (entry.parameterTypes.length !== definition.parameters.length + 1) {
		return NO_ALIAS
	}

	// A Method with a defaulted Parameter is not read: slots are declared
	// positions, while a call counts written Arguments.
	if (
		definition.parameters.some(
			(parameter) => parameter.defaultValue !== null,
		)
	) {
		return NO_ALIAS
	}

	let reading: {
		result: common.typed.ExpressionNode
		diagnostics: Array<common.Diagnostic>
	}

	// A body checking against a pending refinement is offered again later.
	try {
		reading = collectDiagnostics(() =>
			enrichExpression(
				body.expression,
				aliasBodyScope(definition, entry, scope, container),
			),
		)
	} catch (error) {
		if (error instanceof NotHoistedYet) {
			return UNRESOLVED_ALIAS
		}

		throw error
	}

	let { result, diagnostics } = reading

	// An unresolved call names a Namespace not hoisted yet, so the reading is
	// offered again.
	if (containsErrors(diagnostics)) {
		return UNRESOLVED_ALIAS
	}

	// The trailing `::negate()` comes off only if it resolved to `Boolean`'s
	// own.
	let call = body.peeled ? peeledNegationOf(result, scope) : result

	if (
		call === null ||
		call.nodeType !== "MethodInvocation" ||
		call.type.type !== "Boolean"
	) {
		return NO_ALIAS
	}

	let slots = parameterSlotsOf(definition)
	let args: Array<DerivedArgument> = []

	for (let argument of call.arguments) {
		let slot = argumentSlotOf(argument.value, slots)

		if (slot === null) {
			return NO_ALIAS
		}

		args.push(slot)
	}

	let converse = converseReceiverOf(call, args, slots)

	if (call.base.nodeType !== "Self" && converse === null) {
		return NO_ALIAS
	}

	return {
		kind: "Alias",
		candidate: {
			methodName,
			entry,
			step: {
				namespaceName:
					container.selfNamespaceName === null
						? null
						: call.namespace.name,
				methodName: call.member.name,
				args,
				negated: body.negated,
			},
			target:
				container.canonicalTarget?.(call.member.name) ??
				resolvedEntryOf(call) ??
				null,
			converse,
			converseTrusted:
				container.trustsOrdering &&
				namespaceAnswersForBase(
					call.namespace.name,
					refinableBaseTag(call.base.type),
				),
		},
	}
}

// What a trailing `::negate()` was written on, or null where it is not
// `Boolean`'s `negate`.
function peeledNegationOf(
	result: common.typed.ExpressionNode,
	scope: enricher.Scope,
): common.typed.ExpressionNode | null {
	if (
		result.nodeType !== "MethodInvocation" ||
		result.arguments.length !== 0
	) {
		return null
	}

	let negate = namespaceNamedInScope("Boolean", scope)?.methods["negate"]

	return negate?.type === "SimpleMethod" && resolvedEntryOf(result) === negate
		? result.base
		: null
}

// The Scope an alias body is read in, built from the resolved signature, where
// an enclosing Namespace's Type Parameters are merged with the Method's.
function aliasBodyScope(
	definition: parser.FunctionDefinitionNode,
	entry: common.BaseFunction,
	scope: enricher.Scope,
	container: AliasContainer,
): enricher.Scope {
	let types: Record<string, common.Type> = {}
	let bindings: GenericBindings = new Map()

	// The Method's own bound is put on the receiver's item Type too, so a call
	// binding the items off `@` gets the bounded Parameter.
	for (let generic of entry.generics) {
		let use: common.GenericUse = {
			type: "GenericUse",
			name: generic.name,
			...(generic.constraint == null
				? {}
				: { constraint: generic.constraint }),
		}

		types[generic.name] = use
		bindings.set(generic.name, use)
	}

	if (container.selfType !== undefined) {
		bindings.set("Self", container.selfType)
	}

	let bodyScope = childScope(scope, { types })

	declareVariableInScope(
		"@",
		aliasBodyType(entry.parameterTypes[0]?.type, bindings),
		bodyScope,
		"constant",
	)

	for (let [index, parameter] of definition.parameters.entries()) {
		let name = parameterInternalName(parameter)
		let type = entry.parameterTypes[index + 1]?.type

		// A Parameter taken apart by a Pattern binds no one name, so the
		// reading refuses.
		if (name !== null && type !== undefined) {
			declareVariableInScope(
				name,
				aliasBodyType(type, bindings),
				bodyScope,
				"constant",
			)
		}
	}

	return bodyScope
}

// A signature's Type with the bindings applied, untouched when there are none.
function aliasBodyType(
	type: common.Type | undefined,
	bindings: GenericBindings,
): common.Type {
	if (type === undefined) {
		return { type: "Unknown" }
	}

	return bindings.size === 0 ? type : applyGenericBindings(type, bindings)
}

// Each Parameter's declared position under the name the body reads it by.
function parameterSlotsOf(
	definition: parser.FunctionDefinitionNode,
): Map<string, number> {
	let slots = new Map<string, number>()

	for (let [index, parameter] of definition.parameters.entries()) {
		let name = parameterInternalName(parameter)

		if (name !== null) {
			slots.set(name.content, index)
		}
	}

	return slots
}

// One Argument of an alias body as the slot it fills: a literal, a forwarded
// Parameter, or `@`. Anything computed answers null.
function argumentSlotOf(
	value: common.typed.ExpressionNode,
	slots: ReadonlyMap<string, number>,
): DerivedArgument | null {
	let literal = literalPredicateArgument(value)

	if (literal !== null) {
		return { kind: "Literal", value: literal }
	}

	if (value.nodeType === "Self") {
		return { kind: "Self" }
	}

	if (value.nodeType !== "Identifier") {
		return null
	}

	let index = slots.get(value.content)

	return index === undefined ? null : { kind: "Parameter", index }
}

// The Parameter a body made the call on where it wrote the ordering backwards,
// or null.
function converseReceiverOf(
	result: common.typed.MethodInvocationNode,
	args: Array<DerivedArgument>,
	slots: ReadonlyMap<string, number>,
): number | null {
	if (result.base.nodeType !== "Identifier" || args.length !== 1) {
		return null
	}

	return args[0]!.kind === "Self"
		? (slots.get(result.base.content) ?? null)
		: null
}

// Every candidate collapsed to the leaf it names and written onto its entry,
// the object every use site holds.
function writePredicateAliases(
	candidates: Array<AliasCandidate>,
	container: AliasContainer,
): void {
	if (candidates.length === 0) {
		return
	}

	let byEntry = new Map<common.BaseFunction, AliasCandidate>()

	for (let candidate of candidates) {
		byEntry.set(candidate.entry, candidate)
	}

	let context = {
		byEntry,
		container,
		cyclic: cyclicCandidates(candidates, byEntry),
		done: new Map<common.BaseFunction, common.PredicateAlias | null>(),
	}

	for (let candidate of candidates) {
		let alias = collapsedAlias(candidate, context)

		if (alias !== null) {
			candidate.entry.predicateAlias = alias
		}
	}
}

// The entries that form a ring, such as two Methods written as each other's
// contraries. They stay primitive.
function cyclicCandidates(
	candidates: Array<AliasCandidate>,
	byEntry: ReadonlyMap<common.BaseFunction, AliasCandidate>,
): Set<common.BaseFunction> {
	let cyclic = new Set<common.BaseFunction>()

	for (let candidate of candidates) {
		let path: Array<common.BaseFunction> = []
		let visited = new Map<common.BaseFunction, number>()
		let current: AliasCandidate | undefined = candidate

		while (current !== undefined) {
			let seen = visited.get(current.entry)

			if (seen !== undefined) {
				for (let entry of path.slice(seen)) {
					cyclic.add(entry)
				}

				break
			}

			visited.set(current.entry, path.length)
			path.push(current.entry)
			current =
				current.target === null
					? undefined
					: byEntry.get(current.target)
		}
	}

	return cyclic
}

type CollapseContext = {
	byEntry: ReadonlyMap<common.BaseFunction, AliasCandidate>
	container: AliasContainer
	cyclic: ReadonlySet<common.BaseFunction>
	done: Map<common.BaseFunction, common.PredicateAlias | null>
}

// One candidate as the primitive it names. A target in the same declaration is
// collapsed first; one elsewhere is folded in from what it recorded. Remembered
// per entry.
function collapsedAlias(
	candidate: AliasCandidate,
	context: CollapseContext,
): common.PredicateAlias | null {
	let remembered = context.done.get(candidate.entry)

	if (remembered !== undefined) {
		return remembered
	}

	let alias =
		context.cyclic.has(candidate.entry) === true
			? null
			: finishedAlias(candidate, context)

	context.done.set(candidate.entry, alias)

	return alias
}

function finishedAlias(
	candidate: AliasCandidate,
	context: CollapseContext,
): common.PredicateAlias | null {
	let target = candidate.target
	let ahead = target === null ? undefined : context.byEntry.get(target)
	let inner =
		ahead !== undefined
			? collapsedAlias(ahead, context)
			: (target?.predicateAlias ?? null)
	let step =
		inner === null ? candidate.step : composedStep(candidate.step, inner)

	if (step === null) {
		return null
	}

	if (candidate.converse !== null) {
		step = conversedStep(step, candidate, context.container)

		if (step === null) {
			return null
		}
	}

	let args: Array<common.PredicateAliasArgument> = []

	for (let slot of step.args) {
		// `@` reached a leaf as an Argument, which a leaf can not spell.
		if (slot.kind === "Self") {
			return null
		}

		args.push(slot)
	}

	// A leaf naming the Method it was read off says nothing, so it stays
	// primitive.
	if (
		step.namespaceName === context.container.selfNamespaceName &&
		step.methodName === candidate.methodName
	) {
		return null
	}

	return {
		namespaceName: step.namespaceName,
		methodName: step.methodName,
		args,
		negated: step.negated,
	}
}

// A body's call folded together with what its target asks: each of the target's
// Parameter slots takes what the body handed it. The polarities combine.
function composedStep(
	outer: AliasStep,
	inner: common.PredicateAlias,
): AliasStep | null {
	let args: Array<DerivedArgument> = []

	for (let slot of inner.args) {
		if (slot.kind !== "Parameter") {
			args.push(slot)

			continue
		}

		let forwarded = outer.args[slot.index]

		if (forwarded === undefined) {
			return null
		}

		args.push(forwarded)
	}

	return {
		namespaceName: inner.namespaceName ?? outer.namespaceName,
		methodName: inner.methodName,
		args,
		negated: outer.negated !== inner.negated,
	}
}

// A flipped call read back onto `@` as the converse over the Parameter it was
// made on.
function conversedStep(
	step: AliasStep,
	candidate: AliasCandidate,
	container: AliasContainer,
): AliasStep | null {
	let flipped = CONVERSE_COMPARISONS.get(step.methodName)

	if (
		!candidate.converseTrusted ||
		flipped === undefined ||
		step.args.length !== 1 ||
		step.args[0]!.kind !== "Self"
	) {
		return null
	}

	return {
		namespaceName: container.selfNamespaceName,
		methodName: flipped,
		args: [{ kind: "Parameter", index: candidate.converse! }],
		negated: step.negated,
	}
}
