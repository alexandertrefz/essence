import type { common } from "@essence-lang/interfaces"

import { secondary } from "../diagnostics/index"
import { describeType, withArticle } from "../helpers/describe"
import {
	describePredicate,
	fitsRefinementBase,
	fitsWritten,
	unadmittedWrittenItem,
} from "../helpers/predicateEval"
import { matchesType, matchesTypeWithBindings } from "../types/algebra"
import {
	constructedFrom,
	type DistinctType,
	isDistinct,
	isOpaque,
	opaqueOwnerOf,
} from "../types/distinct"
import { unboxedAdmission } from "../types/existentialAdmission"
import { type ArgumentMismatch } from "../types/inference"
import { applyGenericBindings } from "../types/substitution"
import { genericNamesMentioned } from "../types/walks"

type Evidence = {
	labels: Array<common.DiagnosticLabel>
	notes: Array<string>
	helps: Array<string>
}

// What a mismatch against a refinement adds: the unasked predicate and where
// an answer comes from. Empty for other Types. A check of the predicate is
// offered only where it could make the value fit. The refinement is named as
// applied, with its Type Arguments.
export function refinementEvidence(
	expected: common.Type | undefined,
	value?: common.typed.ExpressionNode,
	// The callee's own `infer` Type Parameters, which the call may still bind.
	bindable: ReadonlySet<common.GenericName> = new Set(),
): Evidence {
	if (expected !== undefined && value !== undefined) {
		let refused = unadmittedWrittenItem(expected, value, unboxedAdmission)

		if (refused !== null && isDistinct(refused.refinement)) {
			return distinctPartEvidence(refused)
		}

		if (refused !== null) {
			let predicate = describePredicate(refused.refinement)
			let spelling = describeType(refused.refinement)
			let part = refused.part === "item" ? "an item" : `a ${refused.part}`

			return {
				labels: [
					secondary(
						refused.value.position,
						`this ${refused.part} is ${withArticle(describeType(refused.value.type))}`,
					),
				],
				notes: [
					`Every ${refused.part} has to be ${withArticle(spelling)}, and every value of that Type has been proven to answer '${predicate}'.`,
				],
				helps: [
					checkCouldHelp(refused.refinement, refused.value, bindable)
						? `Check '${predicate}' on the ${refused.part} in an 'if' or a 'match', or write ${part} that already has Type '${spelling}'.`
						: `Write ${part} that already has Type '${spelling}'.`,
				],
			}
		}
	}

	if (
		value !== undefined &&
		isOpaque(value.type) &&
		!(
			expected !== undefined &&
			isDistinct(expected) &&
			sameIdentity(expected, value.type)
		)
	) {
		return opaqueValueEvidence(value.type)
	}

	if (expected === undefined || expected.kind !== "Refinement") {
		return { labels: [], notes: [], helps: [] }
	}

	if (isDistinct(expected)) {
		return distinctEvidence(expected, value)
	}

	let predicate = describePredicate(expected)
	let spelling = describeType(expected)

	// Checking the predicate would not make the value fit, so no Help asks for
	// it.
	if (
		value !== undefined &&
		!fitsRefinementBase(expected, value, bindable, unboxedAdmission)
	) {
		let base = describeType(expected.base)

		return {
			labels: [],
			notes: [
				`'${spelling}' refines ${base}, so a value has to be ${withArticle(base)} before '${predicate}' is asked.`,
			],
			helps: [],
		}
	}

	return {
		labels: [],
		notes: [
			`Every value of '${spelling}' has been proven to answer '${predicate}'.`,
		],
		// A value that proves the refinement fails it for another reason.
		helps: [
			value === undefined || !fitsBinding(expected, value.type, bindable)
				? `Check '${predicate}' on the value in an 'if' or a 'match', or pass a value that already has Type '${spelling}'.`
				: `Pass a value that already has Type '${spelling}'.`,
		],
	}
}

// What a mismatch against a distinct Type adds: only its constructor builds
// one. The constructor is offered where it would take the value. See
// "Distinct Types" in packages/compiler/src/enricher/DEVELOPMENT.md.
function distinctEvidence(
	expected: DistinctType,
	value: common.typed.ExpressionNode | undefined,
): Evidence {
	if (isOpaque(expected)) {
		let { name, fileName } = opaqueOwnerOf(expected)

		return {
			labels: [],
			notes: [
				`'${name}' is opaque outside ${fileName}, so only ${fileName} builds one.`,
			],
			helps: [
				`Call a Function or a Method ${fileName} exports that answers ${withArticle(`'${name}'`)}.`,
			],
		}
	}

	let spelling = describeType(expected)
	let builds =
		value === undefined ||
		fitsWritten(constructedFrom(expected), value, unboxedAdmission)

	return {
		labels: [],
		notes: [
			`'${spelling}' is distinct, so only its constructor builds one. A literal or a value of its base is no '${spelling}'.`,
		],
		helps: builds
			? [`Build one with its constructor — '${spelling}(…)'.`]
			: [],
	}
}

// A value an importer sees opaque, which does not pass as its base. See
// "Opaque exports" in packages/compiler/src/modules/DEVELOPMENT.md.
function opaqueValueEvidence(type: DistinctType): Evidence {
	let { name, fileName } = opaqueOwnerOf(type)

	return {
		labels: [],
		notes: [
			`'${name}' is opaque outside ${fileName}, so it does not pass as its base.`,
		],
		helps: [
			`Pass it to a Function or a Method ${fileName} exports instead.`,
		],
	}
}

function sameIdentity(expected: DistinctType, actual: DistinctType): boolean {
	return expected.distinct.identity === actual.distinct.identity
}

// The same for an item, a key or a value of a written container.
function distinctPartEvidence(
	refused: NonNullable<ReturnType<typeof unadmittedWrittenItem>>,
): Evidence {
	let spelling = describeType(refused.refinement)

	return {
		labels: [
			secondary(
				refused.value.position,
				`this ${refused.part} is ${withArticle(describeType(refused.value.type))}`,
			),
		],
		notes: [
			`Every ${refused.part} has to be ${withArticle(spelling)}. '${spelling}' is distinct, so only its constructor builds one.`,
		],
		helps: [`Build each with its constructor — '${spelling}(…)'.`],
	}
}

// The evidence for an Argument, whose callee's own `infer` Type Parameters
// the call may still bind, unless the other Arguments decided one already. An
// enclosing Declaration's are opaque.
export function argumentEvidence(
	parameter: common.Parameter | undefined,
	argument: common.typed.ArgumentNode,
	callee: common.BaseFunction,
	mismatch: ArgumentMismatch,
): Evidence {
	let decided = mismatch.decided ?? new Map<common.GenericName, common.Type>()
	let inferred = callee.generics.filter(
		(generic) => generic.infer && !decided.has(generic.name),
	)
	let expected = parameter && applyGenericBindings(parameter.type, decided)
	let evidence = refinementEvidence(
		expected,
		argument.value,
		new Set(inferred.map((generic) => generic.name)),
	)

	if (parameter === undefined || evidence.notes.length === 0) {
		return evidence
	}

	// The evidence spells the refinement with what the call bound, which the
	// Parameter's own Type leaves unsaid.
	let bound = [...genericNamesMentioned(parameter.type)].filter((name) =>
		decided.has(name),
	)

	return bound.length === 0
		? evidence
		: {
				...evidence,
				notes: [
					...bound.map(
						(name) =>
							`This call binds '${name}' to ${describeType(decided.get(name)!)}.`,
					),
					...evidence.notes,
				],
				helps:
					evidence.helps.length > 0
						? evidence.helps
						: [
								`Pass a value that already has Type '${describeType(expected!)}'.`,
							],
			}
}

// Whether checking the predicate could make a value fit: its base fits, and it
// does not prove the refinement already. A `List<String>` is no `List<Item>` of
// an opaque `Item`, whatever it is checked for.
function checkCouldHelp(
	refinement: common.RefinementType,
	value: common.typed.ExpressionNode,
	bindable: ReadonlySet<common.GenericName>,
): boolean {
	return (
		fitsRefinementBase(refinement, value, bindable, unboxedAdmission) &&
		!fitsBinding(refinement, value.type, bindable)
	)
}

function fitsBinding(
	expected: common.Type,
	actual: common.Type,
	bindable: ReadonlySet<common.GenericName>,
): boolean {
	let names = [...genericNamesMentioned(expected)].filter((name) =>
		bindable.has(name),
	)

	return names.length === 0
		? matchesType(expected, actual)
		: matchesTypeWithBindings(expected, actual, {
				bindableNames: new Set(names),
				bindings: new Map(),
			})
}
