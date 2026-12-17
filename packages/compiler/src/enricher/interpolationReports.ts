import type { common, enricher } from "@essence-lang/interfaces"

import {
	collectDiagnostics,
	primary,
	reportWarning,
	secondary,
} from "../diagnostics/index"
import { describeType, unwaitedWorkReport } from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { typeParameterBoundReport } from "./conformanceChecks"
import { solveConformance } from "./conformanceSolving"
import { bodyCanWait, completionBarrierIn } from "./scope"

// What a String Interpolation's hole is told about the value it holds.

// What a hole that can not print its value is told. A Future or a Started is a
// forgotten `complete`, and a Type Parameter a missing bound. Anything else,
// such as an Optional, is told to match it apart first.
export function interpolationAnswer(
	type: common.Type,
	scope: enricher.Scope,
): {
	notes: Array<string>
	helps: Array<string>
	data?: common.DiagnosticData
} {
	let erased = eraseRefinements(type)
	let waiting = unwaitedWorkReport(
		erased,
		bodyCanWait(scope),
		completionBarrierIn(scope),
	)

	if (waiting !== null) {
		return waiting
	}

	if (erased.kind === "GenericUse") {
		// The bound it already carries goes with the question, since a second
		// bound is the one-bound rule.
		let bound = typeParameterBoundReport(
			erased.name,
			"Printable",
			scope,
			erased.constraint ?? null,
		)

		return { notes: bound.notes, helps: bound.helps }
	}

	return {
		notes: [],
		helps: [
			"Interpolate only Printable values; match an Optional or a Union apart first and interpolate each Case.",
		],
	}
}

// A hole already renders its value through the `Printable` receiver's
// `toString`. The call is kept when it takes an Argument, answers no String, or
// has a receiver that is not itself Printable.
export function reportRedundantInterpolatedToString(
	expression: common.typed.ExpressionNode,
	scope: enricher.Scope,
): void {
	if (
		expression.nodeType !== "MethodInvocation" ||
		expression.member.name !== "toString" ||
		expression.arguments.length > 0 ||
		expression.type.kind !== "String"
	) {
		return
	}

	// Solved silently: an ambiguous conformance is the receiver's Diagnostic,
	// not the hole's.
	let { result: receiver } = collectDiagnostics(() =>
		solveConformance(
			expression.base.type,
			"Printable",
			scope,
			expression.base.position,
		),
	)

	if (!receiver.ok) {
		return
	}

	// The span runs from the end of the receiver to the end of the Invocation.
	// The greyed range is then exactly what deleting the call removes.
	let callPosition = {
		start: expression.base.position.end,
		end: expression.position.end,
	}

	reportWarning(
		"A String Interpolation calls 'toString' on its own",
		callPosition,
		{
			code: "redundant-interpolation-to-string",
			labels: [
				primary(callPosition, "this call is redundant"),
				secondary(
					expression.base.position,
					`this is ${describeType(expression.base.type)}, which is Printable`,
				),
			],
			notes: [
				"A hole renders its value through its 'Printable' conformance — the same Method this call names.",
			],
			helps: [
				"Drop the '::toString()' and interpolate the value itself.",
			],
			tags: ["unnecessary"],
		},
	)
}
