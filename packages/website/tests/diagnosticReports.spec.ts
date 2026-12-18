import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"

import {
	checkReports,
	comparable,
	type Files,
	filesOn,
	headingOf,
	programsOf,
	type Quote,
	quotesOf,
	reportsOf,
	storedSources,
} from "./quotedReports"

// Every report a page quotes is held to what the CLI prints for its source.
// See "Quoted reports" in DEVELOPMENT.md.

const PAGES_DIRECTORY = path.resolve(import.meta.dirname, "../src/content/docs")

const SOURCES_DIRECTORY = path.join(import.meta.dirname, "reportSources")

const REFERENCE = "reference/diagnostics.mdx"

const SHOWCASE_DIRECTORY = fixturePath("diagnostics")

let showcaseNames = readdirSync(SHOWCASE_DIRECTORY)
	.filter((name) => name.endsWith(".es"))
	.sort()

let showcaseReports = new Map(
	await Promise.all(
		showcaseNames.map(async (name): Promise<[string, Array<string>]> => {
			let reports = await checkReports(
				path.join(SHOWCASE_DIRECTORY, name),
			)

			return [name, reports.map((each) => comparable(each.trimEnd()))]
		}),
	),
)

let pages = [...new Bun.Glob("**/*.mdx").scanSync(PAGES_DIRECTORY)]
	.sort()
	.map((name) => {
		let text = readFileSync(path.join(PAGES_DIRECTORY, name), "utf8")

		return { name, text, quotes: quotesOf(text) }
	})
	.filter(({ quotes }) => quotes.length > 0)

function sourcesOf(page: string): Map<string, Array<Files>> {
	let filePath = path.join(SOURCES_DIRECTORY, page.replace(/\.mdx$/, ".md"))

	return existsSync(filePath)
		? storedSources(readFileSync(filePath, "utf8"))
		: new Map()
}

// A quote nothing gives is shown beside the closest report, so a drift reads as
// a diff of one report.
function closestTo(quote: Quote, reports: Array<string>): string {
	let lines = new Set(quote.report.split("\n"))
	let shared = (report: string) =>
		report.split("\n").filter((line) => lines.has(line)).length

	return (
		reports.toSorted((one, other) => shared(other) - shared(one))[0] ?? ""
	)
}

async function expectPrinted(
	quote: Quote,
	programs: Array<Files>,
): Promise<void> {
	let printed: Array<string> = []

	for (let files of programs) {
		let reports = await reportsOf(files, quote)

		if (reports.includes(quote.report)) {
			return
		}

		printed.push(...reports)
	}

	expect(closestTo(quote, printed)).toBe(quote.report)
}

function withoutPlace(report: string): string {
	return report.replace(/╭─┤ \S+?:(\d+:\d+) │/, "╭─┤ $1 │")
}

describe("Diagnostic Reports", () => {
	it("should read every report on the pages", () => {
		// A guard on the parsing, which would otherwise turn this gate into a
		// no-op by matching nothing.
		for (let { name, text, quotes } of pages) {
			expect([name, quotes.length]).toEqual([
				name,
				text.split("╭─┤").length - 1,
			])
		}
	})

	it("should quote every report copied from a showcase under its name", () => {
		let renamed = pages
			.find(({ name }) => name === REFERENCE)!
			.quotes.filter(({ fileName }) => !showcaseNames.includes(fileName))
			.flatMap((quote) =>
				showcaseNames
					.filter((showcase) =>
						showcaseReports
							.get(showcase)!
							.some(
								(report) =>
									withoutPlace(report) ===
									withoutPlace(quote.report),
							),
					)
					.map(
						(showcase) => `${headingOf(quote)} copies ${showcase}`,
					),
			)

		expect(renamed).toEqual([])
	})

	for (let { name, text, quotes } of pages) {
		let sources = sourcesOf(name)

		describe(name, () => {
			it("should store no source without a quote", () => {
				let headings = new Set(quotes.map(headingOf))

				expect(
					[...sources.keys()].filter(
						(heading) => !headings.has(heading),
					),
				).toEqual([])
			})

			for (let quote of quotes) {
				it(`should quote ${headingOf(quote)} as it is printed`, async () => {
					let showcase =
						name === REFERENCE
							? showcaseReports.get(quote.fileName)
							: undefined

					if (showcase !== undefined) {
						expect(
							showcase.includes(quote.report)
								? quote.report
								: closestTo(quote, showcase),
						).toBe(quote.report)

						return
					}

					let stored = sources.get(headingOf(quote))

					await expectPrinted(
						quote,
						stored?.map((files) => ({
							...filesOn(text),
							...files,
						})) ?? programsOf(text, quote),
					)
				})
			}
		})
	}
})
