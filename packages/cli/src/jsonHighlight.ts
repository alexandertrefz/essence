import type { Palette } from "./theme"

// A comment, a String with the colon that makes it a key, or another value. A
// String or a comment that never closes ends where the text does.
const JSON_PART =
	/(\/\/.*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?)(\s*:)?|-?\d[\d.eE+-]*|\b(?:true|false|null)\b/g

// Draws JSON the way a report draws Essence: values in colour, comments faint and
// the rest plain. The text may hold comments, and may be a part of a document. No
// style spans a line, since `less` ends every style with its line.
export function highlightJSON(text: string, palette: Palette): string {
	return text.replace(
		JSON_PART,
		(
			part: string,
			comment: string | undefined,
			quoted: string | undefined,
			colon: string | undefined,
		) => {
			if (comment !== undefined) {
				return comment.split("\n").map(palette.context).join("\n")
			}

			return quoted !== undefined && colon !== undefined
				? part
				: palette.value(part)
		},
	)
}
