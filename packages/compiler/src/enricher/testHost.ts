import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError, secondary } from "../diagnostics/index"
import { spellType } from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { capabilityOf, reportUnknownCapability } from "./capabilities"
import { enrichExpression } from "./enrichers"
import { childScope } from "./scope"
import { spellingIn } from "./spelling"

// `with { http = fake }` on a test or a suite: a capability the host hands in
// for that item instead of its own. See "Capabilities" in DEVELOPMENT.md.

// Each binding's value is read in the Scope the item stands in, so it may name
// the setup above it. A Module need not name the capability itself, since a
// Module it imports may read it.
export function enrichTestHost(
	node: parser.TestHostNode | null,
	scope: enricher.Scope,
): Array<common.typed.TestHostBinding> {
	if (node === null) {
		return []
	}

	let valueScope = childScope(scope, {
		completing: null,
		completingBarrier: "test-host",
	})
	let seen = new Map<string, common.Position>()

	return node.bindings.flatMap((binding) => {
		let name = binding.name.content
		let capability = capabilityOf(name, scope)

		if (capability === null) {
			reportUnknownCapability(binding.name, "test")

			return []
		}

		let first = seen.get(name)

		if (first !== undefined) {
			reportError(
				`Member '${name}' is already defined`,
				binding.name.position,
				{
					code: "duplicate-member",
					labels: [
						primary(
							binding.name.position,
							"defined a second time here",
						),
						secondary(first, "first defined here"),
					],
					helps: [`Remove the second '${name}'.`],
				},
			)

			return []
		}

		seen.set(name, binding.name.position)

		let value = enrichExpression(binding.value, valueScope, capability.type)

		if (!matchesType(capability.type, value.type)) {
			let reader = spellingIn(scope)

			reportError(
				`This value does not fit '${name}'`,
				binding.value.position,
				{
					code: "assignment-type-mismatch",
					labels: [
						primary(
							binding.value.position,
							`this is ${spellType(value.type, reader)}`,
						),
						secondary(
							binding.name.position,
							`the host's '${name}' is ${spellType(capability.type, reader)}`,
						),
					],
				},
			)
		}

		return [{ name, value, position: binding.position }]
	})
}
