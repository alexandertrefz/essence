import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { childScope } from "./scope"

// `printed` in a test's body: what the test has printed so far, as a String.
// Only a test's body binds it, and a name the Module declares itself wins.
// See "What a test printed" in DEVELOPMENT.md.

export const printedName = "printed"

// Why a test records nothing for `printed` to read, or null where it does.
export type PrintedRefusal = "benchmark" | "terminal" | null

// The Scope a test's body is read in. It binds `printed` unless a name the
// Module declares already answers to it.
export function printingScope(
	bodyScope: enricher.Scope,
	refused: PrintedRefusal,
): enricher.Scope {
	for (
		let outer: enricher.Scope | null = bodyScope;
		outer !== null;
		outer = outer.parent
	) {
		if (outer.members[printedName] != null) {
			return bodyScope
		}
	}

	let scope = childScope(bodyScope, { printed: { refused } })

	scope.members[printedName] = { kind: "String" }
	scope.constants.add(printedName)

	return scope
}

// Why the test refuses `printed`. A benchmark records nothing while it
// times its body, and a terminal handed in takes the output elsewhere.
export function printedRefusal(
	node: parser.TestNode,
	terminalHanded: boolean,
): PrintedRefusal {
	if (node.form === "benchmark") {
		return "benchmark"
	}

	return terminalHanded || handsTerminal(node.host) ? "terminal" : null
}

export function handsTerminal(host: parser.TestHostNode | null): boolean {
	return (
		host?.bindings.some((binding) => binding.name.content === "terminal") ??
		false
	)
}

// What a read of `printed` marks its Identifier with. A refused read is
// reported here and keeps its String Type, so nothing after it cascades.
export function printedRead(
	node: parser.IdentifierNode,
	declaringScope: enricher.Scope | null,
	diagnostics: Diagnostics,
): { printed?: true } {
	let printed = declaringScope?.printed

	if (node.content !== printedName || printed === undefined) {
		return {}
	}

	if (printed.refused !== null) {
		reportMisplacedPrinted(node.position, printed.refused, diagnostics)
	}

	return { printed: true }
}

function reportMisplacedPrinted(
	position: common.Position,
	refused: "benchmark" | "terminal",
	diagnostics: Diagnostics,
): void {
	if (refused === "benchmark") {
		diagnostics.reportError("A benchmark has no 'printed'", position, {
			code: "misplaced-printed",
			labels: [primary(position, "nothing is recorded for this")],
			notes: [
				"A benchmark runs its body many times and records none of what it prints, so there is nothing to read.",
			],
			helps: ["Read 'printed' in a 'test' that runs the same body."],
		})

		return
	}

	diagnostics.reportError(
		"This test hands in its own terminal, so 'printed' reads nothing",
		position,
		{
			code: "misplaced-printed",
			labels: [primary(position, "nothing is recorded for this")],
			notes: [
				"'printed' is what the test's recording terminal took. A terminal handed in with 'with' takes the output instead.",
			],
			helps: ["Leave 'terminal' out of the 'with' to read 'printed'."],
		},
	)
}
