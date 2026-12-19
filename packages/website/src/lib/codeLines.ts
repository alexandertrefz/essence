/*
 * Changes to the lines of a highlighted block. Each one only wraps what is
 * there, so the text of the block is still the source and copies as such.
 *
 * Nothing here imports Astro or Shiki, so the root `tsc` program can check it
 * on a fresh clone.
 */

import { element, type FrameChild, type FrameElement } from "./codeFence.ts"
import { type ProgramFrame, resultColumn } from "./samples.ts"

export function textOf(node: FrameChild): string {
	return node.type === "text"
		? node.value
		: node.children.map(textOf).join("")
}

/** The lines of a highlighted `<pre>`, without the newlines between them. */
function linesOf(code: FrameElement): Array<FrameElement> {
	return code.children.filter((child) => child.type === "element")
}

function codeOf(pre: FrameElement): FrameElement | undefined {
	return pre.children.find(
		(child): child is FrameElement =>
			child.type === "element" && child.tagName === "code",
	)
}

// Splits the token that spans a column, and gives the index of the token that
// starts there. Shiki writes a line as a flat run of tokens.
function cut(line: FrameElement, column: number): number {
	let start = 0

	for (let [index, token] of line.children.entries()) {
		let text = textOf(token)

		if (column <= start) {
			return index
		}

		if (column < start + text.length) {
			let part = (value: string): FrameChild =>
				token.type === "text"
					? { type: "text", value }
					: { ...token, children: [{ type: "text", value }] }

			line.children.splice(
				index,
				1,
				part(text.slice(0, column - start)),
				part(text.slice(column - start)),
			)

			return index + 1
		}

		start += text.length
	}

	return line.children.length
}

/** Puts the columns from `from` to `to` of a line into a span of their own. */
export function wrapColumns(
	line: FrameElement,
	from: number,
	to: number,
	className: string,
): FrameElement {
	let first = cut(line, from)
	let end = cut(line, to)
	let span = element(
		"span",
		{ className: [className] },
		line.children.slice(first, end),
	)

	line.children.splice(first, end - first, span)

	return span
}

/**
 * Marks what each printing line prints. The `//` gets a span of its own, so the
 * page can show an arrow in its place.
 */
export function markResults(pre: FrameElement): void {
	let code = codeOf(pre)

	for (let line of code === undefined ? [] : linesOf(code)) {
		let text = textOf(line)
		let column = resultColumn(text)

		if (column !== undefined) {
			let result = wrapColumns(line, column, text.length, "result")

			wrapColumns(result, 0, "// ".length, "result__slashes")
		}
	}
}

/** Marks the lines a fence names. They are counted before any is folded. */
export function markLines(pre: FrameElement, marked: Set<number>): void {
	let code = codeOf(pre)

	for (let [index, line] of (code === undefined
		? []
		: linesOf(code)
	).entries()) {
		if (marked.has(index + 1)) {
			line.properties["data-marked"] = ""
		}
	}
}

/**
 * Marks the frame of a program and the one indent it gives each line of the
 * body, so that the page can hide both. A newline goes with the frame, or the
 * hidden lines would leave blank ones behind.
 */
export function markFrame(pre: FrameElement, frame: ProgramFrame): void {
	let code = codeOf(pre)

	if (code === undefined) {
		return
	}

	let lines = linesOf(code)
	let newline: FrameChild = { type: "text", value: "\n" }
	let end = lines.length - frame.tail
	let head = lines.slice(0, frame.head).flatMap((line) => [line, newline])
	let tail = lines.slice(end).flatMap((line) => [newline, line])
	let body = lines.slice(frame.head, end)

	for (let line of body) {
		if (textOf(line).startsWith("\t")) {
			wrapColumns(line, 0, 1, "program-indent")
		}
	}

	code.children = [
		element("span", { className: ["program-frame"] }, head),
		...body.flatMap((line, index) =>
			index === 0 ? [line] : [newline, line],
		),
		element("span", { className: ["program-frame"] }, tail),
	]
}
