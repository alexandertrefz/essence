import { isDeepStrictEqual } from "node:util"

import type { common } from "@essence-lang/interfaces"

import {
	buildDiagnostic,
	internalErrorAt,
	type LocatedDetails,
	type PlacelessDetails,
} from "./build"

// Where Diagnostics land. Work that may be thrown away reports into a trial, a
// collector of its own. The caller keeps what the trial collected, or drops
// it. See "Diagnostics" in packages/compiler/DEVELOPMENT.md.
export class Diagnostics {
	readonly #reported: Array<common.Diagnostic> = []

	// A Node typed more than once reports its problems each time, so only the
	// first of equal Diagnostics is kept.
	report(diagnostic: common.Diagnostic): void {
		if (!this.#reported.some((reported) => isSame(reported, diagnostic))) {
			this.#reported.push(diagnostic)
		}
	}

	reportError(
		message: string,
		position: common.Position,
		details: LocatedDetails,
	): void
	reportError(
		message: string,
		position: null,
		details: PlacelessDetails,
	): void
	reportError(
		message: string,
		position: common.Position | null,
		details: LocatedDetails | PlacelessDetails,
	): void {
		this.report(buildDiagnostic("error", message, position, details))
	}

	reportWarning(
		message: string,
		position: common.Position,
		details: LocatedDetails,
	): void
	reportWarning(
		message: string,
		position: null,
		details: PlacelessDetails,
	): void
	reportWarning(
		message: string,
		position: common.Position | null,
		details: LocatedDetails | PlacelessDetails,
	): void {
		this.report(buildDiagnostic("warning", message, position, details))
	}

	// A remark about what the compiler did, which a reader may ignore and
	// still have a correct Program. It has a Warning's shape, so it can be
	// looked up and placed.
	reportInformation(
		message: string,
		position: common.Position,
		details: LocatedDetails,
	): void
	reportInformation(
		message: string,
		position: null,
		details: PlacelessDetails,
	): void
	reportInformation(
		message: string,
		position: common.Position | null,
		details: LocatedDetails | PlacelessDetails,
	): void {
		this.report(buildDiagnostic("information", message, position, details))
	}

	reportInternalError(error: unknown, position: common.Position): void {
		this.report(internalErrorAt(error, position))
	}

	// Reports here what a trial collected.
	keep(trial: Diagnostics): void {
		for (let diagnostic of trial.#reported) {
			this.report(diagnostic)
		}
	}

	containsErrors(): boolean {
		return this.#reported.some(
			(diagnostic) => diagnostic.severity === "error",
		)
	}

	// Everything reported, in the order it was reported.
	get reported(): ReadonlyArray<common.Diagnostic> {
		return this.#reported
	}

	// Whether a Diagnostic of this code, and of `message` when given, already
	// stands on this line.
	reportedOnLine(
		code: common.DiagnosticCode,
		line: number,
		message?: string,
	): boolean {
		return this.#reported.some(
			(diagnostic) =>
				diagnostic.code === code &&
				(message === undefined || diagnostic.message === message) &&
				diagnostic.position !== null &&
				diagnostic.position.start.line === line,
		)
	}

	// A savepoint, for speculative work that is mostly abandoned. It is cheaper
	// than a trial per attempt. `rewind` drops what was reported since.
	mark(): number {
		return this.#reported.length
	}

	rewind(mark: number): void {
		this.#reported.length = mark
	}
}

function isSame(left: common.Diagnostic, right: common.Diagnostic): boolean {
	return (
		left.severity === right.severity &&
		left.code === right.code &&
		left.message === right.message &&
		isDeepStrictEqual(left.position, right.position)
	)
}
