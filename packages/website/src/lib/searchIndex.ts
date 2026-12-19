/*
 * What the search index says about a heading beyond its text: what it names,
 * its signature, and the first sentence of its documentation.
 */

import type { PageManifest } from "../../scripts/libraryManifest.ts"
import { firstSentence } from "../components/docs/library.ts"
import type { SearchHeading } from "./search.ts"

export type Described = Pick<
	SearchHeading,
	"kind" | "signature" | "others" | "summary"
>

/** Markdown as the plain text of one line, which is all a result shows. */
export function plainText(markdown: string): string {
	return markdown
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/\*\*([^*]*)\*\*/g, "$1")
		.replace(/\s+/g, " ")
		.trim()
}

/** A signature that the sources break over lines, on one line. */
export function oneLine(signature: string): string {
	return signature
		.replace(/\s+/g, " ")
		.replace(/([(<]) /g, "$1")
		.replace(/,? ([)>])/g, "$1")
		.replace(/- ?>/g, "->")
		.trim()
}

const MEMBER_KINDS = {
	method: "Method",
	"static method": "Static method",
	property: "Property",
	function: "Function",
} as const

/** What each name on a library page is, by the text of its heading. */
export function describeLibrary(page: PageManifest): Map<string, Described> {
	let described = new Map<string, Described>()
	let add = (name: string, value: Described) => {
		if (!described.has(name)) {
			described.set(name, value)
		}
	}
	let summaryOf = (texts: Array<string | null>) => {
		let text = texts.find((each) => each !== null && each !== "") ?? ""

		return text === "" ? undefined : plainText(firstSentence(text))
	}

	for (let { name, description } of page.protocols) {
		add(name, { kind: "Protocol", summary: summaryOf([description]) })
	}

	let members = Map.groupBy(
		page.groups.flatMap((group) => group.members),
		(member) => member.name,
	)

	for (let [name, named] of members) {
		let entries = named.flatMap((member) => member.entries)
		let signature = entries[0]?.signature

		add(name, {
			kind: MEMBER_KINDS[named[0]!.kind],
			signature: signature === undefined ? undefined : oneLine(signature),
			others: entries.length > 1 ? entries.length - 1 : undefined,
			summary: summaryOf([
				...named.map((member) => member.summary),
				...entries.map((entry) => entry.summary),
			]),
		})
	}

	for (let { name, description } of page.refinements) {
		add(name, { kind: "Refinement", summary: summaryOf([description]) })
	}

	for (let { name, description } of page.modes) {
		add(name, { kind: "Choice", summary: summaryOf([description]) })
	}

	for (let { name, description } of page.tower) {
		add(name, { kind: "Type", summary: summaryOf([description]) })
	}

	return described
}

/**
 * What each code on the Diagnostics page is. A code's section starts with its
 * severity in bold, and the sentence after that says what went wrong.
 */
export function describeDiagnostics(source: string): Map<string, Described> {
	let described = new Map<string, Described>()

	for (let [, code, severity, text] of source.matchAll(
		/^### `([^`]+)`\n+\*\*(\w+)\.\*\* (.+)$/gm,
	)) {
		described.set(code!, {
			kind: severity!,
			summary: plainText(firstSentence(text!)),
		})
	}

	return described
}
