import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics } from "../diagnostics/index"
import { buildUnion } from "../types/algebra"
import { joinAlternativeBindings, readsAlike } from "./alternatives"
import {
	declareBindingNames,
	declareMatcherBindings,
	type MatcherBinding,
	matcherBindingStatements,
	resolveMatcherBindings,
	scopeLendingBindings,
} from "./caseValues"
import { enrichExpression } from "./enrichers"
import type { Enrichment } from "./enrichment"
import { namedValueConjunct, refinedSelfType } from "./flowNarrowing"
import type { ResolvedMatcher, ResolvedTest } from "./matchers"

// What a Match Handler's Matcher leaves to the Handler and to the ones after
// it, alternatives included. See "Match Handlers and Guards" in DEVELOPMENT.md.
// See "Alternatives" in DEVELOPMENT.md.

// What the Handler tests: each alternative, or the one Matcher.
function testsOf(resolved: ResolvedMatcher): Array<ResolvedTest> {
	return resolved.alternatives ?? [resolved]
}

// The Types the Handler retires for a later wildcard. Only an unconditional
// Handler retires any, and one of alternatives only where each is.
export function retiredTypes(
	resolved: ResolvedMatcher,
	guarded: boolean,
): Array<common.Type> {
	let tests = testsOf(resolved)
	let unconditional = tests.every(
		(test) =>
			test.literal === null &&
			test.memberLiterals === null &&
			test.memberTypes === null &&
			test.listLengths === null,
	)

	return guarded || !unconditional ? [] : tests.map((test) => test.matcher)
}

// The Type of `@`, read from the values earlier Handlers named. Alternatives
// each refine their own, and `@` holds whichever matched.
export function handlerSelfType(
	resolved: ResolvedMatcher,
	namedAbove: Array<common.PredicateConjunct>,
	scope: enricher.Scope,
): common.Type {
	let refined = (test: ResolvedTest) =>
		refinedSelfType(test.matcher, namedAbove, test.literal, scope)

	return resolved.alternatives === null
		? refined(resolved)
		: buildUnion(resolved.alternatives.map(refined))
}

// The values the Handler names for the ones after it: none where a Guard could
// decline them.
export function namedValuesOf(
	resolved: ResolvedMatcher,
	guarded: boolean,
): Array<common.PredicateConjunct> {
	return (guarded ? [] : testsOf(resolved)).flatMap((test) => {
		let named =
			test.literal === null ? null : namedValueConjunct(test.literal)

		return named === null ? [] : [named]
	})
}

// The names the Handler binds, resolved before its Guard so it can read them,
// and reported once.
export function handlerBindings(
	written: parser.MatcherNode,
	resolved: ResolvedMatcher,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	return resolved.alternatives === null
		? resolveMatcherBindings(written, resolved.matcher, diagnostics)
		: joinAlternativeBindings(resolved.alternatives, diagnostics)
}

// The Scope a Handler's Guard is read in: the body Scope, lending it the names
// the Handler binds. Where alternatives read a name off different paths, the
// Guard is read first as the first alternative's.
export function guardScopeOf(
	bindings: Array<MatcherBinding>,
	resolved: ResolvedMatcher,
	enrichment: Enrichment,
): enricher.Scope {
	let alternatives = resolved.alternatives
	let lending =
		alternatives === null || readsAlike(alternatives)
			? resolved.matcher
			: alternatives[0]!.matcher

	return bindings.length === 0
		? enrichment.scope
		: scopeLendingBindings(bindings, lending, enrichment)
}

// The Guard each alternative holds. Where they read a name off different
// paths, each later one reads it again off its own, and only the first copy's
// Diagnostics are reported. Empty without alternatives.
export function alternativeGuards(
	guard: parser.ExpressionNode,
	first: common.typed.ExpressionNode,
	resolved: ResolvedMatcher,
	enrichment: Enrichment,
): Array<common.typed.ExpressionNode> {
	let alternatives = resolved.alternatives ?? []
	let apart = !readsAlike(alternatives)

	return alternatives.map((alternative, index) => {
		if (index === 0 || !apart) {
			return first
		}

		let trial = enrichment.trial()

		return enrichExpression(
			guard,
			trial.within(
				scopeLendingBindings(
					alternative.bindings,
					alternative.matcher,
					trial,
				),
			),
		)
	})
}

// Declares the names the Handler binds in its body Scope. One Matcher's
// bindings desugar into Constants at the head of the body. Alternatives each
// hold their own instead, so the body gets none.
export function declareHandlerBindings(
	bindings: Array<MatcherBinding>,
	resolved: ResolvedMatcher,
	enrichment: Enrichment,
	narrowings: Map<string, common.Type>,
): Array<common.typed.ImplementationNode> {
	if (resolved.alternatives === null) {
		return declareMatcherBindings(
			bindings,
			resolved.matcher,
			enrichment,
			narrowings,
		)
	}

	declareBindingNames(bindings, enrichment, narrowings)

	return []
}

// The alternatives as the typed Handler holds them, each with the Constants it
// binds and its Guard. Nothing for a Handler of one Matcher.
export function typedAlternatives(
	resolved: ResolvedMatcher,
	guards: Array<common.typed.ExpressionNode | null>,
): { alternatives?: Array<common.typed.MatchAlternative> } {
	if (resolved.alternatives === null) {
		return {}
	}

	return {
		alternatives: resolved.alternatives.map((alternative, index) => ({
			matcher: alternative.matcher,
			matcherPosition: alternative.position,
			literal: alternative.literal,
			memberLiterals: alternative.memberLiterals,
			memberTypes: alternative.memberTypes,
			listLengths: alternative.listLengths,
			pattern: alternative.pattern,
			bindings: matcherBindingStatements(
				alternative.bindings,
				alternative.matcher,
			),
			guard: guards[index] ?? null,
		})),
	}
}
