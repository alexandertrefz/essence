import { styleText } from "node:util"

import { stripAnsi } from "@essence-lang/ariadne"

// Colour and Unicode support are resolved once into a Theme, so renderers agree
// and specs build a plain Theme without a Terminal.

export type Style =
	| "reset"
	| "bold"
	| "dim"
	| "italic"
	| "underline"
	| "red"
	| "green"
	| "yellow"
	| "blue"
	| "magenta"
	| "cyan"
	| "white"
	| "gray"

export type Theme = {
	color: boolean
	unicode: boolean
	symbols: {
		success: string
		error: string
		warning: string
		info: string
		pending: string
		// A test's marks are lighter than a compilation's, so a tree of many tests reads
		// by shape.
		pass: string
		fail: string
		skip: string
		bullet: string
		arrow: string
		bar: string
		barEmpty: string
		line: string
	}
}

const unicodeSymbols: Theme["symbols"] = {
	success: "✔",
	error: "✖",
	warning: "⚠",
	info: "ℹ",
	pending: "◌",
	pass: "✓",
	fail: "✗",
	skip: "–",
	bullet: "·",
	arrow: "→",
	bar: "█",
	barEmpty: "░",
	line: "─",
}

const asciiSymbols: Theme["symbols"] = {
	success: "+",
	error: "x",
	warning: "!",
	info: "i",
	pending: "-",
	pass: "+",
	fail: "x",
	skip: "-",
	bullet: "*",
	arrow: "->",
	bar: "#",
	barEmpty: ".",
	line: "-",
}

export function createTheme(color: boolean, unicode: boolean): Theme {
	return {
		color,
		unicode,
		symbols: unicode ? unicodeSymbols : asciiSymbols,
	}
}

type StyleTextFormat = Parameters<typeof styleText>[0]

// `styleText` spells `gray` as `blackBright`.
function resolveStyles(styles: Array<Style>): StyleTextFormat {
	return styles.map((style) =>
		style === "gray" ? "blackBright" : style,
	) as StyleTextFormat
}

export function style(
	theme: Theme,
	styles: Style | Array<Style>,
	text: string,
): string {
	if (!theme.color || text === "") {
		return text
	}

	let list = Array.isArray(styles) ? styles : [styles]

	return styleText(resolveStyles(list), text, { validateStream: false })
}

// Renderers ask for what a piece of text means, never for a colour, so a colour
// keeps one meaning across every report.
export type Token =
	// A verdict.
	| "worked"
	| "failed"
	| "lookHere"
	// Something the reader can type: a command, a flag.
	| "typeable"
	// A value from the reader's program.
	| "value"
	// A size, a duration, a count or a percentage.
	| "measure"
	| "path"
	// Secondary text beside the point of a line.
	| "context"
	// Decoration: separators, rules, bullets.
	| "chrome"
	// Emphasis, not colour.
	| "strong"
	| "placeholder"

export type TokenTable = Record<Token, Array<Style>>

// The sixteen named colours every colour terminal draws. A 256-colour or 24-bit
// variant is another table, not an edit to every report.
export const namedColorTable: TokenTable = {
	worked: ["green"],
	failed: ["red"],
	lookHere: ["yellow"],
	typeable: ["cyan"],
	value: ["magenta"],
	measure: ["magenta"],
	path: ["cyan"],
	context: ["dim"],
	chrome: ["gray"],
	strong: ["bold"],
	placeholder: ["dim", "italic"],
}

export type Palette = Record<Token, (text: string) => string>

export function createPalette(
	theme: Theme,
	table: TokenTable = namedColorTable,
): Palette {
	let apply =
		(token: Token) =>
		(text: string): string =>
			style(theme, table[token], text)

	return {
		worked: apply("worked"),
		failed: apply("failed"),
		lookHere: apply("lookHere"),
		typeable: apply("typeable"),
		value: apply("value"),
		measure: apply("measure"),
		path: apply("path"),
		context: apply("context"),
		chrome: apply("chrome"),
		strong: apply("strong"),
		placeholder: apply("placeholder"),
	}
}

// Re-exported from the Diagnostic renderer, which needs the same pattern.
export { stripAnsi }

export function visibleLength(text: string): number {
	return stripAnsi(text).length
}
