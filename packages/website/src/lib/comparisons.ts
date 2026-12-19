/*
 * Which TypeScript block on a page is the comparison of which sample. A page
 * writes the sample first and the other language further down. The site shows
 * them as two tabs of one block.
 *
 * It works on a flat list of what stands next to each other on a page, so a
 * spec can check it without a build.
 */

export type Sibling =
	| {
			kind: "code"
			language: string
			/** Whether the block shows a file name, as its caption or comment. */
			isNamed: boolean
			/** Set by `alone` on a fence that compares with no sample above it. */
			isAlone: boolean
	  }
	/** The line `**Compared with JavaScript.**` on its own. */
	| { kind: "marker" }
	| { kind: "heading" }
	| { kind: "paragraph" }
	| { kind: "other" }

export interface Comparison {
	sample: number
	other: number
	/** The marker between the two, where there is one. */
	marker?: number
	/** The paragraph that says what differs. The marker's words open it. */
	comment?: number
}

const OTHER_LANGUAGES = new Set(["ts", "js"])

/**
 * Pairs each comparison with the nearest sample above it. There are two ways a
 * page writes one: under a marker, or right below the sample. A heading between
 * the two starts another subject, and so does a block in the other language,
 * since what follows compares with that one. A block with a file name that follows a
 * sample is a caller of it, so it only counts under a marker.
 */
export function comparisonsIn(siblings: Array<Sibling>): Array<Comparison> {
	let found: Array<Comparison> = []
	let sample: number | undefined

	for (let [index, sibling] of siblings.entries()) {
		if (sibling.kind === "heading") {
			sample = undefined
		}

		if (sibling.kind !== "code") {
			continue
		}

		if (sibling.language === "essence") {
			sample = index

			continue
		}

		if (sample === undefined || !OTHER_LANGUAGES.has(sibling.language)) {
			continue
		}

		let candidate = sample
		let above = siblings[candidate]

		sample = undefined

		let isMarked = siblings[index - 1]?.kind === "marker"
		let isBelow =
			candidate === index - 1 &&
			!sibling.isNamed &&
			above?.kind === "code" &&
			!above.isNamed

		if (sibling.isAlone || (!isMarked && !isBelow)) {
			continue
		}

		found.push({
			sample: candidate,
			other: index,
			...(isMarked ? { marker: index - 1 } : {}),
			...(isMarked && siblings[index + 1]?.kind === "paragraph"
				? { comment: index + 1 }
				: {}),
		})
	}

	return found
}
