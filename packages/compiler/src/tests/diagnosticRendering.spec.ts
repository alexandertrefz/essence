import { describe, expect, test } from "bun:test"

import { Source, stripAnsi } from "@essence-lang/ariadne"
import type { common } from "@essence-lang/interfaces"

import { primary, recordedValue } from "../diagnostics/index"
import {
	renderDiagnostic,
	renderDiagnostics,
	type RenderOptions,
} from "../diagnostics/render"
import { testDiagnostic } from "./diagnosticFactory"

function removeTrailing(text: string): string {
	let lines = text.split("\n")

	if (lines[lines.length - 1] === "") {
		lines.pop()
	}

	return `${lines.map((line) => line.trimEnd()).join("\n")}\n`
}

function dedent(text: string): string {
	let lines = text.split("\n")

	if (lines.length > 0 && lines[0].trim() === "") {
		lines.shift()
	}
	while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
		lines.pop()
	}

	let tabCounts = lines
		.filter((line) => line.trim() !== "")
		.map((line) => (line.match(/^\t*/) as RegExpMatchArray)[0].length)
	let minimumTabs = tabCounts.length > 0 ? Math.min(...tabCounts) : 0

	return `${lines.map((line) => line.slice(minimumTabs).trimEnd()).join("\n")}\n`
}

function expectOutput(actual: string, expected: string): void {
	expect(removeTrailing(actual)).toBe(dedent(expected))
}

// The type requires a positioned Diagnostic to carry a Label. These tests
// are about the layout around it, so they all use the same short one.
function diagnostic(
	severity: common.DiagnosticSeverity,
	message: string,
	position: common.Position | null,
	code: common.DiagnosticCode = "internal-error",
): common.Diagnostic {
	return testDiagnostic({
		severity,
		message,
		position,
		code,
		labels:
			position === null ? [] : [primary(position, "the offending span")],
	})
}

describe("diagnostic rendering", () => {
	test("renders an error with a position as an annotated report", () => {
		let sourceText = "constant x = 10\nx = 20\n"
		let output = renderDiagnostic(
			diagnostic(
				"error",
				"Cannot reassign Constant 'x'.",
				{
					start: { line: 2, column: 1 },
					end: { line: 2, column: 2 },
				},
				"constant-reassignment",
			),
			new Source(sourceText),
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			error[constant-reassignment]: Cannot reassign Constant 'x'.
			   ╭─┤ Test.es:2:1 │
			   │
			 2 │ x = 20
			   │ ▲
			   │ ╰── the offending span
			───╯
			`,
		)
	})

	test("renders a warning with a Warning header", () => {
		let sourceText = "constant x = 10\n"
		let output = renderDiagnostic(
			diagnostic(
				"warning",
				"Unreachable Match Case.",
				{
					start: { line: 1, column: 10 },
					end: { line: 1, column: 16 },
				},
				"unreachable-case",
			),
			new Source(sourceText),
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			warning[unreachable-case]: Unreachable Match Case.
			   ╭─┤ Test.es:1:10 │
			   │
			 1 │ constant x = 10
			   │          ───┬──
			   │             ╰──── the offending span
			───╯
			`,
		)
	})

	test("renders a diagnostic without a position as a bare message", () => {
		let output = renderDiagnostic(
			diagnostic(
				"error",
				"Internal Compiler Error: something broke.",
				null,
			),
			new Source("constant x = 10\n"),
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			error[internal-error]: Internal Compiler Error: something broke.
			`,
		)
	})

	test("renders multiple diagnostics against a shared source", () => {
		let sourceText = "constant x = 10\nx = 20\n"
		let output = renderDiagnostics(
			[
				diagnostic(
					"error",
					"Cannot reassign Constant 'x'.",
					{
						start: { line: 2, column: 1 },
						end: { line: 2, column: 2 },
					},
					"constant-reassignment",
				),
				diagnostic("error", "Missing declaration.", null),
			],
			sourceText,
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			error[constant-reassignment]: Cannot reassign Constant 'x'.
			   ╭─┤ Test.es:2:1 │
			   │
			 2 │ x = 20
			   │ ▲
			   │ ╰── the offending span
			───╯

			error[internal-error]: Missing declaration.

			─── 2 errors
			`,
		)
	})

	test("summarises the counts below the reports", () => {
		let output = renderDiagnostics(
			[
				diagnostic("error", "First.", null),
				diagnostic("warning", "Second.", null),
				diagnostic("warning", "Third.", null),
			],
			"constant x = 10\n",
			"Test.es",
			{ color: false },
		)

		expect(output).toEndWith("─── 1 error, 2 warnings\n")
	})

	test("renders no summary when there is nothing to summarise", () => {
		expect(
			renderDiagnostics([], "constant x = 10\n", "Test.es", {
				color: false,
			}),
		).toBe("")
	})

	test("colors the summary counts by severity", () => {
		let output = renderDiagnostics(
			[
				diagnostic("error", "First.", null),
				diagnostic("warning", "Second.", null),
			],
			"constant x = 10\n",
			"Test.es",
		)

		expect(output).toContain("\x1b[31m1 error\x1b[0m")
		expect(output).toContain("\x1b[33m1 warning\x1b[0m")
	})

	test("clamps out-of-range positions instead of crashing", () => {
		let output = renderDiagnostic(
			diagnostic("error", "Something at the very end.", {
				start: { line: 99, column: 99 },
				end: { line: 99, column: 120 },
			}),
			new Source("constant x = 10\n"),
			"Test.es",
			{ color: false },
		)

		expect(output).toContain(": Something at the very end.")
	})

	test("renders a code in the header", () => {
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "Match Expression does not handle every Case",
				position: {
					start: { line: 1, column: 1 },
					end: { line: 1, column: 9 },
				},
				code: "missing-case",
			}),
			new Source("constant x = 10\n"),
			"Test.es",
			{ color: false },
		)

		expect(output).toContain(
			"error[missing-case]: Match Expression does not handle every Case",
		)
	})

	test("renders a primary Label's message beside its span", () => {
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "This value does not fit Variable 'x'",
				code: "assignment-type-mismatch",
				position: {
					start: { line: 2, column: 5 },
					end: { line: 2, column: 11 },
				},
				labels: [
					{
						position: {
							start: { line: 2, column: 5 },
							end: { line: 2, column: 11 },
						},
						message: "this is a String",
						kind: "primary",
					},
				],
			}),
			new Source('variable x = 10\nx = "ten"\n'),
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			error[assignment-type-mismatch]: This value does not fit Variable 'x'
			   ╭─┤ Test.es:2:5 │
			   │
			 2 │ x = "ten"
			   │     ───┬──
			   │        ╰──── this is a String
			───╯
			`,
		)
	})

	test("renders a secondary Label pointing at the declaration", () => {
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "This value does not fit Variable 'x'",
				position: {
					start: { line: 2, column: 5 },
					end: { line: 2, column: 11 },
				},
				labels: [
					{
						position: {
							start: { line: 2, column: 5 },
							end: { line: 2, column: 11 },
						},
						message: "this is a String",
						kind: "primary",
					},
					{
						position: {
							start: { line: 1, column: 14 },
							end: { line: 1, column: 16 },
						},
						message: "declared as Integer here",
						kind: "secondary",
					},
				],
			}),
			new Source('variable x = 10\nx = "ten"\n'),
			"Test.es",
			{ color: false },
		)

		expect(output).toContain("declared as Integer here")
		expect(output).toContain("this is a String")
		expect(output).toContain(" 1 │ variable x = 10")
		expect(output).toContain(' 2 │ x = "ten"')
	})

	test("hangs the rightmost Label of a line first, so no arrow crosses", () => {
		let label = (column: number, width: number, message: string) => ({
			position: {
				start: { line: 1, column },
				end: { line: 1, column: column + width },
			},
			message,
		})
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "Two values do not fit",
				code: "argument-type-mismatch",
				position: label(5, 3, "").position,
				labels: [
					{ ...label(5, 3, "the first"), kind: "primary" },
					{ ...label(10, 3, "the second"), kind: "secondary" },
				],
			}),
			new Source("add(one, two)\n"),
			"Test.es",
			{ color: false },
		)

		expectOutput(
			output,
			`
			error[argument-type-mismatch]: Two values do not fit
			   ╭─┤ Test.es:1:5 │
			   │
			 1 │ add(one, two)
			   │     ─┬─  ─┬─
			   │      │    ╰─── the second
			   │      │
			   │      ╰──────── the first
			───╯
			`,
		)
	})

	test("renders notes and helps below the source", () => {
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "Case '#Green' is ambiguous",
				position: {
					start: { line: 1, column: 1 },
					end: { line: 1, column: 9 },
				},
				notes: ["'Colour' declares it.", "'Traffic' declares it too."],
				helps: ["Write 'Colour.Green' instead."],
			}),
			new Source("constant x = 10\n"),
			"Test.es",
			{ color: false },
		)

		expect(output).toContain("Help: Write 'Colour.Green' instead.")
		expect(output).toContain("Note 1: 'Colour' declares it.")
		expect(output).toContain("Note 2: 'Traffic' declares it too.")
	})

	test("colors primary and secondary Labels differently", () => {
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "This value does not fit Variable 'x'",
				position: {
					start: { line: 2, column: 5 },
					end: { line: 2, column: 11 },
				},
				labels: [
					{
						position: {
							start: { line: 2, column: 5 },
							end: { line: 2, column: 11 },
						},
						message: "this is a String",
						kind: "primary",
					},
					{
						position: {
							start: { line: 1, column: 14 },
							end: { line: 1, column: 16 },
						},
						message: "declared as Integer here",
						kind: "secondary",
					},
				],
			}),
			new Source('variable x = 10\nx = "ten"\n'),
			"Test.es",
		)

		// Ariadne colors a Label's arrow, not its message. The primary arrow
		// takes the severity color, the secondary the first of its own.
		let lines = output.split("\n")
		let primaryArrow = lines.find((line) =>
			line.includes("this is a String"),
		) as string
		let secondaryArrow = lines.find((line) =>
			line.includes("declared as Integer here"),
		) as string

		expect(primaryArrow).toContain("\x1b[31m╰\x1b[0m")
		expect(secondaryArrow).toContain("\x1b[36m╰\x1b[0m")
		expect(secondaryArrow).not.toContain("\x1b[31m")
	})

	test("colors neighbouring secondary Labels differently", () => {
		// Reported from the last line to the first, so the order of the report
		// is not the order on screen.
		let lines = [5, 3, 1, 4, 2]
		let position = (line: number) => ({
			start: { line, column: 1 },
			end: { line, column: 2 },
		})
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "warning",
				message: "Every line is labelled",
				position: position(6),
				labels: [
					{
						position: position(6),
						message: "label 6",
						kind: "primary",
					},
					...lines.map((line) => ({
						position: position(line),
						message: `label ${line}`,
						kind: "secondary" as const,
					})),
				],
			}),
			new Source("a\nb\nc\nd\ne\nf\n"),
			"Test.es",
		)
		let arrowCodes = [1, 2, 3, 4, 5, 6].map((line) => {
			let row = output
				.split("\n")
				.find((text) => text.includes(`label ${line}`)) as string

			return ["33", "34", "35", "36"].find((code) =>
				row.includes(`\x1b[${code}m╰`),
			)
		})

		expect(arrowCodes).toEqual(["36", "35", "34", "36", "35", "33"])
	})

	test("draws every recorded value in one color, with no arrow crossing another", () => {
		let source = "expect a.b::plus(c.d)::is(e.f)\n"
		let position = (text: string) => ({
			start: { line: 1, column: source.indexOf(text) + 1 },
			end: { line: 1, column: source.indexOf(text) + 1 + text.length },
		})
		let output = renderDiagnostic(
			testDiagnostic({
				severity: "error",
				message: "'adds' failed",
				position: position("a.b::plus(c.d)::is(e.f)"),
				labels: [
					primary(
						position("a.b::plus(c.d)::is(e.f)"),
						"this expect failed",
					),
					recordedValue(position("a.b"), "1"),
					recordedValue(position("c.d"), "2"),
					recordedValue(position("a.b::plus(c.d)"), "3"),
					recordedValue(position("e.f"), "4"),
				],
			}),
			new Source(source),
			"Test.es",
		)
		let arrows = output.split("\n").filter((line) => line.includes("╰"))

		for (let value of ["1", "2", "3", "4"]) {
			let arrow = arrows.find((line) =>
				stripAnsi(line).trimEnd().endsWith(` ${value}`),
			)

			expect(arrow).toContain("\x1b[35m╰")
			expect(arrow).toContain(`\x1b[35m${value}\x1b[0m`)
		}

		expect(
			arrows.find((line) => line.includes("this expect failed")),
		).toContain("\x1b[31m╰")
		expect(arrows).toHaveLength(5)

		for (let arrow of arrows) {
			expect(stripAnsi(arrow)).toMatch(/╰─+ /)
		}
	})

	test("draws the sides of a difference in red and green, and inverts what changed", () => {
		let position = {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 2 },
		}
		let note = "the difference:\n- points = 7\n+ points = 8\n  wins = 1"
		let lines = (options: RenderOptions) =>
			renderDiagnostic(
				testDiagnostic({
					severity: "error",
					message: "m",
					position,
					labels: [{ position, message: "l" }],
					notes: ["Nothing held.", note],
					noteMarks: [
						{ note: 0, start: 8, end: 12, kind: "value" },
						{ note: 1, start: 16, end: 28, kind: "left" },
						{ note: 1, start: 27, end: 28, kind: "changed" },
						{ note: 1, start: 29, end: 41, kind: "right" },
						{ note: 1, start: 40, end: 41, kind: "changed" },
					],
				}),
				new Source("a\n"),
				"Test.es",
				options,
			)
				.split("\n")
				.filter((line) => /held|difference|points|wins/.test(line))
				.map((line) => {
					let reset = "\x1b[0m"
					let text = line.slice(line.indexOf("│") + 1)

					return text.slice(
						text.startsWith(reset) ? reset.length + 1 : 1,
					)
				})

		expect(lines({ color: true })).toEqual([
			"Note 1: Nothing \x1b[35mheld\x1b[0m.",
			"Note 2: the difference:",
			"        \x1b[31m- points = \x1b[0m\x1b[7;31m7\x1b[0m",
			"        \x1b[32m+ points = \x1b[0m\x1b[7;32m8\x1b[0m",
			"          wins = 1",
		])
		// `NO_COLOR` on a terminal leaves the inverse video.
		expect(lines({ color: false, inverse: true })[2]).toBe(
			"        - points = \x1b[7m7\x1b[0m",
		)
		expect(lines({ color: false })[2]).toBe("        - points = 7")
	})

	test("shows a preview under the Help it belongs to", () => {
		let position = {
			start: { line: 1, column: 14 },
			end: { line: 1, column: 18 },
		}
		let render = (options: RenderOptions) =>
			renderDiagnostic(
				testDiagnostic({
					severity: "error",
					message: "'nmae' is not declared",
					code: "unknown-name",
					position,
					labels: [{ position, message: "no such name" }],
					helps: ["First.", "Did you mean 'name'?"],
				}),
				new Source("constant a = nmae\n"),
				"Test.es",
				{
					...options,
					previews: () => [
						{
							help: 1,
							line: 1,
							text: "constant a = name",
							added: [{ start: 13, end: 17 }],
						},
					],
				},
			)

		expect(removeTrailing(render({ color: false }))).toContain(
			[
				"   │ Help 1: First.",
				"   │ Help 2: Did you mean 'name'?",
				" 1 │ constant a = name",
				"   │              ++++",
				"───╯",
			].join("\n"),
		)
		// Cyan is what a reader can type, and no verdict.
		expect(render({})).toContain("constant a = \x1b[1;36mname\x1b[0m\n")
	})

	test("uses only colors of the terminal's own theme", () => {
		let position = (line: number) => ({
			start: { line, column: 1 },
			end: { line, column: 2 },
		})

		for (let severity of ["error", "warning", "information"] as const) {
			let output = renderDiagnostics(
				[
					testDiagnostic({
						severity,
						message: "x",
						position: position(3),
						labels: [
							{
								position: position(3),
								message: "here",
								kind: "primary",
							},
							{
								position: position(1),
								message: "there",
								kind: "secondary",
							},
						],
						notes: ["a note"],
						helps: ["a help"],
					}),
				],
				'constant a: Integer = 1 // b\nb\n"c"\n',
				"Test.es",
			)
			let codes = output
				.split("\x1b[")
				.slice(1)
				.map((text) => text.slice(0, text.indexOf("m")))

			// Reset, dim, italic, magenta, and red, yellow and cyan, which are
			// bold on a labelled span. A 256-color value is `38;5;…`.
			expect([
				"0",
				"1",
				"2",
				"3",
				"35",
				..."31 33 36 1;31 1;33 1;36".split(" "),
			]).toEqual(expect.arrayContaining(codes))
			expect(output).toContain("│\x1b[0m Note: a note")
		}
	})

	test("colored output styles the severity header", () => {
		let output = renderDiagnostic(
			diagnostic(
				"error",
				"Cannot reassign Constant 'x'.",
				{
					start: { line: 2, column: 1 },
					end: { line: 2, column: 2 },
				},
				"constant-reassignment",
			),
			new Source("constant x = 10\nx = 20\n"),
			"Test.es",
		)

		expect(output).toStartWith(
			"\x1b[31merror[constant-reassignment]\x1b[0m: Cannot reassign",
		)
	})

	test("names a remark by its severity", () => {
		let output = renderDiagnostic(
			diagnostic("information", "Nothing waits for this.", null),
			new Source(""),
			"Test.es",
		)

		expect(output).toStartWith("information[internal-error]: Nothing")
	})

	test("draws an aside and a quiet Label dim", () => {
		let position = {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 4 },
		}
		let output = renderDiagnostic(
			{
				severity: "warning",
				code: "mutation-survived",
				message: "Look.",
				position,
				labels: [
					{ position, message: "seen", aside: "(twice)" },
					{
						position: {
							start: { line: 2, column: 1 },
							end: { line: 2, column: 4 },
						},
						message: "passed over",
						isQuiet: true,
					},
				],
				notes: [],
				helps: [],
			},
			new Source("one\ntwo\n"),
			"Test.es",
			{ color: true, highlight: false },
		)

		expect(output).toContain("seen \x1b[2m(twice)\x1b[0m")
		expect(output).toContain("\x1b[1;33mone\x1b[0m")
		expect(output).toContain("\x1b[2mpassed over\x1b[0m")
		expect(output).toContain("\x1b[2mtwo\x1b[0m")
	})

	test("links the code to its section of the reference", () => {
		let render = (code: common.DiagnosticCode) =>
			renderDiagnostic(
				diagnostic("error", "Wrong.", null, code),
				new Source(""),
				"Test.es",
				{ color: false, link: (url, text) => `<${url.href}|${text}>` },
			)

		expect(render("missing-case")).toBe(
			"error[<https://essencelang.org/docs/reference/diagnostics#missing-case|missing-case>]: Wrong.\n",
		)
		// The site leaves the experimental test modes out, so there is no section.
		expect(render("mutation-survived")).toBe(
			"error[mutation-survived]: Wrong.\n",
		)
	})
})
