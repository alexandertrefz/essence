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
