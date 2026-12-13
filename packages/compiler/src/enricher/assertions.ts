import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError } from "../diagnostics/index"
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
	recordConstantValue,
} from "./enrichers"
import { resolveMatcher } from "./matchers"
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
	scope: enricher.Scope,
): common.typed.ExpressionNode {
	let expression = enrichExpression(node, scope)
	let solved = solveConformance(
		expression.type,
		"Printable",
		scope,
		expression.position,
	)

	if (!solved.ok && solved.chain.length > 0) {
		// Neither the Type nor `Printable` may be this Module's.
		let elsewhere =
			expression.type.type === "Case"
				? null
				: conformanceElsewhere(
						expression.type,
						"Printable",
						false,
						scope,
					)

		reportError(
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
						: expression.type.type === "Case"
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
		type: { type: "String" },
	}
}

// `expect` and `require` differ only in what a failure does and in whether a
// Matcher may take the value apart. `require MATCHER = EXPR` becomes three
// Statements: the asserted value's Constant, the assertion, and its bindings.
export function enrichAssertionStatement(
	node: parser.ExpectStatementNode | parser.RequireStatementNode,
	scope: enricher.Scope,
): Array<common.typed.ImplementationNode> {
	// A snapshot compares the value as it prints, so it binds nothing.
	if (node.snapshot !== null) {
		return [
			assertionNode(
				node.nodeType,
				enrichSnapshotValue(node.value, scope),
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

	// The Boolean form reads its Expression once and binds nothing. The
	// validator refuses a value that is no Boolean with `expect-not-boolean`,
	// offering the questions noted here.
	if (node.matcher === null) {
		let value = enrichExpression(node.value, scope)
		let answered = askAssertionQuestions(value, scope)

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

	// From here on this is `require MATCHER = EXPR`. The Parser refuses a
	// Matcher on an `expect`, which carries on past a miss and so can bind no
	// names.
	let value = enrichExpression(node.value, scope)
	let resolved = resolveMatcher(node.matcher, value.type, [], scope)
	let baseName = synthesizedName("assertion", node.value.position)

	declareVariableInScope(baseName, value.type, scope, "constant")

	let base: common.typed.ConstantDeclarationStatementNode = {
		nodeType: "ConstantDeclarationStatement",
		name: {
			nodeType: "Identifier",
			content: baseName,
			position: node.value.position,
			type: value.type,
		},
		value,
		position: node.value.position,
		headPosition: node.value.position,
		declaredType: null,
		type: value.type,
		documentation: null,
		synthesized: "subject",
	}

	recordConstantValue(baseName, value, scope)

	let assertion = assertionNode(
		node.nodeType,
		// The name rather than the Expression, so a Method Invocation runs once
		// however many parts the Matcher reads.
		{
			nodeType: "Identifier",
			content: baseName,
			position: node.value.position,
			type: value.type,
		},
		{
			matcher: resolved.matcher,
			matcherPosition: node.matcher.position,
			literal: resolved.literal,
			memberLiterals: resolved.memberLiterals,
			memberTypes: resolved.memberTypes,
			listLengths: resolved.listLengths,
			...(resolved.alternatives === null
				? {}
				: {
						alternatives: resolved.alternatives.map(
							(alternative) => ({
								matcher: alternative.matcher,
								matcherPosition: alternative.position,
								literal: alternative.literal,
								memberLiterals: alternative.memberLiterals,
								memberTypes: alternative.memberTypes,
								listLengths: alternative.listLengths,
							}),
						),
					}),
		},
		null,
		node.position,
	)

	let bindings =
		resolved.alternatives === null
			? resolveMatcherBindings(node.matcher, resolved.matcher)
			: joinAlternativeBindings(resolved.alternatives)

	if (resolved.alternatives !== null) {
		refuseReadsApart(resolved.alternatives)
	}

	return [
		base,
		assertion,
		...bindings.map((binding) =>
			declareAssertionBinding(binding, baseName, resolved.matcher, scope),
		),
	]
}

// The Constant a `require` Matcher binds, such as
// `constant row = $assertion.value`, declared in the enclosing block. The base
// is read at the Matcher's Type, since the rest of the block runs only where
// the Matcher matched.
function declareAssertionBinding(
	binding: MatcherBinding,
	baseName: string,
	matcher: common.Type,
	scope: enricher.Scope,
): common.typed.ConstantDeclarationStatementNode {
	declareVariableInScope(binding.name, binding.type, scope, "constant")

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
