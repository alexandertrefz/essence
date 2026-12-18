import type { Key } from "./keyInput"
import { cellsOf } from "./layout"
import { type Palette, style, type Theme } from "./theme"

// A line that a person types under a report. Its keys come from `readKeys`.

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function segmentsOf(text: string): Array<string> {
	return [...graphemes.segment(text)].map(({ segment }) => segment)
}

export class LinePrompt {
	readonly label: string
	private text: string

	constructor(label: string, text: string) {
		this.label = label
		this.text = text
	}

	// What was typed once the line is ended, null where it is given up, and undefined
	// while it goes on.
	take(key: Key): string | null | undefined {
		switch (key.name) {
			case "enter":
				return this.text
			case "escape":
				return null
			case "text":
				this.text += key.text
				break
			case "erase":
				this.text = {
					character: () =>
						segmentsOf(this.text).slice(0, -1).join(""),
					word: () => this.text.replace(/\S+\s*$|\s+$/, ""),
					line: () => "",
				}[key.what]()
				break
		}

		return undefined
	}

	// The line as it is drawn, with the hints where they fit. A long text loses its start,
	// since its end is what changes.
	render(
		theme: Theme,
		palette: Palette,
		width: number,
		hints: string,
	): string {
		let cursor = theme.inverse ? style(theme, "inverse", " ") : "_"
		let lead = `  ${palette.strong(`${this.label}:`)} `
		let least = 10
		let room = width - cellsOf(lead) - cellsOf(cursor)
		let end = cellsOf(hints) + 2

		if (room - end >= Math.min(least, cellsOf(this.text))) {
			room -= end
		} else {
			hints = ""
		}

		let shown = endOf(this.text, Math.max(1, room), theme)

		return `${lead}${shown}${cursor}${hints === "" ? "" : `  ${hints}`}`
	}
}

// As much of the end of a text as fits.
function endOf(text: string, width: number, theme: Theme): string {
	if (cellsOf(text) <= width) {
		return text
	}

	let kept: Array<string> = []
	let mark = theme.unicode ? "…" : "<"
	let room = width - 1

	for (let segment of segmentsOf(text).reverse()) {
		room -= cellsOf(segment)

		if (room < 0) {
			break
		}

		kept.unshift(segment)
	}

	return `${mark}${kept.join("")}`
}
