import type { parser } from "@essence-lang/interfaces"

import { admittedTypeOf } from "../helpers/predicateEval"
import {
	holdsFunctionRefusedAsValue,
	measuredValue,
	refusedFunctionsAsHoles,
	typeContainsError,
} from "../types/walks"
import { needsContext } from "./contextualParameters"
import { type Enrichment } from "./enrichment"
import type { ArgumentTyper } from "./invocations"
import { recordDecidedArgument } from "./probes"
import { underRefusedCall } from "./refusedCalls"

// The typer with each Function refused as a value read as a hole, or null where
// no Argument holds one. A refused call is then measured around such a
// Function, as the validator measures a value. See "Holes" in
// packages/compiler/src/validator/DEVELOPMENT.md.
export function typerAroundRefusedFunctions(
	args: Array<parser.ArgumentNode>,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): ArgumentTyper | null {
	// Every Argument is read here, where its Diagnostics are reported, since a
	// probe matching around the holes discards them. A Function literal is left
	// untyped, since typing one away from its Parameter would report it.
	let read = args
		.filter((argument) => argument.value.nodeType !== "FunctionValue")
		.map((argument) =>
			typer.enrichedArgumentValue(argument.value, enrichment),
		)

	if (!read.some((value) => holdsFunctionRefusedAsValue(value.type))) {
		return null
	}

	return {
		...typer,
		getType(value, expectedType, enrichment, bindings, declaredType) {
			let type = typer.getType(
				value,
				expectedType,
				enrichment,
				bindings,
				declaredType,
			)

			if (
				value.nodeType === "FunctionValue" ||
				!holdsFunctionRefusedAsValue(type)
			) {
				return type
			}

			// `[Integer.add]` still proves a `NonEmptyList` has an item.
			let measured = measuredValue(
				typer.enrichedArgumentValue(value, enrichment),
			)

			return (
				admittedTypeOf(expectedType, measured, enrichment.widening) ??
				refusedFunctionsAsHoles(type)
			)
		},
		enrichedArgumentValue: (value, enrichment) =>
			measuredValue(typer.enrichedArgumentValue(value, enrichment)),
	}
}

// Whether a written Argument holds a Function refused as a value and no other
// Error, read before any hole is made. A Function literal is never read away
// from its Parameter.
export function holdsOnlyHoles(
	argument: parser.ArgumentNode | undefined,
	typer: ArgumentTyper,
	enrichment: Enrichment,
): boolean {
	if (argument === undefined || argument.value.nodeType === "FunctionValue") {
		return false
	}

	let type = typer.enrichedArgumentValue(argument.value, enrichment).type

	return holdsFunctionRefusedAsValue(type) && !typeContainsError(type)
}

// An Argument at a Parameter whose Type is an Error stands in a refused place,
// as a refused call's Argument does. See "Arguments at a refused Parameter" in
// DEVELOPMENT.md.
export function typerRefusingErrorPlaces(typer: ArgumentTyper): ArgumentTyper {
	let refused = new Set<parser.ExpressionNode>()

	return {
		...typer,
		getType(value, expectedType, enrichment, bindings, declaredType) {
			if (expectedType.kind !== "Error" || !readsItsPlace(value)) {
				return typer.getType(
					value,
					expectedType,
					enrichment,
					bindings,
					declaredType,
				)
			}

			// Kept only for the candidate the call commits.
			recordDecidedArgument(() => refused.add(value))

			return underRefusedCall(() =>
				typer.getType(
					value,
					expectedType,
					enrichment,
					bindings,
					declaredType,
				),
			)
		},
		enrichArgumentNode(argument, enrichment, position) {
			return refused.has(argument.value)
				? underRefusedCall(() =>
						typer.enrichArgumentNode(
							argument,
							enrichment,
							position,
						),
					)
				: typer.enrichArgumentNode(argument, enrichment, position)
		},
	}
}

// Whether an Argument is read again for each candidate, under the Parameter it
// stands at. Any other Argument is typed once, whatever the candidate.
function readsItsPlace(value: parser.ExpressionNode): boolean {
	return (
		value.nodeType === "CaseValue" ||
		value.nodeType === "MemberPath" ||
		(value.nodeType === "FunctionValue" && needsContext(value.value))
	)
}
