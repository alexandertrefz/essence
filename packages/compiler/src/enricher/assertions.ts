import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	describeType,
	namespaceHead,
	spellChoiceName,
	unnameableTarget,
} from "../helpers/describe"
import { listStepOf } from "../helpers/listSteps"
import { synthesizedName } from "../helpers/names"
import { joinAlternativeBindings, refuseReadsApart } from "./alternatives"
import { askAssertionQuestions } from "./assertionQuestions"
import {
	MatcherBinding,
	memberTypeOf,
	resolveMatcherBindings,
} from "./caseValues"
import { solveConformance } from "./conformanceSolving"
import {
	declareVariableInScope,
	enrichExpression,
	enrichNode,
	findDeclaringScope,
	recordConstantValue,
	resolveWildcardMatcherType,
} from "./enrichers"
import { type Enrichment } from "./enrichment"
import {
	alwaysLeaves,
	branchScope,
	narrowRestOfBlock,
	type Narrowing,
} from "./flowNarrowing"
import { type ResolvedMatcher, resolveMatcher } from "./matchers"
import { conformanceElsewhere } from "./orphanConformances"
import { spellingIn } from "./spelling"

// `expect` and `require` in a test body: the Boolean form, the form that takes
// a value apart with a Matcher, and `matches snapshot`.

// The two Statements have identical fields, but a `nodeType` typed as their
// Union fits neither, so TypeScript needs the branch.
function assertionNode(
	nodeType: "ExpectStatement" | "RequireStatement",
	value: common.typed.ExpressionNode,
	matcher: common.typed.AssertionMatcherNode | null,
	snapshot: common.typed.SnapshotNode | null,
	position: common.Position,
	answeredQuestions?: Array<string>,
): common.typed.ImplementationNode {
	let answered = answeredQuestions === undefined ? {} : { answeredQuestions }

	return nodeType === "ExpectStatement"
		? { nodeType, value, matcher, snapshot, position, ...answered }
		: { nodeType, value, matcher, snapshot, position, ...answered }
}

// What a snapshot records: the value rendered through `Printable`, built as the
// interpolation `"{value}"` an author could write.
function enrichSnapshotValue(
	node: parser.ExpressionNode,
	enrichment: Enrichment,
): common.typed.ExpressionNode {
	let { scope } = enrichment

	let expression = enrichExpression(node, enrichment)
	let solved = solveConformance(
		expression.type,
		"Printable",
		enrichment,
		expression.position,
	)

	if (!solved.ok && solved.chain.length > 0) {
		// Neither the Type nor `Printable` may be this Module's.
		let elsewhere =
			expression.type.kind === "Case"
				? null
				: conformanceElsewhere(
						expression.type,
						"Printable",
						false,
						scope,
					)

		enrichment.diagnostics.reportError(
			`${describeType(expression.type)} can not be recorded as a snapshot`,
			expression.position,
			{
				code: "snapshot-not-printable",
				labels: [
					primary(
						expression.position,
						`this is ${describeType(expression.type)}, which is not Printable`,
					),
				],
				notes: [
					"A snapshot records what a value LOOKS like, which is what 'Printable::toString' answers — so a value with no such answer has nothing to record.",
					...solved.chain,
					...(elsewhere?.notes ?? []),
				],
				// The conformance comes first, since it works for any value a
				// `for` clause can name. A bare Case is named by its Choice, since
				// a Namespace can not target one Case.
				helps:
					unnameableTarget(expression.type) !== null
						? [
								`Snapshot a String you build yourself — no Namespace can be declared for ${unnameableTarget(expression.type)}.`,
							]
						: expression.type.kind === "Case"
							? [
									`Declare a 'Printable' conformance for '${spellChoiceName(expression.type, spellingIn(scope))}' and annotate the value at it — a bare Case binds the Case, not the Choice.`,
									"Or snapshot a String you build yourself.",
								]
							: [
									...(elsewhere?.helps ?? [
										`Declare a 'Printable' conformance for it — '${namespaceHead(expression.type, "namespace …", spellingIn(scope))} is Printable { … }'.`,
									]),
									"Or snapshot a String you build yourself.",
								],
			},
		)
	}

	return {
		nodeType: "InterpolatedStringValue",
		segments: [
			{ kind: "text", value: "" },
			{
				kind: "expression",
				expression,
				conformance: {
					genericName: "$snapshot",
					protocolName: "Printable",
					source: solved.ok
						? solved.source
						: { kind: "parameter", name: "$snapshot" },
				},
			},
			{ kind: "text", value: "" },
		],
		position: expression.position,
		type: { kind: "String" },
	}
}

// `expect` and `require` differ only in what a failure does. Each asks a
// Boolean or records a snapshot. A test takes a value apart with a refutable
// `constant` instead.
export function enrichAssertionStatement(
	node: parser.ExpectStatementNode | parser.RequireStatementNode,
	enrichment: Enrichment,
): Array<common.typed.ImplementationNode> {
	// A snapshot compares the value as it prints, so it binds nothing.
	if (node.snapshot !== null) {
		return [
			assertionNode(
				node.nodeType,
				enrichSnapshotValue(node.value, enrichment),
				null,
				{
					nodeType: "Snapshot",
					name:
						node.snapshot.name === null
							? null
							: node.snapshot.name.value,
					recorded:
						node.snapshot.value === null
							? null
							: node.snapshot.value.value,
					valuePosition: node.snapshot.valuePosition,
					position: node.snapshot.position,
				},
				node.position,
			),
		]
	}

	if (node.type !== null) {
		return enrichTypeAssertion(node, node.type, enrichment)
	}

	// The Boolean form reads its Expression once and binds nothing. The
	// validator refuses a value that is no Boolean with `expect-not-boolean`,
	// offering the questions noted here.
	let value = enrichExpression(node.value, enrichment)
	let answered = askAssertionQuestions(value, enrichment)

	return [
		assertionNode(
			node.nodeType,
			value,
			null,
			null,
			node.position,
			answered,
		),
	]
}

// `require entry: Integer` tests the Type as a Matcher would, and binds
// nothing. Only a `require` narrows a Constant for the rest of the test, since
// a failed `expect` lets the test carry on. See "Type assertions" in
// DEVELOPMENT.md.
function enrichTypeAssertion(
	node: parser.ExpectStatementNode | parser.RequireStatementNode,
	type: parser.TypeDeclarationNode,
	enrichment: Enrichment,
): Array<common.typed.ImplementationNode> {
	let { scope } = enrichment

	let taken = takeApart(type, node.value, enrichment, "subject")
	let assertion = assertionNode(
		node.nodeType,
		taken.subject,
		taken.matcher,
		null,
		node.position,
	)

	if (node.nodeType === "RequireStatement") {
		let declined = declinedNarrowing(taken.value, taken.resolved, scope)

		narrowRestOfBlock(
			declined.length === 0
				? []
				: [{ name: declined[0]!.name, type: taken.resolved.matcher }],
			scope,
		)
	}

	return [taken.base, assertion]
}

// `constant MATCHER = EXPR else { … }`. `otherwise` is read before the names
// are bound, since it runs where the Matcher declined. In a test's body with
// no `else`, a mismatch fails the test, as a failed `require` does.
// See "Refutable constants" in DEVELOPMENT.md.
export function enrichRefutableConstant(
	node: parser.RefutableConstantStatementNode,
	enrichment: Enrichment,
): Array<common.typed.ImplementationNode> {
	let { scope } = enrichment

	if (node.otherwisePosition === null && node.insideTest) {
		return enrichFailingConstant(node, enrichment)
	}

	let taken = takeApart(node.matcher, node.value, enrichment, "binding")
	let declined = declinedNarrowing(taken.value, taken.resolved, scope)
	let otherwiseScope = branchScope(declined, enrichment)
	let otherwise = node.otherwise.flatMap((statement) =>
		enrichNode(statement, enrichment.within(otherwiseScope)),
	)

	if (node.otherwisePosition === null) {
		reportMissingElse(node.matcher, enrichment.diagnostics)
	} else if (!alwaysLeaves(otherwise)) {
		reportElseMustLeave(node.otherwisePosition, enrichment.diagnostics)
	}

	let statement: common.typed.RefutableConstantStatementNode = {
		nodeType: "RefutableConstantStatement",
		value: taken.subject,
		matcher: taken.matcher,
		otherwise,
		position: node.position,
	}
	let bindings = taken.bind()

	// The rest of the block runs only where the Matcher took the value.
	narrowRestOfBlock(
		declined.length === 0
			? []
			: [{ name: declined[0]!.name, type: taken.resolved.matcher }],
		scope,
	)

	return [taken.base, statement, ...bindings]
}

// The test's own failure stands where the `else` would: the assertion
// reports the subject, which is instrumented for it. The rest of the test
// reads the value narrowed to the Matcher's Type.
function enrichFailingConstant(
	node: parser.RefutableConstantStatementNode,
	enrichment: Enrichment,
): Array<common.typed.ImplementationNode> {
	let { scope } = enrichment

	let taken = takeApart(node.matcher, node.value, enrichment, "subject")
	let declined = declinedNarrowing(taken.value, taken.resolved, scope)
	let assertion: common.typed.RequireStatementNode = {
		nodeType: "RequireStatement",
		value: taken.subject,
		matcher: taken.matcher,
		snapshot: null,
		position: node.position,
		fromConstant: true,
	}
	let bindings = taken.bind()

	narrowRestOfBlock(
		declined.length === 0
			? []
			: [{ name: declined[0]!.name, type: taken.resolved.matcher }],
		scope,
	)

	return [taken.base, assertion, ...bindings]
}

// A value a Matcher takes apart, read once into a synthesized subject. `bind`
// declares the names the Matcher binds, for the Statements after it. Only a
// test's subject is instrumented, so a failure can report it.
function takeApart(
	matcherNode: parser.MatcherNode,
	valueNode: parser.ExpressionNode,
	enrichment: Enrichment,
	synthesized: "subject" | "binding",
): {
	value: common.typed.ExpressionNode
	resolved: ResolvedMatcher
	base: common.typed.ConstantDeclarationStatementNode
	subject: common.typed.IdentifierNode
	matcher: common.typed.AssertionMatcherNode
	bind: () => Array<common.typed.ConstantDeclarationStatementNode>
} {
	let value = enrichExpression(valueNode, enrichment)
	let resolved = resolveMatcher(matcherNode, value.type, [], enrichment)
	let baseName = synthesizedName("assertion", valueNode.position)

	declareVariableInScope(baseName, value.type, enrichment, "constant")

	// The name rather than the Expression, so a Method Invocation runs once
	// however many parts the Matcher reads.
	let subject: common.typed.IdentifierNode = {
		nodeType: "Identifier",
		content: baseName,
		position: valueNode.position,
		type: value.type,
	}
	// Its own Identifier, since each node stands in one place in the tree.
	let base: common.typed.ConstantDeclarationStatementNode = {
		nodeType: "ConstantDeclarationStatement",
		name: { ...subject },
		value,
		position: valueNode.position,
		headPosition: valueNode.position,
		declaredType: null,
		type: value.type,
		documentation: null,
		synthesized,
	}

	recordConstantValue(baseName, value, enrichment.scope)

	let matcher: common.typed.AssertionMatcherNode = {
		matcher: resolved.matcher,
		matcherPosition: matcherNode.position,
		literal: resolved.literal,
		memberLiterals: resolved.memberLiterals,
		memberTypes: resolved.memberTypes,
		listLengths: resolved.listLengths,
		...(resolved.alternatives === null
			? {}
			: {
					alternatives: resolved.alternatives.map((alternative) => ({
						matcher: alternative.matcher,
						matcherPosition: alternative.position,
						literal: alternative.literal,
						memberLiterals: alternative.memberLiterals,
						memberTypes: alternative.memberTypes,
						listLengths: alternative.listLengths,
					})),
				}),
	}

	let bind = (): Array<common.typed.ConstantDeclarationStatementNode> => {
		let bindings =
			resolved.alternatives === null
				? resolveMatcherBindings(
						matcherNode,
						resolved.matcher,
						enrichment.diagnostics,
					)
				: joinAlternativeBindings(
						resolved.alternatives,
						enrichment.diagnostics,
					)

		if (resolved.alternatives !== null) {
			refuseReadsApart(resolved.alternatives, enrichment.diagnostics)
		}

		return bindings.map((binding) =>
			declareAssertionBinding(
				binding,
				baseName,
				resolved.matcher,
				enrichment,
			),
		)
	}

	return { value, resolved, base, subject, matcher, bind }
}

// What the declined value is, for a Constant or Parameter the Matcher tests
// whole. A Matcher asking about a member or a count declines values of its own
// Type too, so it proves nothing.
function declinedNarrowing(
	value: common.typed.ExpressionNode,
	resolved: ResolvedMatcher,
	scope: enricher.Scope,
): Array<Narrowing> {
	if (
		value.nodeType !== "Identifier" ||
		findDeclaringScope(value.content, scope)?.constants.has(
			value.content,
		) !== true ||
		resolved.alternatives !== null ||
		resolved.literal !== null ||
		resolved.memberLiterals !== null ||
		resolved.memberTypes !== null ||
		resolved.listLengths !== null
	) {
		return []
	}

	// Only a Union has members left over. Nothing left is Unknown.
	let rest = resolveWildcardMatcherType(value.type, [resolved.matcher])

	return value.type.kind !== "Union" || rest.kind === "Unknown"
		? []
		: [{ name: value.content, type: rest }]
}

// An `else` block that carries on would run the Statements after it with no
// value for the names the Matcher binds.
function reportElseMustLeave(
	otherwisePosition: common.Position,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"The 'else' of a refutable Constant must leave",
		otherwisePosition,
		{
			code: "else-must-leave",
			labels: [
				primary(otherwisePosition, "this block can reach its end"),
			],
			notes: [
				"The Statements after the Constant read the names its Matcher binds, and they have no value where the Matcher declined.",
			],
			helps: [
				"End the block with '<-', so it returns where the Matcher declines.",
			],
		},
	)
}

// `constant #Value(item) = maybe` with no `else` has nowhere to go where the
// Matcher declines, as a refutable Pattern in a Declaration has not.
function reportMissingElse(
	matcher: parser.MatcherNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"A Constant without 'else' can not match a value against a Matcher",
		matcher.position,
		{
			code: "refutable-pattern",
			labels: [primary(matcher.position, "this can decline the value")],
			notes: [
				"Where the Matcher declines, the Constant has no value to bind.",
			],
			helps: [
				"Add 'else { <- … }' after the value, a block that leaves where the Matcher declines.",
			],
		},
	)
}

// The Constant a `require` Matcher binds, such as
// `constant row = $assertion.value`, declared in the enclosing block. The base
// is read at the Matcher's Type, since the rest of the block runs only where
// the Matcher matched.
function declareAssertionBinding(
	binding: MatcherBinding,
	baseName: string,
	matcher: common.Type,
	enrichment: Enrichment,
): common.typed.ConstantDeclarationStatementNode {
	declareVariableInScope(binding.name, binding.type, enrichment, "constant")

	let base: common.typed.ExpressionNode = {
		nodeType: "Identifier",
		content: baseName,
		position: binding.name.position,
		type: matcher,
	}

	let baseType = matcher

	for (let [index, step] of binding.path.entries()) {
		let isLast = index === binding.path.length - 1
		let stepType = isLast ? binding.type : memberTypeOf(baseType, step)
		let listStep = listStepOf(step)

		base = {
			nodeType: "Lookup",
			base,
			member: {
				nodeType: "Identifier",
				content: step,
				// Where each step was written, so the language server joins a
				// Pattern member to its Record member and a rename does not
				// rewrite the binder.
				position: binding.stepPositions[index] ?? binding.name.position,
				type: stepType,
			},
			position: binding.name.position,
			type: stepType,
			...(listStep === null ? {} : { listStep }),
		}

		baseType = stepType
	}

	return {
		nodeType: "ConstantDeclarationStatement",
		name: {
			nodeType: "Identifier",
			content: binding.name.content,
			position: binding.name.position,
			type: binding.type,
		},
		value: base,
		position: binding.name.position,
		headPosition: binding.name.position,
		declaredType: null,
		type: binding.type,
		documentation: null,
		synthesized: "binding",
	}
}
