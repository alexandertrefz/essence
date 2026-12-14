import type { common, parser } from "@essence-lang/interfaces"

import { primary, reportError, secondary } from "../diagnostics/index"
import { joinBoundNames } from "../helpers/describe"
import { spellWrittenBound } from "../helpers/spellWritten"

// The Help that moves a refused Namespace bound onto the conformances it
// declares, each clause spelled whole. A clause that has a `where` already
// takes the bound as one more condition. One that binds the Type Parameter to
// another Protocol takes no second bound. So that conformance moves to a
// Namespace of its own, as `nonconforming-namespace` asks.
export function conformanceBoundHelps(
	node: parser.NamespaceDefinitionStatementNode,
	parameter: string,
	protocolName: string,
): Array<string> {
	let condition = `${parameter} is ${protocolName}`
	let clauses: Array<string> = []
	let moved: Array<string> = []

	for (let clause of node.conformsTo) {
		let protocol = clause.protocol.content
		let written = clause.conditions.map(
			(each) => `${each.generic.content} is ${each.protocol.content}`,
		)
		let carried = clause.conditions.find(
			(each) => each.generic.content === parameter,
		)?.protocol.content

		if (carried !== undefined && carried !== protocolName) {
			moved.push(
				`A Method that fulfils '${protocol}' can carry no bound of its own, and '${parameter}' already carries '${carried}' on that conformance, which takes one bound per Type Parameter — declare 'is ${protocol} where ${condition}' on a Namespace of its own.`,
			)
		} else {
			clauses.push(
				`'is ${protocol} where ${(carried === undefined ? [...written, condition] : written).join(", ")}'`,
			)
		}
	}

	let bounded =
		clauses.length === 0
			? []
			: clauses.length === 1 && moved.length === 0
				? [
						`A Method that fulfils '${node.conformsTo[0]?.protocol.content}' can carry no bound of its own, so bound it on the conformance instead: ${clauses[0]}.`,
					]
				: [
						`A Method that fulfils a requirement can carry no bound of its own, so bound it on each conformance whose Methods need it: ${clauses.join(", ")}.`,
					]

	return [...bounded, ...moved]
}

// One `<…>` naming a Type Parameter twice. Readers key a Generic list by name
// and the last writing wins, so `<Item is Comparable, Item is Printable>` would
// drop a bound silently. Checked here, not in the Parser, so the formatter
// still handles the file. A Method's list is checked as written.
export function refuseDuplicateTypeParameters(
	generics: Array<parser.GenericDeclarationNode>,
): void {
	if (generics.length < 2) {
		return
	}

	let first = new Map<string, parser.GenericDeclarationNode>()

	for (let entry of generics) {
		let name = entry.name.content
		let seen = first.get(name)

		if (seen === undefined) {
			first.set(name, entry)

			continue
		}

		// Two bounds on one Parameter are written in one declaration.
		let carried = boundsOf(seen)
		let wanted = boundsOf(entry)
		let bothBounded = carried !== null && wanted !== null

		reportError(
			`Type Parameter '${name}' is declared twice`,
			entry.position,
			{
				code: "duplicate-type-parameter",
				labels: [
					primary(
						entry.position,
						bothBounded
							? "this bound replaces the one above"
							: "declared a second time here",
					),
					secondary(seen.position, "first declared here"),
				],
				notes: bothBounded
					? [
							`The second declaration of '${name}' replaces the first, so only '${wanted}' would hold.`,
						]
					: [],
				helps: bothBounded
					? [
							`Bound it once by both: write '<${name} is ${carried}, is ${wanted}>'.`,
						]
					: [
							`Remove the second '${name}', or give it a name of its own.`,
						],
			},
		)
	}
}

// A declaration's bounds as written, or `null` for none.
function boundsOf(entry: parser.GenericDeclarationNode): string | null {
	return entry.bounds.length === 0
		? null
		: joinBoundNames(entry.bounds.map(spellWrittenBound))
}

// The Namespace Type Parameters whose bound the reader wrote, which is always
// refused. A bound the target Type implies sits in the same field, so the
// written ones are marked apart.
let refusedBounds = new WeakSet<common.GenericDeclaration>()

// A Namespace's Type Parameters, each with the bound the reader wrote or else
// the one its target Type implies. See `impliedTargetBounds`.
export function boundNamespaceGenerics(
	generics: Array<common.GenericDeclaration>,
	impliedBounds: Map<string, string>,
): Array<common.GenericDeclaration> {
	return generics.map((generic) => {
		let constraint = generic.constraint ?? impliedBounds.get(generic.name)

		if (constraint == null) {
			return generic
		}

		let bounded = { ...generic, constraint }

		if (generic.constraint != null) {
			refusedBounds.add(bounded)
		}

		return bounded
	})
}

// A refused bound's Help asks for the same bound as a `where`. Each conformance
// assumes it, so a Method that needs it is not reported again. A `where` on
// that Type Parameter wins. An implied bound is never assumed, since nothing
// refused it.
export function assumeRefusedBounds(
	generics: Array<common.GenericDeclaration>,
	assumptions: Map<string, string>,
): void {
	for (let generic of generics) {
		if (
			refusedBounds.has(generic) &&
			generic.constraint != null &&
			!assumptions.has(generic.name)
		) {
			assumptions.set(generic.name, generic.constraint)
		}
	}
}

// A Namespace's `where` conditions for one Protocol, with each refused bound
// as one more where no `where` names its Type Parameter. A use site solves a
// refused bound as the `where` its Help asks for. So a binding it does not
// hold for is still refused there.
export function conformanceConditionsOf(
	namespace: common.NamespaceType,
	protocolName: string,
): Array<{ generic: string; protocol: string }> {
	let written = namespace.conformanceConditions?.[protocolName] ?? []
	let refused = namespace.generics.flatMap((generic) =>
		refusedBounds.has(generic) &&
		generic.constraint != null &&
		!written.some((condition) => condition.generic === generic.name)
			? [{ generic: generic.name, protocol: generic.constraint }]
			: [],
	)

	return orderConditions([...written, ...refused], namespace.generics)
}

// INVARIANT: `where` conditions are ordered by the Namespace's Type Parameter
// declaration order, the order the simplifier emits the hidden conformance
// Parameters in.
export function orderConditions(
	conditions: Array<{ generic: string; protocol: string }>,
	generics: Array<common.GenericDeclaration>,
): Array<{ generic: string; protocol: string }> {
	let order = generics.map((generic) => generic.name)

	return [...conditions].sort(
		(a, b) => order.indexOf(a.generic) - order.indexOf(b.generic),
	)
}

// The conditions a conformance holds under, in the order they were assumed.
export function conditionsOf(
	assumptions: Map<string, string>,
): Array<{ generic: string; protocol: string }> {
	return [...assumptions].map(([generic, protocol]) => ({
		generic,
		protocol,
	}))
}
