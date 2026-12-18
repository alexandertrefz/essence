import type { enricher } from "@essence-lang/interfaces"

// The table of a Scope that a declaration binds its name in.
export type ScopeTable = "type" | "protocol" | "value"

// Resolves the pending declaration of a name, if the hoist holds one.
export type DeclarationDemand = (table: ScopeTable, name: string) => void

// The hoist's demand for each Scope it hoists into, while its rounds run. See
// "Declarations on demand" in DEVELOPMENT.md.
const demands = new WeakMap<enricher.Scope, DeclarationDemand>()

export function scopeTable(
	scope: enricher.Scope,
	table: ScopeTable,
): Record<string, unknown> {
	switch (table) {
		case "type":
			return scope.types
		case "protocol":
			return scope.protocols
		case "value":
			return scope.members
	}
}

// Whether the Scope's own table binds the name. A miss first asks the hoist,
// which resolves a pending declaration of the name there and then.
export function bindsName(
	scope: enricher.Scope,
	table: ScopeTable,
	name: string,
): boolean {
	if (Object.hasOwn(scopeTable(scope, table), name)) {
		return true
	}

	let demand = demands.get(scope)

	if (demand === undefined) {
		return false
	}

	demand(table, name)

	return Object.hasOwn(scopeTable(scope, table), name)
}

// Runs the work with each Scope's demand installed. A hoist may run inside
// another, so whatever an enclosing one installed is put back afterwards.
export function withDeclarationDemands<Result>(
	installed: ReadonlyMap<enricher.Scope, DeclarationDemand>,
	work: () => Result,
): Result {
	let enclosing = new Map(
		[...installed.keys()].map((scope) => [scope, demands.get(scope)]),
	)

	for (let [scope, demand] of installed) {
		demands.set(scope, demand)
	}

	try {
		return work()
	} finally {
		for (let [scope, demand] of enclosing) {
			if (demand === undefined) {
				demands.delete(scope)
			} else {
				demands.set(scope, demand)
			}
		}
	}
}
