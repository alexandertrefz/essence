import type { common, enricher } from "@essence-lang/interfaces"

import {
	applicationOf,
	substituteProtocolIdentity,
	unappliedIdentity,
} from "../helpers/appliedProtocols"
import {
	choiceCarried,
	describeType,
	shownNamespaceName,
	withArticle,
} from "../helpers/describe"
import {
	bindNamespaceTarget,
	coversApartFromTypeArguments,
	phantomMismatchOf,
	phantomParametersOf,
} from "../types/inference"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { flattenUnionMembers, typeMentionsGeneric } from "../types/walks"
import { type Enrichment } from "./enrichment"
import {
	getAllNamespacesInScope,
	namespacesTargeting,
} from "./namespacesInScope"
import { describeProtocol } from "./resolvers"
import {
	choiceBindingIn,
	choiceNameIn,
	foreignChoiceDeclaration,
	unboundForeignChoice,
} from "./spelling"

// The Namespaces whose target covers a receiver, less those a phantom Type
// Argument of it turns away. The memoised answer is shared, so a caller copies
// it before changing it. See "Phantom Type Arguments" in DEVELOPMENT.md.
export function namespacesCovering(
	named: Map<string, common.NamespaceType> | null,
	receiver: common.Type,
	enrichment: Enrichment,
): Map<string, common.NamespaceType> {
	let { scope } = enrichment

	let targeting = namespacesTargeting(
		named ?? getAllNamespacesInScope(enrichment, null),
		receiver,
	)

	if (phantomCarriers(receiver, scope).length === 0) {
		return targeting
	}

	let kept = [...targeting].filter(
		([, namespace]) => phantomMismatch(namespace, receiver, scope) === null,
	)

	return kept.length === targeting.size ? targeting : new Map(kept)
}

// The receiver's Cases whose Choice has a phantom Type Parameter.
function phantomCarriers(
	receiver: common.Type,
	scope: enricher.Scope,
): Array<common.CaseType> {
	return casesOf(receiver).filter(
		(carrier) => phantomParameters(carrier, scope).length > 0,
	)
}

type PhantomMismatch = {
	parameter: common.GenericName
	target: common.Type
	receiver: common.Type
}

// How many targets were bound to compare phantom Type Arguments. A spec holds
// a Choice without phantom Type Parameters to none, without a clock.
export const phantomTargetChecks = { count: 0 }

// The first phantom Type Argument of a receiver's Case that the target does
// not take, or null. A Union target is read whole or by the member covering
// the receiver, as the lookup reads it.
function phantomMismatch(
	namespace: common.NamespaceType,
	receiver: common.Type,
	scope: enricher.Scope,
): PhantomMismatch | null {
	if (phantomCarriers(receiver, scope).length === 0) {
		return null
	}

	phantomTargetChecks.count += 1

	let target = namespace.targetType
	let members = target?.kind === "Union" ? target.types : []
	let positions = (carrier: common.CaseType) =>
		phantomParameters(carrier, scope).map(([index]) => index)

	for (let targetType of [target, ...members]) {
		let pattern =
			targetType === null
				? null
				: { targetType, generics: namespace.generics }

		if (
			pattern === null ||
			bindNamespaceTarget(pattern, receiver) === null
		) {
			continue
		}

		let mismatch = phantomMismatchOf(pattern, receiver, positions)
		let parameter =
			mismatch === null
				? undefined
				: phantomParameters(mismatch.carrier, scope).find(
						([index]) => index === mismatch.index,
					)?.[1]

		return mismatch === null || parameter === undefined
			? null
			: { parameter, target: mismatch.target, receiver: mismatch.actual }
	}

	return null
}

function casesOf(type: common.Type): Array<common.CaseType> {
	let members = type.kind === "Union" ? flattenUnionMembers(type) : [type]

	return members.filter(
		(member): member is common.CaseType =>
			member.kind === "Case" && member.typeArguments !== undefined,
	)
}

// Remembered per Case, whose declaration never changes.
const phantomParametersOfCase = new WeakMap<
	common.CaseType,
	Array<[number, common.GenericName]>
>()

// The positions and names of the Type Parameters of a Case's Choice that no
// payload of any of its Cases names. Read off the Choice's declaration, here
// or in its own Module. Empty where none is found.
function phantomParameters(
	carrier: common.CaseType,
	scope: enricher.Scope,
): Array<[number, common.GenericName]> {
	let known = phantomParametersOfCase.get(carrier)

	if (known !== undefined) {
		return known
	}

	let foreign = unboundForeignChoice(carrier, scope)
	let declared =
		foreign === null
			? (choiceBindingIn(carrier.choice, scope)?.type ?? null)
			: foreignChoiceDeclaration(foreign, scope)
	let remembered = declared === null ? null : phantomParametersOf(declared)

	if (remembered === null) {
		return []
	}

	phantomParametersOfCase.set(carrier, remembered)

	return remembered
}

// A Note for each Namespace in scope that declares the Method for another
// application of a receiver's Choice, the first receiver it turns away read.
// Its target covers the payloads, and only the Type Arguments turn it away.
// See "Namespace targets" in packages/compiler/src/types/DEVELOPMENT.md.
export function otherApplicationNotes(
	methodName: string,
	receivers: Array<common.Type>,
	enrichment: Enrichment,
): Array<string> {
	let namespaces = getAllNamespacesInScope(enrichment, null)
	let targeting = receivers.map((receiver) =>
		namespacesTargeting(namespaces, receiver),
	)

	return [...namespaces].flatMap(([name, namespace]) => {
		if (!Object.hasOwn(namespace.methods, methodName)) {
			return []
		}

		for (let [index, receiver] of receivers.entries()) {
			let notes = turnedAwayNotes(
				`'${shownNamespaceName(name, namespace)}' declares '${methodName}'`,
				namespace,
				receiver,
				targeting[index]!.has(name),
				enrichment.scope,
			)

			if (notes.length > 0) {
				return notes
			}
		}

		return []
	})
}

// A conformance's target bound from a Type, as a `::` call reads it. Null
// where it does not cover the Type, a phantom Type Argument included.
export function conformingBindings(
	namespace: common.NamespaceType,
	type: common.Type,
	scope: enricher.Scope,
): GenericBindings | null {
	let bindings = bindNamespaceTarget(namespace, type)

	return bindings === null || phantomMismatch(namespace, type, scope) === null
		? bindings
		: null
}

// The Notes `otherApplicationNotes` gives, for each Namespace in scope that
// declares a Protocol for another application of the Type's Choice.
export function otherConformerNotes(
	protocolName: string,
	type: common.Type,
	enrichment: Enrichment,
): Array<string> {
	let { scope } = enrichment

	return [...getAllNamespacesInScope(enrichment, null)].flatMap(
		([name, namespace]) =>
			namespace.conformsTo?.includes(protocolName) === true
				? turnedAwayNotes(
						`'${shownNamespaceName(name, namespace)}' conforms to '${describeProtocol(protocolName, scope)}'`,
						namespace,
						type,
						bindNamespaceTarget(namespace, type) !== null,
						scope,
					)
				: [],
	)
}

// For an applied Protocol, the Namespaces that make the Type conform to
// another application of it, as `Convertible<Fahrenheit>` is to one asking
// for `Convertible<Kelvin>`.
export function otherProtocolApplicationNotes(
	protocolName: string,
	type: common.Type,
	enrichment: Enrichment,
): Array<string> {
	let { scope } = enrichment

	if (applicationOf(protocolName) === null) {
		return []
	}

	let base = unappliedIdentity(protocolName)

	return [...getAllNamespacesInScope(enrichment, null)].flatMap(
		([name, namespace]) => {
			let declared = (namespace.conformsTo ?? []).filter(
				(identity) => unappliedIdentity(identity) === base,
			)
			let bindings =
				declared.length === 0 || namespace.targetType === null
					? null
					: conformingBindings(namespace, type, scope)

			if (bindings === null) {
				return []
			}

			return declared.flatMap((identity) => {
				let applied = substituteProtocolIdentity(identity, (each) =>
					applyGenericBindings(each, bindings),
				)

				return applied === protocolName
					? []
					: [
							`'${shownNamespaceName(name, namespace)}' makes ${describeType(type)} conform to '${describeProtocol(applied, scope)}', which is another application of '${describeProtocol(base, scope)}'.`,
						]
			})
		},
	)
}

// Why a Namespace whose target covers the receiver's payloads is turned away.
// `covers` says whether its target covers the receiver as the lookup reads it.
function turnedAwayNotes(
	lead: string,
	namespace: common.NamespaceType,
	receiver: common.Type,
	covers: boolean,
	scope: enricher.Scope,
): Array<string> {
	let choice = choiceCarried(receiver)

	if (choice === null || namespace.targetType === null) {
		return []
	}

	let declares = `${lead} for ${describeType(namespace.targetType)}`
	let phantom = covers ? phantomMismatch(namespace, receiver, scope) : null

	if (phantom !== null) {
		return [
			`${declares}, which takes ${describeType(phantom.target)} for '${phantom.parameter}' where this value has ${describeType(phantom.receiver)}, and no payload carries '${phantom.parameter}'.`,
		]
	}

	if (covers || !coversApartFromTypeArguments(namespace, receiver)) {
		return []
	}

	// A target with Type Parameters stands for many applications, none of
	// them the receiver's.
	let generic = namespace.generics.some((parameter) =>
		typeMentionsGeneric(namespace.targetType!, parameter.name),
	)

	return [
		generic
			? `${declares}, which ${withArticle(describeType(receiver))} is not.`
			: `${declares}, another application of '${choiceNameIn(choice, scope)}'.`,
	]
}
