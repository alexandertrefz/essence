// What `export { opaque Token }` hides from importers, and the view of a
// Module's surface they see. See "Opaque exports" in DEVELOPMENT.md.

import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { choiceCarried } from "../helpers/describe"
import { isDistinct } from "../types/distinct"
import { typeWalkFinds } from "../types/walks"

// The identity an `opaque` entry hides: a distinct Type's, or a Choice's an
// Alias applies. Null for a Type that has none to hide, such as a structural
// Alias.
export function hiddenIdentityOf(type: common.Type): string | null {
	return distinctIdentityOf(type) ?? choiceCarried(type)
}

export function distinctIdentityOf(type: common.Type): string | null {
	let aliased = type.kind === "GenericAlias" ? type.aliasedType : type

	return isDistinct(aliased) ? aliased.distinct.identity : null
}

// An `opaque` entry that hides nothing: one that forwards another Module's
// name, or names something with no identity of its own. `type` is what the
// Module binds the name to as a Type.
export function refuseMisplacedOpaque(
	entry: parser.ExportNode,
	type: common.Type | undefined,
	diagnostics: Diagnostics,
): void {
	let forwarded = entry.source !== null

	if (
		entry.opaque !== true ||
		(!forwarded && type !== undefined && hiddenIdentityOf(type) !== null)
	) {
		return
	}

	let name = entry.name.content
	let structural = !forwarded && type !== undefined

	diagnostics.reportError(
		`'${name}' can not be exported opaque`,
		entry.name.position,
		{
			code: "misplaced-opaque",
			labels: [
				primary(
					entry.name.position,
					forwarded
						? "this forwards another Module's name"
						: structural
							? "this is a structural Type"
							: "this is no Type",
				),
			],
			notes: [
				forwarded
					? "Only the Module that declares a Type exports it opaque, so its own Functions still reach inside."
					: structural
						? `A structural Type is the same Type wherever it is written, so '${name}' has nothing of its own to hide.`
						: "Only a distinct Type, a Choice, or an Alias of one can be opaque.",
			],
			helps: [
				forwarded
					? `Remove 'opaque', or write it in the Module that declares '${name}'.`
					: structural
						? `Declare '${name}' distinct, as in 'type ${name} = distinct …', or remove 'opaque'.`
						: "Remove 'opaque'.",
			],
		},
	)
}

// Every distinct Type a surface's Types, values and travelling conformances
// mention whose identity is hidden is replaced by its opaque view, which stands
// over it. Only the objects on a path to one are copied, so everything else
// stays shared. An exported Namespace and its travelling copy stay one object.
export function veilSurface(
	surface: {
		values: Record<string, common.Type>
		types: Record<string, common.Type>
		conformances: Record<string, common.NamespaceType>
	},
	hidden: ReadonlySet<string>,
): void {
	if (hidden.size === 0) {
		return
	}

	let veil = veiler(hidden)

	for (let name of Object.keys(surface.values)) {
		surface.values[name] = veil(surface.values[name]!) as common.Type
	}

	for (let name of Object.keys(surface.types)) {
		surface.types[name] = veil(surface.types[name]!) as common.Type
	}

	for (let name of Object.keys(surface.conformances)) {
		surface.conformances[name] = veil(
			surface.conformances[name]!,
		) as common.NamespaceType
	}
}

function veiler(hidden: ReadonlySet<string>): (value: unknown) => unknown {
	let copies = new Map<object, unknown>()
	let reaches = new Map<object, boolean>()
	let isHidden = (record: Record<string, unknown>): boolean => {
		let type = record as unknown as common.Type

		return (
			isDistinct(type) &&
			type.distinct.opaque !== true &&
			hidden.has(type.distinct.identity)
		)
	}
	let reachesHidden = (value: object): boolean => {
		let known = reaches.get(value)

		if (known === undefined) {
			known = typeWalkFinds(value as common.Type, isHidden)
			reaches.set(value, known)
		}

		return known
	}

	let veil = (value: unknown): unknown => {
		if (value === null || typeof value !== "object") {
			return value
		}

		let copied = copies.get(value)

		if (copied !== undefined) {
			return copied
		}

		if (!reachesHidden(value)) {
			return value
		}

		let record = value as Record<string, unknown>

		if (isHidden(record)) {
			let view = opaqueView(record as unknown as common.RefinementType)

			copies.set(value, view)

			return view
		}

		// A refinement whose predicate is still unread is filled in place,
		// which a copy would miss, so it is kept. Only a cycle reaches one.
		if (
			record.kind === "Refinement" &&
			(record as unknown as common.RefinementType).predicate.conjuncts ===
				null
		) {
			return value
		}

		let copy: Record<string, unknown> | Array<unknown> = Array.isArray(
			value,
		)
			? []
			: {}

		copies.set(value, copy)

		for (let [key, member] of Object.entries(record)) {
			;(copy as Record<string, unknown>)[key] = veil(member)
		}

		return copy
	}

	return veil
}

// The view of a distinct Type an importer sees: a distinct Type of the same
// identity over it, marked opaque, which no relation looks through.
function opaqueView(veiled: common.RefinementType): common.RefinementType {
	return {
		kind: "Refinement",
		name: veiled.name,
		base: veiled,
		predicate: { conjuncts: [] },
		distinct: { identity: veiled.distinct!.identity, opaque: true },
		...(veiled.typeArguments === undefined
			? {}
			: { typeArguments: veiled.typeArguments }),
	}
}
