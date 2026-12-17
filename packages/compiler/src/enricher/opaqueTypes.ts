import type { common, enricher } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { distinctRecordOf, isOpaque, opaqueOwnerOf } from "../types/distinct"
import { flattenUnionMembers } from "../types/walks"
import { opaqueForeignChoice } from "./spelling"

// What an importer may not do to a Type its Module exports `opaque`: build
// one, or reach inside it. See "Opaque exports" in
// packages/compiler/src/modules/DEVELOPMENT.md.

export type OpaqueReach = "build" | "read" | "update" | "take apart"

const reachLabels: Record<OpaqueReach, (name: string) => string> = {
	build: (name) => `this builds a '${name}'`,
	read: (name) => `this reads a member of a '${name}'`,
	update: (name) => `this updates a '${name}'`,
	"take apart": (name) => `this takes a '${name}' apart`,
}

// Reports a reach into a value of `type` that its Module hides, and answers
// whether it did. A Case of a Choice exported only `opaque` is hidden too,
// which only the Scope can tell.
export function refusedOpaqueReach(
	type: common.Type,
	position: common.Position,
	reach: OpaqueReach,
	scope: enricher.Scope | null,
	diagnostics: Diagnostics,
): boolean {
	let owner = hiddenOwnerOf(type, scope)

	if (owner === null) {
		return false
	}

	diagnostics.reportError(
		`'${owner.name}' is opaque outside ${owner.fileName}`,
		position,
		{
			code: "opaque-internals",
			labels: [primary(position, reachLabels[reach](owner.name))],
			notes: [
				`${owner.fileName} exports '${owner.name}' opaque, so only ${owner.fileName} builds one or reaches inside it.`,
			],
			helps: [
				`Call a Function or a Method ${owner.fileName} exports instead.`,
			],
		},
	)

	return true
}

function hiddenOwnerOf(
	type: common.Type,
	scope: enricher.Scope | null,
): { name: string; fileName: string } | null {
	if (isOpaque(type)) {
		return opaqueOwnerOf(type)
	}

	if (scope === null) {
		return null
	}

	let arms = type.kind === "Union" ? flattenUnionMembers(type) : [type]

	for (let arm of arms) {
		let foreign =
			arm.kind === "Case" ? opaqueForeignChoice(arm, scope) : null

		if (foreign !== null) {
			return {
				name: foreign.exportedAs ?? foreign.name,
				fileName: foreign.fileName,
			}
		}
	}

	return null
}

// What updating a distinct Type answers: the Type itself, where its Record
// takes the update, since an update sets only members it has. An opaque view
// is refused. Null for any other Type.
export function distinctCombination(
	lhsType: common.Type,
	lhsPosition: common.Position,
	combine: (record: common.RecordType) => common.Type,
	diagnostics: Diagnostics,
): common.Type | null {
	if (refusedOpaqueReach(lhsType, lhsPosition, "update", null, diagnostics)) {
		return { kind: "Error" }
	}

	let updated = distinctRecordOf(lhsType)

	if (updated === null) {
		return null
	}

	return combine(updated).kind === "Error" ? { kind: "Error" } : lhsType
}
