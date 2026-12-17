import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	describeType,
	recordMismatchEvidence,
	withArticle,
} from "../helpers/describe"
import { type ListStep, listStepOf, listStepType } from "../helpers/listSteps"
import {
	bindingDeclaration,
	bindingLookup,
	type PatternBinding,
	patternBase,
} from "../helpers/patterns"
import { matchesType } from "../types/algebra"
import { typeContainsError } from "../types/walks"
import { irrefutablePatternBindings, memberTypeOf } from "./caseValues"
import {
	type BindingKind,
	declareVariableInScope,
	recordConstantValue,
} from "./enrichers"
import { type Enrichment } from "./enrichment"
import { reportNotAList } from "./listPatterns"
import { lookupTypeOf, resolveType } from "./resolvers"

// The Statements a Pattern in a Parameter or a table row desugars into, each
// reading a binding off the base name. They are always Constants.
export function declarePatternBindings(
	pattern: parser.PatternNode | parser.ListPatternNode,
	baseName: string,
	subjectType: common.Type,
	enrichment: Enrichment,
): Array<common.typed.ImplementationNode> {
	let base = patternBase(baseName, pattern.position, subjectType)

	return typePatternBindings(pattern, base, enrichment, "constant").map(
		(binding) => bindingDeclaration(base, binding, "constant"),
	)
}

// Each name a Pattern binds, declared in Scope and typed with every step it
// reads. `kind` follows the Declaration's keyword.
export function typePatternBindings(
	pattern: parser.PatternNode | parser.ListPatternNode,
	base: common.typed.IdentifierNode,
	enrichment: Enrichment,
	kind: BindingKind,
): Array<common.typed.PatternBinding> {
	let refused = new Set<string>()

	return irrefutablePatternBindings(pattern).map((binding) => {
		let type = memberTypeInIrrefutablePosition(
			binding,
			base.type,
			enrichment,
			refused,
		)
		// Carried as a written annotation, so a mismatch is the validator's
		// `assignment-type-mismatch` at the member's span.
		let declaredType =
			binding.type === null ? null : resolveType(binding.type, enrichment)

		declareVariableInScope(
			binding.name,
			declaredType ?? type,
			enrichment,
			kind,
		)

		let typed: common.typed.PatternBinding = {
			name: {
				nodeType: "Identifier",
				content: binding.name.content,
				position: binding.name.position,
				type,
			},
			steps: typedPatternSteps(binding, base.type, type),
			declaredType,
			type,
		}

		// Recorded like any Constant, so a payload default naming a binding is
		// refused for being no literal rather than for an undeclared name.
		if (kind === "constant") {
			recordConstantValue(
				binding.name.content,
				bindingLookup(base, typed),
				enrichment.scope,
			)
		}

		return typed
	})
}

// Each step typed as the member it reads. The last is the binding's own Type,
// which an annotation on an earlier step may have narrowed.
function typedPatternSteps(
	binding: PatternBinding,
	subjectType: common.Type,
	type: common.Type,
): Array<common.typed.IdentifierNode> {
	let current = subjectType

	return binding.steps.map((step, index) => {
		current =
			index === binding.steps.length - 1
				? type
				: memberTypeOf(current, step.name.content)

		return {
			nodeType: "Identifier",
			content: step.name.content,
			// The span each step was written at, so the language server
			// indexes each step as its own member.
			position: step.name.position,
			type: current,
		}
	})
}

// What a binding reads in a Declaration or a Parameter, through the resolver a
// written Lookup uses. A List Pattern's step reads an item or the rest of a
// List. A value that may be no List is refused once per Pattern, its path kept
// in `refused`. See "Pattern declarations" in DEVELOPMENT.md.
function memberTypeInIrrefutablePosition(
	binding: PatternBinding,
	subjectType: common.Type,
	enrichment: Enrichment,
	refused: Set<string>,
): common.Type {
	let type = subjectType

	for (let [index, step] of binding.steps.entries()) {
		let listStep = listStepOf(step.name.content)

		if (listStep !== null) {
			let read = listStepTypeIn(type, listStep)
			let place = binding.path.slice(0, index).join(".")

			if (read === null && !refused.has(place)) {
				refused.add(place)
				reportNotAList(step.name.position, type, enrichment.diagnostics)
			}

			type = read ?? { kind: "Error" }

			continue
		}

		type = lookupTypeOf(
			type,
			step.name.content,
			{
				member: step.name.position,
				base: step.name.position,
			},
			enrichment,
			null,
			enrichment.scope,
		)

		// An annotation on an intermediate step constrains that step only, so
		// it is checked here. The validator checks the last one through
		// `declaredType`.
		let annotation = step.type

		if (annotation !== null && step !== binding.steps.at(-1)) {
			let declared = resolveType(annotation, enrichment)

			if (!matchesType(declared, type)) {
				reportPatternMemberMismatch(
					step.name,
					declared,
					type,
					enrichment.diagnostics,
				)
			}

			type = declared
		}
	}

	return type
}

// What a List step reads off a value that is surely a List, or null. An Error
// was reported before, so it reads as one.
function listStepTypeIn(type: common.Type, step: ListStep): common.Type | null {
	if (typeContainsError(type)) {
		return { kind: "Error" }
	}

	return listStepType(type, step)
}

// Reported here because an intermediate step's annotation is no binding's
// `declaredType`, which is all the validator checks.
function reportPatternMemberMismatch(
	name: parser.IdentifierNode,
	declared: common.Type,
	actual: common.Type,
	diagnostics: Diagnostics,
): void {
	// Notes and no labels: the step is a member read off the subject, with no
	// Literal to point into.
	let record = recordMismatchEvidence(declared, actual, null)

	diagnostics.reportError(
		`This value does not fit the declared Type of member '${name.content}'`,
		name.position,
		{
			code: "assignment-type-mismatch",
			labels: [
				primary(
					name.position,
					`this is ${withArticle(describeType(actual))}`,
				),
			],
			notes: [
				`'${name.content}' is declared as ${describeType(declared)}.`,
				...record.notes,
			],
			helps: record.helps,
		},
	)
}
