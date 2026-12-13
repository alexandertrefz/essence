import type { common } from "@essence-lang/interfaces"

import { loadStdlib } from "../stdlib/load"

// What exists before the first line of a Program. The enricher's top-level
// Scope and the language server's builtin listings both read these accessors.
// The standard library declares the names, and `stdlib/order.ts` states their
// order.
// Accessors, because `loadStdlib` reads the tables from Essence source on
// first use and hands back the same object after that.
export function builtinMembers(): Record<string, common.Type> {
	return loadStdlib().members
}

export function builtinTypes(): Record<string, common.Type> {
	return loadStdlib().types
}

export function builtinProtocols(): Record<string, common.ProtocolType> {
	return loadStdlib().protocols
}

export function builtinNamespaces(): Array<common.NamespaceType> {
	return loadStdlib().namespaces
}

export function builtinConformances(): Array<common.NamespaceType> {
	return loadStdlib().conformances
}

let libraryNamesCache = new WeakMap<object, LibraryNames>()

type LibraryNames = {
	members: Record<string, common.Type>
	types: Record<string, common.Type>
	protocols: Record<string, common.ProtocolType>
}

// The builtins and every name a library Module exports, which a library
// source compiled alone starts from.
export function libraryNames(): LibraryNames {
	let stdlib = loadStdlib()
	let found = libraryNamesCache.get(stdlib)

	if (found === undefined) {
		let surfaces = Object.values(stdlib.libraryModules).map(
			(module) => module.surface,
		)

		found = {
			members: Object.assign(
				{},
				stdlib.members,
				...surfaces.map((surface) => surface.values),
			),
			types: Object.assign(
				{},
				stdlib.types,
				...surfaces.map((surface) => surface.types),
			),
			protocols: Object.assign(
				{},
				stdlib.protocols,
				...surfaces.map((surface) => surface.protocols),
			),
		}
		libraryNamesCache.set(stdlib, found)
	}

	return found
}
