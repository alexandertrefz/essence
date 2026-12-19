import type { common } from "@essence-lang/interfaces"
import { stackOf } from "@essence-lang/runtime/errorText"

// Building a Diagnostic, apart from where it lands. See "Diagnostics" in
// packages/compiler/DEVELOPMENT.md.

export function primary(
	position: common.Position,
	message: string,
): common.DiagnosticLabel {
	return { position, message, kind: "primary" }
}

export function secondary(
	position: common.Position,
	message: string,
): common.DiagnosticLabel {
	return { position, message, kind: "secondary" }
}

// What a span held while the Program ran.
export function recordedValue(
	position: common.Position,
	value: string,
): common.DiagnosticLabel {
	return { ...secondary(position, value), isValue: true }
}

// `notes` and `helps` default to empty, since a site with nothing to add
// would only write `[]` there.
type DiagnosticDetails = {
	code: common.DiagnosticCode
	notes?: Array<string>
	helps?: Array<string>
	tags?: Array<common.DiagnosticTag>
	data?: common.DiagnosticData
	stack?: string
}

// The reporting overloads require a Diagnostic with a Position to name at
// least one Label, and a placeless one to name none. A site holding a
// `Position | null` matches neither, and branches.
export type LocatedDetails = DiagnosticDetails & {
	labels: [common.DiagnosticLabel, ...Array<common.DiagnosticLabel>]
}

export type PlacelessDetails = DiagnosticDetails & { labels: [] }

export function buildDiagnostic(
	severity: common.DiagnosticSeverity,
	message: string,
	position: common.Position | null,
	details: LocatedDetails | PlacelessDetails,
): common.Diagnostic {
	let base = { severity, message, notes: [], helps: [], ...details }

	return position === null
		? { ...base, position, labels: [] }
		: {
				...base,
				position,
				labels: details.labels as LocatedDetails["labels"],
			}
}

// A Diagnostic about the run rather than a Program, such as a file that could
// not be read. It has no source to point into.
export function placelessDiagnostic(
	severity: common.DiagnosticSeverity,
	message: string,
	code: common.DiagnosticCode,
): common.Diagnostic {
	return {
		severity,
		message,
		position: null,
		labels: [],
		notes: [],
		helps: [],
		code,
	}
}

const NOT_THE_PROGRAM = "This is a bug in the Compiler, not in the Program."

// A throw inside a stage is a Compiler bug. It becomes an `internal-error`, so
// the rest of the Program is still checked, and it keeps the stack.
export function internalError(error: unknown): common.Diagnostic {
	return {
		...placelessDiagnostic(
			"error",
			internalErrorMessage(error),
			"internal-error",
		),
		notes: [NOT_THE_PROGRAM],
		stack: traceOf(error),
	}
}

// As `internalError`, standing where the Compiler threw.
export function internalErrorAt(
	error: unknown,
	position: common.Position,
): common.Diagnostic {
	return buildDiagnostic("error", internalErrorMessage(error), position, {
		code: "internal-error",
		labels: [primary(position, "the Compiler threw here")],
		notes: [NOT_THE_PROGRAM],
		stack: traceOf(error),
	})
}

function internalErrorMessage(error: unknown): string {
	return `Internal Compiler Error: ${
		error instanceof Error ? error.message : String(error)
	}`
}

// How many causes of causes are followed, since an Error can be its own.
const CAUSE_DEPTH = 5

// A thrown value as text: the stack of an Error with those of its causes, or the
// value itself.
export function traceOf(error: unknown, depth = CAUSE_DEPTH): string {
	if (!(error instanceof Error)) {
		return String(error)
	}

	let causes = [
		...(error.cause === undefined ? [] : [error.cause]),
		...(error instanceof AggregateError ? error.errors : []),
	]

	return [
		stackOf(error),
		...(depth === 0
			? []
			: causes.map((cause) => `Caused by: ${traceOf(cause, depth - 1)}`)),
	].join("\n")
}
