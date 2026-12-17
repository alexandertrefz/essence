import type { common } from "@essence-lang/interfaces"

import {
	buildDiagnostic,
	internalErrorAt,
	type LocatedDetails,
	type PlacelessDetails,
} from "./build"
import { Diagnostics } from "./collector"

export {
	buildDiagnostic,
	internalError,
	placelessDiagnostic,
	primary,
	secondary,
} from "./build"
export { Diagnostics } from "./collector"

// Whether a function that may refuse what it reads reports the refusal. A
// caller that only asks, such as a hoist or a probe, stays silent, so each
// refusal is reported once.
export type Reporting = "report" | "silent"

// The open collector, kept in module state for the stages that do not yet
// take one from their caller. Stages run synchronously, so collections only
// ever nest. A report made outside any collection lands here, and no caller
// reads it.
let activeDiagnostics = new Diagnostics()

// The open collector, for a caller that reports into it to hand to a
// function that takes its collector from its caller.
export function openDiagnostics(): Diagnostics {
	return activeDiagnostics
}

export function report(diagnostic: common.Diagnostic): void {
	activeDiagnostics.report(diagnostic)
}

// `reportError`, `reportWarning`, `reportInformation` and `reportInternalError`
// report into the open collector, as the methods of those names on
// `Diagnostics` report into theirs.
export function reportError(
	message: string,
	position: common.Position,
	details: LocatedDetails,
): void
export function reportError(
	message: string,
	position: null,
	details: PlacelessDetails,
): void
export function reportError(
	message: string,
	position: common.Position | null,
	details: LocatedDetails | PlacelessDetails,
): void {
	report(buildDiagnostic("error", message, position, details))
}

export function reportWarning(
	message: string,
	position: common.Position,
	details: LocatedDetails,
): void
export function reportWarning(
	message: string,
	position: null,
	details: PlacelessDetails,
): void
export function reportWarning(
	message: string,
	position: common.Position | null,
	details: LocatedDetails | PlacelessDetails,
): void {
	report(buildDiagnostic("warning", message, position, details))
}

export function reportInformation(
	message: string,
	position: common.Position,
	details: LocatedDetails,
): void
export function reportInformation(
	message: string,
	position: null,
	details: PlacelessDetails,
): void
export function reportInformation(
	message: string,
	position: common.Position | null,
	details: LocatedDetails | PlacelessDetails,
): void {
	report(buildDiagnostic("information", message, position, details))
}

export function reportInternalError(
	error: unknown,
	position: common.Position,
): void {
	report(internalErrorAt(error, position))
}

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

// Whether a Diagnostic of this code, and of `message` when given, already
// stands on this line in the open collection. The resolvers ask before
// refusing the next piece of a foreign String, or guessing a bare Case on a
// foreign line.
export function reportedOnLine(
	code: common.DiagnosticCode,
	line: number,
	message?: string,
): boolean {
	return activeDiagnostics.reportedOnLine(code, line, message)
}

// A savepoint in the open collection. See `Diagnostics.mark`.
export function markDiagnostics(): number {
	return activeDiagnostics.mark()
}

export function rewindDiagnostics(mark: number): void {
	activeDiagnostics.rewind(mark)
}

// Collects what `work` reports into a trial, which never leaks into the
// surrounding collection. Speculative work hands on what it keeps with
// `report`.
export function collectDiagnostics<T>(work: () => T): {
	result: T
	diagnostics: Array<common.Diagnostic>
} {
	let trial = new Diagnostics()
	let result = collectDiagnosticsInto(trial, work)

	return { result, diagnostics: [...trial.reported] }
}

// Opens `diagnostics` as the collection `work` reports into. A Program
// enriched a Statement at a time keeps one collector, which `reportedOnLine`
// reads.
export function collectDiagnosticsInto<T>(
	diagnostics: Diagnostics,
	work: () => T,
): T {
	let previousDiagnostics = activeDiagnostics
	activeDiagnostics = diagnostics

	try {
		return work()
	} finally {
		activeDiagnostics = previousDiagnostics
	}
}
