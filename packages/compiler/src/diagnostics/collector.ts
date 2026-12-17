import { isDeepStrictEqual } from "node:util"

import type { common } from "@essence-lang/interfaces"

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

	// Reports here what a trial collected.
	keep(trial: Diagnostics): void {
		for (let diagnostic of trial.#reported) {
			this.report(diagnostic)
		}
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
