import type { common, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { spellType } from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { capabilityOf, reportUnknownCapability } from "./capabilities"
import { enrichExpression } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { childScope } from "./scope"
import { spellingIn } from "./spelling"

// `with { http = fake }` on a test or a suite: a capability the host hands in
// for that item instead of its own. See "Capabilities" in DEVELOPMENT.md.

// Each binding's value is read in the Scope the item stands in, so it may name
// the setup above it. A Module need not name the capability itself, since a
// Module it imports may read it.
export function enrichTestHost(
	node: parser.TestHostNode | null,
	enrichment: Enrichment,
): Array<common.typed.TestHostBinding> {
	let { scope } = enrichment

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
			reportUnknownCapability(
				binding.name,
				enrichment.diagnostics,
				"test",
			)

			return []
		}

		let first = seen.get(name)

		if (first !== undefined) {
			enrichment.diagnostics.reportError(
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

		let value = enrichExpression(
			binding.value,
			enrichment.within(valueScope),
			capability.type,
		)

		if (!matchesType(capability.type, value.type)) {
			let reader = spellingIn(scope)

			enrichment.diagnostics.reportError(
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
