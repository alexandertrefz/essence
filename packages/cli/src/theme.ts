import { styleText } from "node:util"

import { stripAnsi } from "@essence-lang/ariadne"

import { splitPath } from "./paths"

// Colour and Unicode support are resolved once into a Theme, so renderers agree
// and specs build a plain Theme without a Terminal.

export type Style =
	| "reset"
	| "bold"
	| "dim"
	| "italic"
	| "underline"
	| "inverse"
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
	// Inverse video is not a colour, and neither is a line under a text. So a terminal
	// under `NO_COLOR` still draws them.
	inverse: boolean
	unicode: boolean
	symbols: {
		success: string
		error: string
		warning: string
		info: string
		pending: string
		changed: string
		// A test's marks are lighter than a compilation's, so a tree of many tests reads
		// by shape.
		pass: string
		fail: string
		skip: string
		// One test that passed, in a row of many.
		dot: string
		// And one that is still to run.
		dotPending: string
		bullet: string
		arrow: string
		// Between the parts of a test's place: its file, its suites and its name.
		step: string
		// Stand before how much a size went up or down.
		grew: string
		shrank: string
		bar: string
		// The parts of a bar's last cell, thinnest first. ASCII has none.
		barPartials: string
		barEmpty: string
		line: string
		// For what a list leaves out.
		ellipsis: string
		// The whitespace of a line in a diff, which nothing would show else.
		space: string
		tab: string
		carriageReturn: string
	}
}

const unicodeSymbols: Theme["symbols"] = {
	success: "✔",
	error: "✖",
	warning: "⚠",
	info: "ℹ",
	pending: "◌",
	changed: "✎",
	pass: "✓",
	fail: "✗",
	skip: "–",
	dot: "●",
	dotPending: "○",
	bullet: "·",
	arrow: "→",
	step: "›",
	grew: "▲",
	shrank: "▼",
	bar: "█",
	barPartials: "▏▎▍▌▋▊▉",
	barEmpty: "░",
	line: "─",
	ellipsis: "…",
	space: "·",
	tab: "→",
	carriageReturn: "␍",
}

const asciiSymbols: Theme["symbols"] = {
	success: "+",
	error: "x",
	warning: "!",
	info: "i",
	pending: "-",
	changed: "~",
	pass: "+",
	fail: "x",
	skip: "-",
	dot: ".",
	dotPending: "_",
	bullet: "*",
	arrow: "->",
	step: ">",
	grew: "^",
	shrank: "v",
	bar: "#",
	barPartials: "",
	barEmpty: ".",
	line: "-",
	ellipsis: "...",
	// Not a dot, which may well start a line.
	space: "~",
	tab: ">",
	carriageReturn: "\\r",
}

export function createTheme(
	color: boolean,
	unicode: boolean,
	inverse: boolean = color,
): Theme {
	return {
		color,
		inverse,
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
	let list = Array.isArray(styles) ? styles : [styles]
	let drawn = theme.color
		? list
		: list.filter(
				(each) =>
					(each === "inverse" || each === "underline") &&
					theme.inverse,
			)

	if (drawn.length === 0 || text === "") {
		return text
	}

	return styleText(resolveStyles(drawn), text, { validateStream: false })
}

// It worked, it failed, or it worked and something needs a look.
export type Verdict = "worked" | "failed" | "lookHere"

// Renderers ask for what a piece of text means, never for a colour, so a colour
// keeps one meaning across every report. The one exception is a diff, whose sides are
// red and green. `format --diff` has one, and so does a failed test, which the
// Compiler's `render.ts` draws.
export type Token =
	| Verdict
	// Something the reader can type: a command, a flag.
	| "typeable"
	// A value from the reader's program.
	| "value"
	// A size, a duration, a count or a percentage. It is emphasis, not colour: a
	// number that carries a verdict takes the verdict's token instead.
	| "measure"
	// The filled part of a bar, quieter than the number it stands beside.
	| "bar"
	// The folder of a path, so that the name of the file stands out.
	| "folder"
	// The part of a name that a filter matched. It is no colour either.
	| "matched"
	// Secondary text beside the point of a line.
	| "context"
	// Decoration: separators, rules, bullets.
	| "chrome"
	// The two sides of a diff.
	| "removed"
	| "added"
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
	measure: ["bold"],
	bar: ["dim"],
	folder: ["dim"],
	matched: ["underline"],
	context: ["dim"],
	chrome: ["gray"],
	removed: ["red"],
	added: ["green"],
	strong: ["bold"],
	placeholder: ["dim", "italic"],
}

export type Palette = Record<Token, (text: string) => string> & {
	// The overall result of a run, such as `TESTS PASSED`. A run prints one, on the
	// line that says whether it worked. Besides it, each failed test opens with a
	// `FAIL` of its own.
	badge: Record<Verdict, (text: string) => string>
	// A path takes no colour, since none of the meanings is a place.
	path: (fileName: string) => string
}

// The verdict's colour in inverse video, so the text takes the terminal's own
// background and stays readable on a light and a dark theme. Where there is no
// block to fill, the badge is its words alone, without the padding.
function drawBadge(theme: Theme, styles: Array<Style>, text: string): string {
	return theme.inverse && text !== ""
		? style(theme, [...styles, "inverse", "bold"], ` ${text} `)
		: text
}

export function createPalette(
	theme: Theme,
	table: TokenTable = namedColorTable,
): Palette {
	let apply =
		(token: Token) =>
		(text: string): string =>
			style(theme, table[token], text)
	let badge =
		(verdict: Verdict) =>
		(text: string): string =>
			drawBadge(theme, table[verdict], text)

	return {
		worked: apply("worked"),
		failed: apply("failed"),
		lookHere: apply("lookHere"),
		typeable: apply("typeable"),
		value: apply("value"),
		measure: apply("measure"),
		bar: apply("bar"),
		folder: apply("folder"),
		matched: apply("matched"),
		context: apply("context"),
		chrome: apply("chrome"),
		removed: apply("removed"),
		added: apply("added"),
		strong: apply("strong"),
		placeholder: apply("placeholder"),
		badge: {
			worked: badge("worked"),
			failed: badge("failed"),
			lookHere: badge("lookHere"),
		},
		path: (fileName) => {
			let { folder, name } = splitPath(fileName)

			return `${apply("folder")(folder)}${name}`
		},
	}
}

// Re-exported from the Diagnostic renderer, which needs the same pattern.
export { stripAnsi }
