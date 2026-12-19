/*
 * The headline a compiler report is folded under on a reading page: its code,
 * its message and where it points. The text around a report says what it
 * teaches, and the full report is one press away.
 *
 * Nothing here imports Astro or Sätteri, so the root `tsc` program can check it
 * on a fresh clone.
 */

import { element, type FrameElement } from "./codeFence.ts"

export interface Headline {
	severity: string
	code: string
	message: string
	/** File, line and column, as the report gives them. */
	location: string
	/** How many reports follow the first one in the same block. */
	more: number
}

// A report opens its block, and draws its location on the next line.
const REPORT = /^(\w+)\[([a-z-]+)\]: (.*)\n *╭─┤ (\S+:\d+:\d+) │/gm

/**
 * The headline of a block that opens with a report, or undefined. A block that
 * opens with anything else, such as a command, is a session and stays as it is.
 */
export function headlineOf(output: string): Headline | undefined {
	let reports = [...output.matchAll(REPORT)]
	let first = reports[0]

	if (first === undefined || first.index !== 0) {
		return undefined
	}

	let [, severity, code, message, location] = first as unknown as string[]

	return {
		severity: severity!,
		code: code!,
		message: message!,
		location: location!,
		more: reports.length - 1,
	}
}

export function foldReport(
	headline: Headline,
	report: FrameElement,
): FrameElement {
	let text = (className: string, value: string) =>
		element("span", { className: [className] }, [{ type: "text", value }])
	let more =
		headline.more === 0
			? []
			: [text("report__more", `and ${headline.more} more`)]

	return element(
		"details",
		{ className: ["report"], "data-severity": headline.severity },
		[
			element("summary", { className: ["report__headline"] }, [
				text("report__code", `[${headline.code}]`),
				{ type: "text", value: " " },
				text("report__message", headline.message),
				{ type: "text", value: " " },
				...more,
				{ type: "text", value: " " },
				text("report__location", headline.location),
			]),
			report,
		],
	)
}
