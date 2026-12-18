import type { common } from "@essence-lang/interfaces"

import { admittedMergeValue, admittedTypeOf } from "../helpers/predicateEval"
import {
	isPartialOf,
	matchesTypeWithBindings,
	mergedRecordType,
} from "../types/algebra"
import type { Admission } from "../types/existentialAdmission"
import { createFreshenedChoiceInference } from "../types/inference"
import { applyGenericBindings } from "../types/substitution"
import { genericNamesMentioned, refusedFunctionsAsHoles } from "../types/walks"

// Wraps a bare value handed to a one-member Case into the Record the validator
// and simplifier expect. See "Case construction" in DEVELOPMENT.md.
export function wrapSingleMemberShorthand(
	caseType: common.CaseType,
	value: common.typed.ExpressionNode,
	admission: Admission,
): common.typed.ExpressionNode {
	let memberNames = Object.keys(caseType.members)

	if (memberNames.length !== 1) {
		return value
	}

	// A generic Case's members are still GenericUses, so the fit binds the
	// Choice's Type Parameters under fresh names in a throwaway context. Fresh
	// names keep a caller's Type Parameter of the same name from binding to the
	// Record.
	let { rename, context: fitContext } = createFreshenedChoiceInference(
		caseType.choiceGenerics ?? [],
	)

	let recordShape: common.Type = {
		kind: "Record",
		members: caseType.members,
	}

	// Substituted only when something is renamed, because an instantiated
	// Case's members may be a deep tree.
	if (rename.size > 0) {
		recordShape = applyGenericBindings(recordShape, rename)
	}

	// A Function refused as a value is a hole in a Record, which is then read
	// by what is written around it.
	let written =
		value.type.kind === "Record"
			? refusedFunctionsAsHoles(value.type)
			: value.type
	// A written member carries its own evidence for a refinement. It may bind
	// the fresh Choice names only, never a caller's own Type Parameter.
	let bindsFresh = [...genericNamesMentioned(recordShape)].every((name) =>
		fitContext.bindableNames.has(name),
	)

	if (
		matchesTypeWithBindings(recordShape, written, fitContext) ||
		admittedTypeOf(recordShape, value, admission, bindsFresh) !== null
	) {
		return value
	}

	// A Case that defaults its payload accepts a partial Record Literal, as in
	// `#Post({ url = "/x" })`. Holing keeps a Record a Record.
	if (
		caseType.payloadDefault !== undefined &&
		value.nodeType === "RecordValue" &&
		value.type.kind === "Record" &&
		isPartialOf(
			recordShape as common.RecordType,
			refusedFunctionsAsHoles(
				mergedRecordType(
					recordShape,
					caseType.payloadDefault.nesting,
					admittedMergeValue(
						recordShape,
						value,
						admission,
						bindsFresh,
					),
				) ?? value.type,
			) as common.RecordType,
		)
	) {
		return value
	}

	let [memberName] = memberNames

	return {
		nodeType: "RecordValue",
		declaredType: null,
		type: { kind: "Record", members: { [memberName]: value.type } },
		members: { [memberName]: value },
		position: value.position,
	}
}
