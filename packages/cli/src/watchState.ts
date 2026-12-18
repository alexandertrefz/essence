import { type CompileOutcome, ownDiagnostics } from "./pipeline"
import { countDiagnostics } from "./report"
import type { Verdict } from "./theme"

// How every entry of a watch session stands, not only those the last save
// rebuilt. Otherwise a save that builds would hide an entry that is still broken.
export type SessionState = {
	verdict: Verdict
	errors: number
	warnings: number
}

export type SessionRecord = {
	// Takes the place of what each of these entries had before.
	record(outcomes: Array<CompileOutcome>): void
	state(): SessionState
}

export function createSessionRecord(): SessionRecord {
	let latest = new Map<string, CompileOutcome>()

	return {
		record(outcomes) {
			for (let outcome of outcomes) {
				latest.set(outcome.inputFileName, outcome)
			}
		},
		state() {
			// By file, since entries built at different times each carry the Diagnostics of
			// a file they share.
			let files = new Map<string, ReturnType<typeof countDiagnostics>>()
			let outcomes = [...latest.values()]

			for (let outcome of outcomes) {
				for (let { diagnostics, fileName } of outcome.modules) {
					if (diagnostics.length > 0) {
						files.set(fileName, countDiagnostics(diagnostics))
					}
				}
			}

			let counts = [
				...files.values(),
				...outcomes.map((outcome) =>
					countDiagnostics(ownDiagnostics(outcome)),
				),
			]
			let errors = counts.reduce((sum, count) => sum + count.errors, 0)
			let warnings = counts.reduce(
				(sum, count) => sum + count.warnings,
				0,
			)

			return {
				verdict: outcomes.some((outcome) => !outcome.ok)
					? "failed"
					: warnings > 0
						? "lookHere"
						: "worked",
				errors,
				warnings,
			}
		},
	}
}
