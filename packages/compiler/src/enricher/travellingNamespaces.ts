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

// A library Type's conformance, where no name the Program binds reaches it.
// It keeps its own name, which calls into the library are emitted through,
// and is listed under one no source can spell. Only the Methods its
// Protocols require travel, as with a Module's.
export function addLibraryConformances(
	library: ReadonlyArray<common.NamespaceType>,
	result: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): void {
	let bound = new Set<Array<string>>()

	for (let namespace of result.values()) {
		if (namespace.conformsTo !== undefined) {
			bound.add(namespace.conformsTo)
		}
	}

	for (let namespace of library) {
		if (
			namespace.conformsTo === undefined ||
			bound.has(namespace.conformsTo)
		) {
			continue
		}

		let granted = grantedMethodNames(namespace, scope)

		result.set(`${libraryConformancePrefix}${namespace.name}`, {
			...namespace,
			properties: {},
			methods: Object.fromEntries(
				Object.entries(namespace.methods).filter(([name]) =>
					granted.has(name),
				),
			),
			libraryConformance: true,
		})
	}
}

// No Essence name holds `$`, so no source can spell or shadow this one.
export const libraryConformancePrefix = "$library_"

// The key a capability's Namespace is listed under, where `from host { … }`
// binds it. See "Capabilities" in DEVELOPMENT.md.
export const hostNamespacePrefix = "$host_"

// A capability's Namespace a Module also imports by name is listed once, under
// the imported name. Both copies share the library's `methods`.
export function dropImportedHostNamespaces(
	result: Map<string, common.NamespaceType>,
): void {
	let named = new Set<object>()

	for (let [key, namespace] of result) {
		if (!key.startsWith(hostNamespacePrefix)) {
			named.add(namespace.methods)
		}
	}

	for (let [key, namespace] of result) {
		if (
			key.startsWith(hostNamespacePrefix) &&
			named.has(namespace.methods)
		) {
			result.delete(key)
		}
	}
}

// The name a call or witness through a Scope's Namespace is emitted with. A
// library conformance is listed under a hidden key but emitted by its own name.
export function emittedNamespaceName(
	key: string,
	namespace: common.NamespaceType,
): string {
	return namespace.libraryConformance === true ? namespace.name : key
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
