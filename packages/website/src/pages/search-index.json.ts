/*
 * The index the search palette fetches, built at build time, since the site is
 * static and small. One entry per docs page with its headings, so a query can
 * land on a section. `searchDepth` limits the headings and defaults to
 * `tocDepth`. A library type page sets it deeper, so its members are found by
 * name.
 */

import type { APIRoute } from "astro"
import { getCollection, render } from "astro:content"

import { findLibraryPage } from "../components/docs/library.ts"
import { SECTIONS } from "../content.config.ts"
import { docHref, sectionLabel } from "../lib/navigation.ts"
import type { SearchEntry } from "../lib/search.ts"
import {
	type Described,
	describeDiagnostics,
	describeLibrary,
	plainText,
} from "../lib/searchIndex.ts"

const DIAGNOSTICS = "reference/diagnostics"

const PAGE_KINDS = {
	article: "Page",
	guide: "Guide",
	reference: "Reference",
	type: "Type",
} as const

export const GET: APIRoute = async () => {
	let docs = await getCollection("docs")

	let ordered = [...docs].sort(
		(a, b) =>
			SECTIONS.indexOf(a.data.section) -
				SECTIONS.indexOf(b.data.section) ||
			a.data.order - b.data.order ||
			a.data.title.localeCompare(b.data.title),
	)

	let entries: SearchEntry[] = []

	for (let entry of ordered) {
		let { headings } = await render(entry)
		let { data, id } = entry
		let segments = id.split("/")
		let manifest =
			data.section === "library"
				? findLibraryPage(segments.at(-1)!)
				: undefined
		let described = new Map<string, Described>()

		if (manifest !== undefined) {
			described = describeLibrary(manifest)
		} else if (id === DIAGNOSTICS) {
			described = describeDiagnostics(entry.body ?? "")
		}

		entries.push({
			title: data.title,
			url: docHref(id),
			kind:
				data.section === "guides" ? "Guide" : PAGE_KINDS[data.template],
			summary: plainText(data.description),
			group:
				id === DIAGNOSTICS ? "Diagnostics" : sectionLabel(data.section),
			// The reference is its own root in the crumb, not filed under
			// `docs /`.
			crumb: (data.section === "reference"
				? segments
				: ["docs", ...segments]
			).join(" / "),
			mono: data.template === "type",
			headings: headings
				.filter(
					(heading) =>
						heading.depth >= 2 && heading.depth <= data.searchDepth,
				)
				.map(({ text, slug }) => ({
					text,
					slug,
					...described.get(text),
				})),
		})
	}

	return new Response(JSON.stringify(entries), {
		headers: { "content-type": "application/json; charset=utf-8" },
	})
}
