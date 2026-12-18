import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	derivedEquatableNamespaceName,
	providedMethodProtocol,
} from "../helpers/conformance"
import { parameterInternalName } from "../helpers/names"
import { reducedRationalSpelling } from "../helpers/predicateEval"
import { NotHoistedYet } from "../types/pendingRefinements"
import { answersForBase, refinableBaseTag } from "../types/predicates"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { selfProjections } from "./associatedTypes"
import { caseTestOf, choiceCaseNames } from "./caseTests"
import {
	declareVariableInScope,
	enrichExpression,
	findDeclaringScope,
} from "./enrichers"
import type { Enrichment } from "./enrichment"
import { parameterUses } from "./protocolArguments"
import { protocolMethodBody } from "./protocolDeclarations"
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
		method?.kind !== "SimpleMethod" ||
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
		method?.kind === "SimpleMethod"
			? [method]
			: method?.kind === "OverloadedMethod"
				? method.overloads
				: []
	// A Case test takes nothing but `@`. A derived `is` against a bare Case
	// tests for that one Case.
	let compared = derivedCaseCompared(leaf)
	let caseTest =
		compared === null
			? entries.find((entry) => entry.parameterTypes.length === 1)
					?.caseTest
			: [compared]

	if (
		caseNames === null ||
		caseTest === undefined ||
		(compared === null && leaf.args.length > 0)
	) {
		return null
	}

	return new Set(
		caseNames.filter((name) => caseTest.includes(name) !== leaf.negated),
	)
}

// The Case a derived `is` leaf compares against, written `#Red` as its
// key, or null.
function derivedCaseCompared(leaf: common.PredicateConjunct): string | null {
	let [argument] = leaf.args

	return leaf.namespaceName === derivedEquatableNamespaceName &&
		leaf.methodName === "is" &&
		leaf.args.length === 1 &&
		typeof argument === "string" &&
		argument.startsWith("#")
		? argument.slice(1)
		: null
}

// The Namespace a name stands for, or null. A Namespace is declared as a
// member.
function namespaceNamedInScope(
	name: string,
	scope: enricher.Scope,
): common.NamespaceType | null {
	let declaring = findDeclaringScope(name, scope)
	let member = declaring?.members[name]

	return member?.kind === "Namespace" ? member : null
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

// The comparisons a base's own ordering relates whatever their bodies say.
// See "Predicate conjuncts" in packages/compiler/src/types/DEVELOPMENT.md.
const ORDERING_LAW_METHODS = new Set([
	"is",
	"isLessThan",
	"isGreaterThan",
	"isBetween",
])

// Whether a refinement's leaf is a Method whose body the compiler can not
// relate to any other question. See "Opaque predicates" in DEVELOPMENT.md.
export function isOpaquePredicate(
	invocation: common.typed.MethodInvocationNode,
	conjunct: common.PredicateConjunct,
): boolean {
	return (
		resolvedEntryOf(invocation)?.opaquePredicate === true &&
		!(
			ORDERING_LAW_METHODS.has(conjunct.methodName) &&
			answersForBase(conjunct, refinableBaseTag(invocation.base.type))
		)
	)
}

// The one signature a Method call settled on.
function resolvedEntryOf(
	invocation: common.typed.MethodInvocationNode,
): common.BaseFunction | undefined {
	let method = invocation.namespace.type.methods[invocation.member.name]

	if (method === undefined) {
		return undefined
	}

	if (method.kind === "SimpleMethod") {
		return method
	}

	if (method.kind !== "OverloadedMethod") {
		return undefined
	}

	return invocation.overloadedMethodIndex === null
		? undefined
		: method.overloads[invocation.overloadedMethodIndex]
}

// An Argument slot while a body is read.
type DerivedArgument = common.PredicateAliasArgument
// One step of the reading: the call a body makes, before its target is folded
// in.
type AliasStep = {
	namespaceName: string | null
	methodName: string
	args: Array<DerivedArgument>
	negated: boolean
}

// One Method read as an alias. `target` is the entry the body's call resolved
// to.
type AliasCandidate = {
	methodName: string
	entry: common.BaseFunction
	step: AliasStep
	target: common.BaseFunction | null
}

// What the reading needs of the declaring Namespace or Protocol.
// `selfNamespaceName` is null for a Protocol, whose witness fills it in.
type AliasContainer = {
	selfNamespaceName: string | null
	// `Self` while a Protocol's provided body is read: the Type Parameter
	// bounded by the Protocol.
	selfType?: common.Type
	canonicalTarget?: (methodName: string) => common.BaseFunction | null
}

// What one body came to. `Unresolved` is offered again before the final fill;
// `None` is settled.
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
	enrichment: Enrichment,
): boolean {
	let targetType = namespaceType.targetType

	if (targetType === null) {
		return true
	}

	let container: AliasContainer = {
		selfNamespaceName: namespaceType.name,
	}
	let candidates: Array<AliasCandidate> = []
	let complete = true
	// The standard library's own questions of their own are primitives the
	// literal evaluator knows, so only a Program's are opaque.
	let program = declaredInProgram(enrichment.scope)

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
				if (caseTest === null && program) {
					entry.opaquePredicate = true
				}

				continue
			}

			let reading = aliasCandidateOf(
				body,
				value.value,
				entry,
				methodName,
				enrichment,
				container,
			)

			if (reading.kind === "Alias") {
				candidates.push(reading.candidate)
			} else if (reading.kind === "Unresolved") {
				complete = false
			} else if (program) {
				entry.opaquePredicate = true
			}
		}
	}

	writePredicateAliases(candidates, container)

	return complete
}

// Whether a Scope belongs to a Program rather than to the standard library.
// The loader's Scope has no `preludeNames`, and a source compiled alone is
// marked `standardLibrarySource`.
function declaredInProgram(scope: enricher.Scope): boolean {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.preludeNames !== undefined) {
			return current.standardLibrarySource !== true
		}
	}

	return false
}

// Reads a Protocol's provided predicate aliases as it reaches Scope. See
// "Predicate aliases" in DEVELOPMENT.md.

export function deriveProvidedPredicateAliases(
	node: parser.ProtocolDeclarationStatementNode,
	protocolType: common.ProtocolType,
	enrichment: Enrichment,
): boolean {
	let selfType: common.GenericUse = {
		kind: "GenericUse",
		name: "Self",
		constraint: protocolType.identity,
	}
	let container: AliasContainer = {
		selfNamespaceName: null,
		selfType,
		canonicalTarget: (methodName) => {
			let target = protocolType.methods[methodName]

			return target?.kind === "SimpleMethod" ? target : null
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
			entry?.kind !== "SimpleMethod" ||
			entry.returnType.kind !== "Boolean" ||
			providedMethodProtocol(protocolType, methodName) !==
				protocolType.identity
		) {
			continue
		}

		let shape = aliasBodyOf(body.value)

		if (shape === null) {
			continue
		}

		bodyScope ??= childScope(enrichment.scope, {
			types: {
				Self: selfType,
				...parameterUses(protocolType.generics),
				...selfProjections(protocolType.associatedTypes),
			},
			providedMethodOf: protocolType.identity,
		})

		let reading = aliasCandidateOf(
			shape,
			body.value,
			entry,
			methodName,
			enrichment.within(bodyScope),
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
			: method.kind === "SimpleMethod"
				? method
				: method.kind === "OverloadedMethod"
					? method.overloads[index]
					: undefined

	return entry !== undefined && entry.returnType.kind === "Boolean"
		? entry
		: null
}

// The call an alias body makes and whether it is negated. Only the canonical
// form is read: `<- @::other(…)`, maybe with `::negate()`. A chain is a leaf of
// its own. See "Predicate aliases" in DEVELOPMENT.md.
function aliasBodyOf(
	definition: parser.FunctionDefinitionNode,
): AliasBody | null {
	if (definition.body.length !== 1) {
		return null
	}

	let statement = definition.body[0]!

	return statement.nodeType === "ReturnStatement"
		? aliasCallOf(statement.expression)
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

	return call.nodeType === "MethodInvocation" && call.base.nodeType === "Self"
		? { expression, peeled, negated: peeled }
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
	enrichment: Enrichment,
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

	let trial = enrichment.trial()
	let result: common.typed.ExpressionNode

	// A body checking against a pending refinement is offered again later.
	try {
		result = enrichExpression(
			body.expression,
			trial.within(aliasBodyScope(definition, entry, trial, container)),
		)
	} catch (error) {
		if (error instanceof NotHoistedYet) {
			return UNRESOLVED_ALIAS
		}

		throw error
	}

	// An unresolved call names a Namespace not hoisted yet, so the reading is
	// offered again.
	if (trial.diagnostics.containsErrors()) {
		return UNRESOLVED_ALIAS
	}

	// The trailing `::negate()` comes off only if it resolved to `Boolean`'s
	// own.
	let call = body.peeled ? peeledNegationOf(result, enrichment.scope) : result

	if (
		call === null ||
		call.nodeType !== "MethodInvocation" ||
		call.type.kind !== "Boolean"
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

	// The canonical form calls a Method of `@` itself.
	if (call.base.nodeType !== "Self") {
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

	return negate?.kind === "SimpleMethod" && resolvedEntryOf(result) === negate
		? result.base
		: null
}

// The Scope an alias body is read in, built from the resolved signature, where
// an enclosing Namespace's Type Parameters are merged with the Method's.
function aliasBodyScope(
	definition: parser.FunctionDefinitionNode,
	entry: common.BaseFunction,
	enrichment: Enrichment,
	container: AliasContainer,
): enricher.Scope {
	let types: Record<string, common.Type> = {}
	let bindings: GenericBindings = new Map()

	// The Method's own bound is put on the receiver's item Type too, so a call
	// binding the items off `@` gets the bounded Parameter.
	for (let generic of entry.generics) {
		let use: common.GenericUse = {
			kind: "GenericUse",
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

	let bodyScope = childScope(enrichment.scope, { types })

	declareVariableInScope(
		"@",
		aliasBodyType(entry.parameterTypes[0]?.type, bindings),
		enrichment.within(bodyScope),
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
				enrichment.within(bodyScope),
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
		return { kind: "Unknown" }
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

	if (value.nodeType !== "Identifier") {
		return null
	}

	let index = slots.get(value.content)

	return index === undefined ? null : { kind: "Parameter", index }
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

	let args = step.args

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
