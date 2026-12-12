import type { common, lexer, parser } from "@essence-lang/interfaces"
import { lexer as lexerValues } from "@essence-lang/interfaces"

import {
	collectDiagnostics,
	primary,
	reportError,
	secondary,
} from "../diagnostics/index"

const TokenType = lexerValues.TokenType

// Layout errors: a body holds one Statement per line. The Parser records each
// slip, and the analysis reports it once every stage has spoken, only where
// no Error stands on its lines. A slip beside an Error is how the line was
// misread, not a second mistake. See "Layout errors" in
// packages/compiler/src/parser/DEVELOPMENT.md.
export function layoutSlip(
	start: lexer.Token,
	ended: lexer.Token,
): parser.LayoutSlip | null {
	if (start.position.start.line === ended.position.end.line) {
		return {
			kind: "same-line",
			start: start.position,
			ended: ended.position,
		}
	}

	return start.type === TokenType.SymbolLeftBracket &&
		start.position.start.line === ended.position.end.line + 1
		? {
				kind: "index-on-new-line",
				start: start.position,
				ended: ended.position,
			}
		: null
}

// A Statement a slip split off drops its value as often as not. The slip says
// why, so it stands in for that report rather than giving way to it.
const discardCodes = new Set<common.DiagnosticCode>([
	"unused-value",
	"unused-result",
])

function startsAt(diagnostic: common.Diagnostic, slip: parser.LayoutSlip) {
	return (
		diagnostic.position !== null &&
		diagnostic.position.start.line === slip.start.start.line &&
		diagnostic.position.start.column === slip.start.start.column
	)
}

// The validated Diagnostics with the layout errors added, each in place of a
// dropped-value report on the Statement it split off.
export function withLayoutDiagnostics(
	slips: Array<parser.LayoutSlip> | undefined,
	earlier: Array<common.Diagnostic>,
	validated: Array<common.Diagnostic>,
): Array<common.Diagnostic> {
	if (slips === undefined) {
		return validated
	}

	let reported = layoutDiagnostics(slips, [
		...earlier,
		...validated.filter(({ code }) => !discardCodes.has(code)),
	])
	let kept = validated.filter(
		(diagnostic) =>
			!discardCodes.has(diagnostic.code) ||
			!reported.some(({ slip }) => startsAt(diagnostic, slip)),
	)

	return [...reported.map(({ diagnostic }) => diagnostic), ...kept]
}

function layoutDiagnostics(
	slips: Array<parser.LayoutSlip>,
	earlier: Array<common.Diagnostic>,
): Array<{ slip: parser.LayoutSlip; diagnostic: common.Diagnostic }> {
	let misread = new Set<number>()

	for (let diagnostic of earlier) {
		if (diagnostic.severity !== "error" || diagnostic.position === null) {
			continue
		}

		for (
			let line = diagnostic.position.start.line;
			line <= diagnostic.position.end.line;
			line++
		) {
			misread.add(line)
		}
	}

	let reported = []

	for (let slip of slips) {
		let lines = []

		for (
			let line = slip.ended.start.line;
			line <= slip.start.start.line;
			line++
		) {
			lines.push(line)
		}

		if (!lines.some((line) => misread.has(line))) {
			let { diagnostics } = collectDiagnostics(() => reportSlip(slip))

			reported.push(
				...diagnostics.map((diagnostic) => ({ slip, diagnostic })),
			)
		}
	}

	return reported
}

function reportSlip(slip: parser.LayoutSlip): void {
	if (slip.kind === "same-line") {
		reportError("Two Statements stand on one line", slip.start, {
			code: "statements-on-one-line",
			labels: [
				primary(
					slip.start,
					"this starts on the line of the Statement before it",
				),
				secondary(slip.ended, "that Statement ends here"),
			],
			notes: [
				"A Statement ends where its line ends, so a second one on that line is most often a continuation that was not read as one.",
			],
			helps: ["Move it onto a line of its own."],
		})

		return
	}

	reportError("This '[' starts a new line, so it opens a List", slip.start, {
		code: "index-on-new-line",
		labels: [
			primary(slip.start, "a List, not an index"),
			secondary(slip.ended, "the line above ends here"),
		],
		notes: [
			"Only a '[' written flush against a value reads as an index, and Essence refuses that too: an item is read with a Method.",
		],
		helps: [
			"To read an item of the value above, write '::item(at …)' after it on its own line.",
		],
	})
}
