import type { common, enricher, parser } from "@essence-lang/interfaces"

import {
	literalPattern,
	readCasePayload,
	resolveCaseMatcherType,
	resolvePatternMatcherType,
} from "./caseValues"
import {
	enrichExpression,
	refuseRefinementMatcher,
	resolveWildcardMatcherType,
} from "./enrichers"
import { resolveType } from "./resolvers"

// Everything a Matcher establishes about its value, worked out once. A `match`
// Handler and an assertion share it, so an assertion never drifts from the arm
// it is spelled like.
export type ResolvedMatcher = {
	matcher: common.Type
	literal: common.typed.ExpressionNode | null
	memberLiterals: Record<string, common.typed.ExpressionNode> | null
	memberTypes: Record<string, common.Type> | null
	// The Matcher as it was written, for the validator's verdicts.
	pattern: common.typed.MatcherPattern
}

// `handledMatchers` is what earlier arms retired, which a wildcard stands for.
// An assertion hands an empty list. A Match's arms share `held`, so a subject
// holding the Choice its Cases name is reported once, by the first.
// `oneShape` is `isOneShapeMatch`, which an assertion never is.
export function resolveMatcher(
	node: parser.MatcherNode,
	valueType: common.Type,
	handledMatchers: Array<common.Type>,
	scope: enricher.Scope,
	held = { reported: false },
	oneShape = false,
): ResolvedMatcher {
	let plain = { literal: null, memberLiterals: null, memberTypes: null }

	if (node.nodeType === "LiteralMatcher") {
		// A literal Matcher types `@` as the literal's Type.
		let literal = enrichExpression(node.value, scope)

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
		let literals: Record<string, common.typed.ExpressionNode> = {}
		let matcher = resolveCaseMatcherType(node, valueType, scope, held)

		if (matcher.type !== "Case") {
			return {
				...plain,
				matcher,
				pattern: { kind: "type", type: matcher },
			}
		}

		// The payload's requirements stand beside the Matcher, so the Case
		// stays the arm and only the Handler becomes conditional.
		let payload = readCasePayload(node, matcher, scope, literals)

		return {
			matcher,
			literal: null,
			memberLiterals: Object.keys(literals).length > 0 ? literals : null,
			memberTypes: payload.memberTypes,
			pattern: { kind: "case", type: matcher, members: payload.trees },
		}
	}

	if (node.nodeType === "Pattern") {
		let literals: Record<string, common.typed.ExpressionNode> = {}
		let resolved = resolvePatternMatcherType(
			node,
			valueType,
			scope,
			literals,
			[],
			oneShape,
		)

		return {
			matcher: resolved.type,
			literal: null,
			memberLiterals: Object.keys(literals).length > 0 ? literals : null,
			memberTypes: null,
			pattern: resolved.tree,
		}
	}

	let matcher = refuseRefinementMatcher(
		resolveType(node, scope),
		node.position,
	)

	return { ...plain, matcher, pattern: { kind: "type", type: matcher } }
}
