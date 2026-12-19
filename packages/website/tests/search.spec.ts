import { describe, expect, it } from "bun:test"

import { type SearchEntry, search, termsOf } from "../src/lib/search.ts"

function page(
	title: string,
	group: string,
	headings: SearchEntry["headings"] = [],
): SearchEntry {
	return {
		title,
		url: `/docs/${title}`,
		kind: "Page",
		summary: "",
		group,
		crumb: "docs",
		mono: false,
		headings,
	}
}

let entries = [
	page("Your first program", "Getting started"),
	page("Lists", "Language", [
		{ text: "First and last", slug: "first-and-last" },
	]),
	page("List", "Library", [
		{ text: "removeFirst", slug: "removefirst", kind: "Method" },
		{ text: "firstItems", slug: "firstitems", kind: "Method" },
		{ text: "firstItem", slug: "firstitem", kind: "Method" },
	]),
]

let found = (query: string, scope?: string) =>
	search(entries, termsOf(query), scope).map(({ label, rows }) => [
		label,
		rows.map((row) => row.title),
	])

describe("the search results", () => {
	it("start with the names that start with the query", () => {
		expect(found("first")).toEqual([
			["Library", ["firstItem", "firstItems", "removeFirst"]],
			["Getting started", ["Your first program"]],
			["Language", ["First and last"]],
		])
	})

	it("keep to a scope", () => {
		expect(found("first", "Language")).toEqual([
			["Language", ["First and last"]],
		])
		expect(found("first", "Guides")).toEqual([])
	})

	it("have every word of the query in one text", () => {
		expect(found("program first")).toEqual([
			["Getting started", ["Your first program"]],
		])
	})

	it("show more of a group within its scope", () => {
		let many = [
			page(
				"List",
				"Library",
				Array.from({ length: 9 }, (_, index) => ({
					text: `item${index}`,
					slug: `item${index}`,
				})),
			),
		]

		expect(search(many, ["item"])[0]!.rows).toHaveLength(4)
		expect(search(many, ["item"], "Library")[0]!.rows).toHaveLength(9)
	})
})
