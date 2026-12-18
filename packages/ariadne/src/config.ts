import { characterWidth } from "./characterWidth"
import { type Color, Colors } from "./color"

// Possible character sets to use when rendering dynamic elements such as
// boxes and arrows.
export type CharSet = "unicode" | "ascii"

// How span offsets count. "char" counts Unicode code points, like ariadne's
// char spans. "utf16" counts UTF-16 code units, the JavaScript analogue of
// ariadne's byte spans.
export type IndexType = "char" | "utf16"

// The attachment point of inline label arrows.
export type LabelAttach = "start" | "middle" | "end"

// Where a report's code stands in its header: `[E03] Error: …` as upstream has
// it, or `Error[E03]: …` as rustc prints it.
export type CodePosition = "before" | "after"

// The colors of everything but the labels, which carry their own. `null` is the
// terminal's default text color.
export interface ReportColors {
	error: Color | null
	warning: Color | null
	advice: Color | null
	margin: Color | null
	// The margin beside rows that show no line of the source.
	skippedMargin: Color | null
	// Source text that no label covers.
	unimportant: Color | null
	// The words `Note` and `Help`.
	note: Color | null
	// The text a help's preview adds, and the signs under it.
	added: Color | null
}

// Upstream's colors. The greys are tuned for a dark background.
const defaultColors: ReportColors = {
	error: Colors.red,
	warning: Colors.yellow,
	advice: Colors.fixed(147),
	margin: Colors.fixed(246),
	skippedMargin: Colors.fixed(240),
	unimportant: Colors.fixed(249),
	note: Colors.fixed(115),
	added: Colors.green,
}

export interface ConfigOptions {
	// When label lines cross one-another, should there be a gap? The
	// alternative is to insert crossing characters, which interact poorly with
	// label colors. Defaults to `true`.
	crossGap: boolean
	// Where inline labels attach to their spans. Defaults to `"middle"`.
	labelAttach: LabelAttach
	// Where the code stands beside the kind. Defaults to `"before"`.
	codePosition: CodePosition
	// Remove gaps to minimise used space. Defaults to `false`.
	compact: boolean
	// Use underlines for label spans where possible. Defaults to `true`.
	underlines: boolean
	// Draw the source text that a label covers in bold. Defaults to `false`.
	boldLabels: boolean
	// Use arrows to point to the bounds of multi-line spans. Defaults to `true`.
	multilineArrows: boolean
	// Enable colored output. Defaults to `true`.
	color: boolean
	// Replaces the colors it names. The rest keep upstream's.
	colors: Partial<ReportColors>
	// Display width of tab characters. Defaults to `4`.
	tabWidth: number
	// Character set for boxes and arrows. Defaults to `"unicode"`.
	charSet: CharSet
	// How span offsets are interpreted. Defaults to `"char"`.
	indexType: IndexType
	// Minimise label crossings rather than prioritising label ordering.
	// Defaults to `false`.
	minimiseCrossings: boolean
	// Extra context lines shown around the start and end of labels.
	// Defaults to `0`.
	contextLines: number
	// Strip all ANSI escape codes from the output, including any contained in
	// user-provided messages. Defaults to `false`.
	stripAnsi: boolean
	// Number separate notes ("Note 1:", "Note 2:", ...). Defaults to `true`.
	enumerateNotes: boolean
	// Number separate help messages. Defaults to `true`.
	enumerateHelps: boolean
}

export class Config implements ConfigOptions {
	readonly crossGap: boolean = true
	readonly labelAttach: LabelAttach = "middle"
	readonly codePosition: CodePosition = "before"
	readonly compact: boolean = false
	readonly underlines: boolean = true
	readonly boldLabels: boolean = false
	readonly multilineArrows: boolean = true
	readonly color: boolean = true
	readonly colors: ReportColors = defaultColors
	readonly tabWidth: number = 4
	readonly charSet: CharSet = "unicode"
	readonly indexType: IndexType = "char"
	readonly minimiseCrossings: boolean = false
	readonly contextLines: number = 0
	readonly stripAnsi: boolean = false
	readonly enumerateNotes: boolean = true
	readonly enumerateHelps: boolean = true

	constructor(options: Partial<ConfigOptions> = {}) {
		Object.assign(this, options, {
			colors: { ...defaultColors, ...options.colors },
		})
	}

	errorColor(): Color | null {
		return this.filterColor(this.colors.error)
	}

	warningColor(): Color | null {
		return this.filterColor(this.colors.warning)
	}

	adviceColor(): Color | null {
		return this.filterColor(this.colors.advice)
	}

	marginColor(): Color | null {
		return this.filterColor(this.colors.margin)
	}

	skippedMarginColor(): Color | null {
		return this.filterColor(this.colors.skippedMargin)
	}

	unimportantColor(): Color | null {
		return this.filterColor(this.colors.unimportant)
	}

	noteColor(): Color | null {
		return this.filterColor(this.colors.note)
	}

	addedColor(): Color | null {
		return this.filterColor(this.colors.added)
	}

	filterColor(color: Color | null): Color | null {
		return this.color ? color : null
	}

	// Finds the character that should be drawn, and the number of times it
	// should be drawn, for the given source character at the given column.
	characterWidthOf(character: string, column: number): [string, number] {
		if (character === "\t") {
			// Find the column that the tab should end at
			let tabEnd =
				(Math.floor(column / this.tabWidth) + 1) * this.tabWidth
			return [" ", tabEnd - column]
		}

		if (/\s/u.test(character)) {
			return [" ", 1]
		}

		return [character, characterWidth(character)]
	}
}
