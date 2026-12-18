import type { common } from "@essence-lang/interfaces"

export {
	buildDiagnostic,
	internalError,
	traceOf,
	placelessDiagnostic,
	primary,
	recordedValue,
	secondary,
} from "./build"
export { Diagnostics } from "./collector"

// Whether a function that may refuse what it reads reports the refusal. A
// caller that only asks, such as a hoist or a probe, stays silent, so each
// refusal is reported once.
export type Reporting = "report" | "silent"

export function containsErrors(
	diagnostics: ReadonlyArray<common.Diagnostic>,
): boolean {
	return diagnostics.some((diagnostic) => diagnostic.severity === "error")
}

// Orders a report by line rather than by the stage that found each
// Diagnostic. The sort is stable, so on a shared Position the earlier stage,
// which explains the later, stays first. A placeless Diagnostic has no line
// and goes first.
export function inSourceOrder(
	diagnostics: ReadonlyArray<common.Diagnostic>,
): Array<common.Diagnostic> {
	return diagnostics
		.map((diagnostic, index) => ({ diagnostic, index }))
		.sort((left, right) => {
			let here = left.diagnostic.position
			let there = right.diagnostic.position

			if (here === null || there === null) {
				return here === there
					? left.index - right.index
					: here === null
						? -1
						: 1
			}

			return (
				here.start.line - there.start.line ||
				here.start.column - there.start.column ||
				left.index - right.index
			)
		})
		.map(({ diagnostic }) => diagnostic)
}
