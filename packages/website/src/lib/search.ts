/*
 * What the search palette does with its index: the scopes, the scoring and the
 * order of the results. Nothing here touches the page, so specs run it.
 *
 * Matching is a substring without regard to case. Fuzzy matching would be noise
 * in an index this small, where a query is nearly always the start of a name.
 * Every word of the query has to be in the same text.
 *
 * A word scores 40. It scores 40 more at the start of the text, or 25 more at
 * the start of a word in it. Up to 20 are for the share of the text it covers,
 * so a short title comes before a long one.
 */

export interface SearchHeading {
	text: string
	slug: string
	/** What the heading names. Absent for a plain section of a page. */
	kind?: string
	signature?: string
	/** How many further signatures the name has. */
	others?: number
	summary?: string
}

export interface SearchEntry {
	title: string
	url: string
	kind: string
	summary: string
	/** The scope the page belongs to, such as `Library`. */
	group: string
	/** `docs / language / lists`, which is searched and not shown. */
	crumb: string
	/** Whether the title is code, as a type page's is. */
	mono: boolean
	headings: SearchHeading[]
}

export interface SearchRow {
	title: string
	url: string
	kind: string
	/** The title of the page a heading is on. */
	page?: string
	signature?: string
	others?: number
	summary?: string
	mono: boolean
	group: string
	score: number
}

export interface SearchGroup {
	label: string
	rows: SearchRow[]
}

/** The groups of the results, in the order that decides between equal scores. */
export const GROUPS = [
	"Getting started",
	"Language",
	"Library",
	"Guides",
	"Reference",
	"Diagnostics",
] as const

/** The scope that has every group in it. */
export const EVERYTHING = "All"

/** What a reader can narrow the results to. */
export const SCOPES = [
	EVERYTHING,
	"Language",
	"Library",
	"Guides",
	"Reference",
	"Diagnostics",
] as const

// A section's heading counts for less than a page or a name.
const SECTION_WEIGHT = 0.6
const CRUMB_WEIGHT = 0.3

// So that one page cannot fill the palette. A scope has room for more.
const ROWS_PER_GROUP = 4
const ROWS_IN_SCOPE = 40

export function termsOf(query: string): string[] {
	return query.toLowerCase().split(/\s+/).filter(Boolean)
}

function scoreTerm(text: string, term: string): number {
	let index = text.toLowerCase().indexOf(term)

	if (index < 0) {
		return 0
	}

	let score = 40

	if (index === 0) {
		score += 40
	} else if (!/[a-z0-9]/i.test(text.charAt(index - 1))) {
		score += 25
	}

	return score + Math.round(20 * (term.length / text.length))
}

function scoreText(text: string, terms: readonly string[]): number {
	let scores = terms.map((term) => scoreTerm(text, term))

	return scores.length === 0 || scores.includes(0)
		? 0
		: scores.reduce((total, score) => total + score, 0) / scores.length
}

function rowsOf(entry: SearchEntry, terms: readonly string[]): SearchRow[] {
	let page: SearchRow = {
		title: entry.title,
		url: entry.url,
		kind: entry.kind,
		summary: entry.summary,
		mono: entry.mono,
		group: entry.group,
		score: Math.max(
			scoreText(entry.title, terms),
			scoreText(entry.crumb, terms) * CRUMB_WEIGHT,
		),
	}
	let headings = entry.headings.map((heading) => ({
		title: heading.text,
		url: `${entry.url}#${heading.slug}`,
		kind: heading.kind ?? "Section",
		page: entry.title,
		signature: heading.signature,
		others: heading.others,
		summary: heading.summary,
		mono: heading.kind !== undefined,
		group: entry.group,
		score:
			scoreText(heading.text, terms) *
			(heading.kind === undefined ? SECTION_WEIGHT : 1),
	}))

	return [page, ...headings].filter((row) => row.score > 0)
}

/**
 * The results by group. The group with the best result comes first, so a name
 * that starts with the query wins over a page that only mentions it.
 */
export function search(
	entries: readonly SearchEntry[],
	terms: readonly string[],
	scope: string = EVERYTHING,
): SearchGroup[] {
	let limit = scope === EVERYTHING ? ROWS_PER_GROUP : ROWS_IN_SCOPE
	let rows = entries
		.filter((entry) => scope === EVERYTHING || entry.group === scope)
		.flatMap((entry) => rowsOf(entry, terms))
		.sort((a, b) => b.score - a.score || a.title.length - b.title.length)

	return GROUPS.map((label) => ({
		label,
		rows: rows.filter((row) => row.group === label).slice(0, limit),
	}))
		.filter((group) => group.rows.length > 0)
		.sort((a, b) => b.rows[0]!.score - a.rows[0]!.score)
}
