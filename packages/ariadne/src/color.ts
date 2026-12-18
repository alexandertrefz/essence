// ANSI terminal colors, replacing the `yansi` crate used by the original
// ariadne. Dim and italic are styles of the terminal's own text color.

export type Color =
	| { type: "named"; code: number }
	| { type: "fixed"; index: number }
	| { type: "rgb"; red: number; green: number; blue: number }
	| { type: "dim" }
	| { type: "italic" }
	| { type: "bold"; color: Color | null }
	| { type: "inverse"; color: Color | null }

function named(code: number): Color {
	return { type: "named", code }
}

const dim: Color = { type: "dim" }
const italic: Color = { type: "italic" }

export const Colors = {
	black: named(30),
	red: named(31),
	green: named(32),
	yellow: named(33),
	blue: named(34),
	magenta: named(35),
	cyan: named(36),
	white: named(37),

	dim,
	italic,

	// A color in bold, or the terminal's own text color in bold.
	bold(color: Color | null): Color {
		return { type: "bold", color }
	},

	// The background in place of the text, in a color or in the terminal's own.
	inverse(color: Color | null): Color {
		return { type: "inverse", color }
	},

	fixed(index: number): Color {
		return { type: "fixed", index }
	},

	rgb(red: number, green: number, blue: number): Color {
		return { type: "rgb", red, green, blue }
	},
}

function styleCode(color: Color): string {
	switch (color.type) {
		case "named":
			return `${color.code}`
		case "fixed":
			return `38;5;${color.index}`
		case "rgb":
			return `38;2;${color.red};${color.green};${color.blue}`
		case "dim":
			return "2"
		case "italic":
			return "3"
		case "bold":
			return color.color === null ? "1" : `1;${styleCode(color.color)}`
		case "inverse":
			return color.color === null ? "7" : `7;${styleCode(color.color)}`
	}
}

// Wraps `text` in ANSI escape codes for the given color. A `null` color leaves the
// text unstyled, mirroring `Option<Style>` upstream.
export function paint(text: string, color: Color | null): string {
	if (color === null || text === "") {
		return text
	}

	return `\x1b[${styleCode(color)}m${text}\x1b[0m`
}

// Characters that each carry their own color. A run of one color shares one
// escape code, so that its words stay whole for a search through a log.
export function paintRuns(cells: Array<[string, Color | null]>): string {
	let painted = ""
	let run = ""
	let runColor: Color | null = null
	let runCode: string | null = null

	for (let [text, color] of cells) {
		let code = color === null ? null : styleCode(color)

		if (code !== runCode) {
			painted += paint(run, runColor)
			run = ""
			runColor = color
			runCode = code
		}

		run += text
	}

	return painted + paint(run, runColor)
}

// A style, or an operating system command such as the one that opens a link. A
// terminal takes a bell or a string terminator as the end of a command.
export const ANSI_PATTERN = /\x1b(?:\[[0-9;]*m|\][^\x07\x1b]*(?:\x07|\x1b\\))/g

export function stripAnsi(text: string): string {
	return text.replace(ANSI_PATTERN, "")
}
