import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	alternativeLimit,
	expandAlternatives,
	type SingleMatcher,
} from "../helpers/alternatives"
import type { ListLength } from "../helpers/listSteps"
import { buildUnion } from "../types/algebra"
import { recordAnnotation } from "./annotations"
import {
	emptyPatternTests,
	literalPattern,
	type MatcherBinding,
	type PatternTests,
	readCasePayload,
	resolveCaseMatcherType,
	resolveMatcherBindings,
	resolvePatternMatcherType,
} from "./caseValues"
import {
	enrichExpression,
	refuseRefinementMatcher,
	resolveWildcardMatcherType,
} from "./enrichers"
import type { Enrichment } from "./enrichment"
import { resolveListPattern } from "./listPatterns"
import { resolveWrittenTypeName } from "./resolvedNames"
import { resolveType } from "./resolvers"

// What one Matcher, or one alternative of it, establishes about its value.
export type ResolvedTest = {
	matcher: common.Type
	literal: common.typed.ExpressionNode | null
	memberLiterals: Record<string, common.typed.ExpressionNode> | null
	memberTypes: Record<string, common.Type> | null
	listLengths: Record<string, ListLength> | null
	// The Matcher as it was written, for the validator's verdicts.
	pattern: common.typed.MatcherPattern
}

// One alternative, resolved apart from the others, with the names it binds.
export type ResolvedAlternative = ResolvedTest & {
	position: common.Position
	bindings: Array<MatcherBinding>
}

// Everything a Matcher establishes about its value, worked out once. A `match`
// Handler and an assertion share it, so an assertion never drifts from the arm
// it is spelled like. Where the Matcher lists alternatives, `matcher` is their
// Union and the flat fields are null. See "Alternatives" in DEVELOPMENT.md.
export type ResolvedMatcher = ResolvedTest & {
	alternatives: Array<ResolvedAlternative> | null
}

// `handledMatchers` is what earlier arms retired, which a wildcard stands for.
// An assertion hands an empty list. A Match's arms share `held`, so a subject
// holding the Choice its Cases name is reported once, by the first.
// `oneShape` is `isOneShapeMatch`, which an assertion never is.
export function resolveMatcher(
	node: parser.MatcherNode,
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
	enrichment: Enrichment,
	held = { reported: false },
	oneShape = false,
): ResolvedMatcher {
	let expanded = expandAlternatives(node)

	if (expanded.alternatives.length === 1) {
		return {
			...resolveTest(
				expanded.alternatives[0]!,
				valueType,
				handledMatchers,
				enrichment,
				held,
				oneShape,
			),
			alternatives: null,
		}
	}

	if (expanded.truncated) {
		reportTooManyAlternatives(node.position, enrichment.diagnostics)
	}

	// Each alternative reads the parts it shares with the others again, so a
	// Diagnostic about a shared part is passed on once.
	let reported = new Set<string>()
	let alternatives = expanded.alternatives.map((alternative) => {
		let trial = enrichment.trial()
		let test = resolveTest(
			alternative,
			valueType,
			handledMatchers,
			trial,
			held,
			oneShape,
		)
		let resolved = {
			...test,
			position: alternative.position,
			bindings: resolveMatcherBindings(
				alternative,
				test.matcher,
				trial.diagnostics,
			),
		}

		for (let diagnostic of trial.diagnostics.reported) {
			let key = JSON.stringify([
				diagnostic.code,
				diagnostic.message,
				diagnostic.position,
			])

			if (!reported.has(key)) {
				reported.add(key)
				enrichment.diagnostics.report(diagnostic)
			}
		}

		return resolved
	})

	return {
		matcher: buildUnion(alternatives.map(({ matcher }) => matcher)),
		literal: null,
		memberLiterals: null,
		memberTypes: null,
		listLengths: null,
		pattern: {
			kind: "or",
			alternatives: alternatives.map(({ pattern }) => pattern),
		},
		alternatives,
	}
}

function resolveTest(
	node: SingleMatcher,
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
	enrichment: Enrichment,
	held: { reported: boolean },
	oneShape: boolean,
): ResolvedTest {
	let plain = {
		literal: null,
		memberLiterals: null,
		memberTypes: null,
		listLengths: null,
	}

	if (node.nodeType === "LiteralMatcher") {
		// A literal Matcher types `@` as the literal's Type.
		let literal = enrichExpression(node.value, enrichment)

		return {
			...plain,
			matcher: literal.type,
			literal,
			pattern: literalPattern(literal),
		}
	}

	if (node.nodeType === "WildcardMatcher") {
		return {
			...plain,
			matcher: resolveWildcardMatcherType(valueType, handledMatchers),
			pattern: { kind: "any" },
		}
	}

	if (node.nodeType === "CaseMatcher") {
		let tests = emptyPatternTests()
		let matcher = resolveCaseMatcherType(node, valueType, enrichment, held)

		if (matcher.kind !== "Case") {
			return {
				...plain,
				matcher,
				pattern: { kind: "type", type: matcher },
			}
		}

		// The payload's requirements stand beside the Matcher, so the Case
		// stays the arm and only the Handler becomes conditional.
		let payload = readCasePayload(node, matcher, enrichment, tests)

		return {
			matcher,
			literal: null,
			...testFields(tests, payload.memberTypes),
			pattern: { kind: "case", type: matcher, members: payload.trees },
		}
	}

	if (node.nodeType === "Pattern" || node.nodeType === "ListPattern") {
		let tests = emptyPatternTests()
		let resolved =
			node.nodeType === "Pattern"
				? resolvePatternMatcherType(
						node,
						valueType,
						enrichment,
						tests,
						[],
						oneShape,
					)
				: resolveListPattern(
						node,
						valueType,
						enrichment,
						tests,
						[],
						oneShape,
					)

		return {
			matcher: resolved.type,
			literal: null,
			...testFields(tests, null),
			pattern: resolved.tree,
		}
	}

	let matcher = refuseRefinementMatcher(
		resolveMatcherType(node, valueType, enrichment),
		node.position,
		enrichment.diagnostics,
	)

	return { ...plain, matcher, pattern: { kind: "type", type: matcher } }
}

// The tests a Matcher's parts collected, as a Handler's fields. A List
// Pattern's item requirements join a Case payload's.
function testFields(
	tests: PatternTests,
	payload: Record<string, common.Type> | null,
): Pick<ResolvedTest, "memberLiterals" | "memberTypes" | "listLengths"> {
	let memberTypes = { ...payload, ...tests.items }

	return {
		memberLiterals: orNull(tests.literals),
		memberTypes: orNull(memberTypes),
		listLengths: orNull(tests.lengths),
	}
}

function orNull<Value>(
	record: Record<string, Value>,
): Record<string, Value> | null {
	return Object.keys(record).length > 0 ? record : null
}

// Each alternative is emitted as a Handler of its own, so the nested ones
// multiplying out past the limit would multiply the body as well.
function reportTooManyAlternatives(
	position: common.Position,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"This Matcher stands for too many alternatives",
		position,
		{
			code: "too-many-alternatives",
			labels: [
				primary(
					position,
					`these alternatives multiply out to more than ${alternativeLimit}`,
				),
			],
			notes: [
				"Alternatives below the top multiply: '{ a = 1 | 2, b = 3 | 4 }' stands for four Matchers, and each is tested apart.",
			],
			helps: [
				"Split the Case into several, or match the members one at a time with a nested 'match'.",
			],
		},
	)
}

// `case List` tests the kind alone, so a Matcher keeps the bare container an
// annotation refuses. It matches the value's own Lists, so `@` is one of
// those, whose Methods read its items.
function resolveMatcherType(
	node: parser.TypeDeclarationNode,
	valueType: common.Type,
	enrichment: Enrichment,
): common.Type {
	let { scope } = enrichment

	if (node.nodeType === "IdentifierTypeDeclaration") {
		let bare = resolveWrittenTypeName(node.type.content, scope)

		if (
			bare?.kind === "GenericList" ||
			bare?.kind === "GenericDictionary"
		) {
			let kind = bare.kind === "GenericList" ? "List" : "Dictionary"
			let held = (
				valueType.kind === "Union" ? valueType.types : [valueType]
			).filter((member) => containerKindOf(member) === kind)
			let matcher = held.length === 0 ? bare : buildUnion(held)

			recordAnnotation(node, matcher, scope)

			return matcher
		}
	}

	return resolveType(node, enrichment)
}

// "List" or "Dictionary" for a container, a refined one included.
function containerKindOf(type: common.Type): string | null {
	if (type.kind === "Refinement") {
		return containerKindOf(type.base)
	}

	return type.kind === "List" || type.kind === "Dictionary" ? type.kind : null
}
