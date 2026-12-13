import type { common, enricher } from "@essence-lang/interfaces"

import { knownProtocol } from "./resolvers"

// A copy of each conformance the Module sees with no import, after its own
// names. One it binds by name too is left out, since both share a `conformsTo`.
// See "Travelling conformances" in packages/compiler/src/modules/DEVELOPMENT.md.
export function addTravellingNamespaces(
	travelling: ReadonlyArray<enricher.TravellingNamespace>,
	result: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): void {
	let bound = new Set<Array<string>>()

	for (let namespace of result.values()) {
		if (namespace.conformsTo !== undefined) {
			bound.add(namespace.conformsTo)
		}
	}

	for (let entry of travelling) {
		let conformsTo = entry.namespace?.conformsTo

		if (
			entry.namespace === null ||
			conformsTo === undefined ||
			conformsTo.length === 0 ||
			bound.has(conformsTo)
		) {
			continue
		}

		result.set(entry.name, travellingCopy(entry, entry.namespace, scope))
	}
}

// The Protocols the conformances reach, the ones they extend included. A
// conformance carries its Protocol's provided Methods where no name binds it.
export function protocolsConformedBy(
	conformances: Iterable<common.NamespaceType>,
	scope: enricher.Scope,
): Array<common.ProtocolType> {
	let reached: Array<common.ProtocolType> = []

	for (let namespace of conformances) {
		for (let identity of namespace.conformsTo ?? []) {
			let protocol = knownProtocol(identity, scope)

			if (protocol === null) {
				continue
			}

			reached.push(protocol)

			for (let ancestor of protocol.conformsTo ?? []) {
				let known = knownProtocol(ancestor, scope)

				if (known !== null) {
					reached.push(known)
				}
			}
		}
	}

	return reached
}

// The Methods of a Namespace its conformances require, which travel with it.
// A plain Method stays behind, since it needs an import.
export function grantedMethodNames(
	namespace: common.NamespaceType,
	scope: enricher.Scope,
): Set<string> {
	return new Set(
		(namespace.conformsTo ?? []).flatMap((identity) =>
			Object.keys(knownProtocol(identity, scope)?.methods ?? {}),
		),
	)
}

// The Namespace as its conformances show it: their Methods, read through to
// the Namespace, which the in-order pass still writes into.
function travellingCopy(
	entry: enricher.TravellingNamespace,
	namespace: common.NamespaceType,
	scope: enricher.Scope,
): common.NamespaceType {
	let granted = grantedMethodNames(namespace, scope)
	let methods: Record<string, common.MethodType> = {}

	for (let name of Object.keys(namespace.methods)) {
		if (granted.has(name)) {
			Object.defineProperty(methods, name, {
				enumerable: true,
				configurable: true,
				get: () => namespace.methods[name],
				set: (method: common.MethodType) => {
					namespace.methods[name] = method
				},
			})
		}
	}

	return {
		...namespace,
		name: entry.name,
		declaredName: entry.declaredName,
		properties: {},
		methods,
		travelsFrom: entry.modulePath,
	}
}
