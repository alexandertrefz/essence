import { describe, expect, it } from "bun:test"

import type { common } from "@essence-lang/interfaces"

import {
	buildDiagnostic,
	containsErrors,
	Diagnostics,
	placelessDiagnostic,
	primary,
} from "../diagnostics/index"

const position: common.Position = {
	start: { line: 1, column: 1 },
	end: { line: 1, column: 10 },
}

const otherPosition: common.Position = {
	start: { line: 2, column: 1 },
	end: { line: 2, column: 10 },
}

function errorAt(
	at: common.Position,
	message = "Some Error.",
): common.Diagnostic {
	return buildDiagnostic("error", message, at, {
		code: "internal-error",
		labels: [primary(at, "here")],
	})
}

describe("Diagnostics", () => {
	it("should collect what is reported, in order", () => {
		let diagnostics = new Diagnostics()

		diagnostics.reportError("Some Error.", position, {
			code: "internal-error",
			labels: [primary(position, "here")],
		})
		diagnostics.reportWarning("Some Warning.", otherPosition, {
			code: "internal-error",
			labels: [primary(otherPosition, "here")],
		})

		expect(diagnostics.reported).toEqual([
			{
				severity: "error",
				message: "Some Error.",
				position,
				code: "internal-error",
				labels: [primary(position, "here")],
				notes: [],
				helps: [],
			},
			{
				severity: "warning",
				message: "Some Warning.",
				position: otherPosition,
				code: "internal-error",
				labels: [primary(otherPosition, "here")],
				notes: [],
				helps: [],
			},
		])
	})

	it("should keep only the first of equal Diagnostics", () => {
		let diagnostics = new Diagnostics()

		diagnostics.report(errorAt(position))
		diagnostics.report(errorAt(position))
		diagnostics.report(errorAt(otherPosition))

		expect(diagnostics.reported).toEqual([
			errorAt(position),
			errorAt(otherPosition),
		])
	})

	it("should keep Diagnostics that differ only in severity", () => {
		let diagnostics = new Diagnostics()

		diagnostics.reportError("Some Message.", position, {
			code: "internal-error",
			labels: [primary(position, "here")],
		})
		diagnostics.reportWarning("Some Message.", position, {
			code: "internal-error",
			labels: [primary(position, "here")],
		})

		expect(diagnostics.reported).toHaveLength(2)
	})

	it("should keep what a trial collected, without duplicates", () => {
		let diagnostics = new Diagnostics()
		let trial = new Diagnostics()

		diagnostics.report(errorAt(position))
		trial.report(errorAt(position))
		trial.report(errorAt(otherPosition))
		diagnostics.keep(trial)

		expect(diagnostics.reported).toEqual([
			errorAt(position),
			errorAt(otherPosition),
		])
		expect(trial.reported).toHaveLength(2)
	})

	it("should leave out what a dropped trial collected", () => {
		let diagnostics = new Diagnostics()
		let trial = new Diagnostics()

		diagnostics.report(errorAt(position, "Outer Error."))
		trial.report(errorAt(otherPosition, "Inner Error."))

		expect(diagnostics.reported).toEqual([
			errorAt(position, "Outer Error."),
		])
	})

	it("should drop what was reported since a mark when rewound", () => {
		let diagnostics = new Diagnostics()

		diagnostics.report(errorAt(position))

		let mark = diagnostics.mark()

		diagnostics.report(errorAt(otherPosition))
		diagnostics.rewind(mark)

		expect(diagnostics.reported).toEqual([errorAt(position)])
	})

	it("should tell whether a code already stands on a line", () => {
		let diagnostics = new Diagnostics()

		diagnostics.report(errorAt(otherPosition, "Other Error."))

		expect(diagnostics.reportedOnLine("internal-error", 2)).toBe(true)
		expect(
			diagnostics.reportedOnLine("internal-error", 2, "Other Error."),
		).toBe(true)
		expect(
			diagnostics.reportedOnLine("internal-error", 2, "Some Error."),
		).toBe(false)
		expect(diagnostics.reportedOnLine("internal-error", 1)).toBe(false)
		expect(diagnostics.reportedOnLine("foreign-syntax", 2)).toBe(false)
	})

	it("should tell whether an Error was reported", () => {
		let diagnostics = new Diagnostics()

		diagnostics.reportWarning("Some Warning.", position, {
			code: "internal-error",
			labels: [primary(position, "here")],
		})

		expect(diagnostics.containsErrors()).toBe(false)

		diagnostics.report(errorAt(otherPosition))

		expect(diagnostics.containsErrors()).toBe(true)
	})

	describe("containsErrors", () => {
		it("should detect errors", () => {
			expect(
				containsErrors([
					placelessDiagnostic("warning", "", "internal-error"),
					placelessDiagnostic("error", "", "internal-error"),
				]),
			).toBe(true)
		})

		it("should not report warnings as errors", () => {
			expect(
				containsErrors([
					placelessDiagnostic("warning", "", "internal-error"),
				]),
			).toBe(false)
			expect(containsErrors([])).toBe(false)
		})
	})
})
