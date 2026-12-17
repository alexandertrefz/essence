import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import {
	describeType,
	undecidedSlotAnnotation,
	withArticle,
} from "../helpers/describe"
import { typeContainsUnknown } from "../types/walks"
import { findDeclaringScope } from "./enrichers"
import type { Enrichment } from "./enrichment"

// The undecided Types a refused capture handed out, and every undecided part
// of them. A value read out of one, such as `complete work` of a refused
// `work`, carries the same blank. Its call has no Type Parameter left to
// report, since the capture's refusal names the annotation that decides it.
let undecidedByRefusals = new WeakSet<common.Type>()

// A bare blank is left out, since it may be one object every blank shares.
export function noteRefusedCapture(type: common.Type): void {
	if (
		type.kind === "Unknown" ||
		!typeContainsUnknown(type) ||
		undecidedByRefusals.has(type)
	) {
		return
	}

	undecidedByRefusals.add(type)

	switch (type.kind) {
		case "List":
			return noteRefusedCapture(type.itemType)
		case "Future":
		case "Started":
			return noteRefusedCapture(type.valueType)
		case "Dictionary":
			noteRefusedCapture(type.keyType)

			return noteRefusedCapture(type.valueType)
		case "Record":
			return Object.values(type.members).forEach(noteRefusedCapture)
		case "Union":
			return type.types.forEach(noteRefusedCapture)
		case "Refinement":
			return noteRefusedCapture(type.base)
	}
}

export function carriesRefusedCapture(type: common.Type): boolean {
	return undecidedByRefusals.has(type)
}

// Whether `declaringScope` is the innermost literal's Scope or an ancestor of
// it. The literal's own Parameters and locals live below the boundary and are
// no captures.
function isCapturedFrom(
	boundary: enricher.Scope,
	declaringScope: enricher.Scope,
): boolean {
	let searchScope: enricher.Scope | null = boundary

	while (searchScope !== null) {
		if (searchScope === declaringScope) {
			return true
		}

		searchScope = searchScope.parent
	}

	return false
}

// A capture of an undecided Type, such as a `List<Unknown>` from `[]`, is
// refused. The body was checked against a Type that fits every List, and a
// later assignment can not make that check true.
export function reportUninferableCapture(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	type: common.Type,
): void {
	let boundary = enrichment.captureBoundary

	if (boundary === null || !typeContainsUnknown(type)) {
		return
	}

	let declaringScope = findDeclaringScope(node.content, enrichment.scope)

	if (declaringScope === null || !isCapturedFrom(boundary, declaringScope)) {
		return
	}

	let declarationPosition = declaringScope.declarations[node.content] ?? null
	// A Dictionary has two slots rather than an item Type. The Help's
	// annotation is the captured Type with its blanks filled where they stand,
	// under the Declaration's own keyword.
	let annotation = undecidedSlotAnnotation(
		type,
		declaringScope.constants.has(node.content) ? "constant" : "variable",
		node.content,
	)
	let dictionary = annotation.container === "Dictionary"

	enrichment.diagnostics.reportError(
		dictionary
			? `'${node.content}' is captured before its key and value Types are decided`
			: `'${node.content}' is captured before its item Type is decided`,
		node.position,
		{
			code: "uninferable-item-type",
			labels: [
				primary(
					node.position,
					`captured here as ${withArticle(describeType(type))}`,
				),
				...(declarationPosition === null
					? []
					: [
							secondary(
								declarationPosition,
								"declared with nothing to say what it holds",
							),
						]),
			],
			notes: [
				dictionary
					? "An empty Dictionary Literal leaves its key and value Types unknown until an assignment decides them, and this Function was checked before that happened."
					: "An empty List Literal leaves its item Type unknown until an assignment decides it, and this Function was checked before that happened.",
			],
			// The printed Type is made up, since nothing decided the blank, so
			// the Help says it is an example.
			helps: [
				`Annotate the declaration — '${annotation.annotation}', for instance — so the Function is checked against the ${dictionary ? "Types" : "Type"} it will hold.`,
			],
		},
	)

	capturesReportedUndecided.add(node)
	noteRefusedCapture(type)
}

// Captures already refused for an undecided Type. The call around one has an
// undecided receiver, so its unbound Type Parameters are not reported again.
export let capturesReportedUndecided = new WeakSet<parser.IdentifierNode>()
