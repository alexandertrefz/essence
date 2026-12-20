import type { BundleMap, GeneratedPosition } from "./maps"
import type { Script } from "./scripts"

// Where a breakpoint of the client goes in one script. DAP replaces a source's
// breakpoints per request; the session removes the old ones.

type PlannedBreakpoint =
	| {
			// The `.es` line the debugger stops on. A breakpoint on a blank line
			// slides to the next statement, and reporting that moves the client's
			// dot.
			line: number
			generated: GeneratedPosition
	  }
	| { problem: string }

export function planBreakpoint(
	map: BundleMap,
	source: string,
	line: number,
): PlannedBreakpoint {
	let generated = map.generatedPositionFor(source, line)

	if (generated === null) {
		return { problem: "no statement maps to this line" }
	}

	// The generated position is mapped back, so the line is the one execution
	// pauses on.
	return {
		line: map.originalPositionFor(generated)?.line ?? line,
		generated,
	}
}

// The last statement of a line that starts at a column or before it, or else
// the line's first.
export function statementAt(
	{ bundle }: Script,
	source: string,
	line: number,
	column: number,
): GeneratedPosition | null {
	let statements = bundle?.statementsIn(source, line, line) ?? []
	let statement =
		statements.findLast(({ original }) => original.column < column) ??
		statements[0]

	return statement?.generated ?? null
}
