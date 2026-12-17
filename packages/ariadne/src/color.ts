// ANSI terminal colors, replacing the `yansi` crate used by the original
// ariadne. The renderer needs only foreground colors and dim, which is the
// terminal's own text color at a lower intensity.

export type Color =
	| { type: "named"; code: number }
	| { type: "fixed"; index: number }
	| { type: "rgb"; red: number; green: number; blue: number }
	| { type: "dim" }

function named(code: number): Color {
	return { type: "named", code }
}

const dim: Color = { type: "dim" }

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

// A style, or an operating system command such as the one that opens a link. A
// terminal takes a bell or a string terminator as the end of a command.
export const ANSI_PATTERN = /\x1b(?:\[[0-9;]*m|\][^\x07\x1b]*(?:\x07|\x1b\\))/g

export function stripAnsi(text: string): string {
	return text.replace(ANSI_PATTERN, "")
}
