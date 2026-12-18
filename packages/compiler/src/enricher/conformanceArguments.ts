import type { common } from "@essence-lang/interfaces"

import {
	applicationOf,
	substituteProtocolIdentity,
	unappliedIdentity,
} from "../helpers/appliedProtocols"
import { composedParts } from "../helpers/composedIdentity"
import {
	createInferenceContext,
	matchesTypeWithBindings,
	mentionedGenericNames,
} from "../types/algebra"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { type Enrichment } from "./enrichment"
import type { InferredInvocation } from "./invocations"
import { getAllNamespacesInScope } from "./namespacesInScope"
import { conformingBindings } from "./otherApplications"
import { protocolOf } from "./resolvers"

// A Type Parameter that only a bound's Type Arguments name, as `Target` in
// `<Target, Source is Convertible<Target>>`, read off the conformance of the
// bound's binding. Only one application of the Protocol may fit, or the Type
// Parameter stays unbound. See "Protocol parameters" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function withConformanceArguments(
	signature: common.BaseFunction,
	inferred: InferredInvocation,
	enrichment: Enrichment,
): InferredInvocation {
	let written = new Set(
		signature.generics
			.filter((generic) => generic.associatedOf === undefined)
			.map((generic) => generic.name),
	)
	let unbound = new Set(
		inferred.unboundGenerics.filter((name) => written.has(name)),
	)

	if (unbound.size === 0) {
		return inferred
	}

	let bindings: GenericBindings = new Map(inferred.bindings)
	let competing = new Map<string, CompetingConformances>()
	let learnt = true

	// A Type Parameter learnt from one bound may open another's.
	while (learnt) {
		learnt = false

		for (let generic of signature.generics) {
			let found = boundArguments(generic, bindings, unbound, enrichment)

			for (let [name, type] of found.learnt) {
				bindings.set(name, type)
				unbound.delete(name)
				learnt = true
			}

			for (let [name, conformances] of found.competing) {
				competing.set(name, conformances)
			}
		}
	}

	// An associated Type's is left to `withAssociatedTypes`.
	let unboundGenerics = inferred.unboundGenerics.filter(
		(name) => unbound.has(name) || !written.has(name),
	)

	if (unboundGenerics.length === inferred.unboundGenerics.length) {
		if (competing.size > 0) {
			competingByCall.set(inferred.unboundGenerics, competing)
		}

		return inferred
	}

	let substituted: GenericBindings = new Map(bindings)

	for (let name of unboundGenerics) {
		substituted.set(name, { kind: "Error" })
	}

	competingByCall.set(unboundGenerics, competing)

	return {
		...inferred,
		returnType: applyGenericBindings(signature.returnType, substituted),
		unboundGenerics,
		bindings,
	}
}

// The applications of one Protocol a binding conforms to, which tie for an
// unbound Type Parameter.
export type CompetingConformances = {
	binding: common.Type
	applications: Array<string>
}

// For a call's unbound Type Parameters, keyed by the list the call reports,
// the conformances that tied for each.
const competingByCall = new WeakMap<
	Array<string>,
	Map<string, CompetingConformances>
>()

// Carries the ties over to the list a later step rebuilt.
export function keepCompetingConformances(
	from: Array<string>,
	to: Array<string>,
): void {
	let competing = competingByCall.get(from)

	if (competing !== undefined && from !== to) {
		competingByCall.set(to, competing)
	}
}

// The conformances that tied for one Type Parameter a call left unbound, or
// null where none did.
export function competingConformances(
	unboundGenerics: Array<string>,
	name: string,
): CompetingConformances | null {
	return competingByCall.get(unboundGenerics)?.get(name) ?? null
}

// What one bound's binding says of the unbound Type Parameters its Type
// Arguments name. Nothing is learnt where no application, or more than one,
// fits, and a tie is kept for the report.
function boundArguments(
	generic: common.GenericDeclaration,
	bindings: GenericBindings,
	unbound: ReadonlySet<string>,
	enrichment: Enrichment,
): {
	learnt: GenericBindings
	competing: Map<string, CompetingConformances>
} {
	let binding = bindings.get(generic.name)
	let learnt: GenericBindings = new Map()
	let competing = new Map<string, CompetingConformances>()

	if (
		generic.constraint == null ||
		binding === undefined ||
		binding.kind === "Error" ||
		[...mentionedGenericNames(binding)].some((name) => unbound.has(name))
	) {
		return { learnt, competing }
	}

	for (let part of composedParts(generic.constraint) ?? [
		generic.constraint,
	]) {
		let application = applicationOf(part)

		if (
			application === null ||
			!application.typeArguments.some((argument) =>
				[...mentionedGenericNames(argument)].some((name) =>
					unbound.has(name),
				),
			)
		) {
			continue
		}

		let wanted = substituteProtocolIdentity(part, (type) =>
			applyGenericBindings(type, bindings),
		)
		let fits = conformedApplications(
			binding,
			unappliedIdentity(part),
			enrichment,
		).flatMap((candidate) => {
			let found = argumentsFrom(wanted, candidate, unbound)

			return found === null ? [] : [{ candidate, found }]
		})

		if (fits.length > 1) {
			for (let name of fits[0]!.found.keys()) {
				competing.set(name, {
					binding,
					applications: fits.map((fit) => fit.candidate),
				})
			}
		}

		if (fits.length !== 1) {
			continue
		}

		for (let [name, type] of fits[0]!.found) {
			learnt.set(name, type)
		}
	}

	return { learnt, competing }
}

// The bindings that make `wanted` the candidate application, or null where
// it is not.
function argumentsFrom(
	wanted: string,
	candidate: string,
	unbound: ReadonlySet<string>,
): GenericBindings | null {
	let pattern = applicationOf(wanted)
	let found = applicationOf(candidate)

	if (
		pattern === null ||
		found === null ||
		pattern.typeArguments.length !== found.typeArguments.length
	) {
		return null
	}

	let context = createInferenceContext(
		[...unbound].map((name) => ({
			name,
			infer: true,
			defaultType: null,
		})),
	)

	for (let [index, argument] of pattern.typeArguments.entries()) {
		if (
			!matchesTypeWithBindings(
				argument,
				found.typeArguments[index]!,
				context,
			)
		) {
			return null
		}
	}

	return context.bindings
}

// Each application of the Protocol a Type conforms to, the ones a conformance
// implies included. A Type Parameter answers with its bound's.
function conformedApplications(
	type: common.Type,
	base: string,
	enrichment: Enrichment,
): Array<string> {
	let { scope } = enrichment

	let declared =
		type.kind === "GenericUse"
			? (composedParts(type.constraint ?? "") ??
				(type.constraint === undefined ? [] : [type.constraint]))
			: [...getAllNamespacesInScope(enrichment, null).values()].flatMap(
					(namespace) => {
						let bindings =
							namespace.targetType === null
								? null
								: conformingBindings(namespace, type, scope)

						return bindings === null
							? []
							: (namespace.conformsTo ?? []).map((identity) =>
									substituteProtocolIdentity(
										identity,
										(each) =>
											applyGenericBindings(
												each,
												bindings,
											),
									),
								)
					},
				)

	let applications = new Set<string>()

	for (let identity of declared) {
		for (let each of [
			identity,
			...(protocolOf(identity, scope).conformsTo ?? []),
		]) {
			if (unappliedIdentity(each) === base && each !== base) {
				applications.add(each)
			}
		}
	}

	return [...applications]
}
