import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, type Reporting, secondary } from "../diagnostics/index"
import { composedParts } from "../helpers/composedIdentity"
import { composedIdentity } from "../helpers/composedIdentity"
import { composeProtocolTypes } from "../helpers/describe"
import { type Enrichment } from "./enrichment"
import { resolveAppliedProtocol } from "./protocolArguments"
import { describeProtocol, knownProtocol, protocolOf } from "./resolvers"
import { childScope, protocolRegistryOf } from "./scope"

// A Type Parameter's several bounds make one composed Protocol. See "Several
// bounds" in packages/compiler/src/enricher/DEVELOPMENT.md.

// A Scope where each Type Parameter of a `<…>` list names itself, for a
// bound's Type Arguments, as in `<Target, Source is Convertible<Target>>`.
export function boundArgumentScope(
	generics: Array<parser.GenericDeclarationNode>,
	scope: enricher.Scope,
): enricher.Scope {
	if (
		generics.every((generic) =>
			generic.bounds.every((bound) => bound.arguments.length === 0),
		)
	) {
		return scope
	}

	return childScope(scope, {
		types: Object.fromEntries(
			generics.map((generic) => [
				generic.name.content,
				{
					kind: "GenericUse",
					name: generic.name.content,
				} satisfies common.GenericUse,
			]),
		),
	})
}

// What `resolveWrittenBounds` answers where a bound names no Protocol or two
// clash. A symbol, so the type keeps it apart from a Protocol's identity.
export const refusedBound: unique symbol = Symbol("refused bound")

// The one bound a Type Parameter's written bounds make: `null` for none, and
// `refusedBound` where one names no Protocol or two clash.
export function resolveWrittenBounds(
	written: Array<parser.BoundNode>,
	enrichment: Enrichment,
	reporting: Reporting,
): string | typeof refusedBound | null {
	let { scope } = enrichment

	if (written.length === 0) {
		return null
	}

	let identities: Array<string> = []

	for (let bound of written) {
		let protocol = resolveAppliedProtocol(bound, enrichment, reporting)

		if (protocol !== null) {
			identities.push(protocol.identity)
		}
	}

	if (identities.length < written.length) {
		return refusedBound
	}

	let bound = composeBounds(identities, scope)
	let clashes = clashingBoundMethods(bound, scope)

	if (clashes.length === 0) {
		return bound
	}

	if (reporting === "report") {
		reportClashingBounds(written, clashes, enrichment)
	}

	return refusedBound
}

// Two bounds that each hold a Method of one name, which one witness can not
// answer for both.
function reportClashingBounds(
	written: Array<parser.BoundNode>,
	clashes: Array<{ name: string; first: string; second: string }>,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let { name } = clashes[0]!
	let writtenIndex = (identity: string): number =>
		written.findIndex(
			(bound) =>
				resolveAppliedProtocol(bound, enrichment, "silent")
					?.identity === identity,
		)
	// The report reads in written order, the later bound the one in question.
	let [first, second] = [clashes[0]!.first, clashes[0]!.second].sort(
		(left, right) => writtenIndex(left) - writtenIndex(right),
	) as [string, string]
	let firstName = describeProtocol(first, scope)
	let secondName = describeProtocol(second, scope)
	let at = (identity: string): common.Position =>
		written[writtenIndex(identity)]?.position ?? written[0]!.position
	let firstAt = at(first)
	let secondAt = at(second)

	enrichment.diagnostics.reportError(
		`'${firstName}' and '${secondName}' both declare '${name}'`,
		secondAt,
		{
			code: "clashing-bounds",
			labels: [
				primary(secondAt, `declares '${name}' too`),
				secondary(firstAt, `declares '${name}'`),
			],
			notes: [
				`A bounded Type Parameter's Methods are called by name, so '${name}' would not say which Protocol's is meant.`,
			],
			helps: [`Keep one of '${firstName}' and '${secondName}'.`],
		},
	)
}

// A composed Protocol, built from its parts and kept in the registry.
export function composedProtocol(
	identity: string,
	parts: Array<string>,
	scope: enricher.Scope,
): common.ProtocolType | null {
	let registry = protocolRegistryOf(scope)
	let kept = registry?.get(identity)

	if (kept !== undefined) {
		return kept
	}

	let protocols = parts.map((part) => knownProtocol(part, scope))

	if (protocols.some((protocol) => protocol === null)) {
		return null
	}

	let composed = composeProtocolTypes(
		identity,
		protocols as Array<common.ProtocolType>,
	)

	registry?.set(identity, composed)

	return composed
}

// The one bound several bounds make. A part another part extends adds nothing,
// so `<Item is Comparable, is Orderable>` is bounded by `Orderable` alone.
export function composeBounds(
	identities: Array<string>,
	scope: enricher.Scope,
): string {
	let flat = new Set(
		identities.flatMap((identity) => composedParts(identity) ?? [identity]),
	)
	let kept = [...flat].filter(
		(identity) =>
			![...flat].some(
				(other) =>
					other !== identity &&
					protocolOf(other, scope).conformsTo?.includes(identity) ===
						true,
			),
	)

	return kept.length === 1 ? kept[0]! : composedIdentity(kept)
}

// The Method names two parts of a bound both hold where no Protocol they both
// extend declares it. A witness holds one entry per name, so such a pair can
// not stand in one bound.
export function clashingBoundMethods(
	identity: string,
	scope: enricher.Scope,
): Array<{ name: string; first: string; second: string }> {
	let parts = composedParts(identity) ?? []
	let clashes: Array<{ name: string; first: string; second: string }> = []
	let lineage = (part: string): Set<string> =>
		new Set([part, ...(protocolOf(part, scope).conformsTo ?? [])])

	for (let index = 0; index < parts.length; index++) {
		for (let other = index + 1; other < parts.length; other++) {
			let first = protocolOf(parts[index]!, scope)
			let second = protocolOf(parts[other]!, scope)
			let secondLine = lineage(second.identity)
			let shared = [...lineage(first.identity)].filter((ancestor) =>
				secondLine.has(ancestor),
			)

			for (let name of Object.keys(first.methods)) {
				if (
					Object.hasOwn(second.methods, name) &&
					!shared.some((ancestor) =>
						Object.hasOwn(
							protocolOf(ancestor, scope).methods,
							name,
						),
					)
				) {
					clashes.push({
						name,
						first: first.identity,
						second: second.identity,
					})
				}
			}
		}
	}

	return clashes
}
