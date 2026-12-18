import { printableText } from "@essence-lang/compiler/helpers"

import { cellsOf } from "./layout"
import { shownPath } from "./paths"
import { nameFiles, pluralise, type ReportContext } from "./report"

// What `test --watch` says under its report, besides the badge: why the last run was,
// which tests it is narrowed to and the keys.

export type RunReason =
	| { kind: "start" }
	// The `r` key.
	| { kind: "again" }
	// A filter was set, changed or cleared.
	| { kind: "filter" }
	| { kind: "changed"; changed: Array<string> }
	| { kind: "removed"; removed: Array<string> }
	| { kind: "failures"; tests: number }
	| { kind: "recorded"; snapshots: number; files: Array<string> }

// Why a run happened. `ran` is how many of the `total` files had tests to run.
export function renderRunReason(
	reason: RunReason,
	{ ran, total }: { ran: number; total: number },
	{ palette }: ReportContext,
): string {
	let quiet = palette.context
	let count = `${palette.measure(`${ran}`)} ${quiet(`of ${total}`)}`
	let name = (files: Array<string>): string =>
		nameFiles(files.map((file) => palette.path(shownPath(file))))

	switch (reason.kind) {
		case "start":
			return quiet(`ran ${pluralise(total, "file")}`)
		case "again":
			return quiet(`re-ran ${pluralise(total, "file")}`)
		case "filter":
			return quiet(
				total === 0
					? "the filter changed"
					: `ran ${pluralise(total, "file")}: the filter changed`,
			)
		case "changed": {
			let saved = `${name(reason.changed)} ${quiet("changed")}`

			// Nothing runs where what was saved does not compile.
			return ran === 0
				? saved
				: `${quiet("re-ran")} ${count}${quiet(":")} ${saved}`
		}
		case "removed":
			return `${name(reason.removed)} ${quiet(
				reason.removed.length === 1 ? "is gone" : "are gone",
			)}`
		case "failures":
			return `${quiet("re-ran")} ${palette.measure(
				`${reason.tests}`,
			)} ${quiet(reason.tests === 1 ? "failed test" : "failed tests")}`
		case "recorded":
			return reason.snapshots === 0
				? quiet("no snapshot was recorded")
				: `${quiet("recorded")} ${palette.measure(
						`${reason.snapshots}`,
					)} ${quiet(
						reason.snapshots === 1 ? "snapshot of" : "snapshots of",
					)} ${name(reason.files)}`
	}
}

// Which tests a session is narrowed to. The texts are quoted, since a space may be at
// the end of one.
export function renderFilters(
	{ file, test }: { file: string | null; test: string | null },
	{ palette, theme }: ReportContext,
	hasKeys: boolean,
): string {
	let parts = [
		...(test === null ? [] : [["tests", test]]),
		...(file === null ? [] : [["files", file]]),
	].map(
		([what, text]) =>
			`${palette.context(what!)} ${palette.strong(`"${printableText(text!)}"`)}`,
	)

	return [
		`  ${palette.context("only")} ${parts.join(
			` ${palette.chrome(theme.symbols.bullet)} `,
		)}`,
		...(hasKeys ? [renderHint(["esc", "show all"], { palette })] : []),
	].join("  ")
}

// A key and what it does. One without a key is something to know.
type Hint = [key: string | null, action: string]

function renderHint(
	[key, action]: Hint,
	{ palette }: Pick<ReportContext, "palette">,
): string {
	return key === null
		? palette.context(action)
		: `${palette.typeable(key)} ${palette.context(action)}`
}

export function renderHints(
	hints: Array<Hint>,
	{ palette, theme }: ReportContext,
): string {
	return hints
		.map((hint) => renderHint(hint, { palette }))
		.join(` ${palette.chrome(theme.symbols.bullet)} `)
}

// The keys of a session that can narrow its run. `f` and `u` are listed where they have
// something to do. In a narrow window the keys go first that a reader misses least, so
// that none is cut in half.
export function renderTestKeys(
	{ failed, differing }: { failed: number; differing: number },
	context: ReportContext,
): string {
	let hints: Array<Hint> = [
		...(failed === 0 ? [] : [["f", "failed"] as Hint]),
		...(differing === 0 ? [] : [["u", "update"] as Hint]),
		["t", "test"],
		["p", "file"],
		["r", "re-run"],
		["c", "clear"],
		["q", "quit"],
	]
	let line = (): string => `  ${renderHints(hints, context)}`

	for (let dropped of ["c", "r", "p", "t", "u", "f"]) {
		if (cellsOf(line()) <= context.terminal.width) {
			break
		}

		hints = hints.filter(([key]) => key !== dropped)
	}

	return line()
}
