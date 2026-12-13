import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	collectDiagnostics,
	containsErrors,
	primary,
	reportError,
} from "../diagnostics/index"
import { shownNamespaceName, spellType, withArticle } from "../helpers/describe"
import { synthesizedName } from "../helpers/names"
import { patternBindings } from "../helpers/patterns"
import { printType } from "../printType"
import { matchesType } from "../types/algebra"
import { exposed, typeKey } from "../types/recursive"
import { flattenUnionMembers, typeWalkFinds } from "../types/walks"
import { typeAtPath } from "./caseValues"
import {
	declareVariableInScope,
	enrichExpression,
	equatableKeyConformance,
} from "./enrichers"
import {
	getAllNamespacesInScope,
	namespacesTargeting,
} from "./namespacesInScope"
import { conformanceElsewhere } from "./orphanConformances"
import {
	findTypeInScope,
	protocolOf,
	resolveType,
	specializedNamespacesFor,
} from "./resolvers"
import { childScope } from "./scope"
import { spellingIn } from "./spelling"
import { reportPropertyParameters } from "./tests"

// A property test, `for any (…)`: the Parameters it generates, the generator
// derived for each Type, and the checks a refinement's predicate adds.

// `for any (a: Integer, b: NonEmptyList<String>)`: the Parameters a property
// test generates per case. Each writes a Type, which says what to generate, and
// a name, which a shrunk counterexample is reported beside.

export function enrichTestProperties(
	node: parser.TestPropertiesNode,
	scope: enricher.Scope,
	bodyScope: enricher.Scope,
): common.typed.TestPropertiesNode {
	if (node.parameters.length === 0) {
		reportPropertyParameters(
			node.parameterListPosition,
			"A property test has to name what it generates",
			"no Parameter to generate a value for",
			"Write a Parameter and its Type: 'for any (n: Integer)'.",
		)
	}

	// The names the Parameters write, which a refused Pattern leaves to them.
	let named = new Set(
		node.parameters.flatMap((parameter) =>
			parameter.internalName?.nodeType === "Identifier"
				? [parameter.internalName.content]
				: [],
		),
	)

	return {
		nodeType: "TestProperties",
		parameters: node.parameters.map((parameter) =>
			enrichTestProperty(parameter, scope, bodyScope, named),
		),
		position: node.position,
	}
}

function enrichTestProperty(
	parameter: parser.ParameterNode,
	scope: enricher.Scope,
	bodyScope: enricher.Scope,
	named: ReadonlySet<string>,
): common.typed.TestPropertyNode {
	let name =
		parameter.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: synthesizedName("any", parameter.position)
	// A Parameter without a Type is still bound, to an Error, so the body does
	// not cascade unknown names. A table binds an unreadable Parameter
	// likewise.
	let type: common.Type =
		parameter.type === null
			? { type: "Error" }
			: resolveType(parameter.type, scope)

	if (parameter.internalName?.nodeType === "Pattern") {
		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to be a name",
			"this takes a value apart",
			`Name the whole value — 'for any (value: ${type.type === "Error" ? "…" : spellType(type, spellingIn(scope))})' — and take it apart inside the body.`,
			"A counterexample is reported beside the name it was generated for, and a Pattern names no value.",
		)

		// Its names are still bound at their members' Types, so the body does
		// not report them again but is still checked. An annotated last step
		// narrows as in a Matcher, and an annotation earlier on binds Error.
		for (let bound of patternBindings(parameter.internalName)) {
			let annotated = bound.steps.findIndex((step) => step.type !== null)
			let boundType: common.Type =
				annotated === -1
					? typeAtPath(type, bound.path)
					: annotated === bound.steps.length - 1 &&
						  bound.type !== null
						? resolveType(bound.type, scope)
						: { type: "Error" }

			if (!named.has(bound.name.content)) {
				declareVariableInScope(
					bound.name,
					boundType,
					bodyScope,
					"constant",
				)
			}
		}
	}

	// `_` binds no name, so a counterexample has nothing to stand beside.
	if (parameter.internalName === null) {
		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to be a name",
			"this binds no name",
			`Name the value — 'for any (value: ${type.type === "Error" ? "…" : spellType(type, spellingIn(scope))})'.`,
			"A counterexample is reported beside the name it was generated for, and '_' names no value.",
		)
	}

	// `a: Integer` records one Identifier as both names, so a label is two
	// different words. `on _` is a label too.
	if (
		parameter.externalName !== null &&
		(parameter.internalName === null ||
			(parameter.internalName.nodeType === "Identifier" &&
				parameter.externalName.content !==
					parameter.internalName.content))
	) {
		reportPropertyParameters(
			parameter.externalName.position,
			"A generated Parameter takes no label",
			"nothing calls this test",
			`Write the name alone: 'for any (${parameter.internalName === null ? "value" : name}: …)'.`,
			"A label is what a caller writes at a call site, and nothing calls a test.",
		)
	}

	if (parameter.defaultValue !== null) {
		reportPropertyParameters(
			parameter.defaultValue.position,
			"A generated Parameter takes no default",
			"this value is never used",
			"Remove the default — every case generates a value of the Type.",
		)
	}

	declareVariableInScope(
		binding(name, parameter.position),
		type,
		bodyScope,
		"constant",
	)

	if (parameter.type === null) {
		// `for any (Integer)` is read with `Integer` as the name. Whether that
		// name resolves to a Type says which half is missing.
		let wroteAType = findTypeInScope(name, scope) !== null

		reportPropertyParameters(
			parameter.position,
			"A generated Parameter has to write its Type",
			"nothing here says what to generate",
			wroteAType
				? `Write a name for it: 'for any (value: ${name})'.`
				: `Write the Type: 'for any (${name}: …)'.`,
			"The Type is the whole of what a generator is derived from.",
		)

		return {
			nodeType: "TestProperty",
			name,
			type,
			generator: { kind: "boolean" },
			position: parameter.position,
		}
	}

	return {
		nodeType: "TestProperty",
		name,
		type,
		// The placeholder stands where a Diagnostic was reported, so it is
		// never emitted. A Boolean keeps the Parameter in place for the body.
		generator: deriveGenerator(
			type,
			scope,
			parameter.position,
			[],
			conformableTypeName(parameter.type, type, scope),
		) ?? {
			kind: "boolean",
		},
		position: parameter.position,
	}
}

// The name a `Generatable` conformance could be declared under, or null. A
// Namespace targets a named Type, and only a Record or a Choice has a shape a
// generator can be written against. The orphan rule wants it this Module's.
function conformableTypeName(
	written: parser.TypeDeclarationNode,
	type: common.Type,
	scope: enricher.Scope,
): string | null {
	if (written.nodeType !== "IdentifierTypeDeclaration") {
		return null
	}

	let cases = type.type === "Union" ? flattenUnionMembers(type) : [type]
	let isChoice = cases.length > 0 && cases.every((one) => one.type === "Case")

	return (type.type === "Record" || isChoice) &&
		generatableElsewhere(type, scope) === undefined
		? written.type.content
		: null
}

// An Identifier Node rather than a string, so a duplicate declaration, rename
// and go-to-definition have a position.
function binding(
	name: string,
	position: common.Position,
): parser.IdentifierNode {
	return { nodeType: "Identifier", content: name, position }
}

// The recursive Types being derived, by `typeKey`, each with the name its
// `recurse` generators point back to.
type OpenRecursions = Array<{ key: string; name: string }>

// What to draw a value of one Type from. A Namespace's own `Generatable`
// conformance comes first, for invariants no structure states. A recursive
// Type already in `enclosing` draws through a `recurse` generator.

export function deriveGenerator(
	type: common.Type,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: OpenRecursions,
	// The Parameter's own Type as written, which a `Generatable` conformance
	// would be declared for, rather than a nested member the walk refused.
	declared: string | null = null,
): common.typed.TestGenerator | null {
	let conformance = generatableConformance(type, scope, position)

	if (conformance !== null) {
		return conformance
	}

	// A Parameter of a recursive Type holds its unfolding. Deriving it as its
	// own back edge lets a counterexample shrink to one of its parts.
	let folded = enclosing.length === 0 ? foldedEdge(type) : null

	if (folded !== null) {
		return recursiveGenerator(folded, scope, position, enclosing, declared)
	}

	switch (type.type) {
		case "Boolean":
			return { kind: "boolean" }
		case "Integer":
			return { kind: "integer" }
		case "Rational":
			return { kind: "rational" }
		case "String":
			return { kind: "string" }
		case "List": {
			let item = deriveGenerator(
				type.itemType,
				scope,
				position,
				enclosing,
				declared,
			)

			return item === null ? null : { kind: "list", item }
		}
		// A List with no Type Argument holds what a Type Parameter admits.
		case "GenericList":
			return { kind: "list", item: anyValueGenerator() }
		case "Dictionary": {
			let key = deriveGenerator(
				type.keyType,
				scope,
				position,
				enclosing,
				declared,
			)

			if (key === null) {
				return null
			}

			let value = deriveGenerator(
				type.valueType,
				scope,
				position,
				enclosing,
				declared,
			)

			// Both slots or nothing; the half that answered null already
			// reported.
			if (value === null) {
				return null
			}

			// The key Type's own Equatable, so a drawn Dictionary holds the
			// keys the Program calls distinct. A witness from a Type Parameter
			// is not carried, since no binding of it exists in the tests
			// section.
			let keyConformance = equatableKeyConformance(
				type.keyType,
				scope,
				position,
			)

			return {
				kind: "dictionary",
				key,
				value,
				...(keyConformance === null ||
				keyConformance.source.kind === "parameter"
					? {}
					: { keyConformance }),
			}
		}
		// Both slots of a Dictionary with no Type Arguments hold what a Type
		// Parameter admits.
		case "GenericDictionary":
			return {
				kind: "dictionary",
				key: anyValueGenerator(),
				value: anyValueGenerator(),
			}
		// A Type Parameter draws an Integer, a String and a small Record, which
		// exercise a scalar, a sequence and a structure.
		case "GenericUse":
			return anyValueGenerator()
		case "Record": {
			let members = deriveMembers(
				type.members,
				scope,
				position,
				enclosing,
				declared,
			)

			return members === null ? null : { kind: "record", members }
		}
		case "Recursive":
			return recursiveGenerator(
				type,
				scope,
				position,
				enclosing,
				declared,
			)
		case "Case": {
			let members = deriveMembers(
				type.members,
				scope,
				position,
				enclosing,
				declared,
			)

			return members === null
				? null
				: { kind: "case", tag: `${type.choice}#${type.name}`, members }
		}
		case "Union": {
			let members: Array<common.typed.TestGenerator> = []

			for (let member of flattenUnionMembers(type)) {
				let generator = deriveGenerator(
					member,
					scope,
					position,
					enclosing,
					declared,
				)

				if (generator === null) {
					return null
				}

				members.push(generator)
			}

			return members.length === 0 ? null : { kind: "union", members }
		}
		case "Refinement":
			return refinedGenerator(type, scope, position, enclosing, declared)
		// An Error Type has already been reported.
		case "Error":
			return null
		default:
			return refuseUngeneratableType(
				type,
				position,
				`nothing knows how to build ${withArticle(printType(type))}`,
				declared,
				undefined,
				declared === null
					? generatableElsewhere(type, scope)
					: undefined,
			)
	}
}

// A recursive Type opens a binder the first time the walk meets it, and
// every edge back to it inside draws through that binder again.
function recursiveGenerator(
	type: common.RecursiveType,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: OpenRecursions,
	declared: string | null,
): common.typed.TestGenerator | null {
	let key = typeKey(type)
	let open = enclosing.find((one) => one.key === key)

	if (open !== undefined) {
		return { kind: "recurse", name: open.name }
	}

	// The depth tells nested binders apart, so a `recurse` names one binder.
	let name = `${type.name}/${enclosing.length}`
	let body = deriveGenerator(
		exposed(type),
		scope,
		position,
		[...enclosing, { key, name }],
		declared,
	)

	return body === null ? null : { kind: "recursive", name, body }
}

// The back edge inside a Type that unfolds to that Type itself, if any.
function foldedEdge(type: common.Type): common.RecursiveType | null {
	let found: common.RecursiveType | null = null

	typeWalkFinds(type, (record) => {
		if (record.type !== "Recursive") {
			return false
		}

		let edge = record as unknown as common.RecursiveType
		let unfolded = exposed(edge)

		if (
			unfolded === type ||
			(matchesType(unfolded, type) && matchesType(type, unfolded))
		) {
			found = edge
		}

		return found !== null
	})

	return found
}

// What a Type Parameter admits: an Integer, a String, and a Record small enough
// to read in a counterexample.
function anyValueGenerator(): common.typed.TestGenerator {
	return {
		kind: "union",
		members: [
			{ kind: "integer" },
			{ kind: "string" },
			{
				kind: "record",
				members: [
					{ name: "name", generator: { kind: "string" } },
					{ name: "count", generator: { kind: "integer" } },
				],
			},
		],
	}
}

function deriveMembers(
	members: Record<string, common.Type>,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: OpenRecursions,
	declared: string | null,
): Array<common.typed.TestGeneratorMember> | null {
	let derived: Array<common.typed.TestGeneratorMember> = []

	for (let [name, memberType] of Object.entries(members)) {
		let generator = deriveGenerator(
			memberType,
			scope,
			position,
			enclosing,
			declared,
		)

		if (generator === null) {
			return null
		}

		derived.push({ name, generator })
	}

	return derived
}

// A checked refinement. A recognised conjunct narrows the generator, any other
// is enriched as a filter check, and a conjunct that is neither is refused.
function refinedGenerator(
	type: common.RefinementType,
	scope: enricher.Scope,
	position: common.Position,
	enclosing: OpenRecursions,
	declared: string | null,
): common.typed.TestGenerator | null {
	let base = deriveGenerator(type.base, scope, position, enclosing, declared)

	if (base === null) {
		return null
	}

	let binding = synthesizedName("candidate", position)
	let narrowing: common.typed.TestNarrowing = {}
	let checks: Array<common.typed.ExpressionNode> = []

	for (let conjunct of type.conjuncts ?? []) {
		if (narrowedBy(conjunct, type.base, narrowing)) {
			continue
		}

		let check = predicateCheck(conjunct, type, binding, scope, position)

		if (check === null) {
			// A refinement names itself as what to declare a conformance for,
			// since a conformance on the base would draw values the predicate
			// refuses.
			return refuseUngeneratableType(
				type,
				position,
				`nothing knows how to hold '@::${conjunct.methodName}(…)'`,
				null,
				`'${type.name}' is a checked refinement, and a generated value has to satisfy its predicate.`,
				generatableElsewhere(type, scope) ??
					`Declare a 'Generatable' conformance for '${type.name}': 'namespace ${type.name} for ${type.name} is Generatable { … }'.`,
			)
		}

		checks.push(check)
	}

	return {
		kind: "refined",
		name: type.name,
		base,
		binding,
		checks,
		narrowing,
	}
}

// The predicates a generator holds by construction. A conjunct arrives
// resolved, so `isZero` is `is(0)` and `hasItems` is `isEmpty` negated, and
// each primitive row reads both polarities. Rational bounds are not built in
// and are filtered. Answering `true` means the narrowing holds the conjunct
// entirely.
function narrowedBy(
	conjunct: common.PredicateConjunct,
	base: common.Type,
	narrowing: common.typed.TestNarrowing,
): boolean {
	let digits = conjunct.args[0]
	let whole =
		typeof digits === "string" && /^-?\d+$/.test(digits) ? digits : null

	// The Namespace must be the base's own, since a Program's own `isPositive`
	// on Integer may mean something else.
	if (conjunct.namespaceName !== base.type) {
		return false
	}

	if (base.type === "Integer" && conjunct.args.length === 1) {
		if (whole === null) {
			return false
		}

		switch (conjunct.methodName) {
			case "is":
				if (!conjunct.negated) {
					return atLeast(narrowing, whole) && atMost(narrowing, whole)
				}

				narrowing.notEqualTo = [...(narrowing.notEqualTo ?? []), whole]

				return true
			case "isGreaterThan":
				return conjunct.negated
					? atMost(narrowing, whole)
					: atLeast(narrowing, step(whole, 1n))
			case "isLessThan":
				return conjunct.negated
					? atLeast(narrowing, whole)
					: atMost(narrowing, step(whole, -1n))
			default:
				return false
		}
	}

	// A Dictionary's length counts entries, so `NonEmptyDictionary` draws a
	// Dictionary that holds something.
	if (
		(base.type === "List" ||
			base.type === "String" ||
			base.type === "Dictionary") &&
		conjunct.args.length === 0 &&
		conjunct.methodName === "isEmpty"
	) {
		if (conjunct.negated) {
			narrowing.minimumLength = Math.max(narrowing.minimumLength ?? 0, 1)
		} else {
			narrowing.maximumLength = 0
		}

		return true
	}

	return false
}

function atLeast(
	narrowing: common.typed.TestNarrowing,
	bound: string,
): boolean {
	narrowing.atLeast =
		narrowing.atLeast === undefined ||
		BigInt(narrowing.atLeast) < BigInt(bound)
			? bound
			: narrowing.atLeast

	return true
}

function atMost(narrowing: common.typed.TestNarrowing, bound: string): boolean {
	narrowing.atMost =
		narrowing.atMost === undefined ||
		BigInt(narrowing.atMost) > BigInt(bound)
			? bound
			: narrowing.atMost

	return true
}

function step(digits: string, by: bigint): string {
	return (BigInt(digits) + by).toString()
}

// A conjunct as the Boolean Expression an author could write, such as
// `<candidate>::isEven()`. It is enriched where the test stands, so it resolves
// and is emitted in the test's Module. Its Diagnostics are dropped, and the
// Type is refused once instead.

export function predicateCheck(
	conjunct: common.PredicateConjunct,
	refinement: common.RefinementType,
	binding: string,
	scope: enricher.Scope,
	position: common.Position,
): common.typed.ExpressionNode | null {
	// Typed as the refinement's base, since the check asks whether a drawn
	// value has earned the refinement.
	let checkScope = childScope(scope, {
		members: { [binding]: refinement.base },
		declarations: { [binding]: position },
		constants: new Set([binding]),
	})

	// A conjunct names no Overload, so every entry of the Method is tried in
	// order. The one that rebuilds into a call this Scope accepts is the one
	// meant.
	for (let signature of predicateSignatures(conjunct, scope)) {
		let call = predicateCall(
			conjunct,
			signature,
			refinement.base,
			binding,
			position,
		)

		if (call === null) {
			continue
		}

		let attempt = collectDiagnostics(() =>
			enrichExpression(call, checkScope),
		)

		if (
			!containsErrors(attempt.diagnostics) &&
			attempt.result.type.type === "Boolean"
		) {
			return attempt.result
		}
	}

	return null
}

// One conjunct rebuilt against one signature, or null where its scalars do not
// fit the signature's Types.
function predicateCall(
	conjunct: common.PredicateConjunct,
	signature: common.BaseFunction,
	base: common.Type,
	binding: string,
	position: common.Position,
): parser.MethodInvocationNode | null {
	// The Parameters the Arguments stand for. A signature with one more
	// Parameter than the conjunct has Arguments carries the receiver first.
	let parameters =
		signature.parameterTypes.length === conjunct.args.length + 1
			? signature.parameterTypes.slice(1)
			: signature.parameterTypes

	if (parameters.length !== conjunct.args.length) {
		return null
	}

	let values: Array<parser.ExpressionNode> = []

	for (let [index, parameter] of parameters.entries()) {
		let value = predicateArgument(
			conjunct.args[index]!,
			parameter.type,
			base,
			position,
		)

		if (value === null) {
			return null
		}

		values.push(value)
	}

	let call: parser.MethodInvocationNode = {
		nodeType: "MethodInvocation",
		base: { nodeType: "Identifier", content: binding, position },
		member: {
			nodeType: "Identifier",
			content: conjunct.methodName,
			position,
		},
		// The Namespace the predicate resolved to, written out, since two
		// Namespaces may answer one Method name for one Type.
		namespaceSpecifier: {
			nodeType: "Identifier",
			content: conjunct.namespaceName,
			position,
		},
		arguments: invocationArguments(parameters, values, position),
		position,
	}

	// A negated leaf is built as `@::isEmpty()::negate()`, the spelling that
	// holds for every leaf.
	return conjunct.negated
		? {
				nodeType: "MethodInvocation",
				base: call,
				member: {
					nodeType: "Identifier",
					content: "negate",
					position,
				},
				namespaceSpecifier: null,
				arguments: [],
				position,
			}
		: call
}

// The Arguments of a call the compiler builds: one per Parameter, in order,
// labelled with the Parameter's external name where it has one. Shared by
// refinement checks and contract goals, so both spell calls alike.

export function invocationArguments(
	parameters: Array<common.Parameter>,
	values: Array<parser.ExpressionNode>,
	position: common.Position,
): Array<parser.ArgumentNode> {
	return parameters.map((parameter, index) => ({
		nodeType: "Argument",
		name:
			parameter.name === null
				? null
				: {
						nodeType: "Identifier",
						content: parameter.name,
						position,
					},
		value: values[index]!,
	}))
}

// The signatures the conjunct's Method could have resolved to: the Namespace's
// own, or the Protocol's where a conformance provides it. They give each
// Argument's label and Type. Every Overload entry comes back, in order.
function predicateSignatures(
	conjunct: common.PredicateConjunct,
	scope: enricher.Scope,
): Array<common.BaseFunction> {
	// The lookup reports a name that is no Namespace here, which suits a
	// written `::<Name>method()`. Nobody wrote this one, so its Diagnostics are
	// dropped.
	let found = collectDiagnostics(() =>
		getAllNamespacesInScope(scope, {
			nodeType: "Identifier",
			content: conjunct.namespaceName,
			position: {
				start: { line: 1, column: 1 },
				end: { line: 1, column: 1 },
			},
		}).get(conjunct.namespaceName),
	)
	let namespace = found.result

	if (namespace === undefined || containsErrors(found.diagnostics)) {
		return []
	}

	let method = namespace.methods[conjunct.methodName]

	if (method === undefined) {
		for (let identity of namespace.conformsTo ?? []) {
			let provided = protocolOf(identity, scope).methods[
				conjunct.methodName
			]

			if (provided !== undefined) {
				method = provided

				break
			}
		}
	}

	if (method === undefined) {
		return []
	}

	return method.type === "OverloadedMethod" ||
		method.type === "OverloadedStaticMethod"
		? method.overloads
		: [method]
}

// What a Type Parameter in a Method's signature stands for, given the
// refinement's base, or null to keep it as declared. `Self` is the base, a List
// has one slot, and a Dictionary's slot is told by name.
function refinementBaseGeneric(
	name: string,
	base: common.Type,
): common.Type | null {
	if (name === "Self") {
		return base
	}

	if (base.type === "List") {
		return base.itemType
	}

	if (base.type === "Dictionary") {
		return name === "KeyType"
			? base.keyType
			: name === "ValueType"
				? base.valueType
				: null
	}

	return null
}

// One stable scalar as the Literal it was written as. Integer digits and String
// characters share one field, so the Parameter's Type says which it is.
function predicateArgument(
	argument: string | boolean,
	declared: common.Type | common.GenericUse,
	base: common.Type,
	position: common.Position,
): parser.ExpressionNode | null {
	let type =
		declared.type === "GenericUse"
			? (refinementBaseGeneric(declared.name, base) ?? declared)
			: declared

	if (typeof argument === "boolean") {
		return type.type === "Boolean"
			? { nodeType: "BooleanValue", value: argument, position }
			: null
	}

	switch (type.type) {
		case "Integer":
			return /^-?\d+$/.test(argument)
				? { nodeType: "IntegerValue", value: argument, position }
				: null
		case "String": {
			// A String scalar arrives as the JSON of its characters, starting
			// with a quote.
			if (!argument.startsWith('"')) {
				return null
			}

			let text: unknown = JSON.parse(argument)

			return typeof text === "string"
				? { nodeType: "StringValue", value: text, position }
				: null
		}
		case "Rational": {
			let [numerator, denominator] = argument.split("/")

			return numerator === undefined || denominator === undefined
				? null
				: {
						nodeType: "RationalValue",
						numerator,
						denominator,
						position,
					}
		}
		default:
			return null
	}
}

// A Namespace conforming to `Generatable`, as the calls an author could write:
// `Team.generate(from <source>)` and `<drawn>::<Team>shrink()`. It replaces the
// structural answer. Both are enriched in the test's Scope; a Namespace that
// writes no `shrink` gets `Generatable`'s provided one.
function generatableConformance(
	type: common.Type,
	scope: enricher.Scope,
	position: common.Position,
): common.typed.TestGenerator | null {
	// Each candidate is specialized against the Type first, as
	// `solveConformance` does, since a generic target such as `Pair<Item>`
	// matches no applied Type. The raw Namespace says whether it was generic.
	let raw = namespacesTargeting(getAllNamespacesInScope(scope, null), type)
	let targeting = specializedNamespacesFor(raw, type)
	let generic: common.NamespaceType | null = null

	for (let [name, namespace] of targeting) {
		if (
			!(namespace.conformsTo ?? []).includes(GENERATABLE_PROTOCOL) ||
			!targetsExactly(namespace, type)
		) {
			continue
		}

		// A generic Namespace's conformance can not be reached from here. It is
		// refused only after the search, since a Namespace for the applied Type
		// may answer.
		let declared = raw.get(name)

		if (declared !== undefined && declared.generics.length > 0) {
			generic ??= declared

			continue
		}

		let source = synthesizedName("source", position)
		let call: parser.FunctionInvocationNode = {
			nodeType: "FunctionInvocation",
			name: {
				nodeType: "Lookup",
				base: { nodeType: "Identifier", content: name, position },
				member: {
					nodeType: "Identifier",
					content: GENERATABLE_METHOD,
					position,
				},
				position,
			},
			arguments: [
				{
					nodeType: "Argument",
					name: {
						nodeType: "Identifier",
						content: GENERATABLE_LABEL,
						position,
					},
					value: {
						nodeType: "Identifier",
						content: source,
						position,
					},
				},
			],
			position,
		}
		let sourceScope = childScope(scope, {
			members: { [source]: { type: "Randomness" } },
			declarations: { [source]: position },
			constants: new Set([source]),
		})
		let attempt = collectDiagnostics(() =>
			enrichExpression(call, sourceScope),
		)

		if (containsErrors(attempt.diagnostics)) {
			continue
		}

		let drawn = synthesizedName("drawn", position)
		// Named at the call, as a predicate's Namespace is, since a second
		// Namespace for the Type may write its own `shrink`.
		let shrinking: parser.MethodInvocationNode = {
			nodeType: "MethodInvocation",
			base: { nodeType: "Identifier", content: drawn, position },
			member: {
				nodeType: "Identifier",
				content: GENERATABLE_SHRINK,
				position,
			},
			namespaceSpecifier: {
				nodeType: "Identifier",
				content: name,
				position,
			},
			arguments: [],
			position,
		}
		let drawnScope = childScope(scope, {
			members: { [drawn]: type },
			declarations: { [drawn]: position },
			constants: new Set([drawn]),
		})
		let shrunk = collectDiagnostics(() =>
			enrichExpression(shrinking, drawnScope),
		)

		// A conformance whose `shrink` does not resolve was already refused by
		// the conformance check, so it is passed over.
		if (containsErrors(shrunk.diagnostics)) {
			continue
		}

		return {
			kind: "generated",
			name,
			binding: source,
			call: attempt.result,
			shrinkBinding: drawn,
			shrink: shrunk.result,
		}
	}

	return generic === null
		? null
		: refuseUnreachableConformance(generic, type, position)
}

// A generic Namespace's `Generatable` conformance, which nothing here can call.
// The static `generate` takes only a `Randomness`, so no Argument decides the
// Namespace's Type Parameters. It is refused rather than silently replaced.
function refuseUnreachableConformance(
	namespace: common.NamespaceType,
	type: common.Type,
	position: common.Position,
): null {
	let parameters = namespace.generics
		.map((generic) => `'${generic.name}'`)
		.join(", ")

	reportError(
		`Namespace '${shownNamespaceName(namespace.name, namespace)}' is generic, so its '${GENERATABLE_PROTOCOL}' conformance can not be reached`,
		position,
		{
			code: "unreachable-conformance",
			labels: [
				primary(
					position,
					`nothing here binds ${parameters} for the draw`,
				),
			],
			notes: [
				`'${GENERATABLE_METHOD}' is a static taking a 'Randomness' and nothing else, so a call has no Argument to work ${parameters} out from — and a call can not be written with a Type Argument.`,
				`Passed over, the structural generator would draw and shrink ${withArticle(printType(type))} instead, which is what this conformance was written to replace.`,
			],
			helps: [
				`Declare '${GENERATABLE_PROTOCOL}' on a Namespace whose target Type is already applied, rather than on a generic one.`,
			],
		},
	)

	return null
}

// Whether a Namespace targets this Type rather than one it flows into. A
// refinement flows into its base, so only mutual assignability keeps a
// Namespace for Integer from drawing values a refinement refuses.
function targetsExactly(
	namespace: common.NamespaceType,
	type: common.Type,
): boolean {
	let target = namespace.targetType

	return (
		target !== null &&
		matchesType(target, type) &&
		matchesType(type, target)
	)
}

const GENERATABLE_PROTOCOL = "Generatable"
const GENERATABLE_METHOD = "generate"
const GENERATABLE_LABEL = "from"
const GENERATABLE_SHRINK = "shrink"

// The Help for a Type the orphan rule keeps this Module from making
// `Generatable`, or undefined where it may.
function generatableElsewhere(
	type: common.Type,
	scope: enricher.Scope,
): string | undefined {
	let help = conformanceElsewhere(type, GENERATABLE_PROTOCOL, false, scope)
		?.helps[0]

	return help === undefined
		? undefined
		: `Write a Type a value can be built of, or ${help[0].toLowerCase()}${help.slice(1)}`
}

function refuseUngeneratableType(
	type: common.Type,
	position: common.Position,
	label: string,
	// The Parameter's own Type a conformance would be declared for, or null
	// where there is none, as for a Function or a Type Parameter.
	declared: string | null,
	note = "A property test generates a value of every Parameter's Type, once per case.",
	help = "Write a Type a value can be built of, or declare a 'Generatable' conformance for this one.",
): null {
	reportError(
		`Nothing can generate ${withArticle(printType(type))}`,
		position,
		{
			code: "ungeneratable-type",
			labels: [primary(position, label)],
			notes: [note],
			...(declared === null
				? {}
				: {
						data: {
							kind: "ungeneratable" as const,
							typeName: declared,
						},
					}),
			// `Generatable` provides a `shrink` that answers no candidates, so
			// the second Help asks for one.
			helps: [
				help,
				"Write 'shrink' in the conformance as well: 'Generatable' provides one that answers no candidates, and a counterexample is otherwise reported as it was drawn.",
			],
		},
	)

	return null
}
