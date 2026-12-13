import type { common, parser } from "@essence-lang/interfaces"

import { synthesizedName } from "./names"

// One step of a binding's spine as the source wrote it: the member Identifier
// and its Type annotation, if any. Each step keeps its own span, so in
// `{ origin as { x, y } }` a rename of `origin` touches only `origin`.
export type PatternStep = {
	name: parser.IdentifierNode
	type: parser.TypeDeclarationNode | null
}

// One binding a Pattern makes. `path` runs from the value taken apart to this
// name: `{ origin as { x } }` gives `["origin", "x"]`, and a Pattern's own `as`
// binder gives `[]`.
export type PatternBinding = {
	name: parser.IdentifierNode
	path: Array<string>
	steps: Array<PatternStep>
	// The last step's annotation, or null for a bare member or a Pattern's
	// own `as` binder.
	type: parser.TypeDeclarationNode | null
	// The last step's member Identifier: what the Record calls it, where
	// `name` is what the binding is read under. They differ where `as` renamed
	// it, and the Language Server rewrites one without the other.
	member: parser.IdentifierNode | null
	// Set where the path passes through a Case Matcher, whose parentheses may
	// read the payload Record or its one member's value. `path` then holds
	// only the written steps, and the Enricher reads the rest off the Case.
	throughCase?: true
}

// Every name a Pattern brings into scope, in source order, at any depth. The
// Enricher, the Module linker and the Language Server all read this one list.
// A `name = literal` member binds nothing, and a `name = #Case(…)` member binds
// what the Case's parentheses name.
export function patternBindings(
	pattern: parser.PatternNode,
	steps: Array<PatternStep> = [],
): Array<PatternBinding> {
	let bindings: Array<PatternBinding> = []
	let bind = (name: parser.IdentifierNode, spine: Array<PatternStep>) => {
		let last = spine[spine.length - 1]

		bindings.push({
			name,
			path: spine.map((step) => step.name.content),
			steps: spine,
			type: last?.type ?? null,
			member: last?.name ?? null,
		})
	}

	if (pattern.binder !== null) {
		bind(pattern.binder, steps)
	}

	for (let member of Object.values(pattern.members)) {
		if (member.kind === "Value") {
			bindings.push(
				...valuePatternBindings(member.value, [
					...steps,
					{ name: member.name, type: null },
				]),
			)

			continue
		}

		let spine = [...steps, { name: member.name, type: member.type }]

		if (member.binder === null) {
			bind(member.name, spine)

			continue
		}

		if (member.binder.nodeType === "Pattern") {
			bindings.push(...patternBindings(member.binder, spine))

			continue
		}

		if (member.binder.nodeType === "OrPattern") {
			bindings.push(...alternativeBindings(member.binder, spine))

			continue
		}

		bind(member.binder, spine)
	}

	return bindings
}

// What a value Pattern binds: nothing for a written value, and for a Case what
// its parentheses name, each marked as read through the Case.
export function valuePatternBindings(
	value: parser.ValuePatternNode,
	steps: Array<PatternStep> = [],
): Array<PatternBinding> {
	if (value.nodeType === "OrPattern") {
		return alternativeBindings(value, steps)
	}

	if (value.nodeType !== "CaseMatcher") {
		return []
	}

	return caseBinderBindings(value, steps).map((binding) => ({
		...binding,
		throughCase: true as const,
	}))
}

// The names alternatives bind, each at its first writing. Every alternative
// binds the same names, which the Enricher checks, so a name one alternative
// lacks is listed rather than reported again as undeclared.
function alternativeBindings(
	node: parser.OrPatternNode,
	steps: Array<PatternStep>,
): Array<PatternBinding> {
	return joinAlternatives(
		node.alternatives.map((alternative) =>
			alternative.nodeType === "Pattern"
				? patternBindings(alternative, steps)
				: valuePatternBindings(alternative, steps),
		),
	)
}

// How the names of alternatives join: each once, or each writing of each,
// which `everyBinding` asks for while it reads.
let joinAlternatives = firstOfEachName

// As `patternBindings`, but a name alternatives share comes once per writing.
// The Language Server ties every writing to one Declaration.
export function everyBinding(
	pattern: parser.PatternNode,
): Array<PatternBinding> {
	let previous = joinAlternatives

	joinAlternatives = (lists) => lists.flat()

	try {
		return patternBindings(pattern)
	} finally {
		joinAlternatives = previous
	}
}

function firstOfEachName(
	lists: Array<Array<PatternBinding>>,
): Array<PatternBinding> {
	let seen = new Set<string>()

	return lists.flat().filter((binding) => {
		if (seen.has(binding.name.content)) {
			return false
		}

		seen.add(binding.name.content)

		return true
	})
}

// What a Case Matcher's parentheses bind. A single name stands for the Case's
// one value, whose member the source does not write.
export function caseBinderBindings(
	matcher: parser.CaseMatcherNode,
	steps: Array<PatternStep> = [],
): Array<PatternBinding> {
	let binding = matcher.binding

	if (binding === null) {
		return []
	}

	if (binding.nodeType === "Identifier") {
		return [
			{
				name: binding,
				path: steps.map((step) => step.name.content),
				steps,
				type: null,
				member: null,
			},
		]
	}

	if (binding.nodeType === "Pattern") {
		return patternBindings(binding, steps)
	}

	return valuePatternBindings(binding, steps)
}

// Every name a Matcher introduces, in written order: a Pattern's bindings, or
// what a Case Matcher's parentheses bind, at any depth.
export function matcherBindings(
	matcher: parser.MatcherNode,
): Array<PatternBinding> {
	if (matcher.nodeType === "OrMatcher") {
		return joinAlternatives(matcher.alternatives.map(matcherBindings))
	}

	if (matcher.nodeType === "Pattern") {
		return patternBindings(matcher)
	}

	return matcher.nodeType === "CaseMatcher" ? caseBinderBindings(matcher) : []
}

// The names alone; the Enricher's `resolveMatcherBindings` knows what each
// stands for.
export function matcherNames(matcher: parser.MatcherNode): Array<string> {
	return matcherBindings(matcher).map((binding) => binding.name.content)
}

// The Patterns a value Pattern holds without another Pattern between: the one
// in a Case's parentheses, through any Cases nested there.
export function patternsHeldBy(
	node: parser.CaseBinderNode | parser.PatternBinderNode,
): Array<parser.PatternNode> {
	if (node.nodeType === "Pattern") {
		return [node]
	}

	if (node.nodeType === "OrPattern") {
		return node.alternatives.flatMap(patternsHeldBy)
	}

	return node.nodeType === "CaseMatcher" && node.binding !== null
		? patternsHeldBy(node.binding)
		: []
}

// Every Pattern written inside a Matcher, outermost first, at any depth. That
// is the ones `as` nests, the ones a Case's parentheses hold, and every
// alternative's.
export function nestedPatterns(
	node: parser.MatcherNode | parser.CaseBinderNode | parser.PatternBinderNode,
): Array<parser.PatternNode> {
	if (node.nodeType === "OrMatcher") {
		return node.alternatives.flatMap(nestedPatterns)
	}

	if (
		node.nodeType !== "Pattern" &&
		node.nodeType !== "CaseMatcher" &&
		node.nodeType !== "OrPattern"
	) {
		return []
	}

	return patternsHeldBy(node).flatMap((pattern) => [
		pattern,
		...Object.values(pattern.members).flatMap((member) =>
			member.kind === "Value"
				? nestedPatterns(member.value)
				: member.binder === null
					? []
					: nestedPatterns(member.binder),
		),
	])
}

// Whether a Matcher checks a value below its top, at any depth. A member
// written `name = …` does, as do a value Pattern in a Case's parentheses and
// alternatives below the top.
export function checksValueBelow(matcher: parser.MatcherNode): boolean {
	if (matcher.nodeType === "OrMatcher") {
		return matcher.alternatives.some(checksValueBelow)
	}

	if (matcher.nodeType === "CaseMatcher") {
		let binding = matcher.binding

		if (
			binding !== null &&
			binding.nodeType !== "Identifier" &&
			binding.nodeType !== "Pattern"
		) {
			return true
		}
	}

	return nestedPatterns(matcher).some((pattern) =>
		Object.values(pattern.members).some(
			(member) =>
				member.kind === "Value" ||
				member.binder?.nodeType === "OrPattern",
		),
	)
}

// The members checked against a value Pattern or choosing between
// alternatives, at any depth, which let a Pattern decline a value. A Matcher
// arm may decline, but a Parameter or a Declaration has nowhere to fall
// through to. Each comes back with its path, since the position that refuses
// it still binds the name.
export function refutablePatternMembers(
	pattern: parser.PatternNode,
	path: Array<string> = [],
): Array<{ member: parser.PatternMemberNode; path: Array<string> }> {
	let members: Array<{
		member: parser.PatternMemberNode
		path: Array<string>
	}> = []

	for (let member of Object.values(pattern.members)) {
		let memberPath = [...path, member.name.content]

		if (
			member.kind === "Value" ||
			member.binder?.nodeType === "OrPattern"
		) {
			members.push({ member, path: memberPath })

			continue
		}

		if (member.binder?.nodeType === "Pattern") {
			members.push(...refutablePatternMembers(member.binder, memberPath))
		}
	}

	return members
}

// The hidden Constant a Pattern's bindings read their members off, named and
// placed by the Pattern.
export function patternBase(
	name: string,
	position: common.Position,
	type: common.Type,
): common.typed.IdentifierNode {
	return { nodeType: "Identifier", content: name, position, type }
}

// The Statements a Pattern Declaration is written out as: the hidden Constant
// holding the value, then one Declaration per binding. The hidden one is a
// Constant even under `variable`, and borrows the Pattern's span so the
// debugger can step over it. See "Pattern declarations" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function writtenOutPattern(
	node: common.typed.PatternDeclarationStatementNode,
): Array<
	| common.typed.ConstantDeclarationStatementNode
	| common.typed.VariableDeclarationStatementNode
> {
	let base = patternBase(
		synthesizedName("pattern", node.patternPosition),
		node.patternPosition,
		node.subjectType,
	)

	return [
		{
			nodeType: "ConstantDeclarationStatement",
			name: base,
			value: node.value,
			position: node.patternPosition,
			headPosition: node.patternPosition,
			declaredType: node.declaredType,
			type: node.type,
			documentation: null,
		},
		...node.bindings.map((binding) =>
			bindingDeclaration(base, binding, node.kind),
		),
	]
}

// A binding as a Declaration reading its members off the base. A Constant one
// is marked as synthesized.
export function bindingDeclaration(
	base: common.typed.IdentifierNode,
	binding: common.typed.PatternBinding,
	kind: "constant" | "variable",
):
	| common.typed.ConstantDeclarationStatementNode
	| common.typed.VariableDeclarationStatementNode {
	let declaration = {
		name: binding.name,
		value: bindingLookup(base, binding),
		position: binding.name.position,
		headPosition: binding.name.position,
		declaredType: binding.declaredType,
		type: binding.type,
		documentation: null,
	}

	return kind === "constant"
		? {
				nodeType: "ConstantDeclarationStatement",
				...declaration,
				synthesized: "binding",
			}
		: { nodeType: "VariableDeclarationStatement", ...declaration }
}

// The base read down a binding's steps. Each Lookup takes the binder's span
// and each member its own, so renaming the member rewrites the member, not the
// binder.
export function bindingLookup(
	base: common.typed.IdentifierNode,
	binding: common.typed.PatternBinding,
): common.typed.ExpressionNode {
	let value: common.typed.ExpressionNode = { ...base }

	for (let step of binding.steps) {
		value = {
			nodeType: "Lookup",
			base: value,
			member: step,
			position: binding.name.position,
			type: step.type,
		}
	}

	return value
}

// The name a Parameter's body reads it under: the one written, or the one the
// Simplifier gives a Parameter taken apart by a Pattern. Null for `_: Type`.
export function parameterBase(
	parameter: common.typed.ParameterNode,
): common.typed.IdentifierNode | null {
	return parameter.patternPosition === undefined
		? parameter.internalName
		: patternBase(
				synthesizedName("parameter", parameter.patternPosition),
				parameter.patternPosition,
				parameter.type,
			)
}

// The Constants the Parameters' Patterns are written out as, at the head of
// the body, each reading its member off its Parameter.
export function writtenOutParameterPatterns(
	parameters: Array<common.typed.ParameterNode>,
): Array<common.typed.ImplementationNode> {
	return parameters.flatMap((parameter) => {
		let base = parameterBase(parameter)

		return parameter.bindings === undefined || base === null
			? []
			: parameter.bindings.map((binding) =>
					bindingDeclaration(base, binding, "constant"),
				)
	})
}
