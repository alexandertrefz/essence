import { describe, expect, it } from "bun:test"

import type { FrameElement } from "../src/lib/codeFence.ts"
import { foldReport, headlineOf } from "../src/lib/reports.ts"

let report = (code: string, message: string, location: string) =>
	[
		`error[${code}]: ${message}`,
		`   ╭─┤ ${location} │`,
		"   │",
		" 2 │     constant ada = { name: 1 }",
		"───╯",
	].join("\n")

describe("the headline of a report", () => {
	it("should have the code, the message and the location", () => {
		expect(
			headlineOf(
				report(
					"foreign-syntax",
					"A Record member is written with '='",
					"ada.es:2:23",
				),
			),
		).toEqual({
			severity: "error",
			code: "foreign-syntax",
			message: "A Record member is written with '='",
			location: "ada.es:2:23",
			more: 0,
		})
	})

	it("should count the reports after the first one", () => {
		let both = `${report("a-b", "One", "x.es:1:1")}\n\n${report("c-d", "Two", "x.es:2:1")}`

		expect(headlineOf(both)).toMatchObject({ code: "a-b", more: 1 })
	})

	it("should leave a session and a report without a location alone", () => {
		expect(
			headlineOf(
				`$ essence check x.es\n${report("a-b", "One", "x.es:1:1")}`,
			),
		).toBeUndefined()
		expect(
			headlineOf("error[internal-error]: No such file"),
		).toBeUndefined()
	})

	it("should stand above the whole report", () => {
		let pre: FrameElement = {
			type: "element",
			tagName: "pre",
			properties: {},
			children: [],
		}
		let headline = headlineOf(report("a-b", "One", "x.es:1:1"))!
		let folded = foldReport(headline, pre)

		expect(folded.tagName).toBe("details")
		expect(folded.properties.open).toBeUndefined()
		expect(folded.children[1]).toBe(pre)
	})
})
