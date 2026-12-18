import { crashesOf } from "./crash"
import { type CompileOutcome, ownDiagnostics } from "./pipeline"
import {
	countDiagnostics,
	pluralise,
	testVerdict,
	verdicts,
	type VerdictWords,
} from "./report"
import type { Verdict } from "./theme"

// How every entry of a watch session stands, not only those the last save
// rebuilt. Otherwise a save that builds would hide an entry that is still broken.
export type SessionState = {
	verdict: Verdict
	errors: number
	warnings: number
	// Set where the toolchain crashed on one of them.
	hasCrashed?: true
}

export type SessionRecord = {
	// Takes the place of what each of these entries had before.
	record(outcomes: Array<CompileOutcome>): void
	// For an entry that is gone.
	forget(inputFileName: string): void
	// The last outcome of every entry that did not compile then. A session that shows
	// only some of its entries asks about those.
	broken(among?: Array<string>): Array<CompileOutcome>
	state(among?: Array<string>): SessionState
}

export function createSessionRecord(): SessionRecord {
	let latest = new Map<string, CompileOutcome>()
	let outcomesOf = (among: Array<string> | undefined) =>
		[...latest.values()].filter(
			(outcome) => among?.includes(outcome.inputFileName) ?? true,
		)

	return {
		record(outcomes) {
			for (let outcome of outcomes) {
				latest.set(outcome.inputFileName, outcome)
			}
		},
		forget(inputFileName) {
			latest.delete(inputFileName)
		},
		broken(among) {
			return outcomesOf(among).filter((outcome) => !outcome.ok)
		},
		state(among) {
			// By file, since entries built at different times each carry the Diagnostics of
			// a file they share.
			let files = new Map<string, ReturnType<typeof countDiagnostics>>()
			let outcomes = outcomesOf(among)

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
				...(crashesOf(outcomes).length > 0 ? { hasCrashed: true } : {}),
			}
		},
	}
}

// What a session tells its reader outside the log.
export type WatchResult = {
	verdict: Verdict
	// What there is to look at, such as `1 error`, or null where all is well.
	count: string | null
	// The text of a notification.
	summary: string
	// The words of the badge, where they are not the session's own.
	words?: VerdictWords
}

// The result of any session in which the toolchain crashed, since nothing else that it
// says is whole.
const crashResult: WatchResult = {
	verdict: "failed",
	count: "compiler crashed",
	summary: "The compiler crashed",
	words: verdicts.crash,
}

export function buildResult({
	verdict,
	errors,
	warnings,
	hasCrashed,
}: SessionState): WatchResult {
	if (hasCrashed) {
		return crashResult
	}

	switch (verdict) {
		case "failed": {
			let count = errors === 0 ? null : pluralise(errors, "error")

			return {
				verdict,
				count: count ?? "not built",
				summary:
					count === null ? "Build failed" : `Build failed, ${count}`,
			}
		}
		case "lookHere":
			return {
				verdict,
				count: pluralise(warnings, "warning"),
				summary: "Build successful",
			}
		case "worked":
			return { verdict, count: null, summary: "Build successful" }
	}
}

// The result of the tests. A file that does not compile fails it too, since its
// tests did not run. A warning of the compiler does not change it. Coverage below the
// project's minimum fails what else would have worked.
export function testResult(
	{ passed, failed }: { passed: number; failed: number },
	{ verdict, errors, hasCrashed }: SessionState,
	isUncovered = false,
): WatchResult {
	if (hasCrashed) {
		return crashResult
	}

	let compiles = verdict !== "failed"
	let result = testVerdict({ passed, failed }, !compiles)

	if (isUncovered && result !== "failed") {
		return {
			verdict: "failed",
			count: "coverage too low",
			summary: "Coverage too low",
			words: verdicts.coverage,
		}
	}

	switch (result) {
		case "worked":
			return { verdict: "worked", count: null, summary: "Tests passed" }
		case "lookHere":
			return {
				verdict: "lookHere",
				count: "no tests ran",
				summary: "No tests ran",
			}
	}

	let broken = compiles
		? []
		: [errors === 0 ? "not compiled" : pluralise(errors, "error")]

	return {
		verdict: "failed",
		count: [...(failed === 0 ? [] : [`${failed} failed`]), ...broken].join(
			", ",
		),
		summary: [
			failed === 0
				? "Tests failed"
				: `${pluralise(failed, "test")} failed`,
			...broken,
		].join(", "),
	}
}
