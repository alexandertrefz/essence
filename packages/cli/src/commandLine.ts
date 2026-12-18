import { existsSync } from "node:fs"
import * as path from "node:path"
import { parseArgs } from "node:util"

import { defaultConfiguration } from "@essence-lang/compiler/configuration"
import { shellWord } from "@essence-lang/compiler/testing"

import {
	type Invocation,
	parseArguments,
	type Place,
	splitProgramArguments,
	toParseArgsOptions,
	type UsageError,
} from "./args"
import {
	type CommandSpec,
	defaultCommand,
	findCommand,
	optionsFor,
} from "./commands"
import { abbreviateHome } from "./paths"
import { resolveProjectOptions } from "./projectOptions"

// The command line as a usage error shows it: which of its words is wrong, which may be
// shown, and the command that was meant.

// A word, or one half of a word such as `--color=pink`.
export type Piece = {
	// The argument it stands in, counted from 0 after the program's name.
	index: number
	role: "command" | "option" | "value" | "file" | "separator" | "program"
	// The long names of the options it writes, or of the one it is the value of.
	names: Array<string>
	text: string
	// What joins it to the piece before, or null where it starts an argument.
	glue: "=" | "" | null
	// Whether it may appear in a log. See "Usage errors" in DEVELOPMENT.md.
	isPublic: boolean
}

export type Reading = {
	pieces: Array<Piece>
	wrong: Array<Piece>
	// The arguments that were meant, or null where that is not clear.
	corrected: Array<Piece> | null
}

// #region Reading the words

type Token = NonNullable<ReturnType<typeof parseArgs>["tokens"]>[number]
type OptionToken = Extract<Token, { kind: "option" }>

// A name that could be a password is not shown. Naming a source, or something that
// exists, could not be one.
function namesFile(text: string): boolean {
	return text.endsWith(".es") || existsSync(text)
}

// The argument that writes these options, with the value that is joined to it.
function readOption(
	argument: string,
	index: number,
	tokens: Array<OptionToken>,
	known: Set<string>,
): Array<Piece> {
	let last = tokens.at(-1)!
	let isLong = argument.startsWith("--")
	let piece = (text: string, isPublic: boolean): Piece => ({
		index,
		role: "option",
		names: tokens.map((token) => token.name),
		text,
		glue: null,
		isPublic,
	})
	let value = (
		text: string,
		glue: Piece["glue"],
		isPublic: boolean,
	): Piece => ({
		index,
		role: "value",
		names: [last.name],
		text,
		glue,
		isPublic,
	})

	if (last.inlineValue === true) {
		let name = argument.slice(0, argument.length - last.value.length)

		return [
			piece(isLong ? name.slice(0, -1) : name, true),
			value(last.value, isLong ? "=" : "", known.has(last.name)),
		]
	}

	let unknown = tokens.findIndex((token) => !known.has(token.name))

	// In `-pSECRET`, what follows the first letter can be its value. `-minify` is a
	// long option with a dash too few.
	if (isLong || unknown === -1 || known.has(argument.slice(1))) {
		return [piece(argument, true)]
	}

	let end = unknown + 2

	return argument.length === end
		? [piece(argument, true)]
		: [
				piece(argument.slice(0, end), true),
				value(argument.slice(end), "", false),
			]
}

// `intended` is the command that a misspelt one stands for.
function readPieces(
	argv: Array<string>,
	intended: CommandSpec | null,
): Array<Piece> {
	let { own, program } = splitProgramArguments(argv)
	let command = intended ?? findCommand(own[0] ?? "")
	let start = command === undefined ? 0 : 1
	let options = optionsFor(command ?? defaultCommand)
	let known = new Set(options.map((option) => option.name))
	let shorts = new Set(options.map((option) => option.short))
	let whole = (
		index: number,
		role: Piece["role"],
		isPublic: boolean,
		names: Array<string> = [],
	): Piece => ({
		index,
		role,
		names,
		text: argv[index]!,
		glue: null,
		isPublic,
	})
	let { tokens = [] } = parseArgs({
		args: own.slice(start),
		options: toParseArgsOptions(options),
		allowPositionals: true,
		strict: false,
		tokens: true,
	})
	let pieces = start === 0 ? [] : [whole(0, "command", true)]
	let takesNames = command?.name === "explain" || command?.name === "help"
	let words = new Set(command?.words?.flatMap(({ choices }) => choices))
	let grouped = new Map<number, Array<OptionToken>>()

	for (let token of tokens) {
		if (token.kind === "option") {
			grouped.set(token.index, [
				...(grouped.get(token.index) ?? []),
				token,
			])
		}
	}

	for (let token of tokens) {
		let index = token.index + start

		if (token.kind === "positional") {
			pieces.push(
				whole(
					index,
					"file",
					takesNames ||
						words.has(token.value) ||
						namesFile(token.value),
				),
			)
		} else if (token.kind === "option") {
			let group = grouped.get(token.index)!

			if (token !== group.at(-1)) {
				continue
			}

			pieces.push(...readOption(own[index]!, index, group, known))

			if (token.value !== undefined && token.inlineValue === false) {
				// `--out --minify` leaves a value out, so the next word is an option.
				let isPublic =
					!token.value.startsWith("-") ||
					known.has(token.value.slice(2)) ||
					shorts.has(token.value.slice(1))

				pieces.push(whole(index + 1, "value", isPublic, [token.name]))
			}
		}
	}

	if (own.length < argv.length) {
		pieces.push(whole(own.length, "separator", true))
		pieces.push(
			...program.map((text, position) =>
				whole(own.length + 1 + position, "program", namesFile(text)),
			),
		)
	}

	return pieces
}

// #endregion

// #region Finding the mistake

function findPlace(place: Place, pieces: Array<Piece>): Array<Piece> {
	let option = (name: string): Array<Piece> =>
		pieces
			.filter(
				({ role, names }) => role === "option" && names.includes(name),
			)
			.slice(-1)
	let files = pieces.filter(({ role }) => role === "file")

	switch (place.kind) {
		case "command":
		case "separator":
			return pieces.filter(({ role }) => role === place.kind)

		case "argument":
			return pieces
				.filter(({ index }) => index === place.index)
				.slice(0, 1)

		case "option":
			return option(place.name)

		case "value": {
			// The last one wins, as it does for the parser.
			let value = pieces.findLast(
				({ role, names, text }) =>
					role === "value" &&
					names.includes(place.name) &&
					text === place.text,
			)

			return value === undefined ? option(place.name) : [value]
		}

		case "file":
			return files
				.filter(
					({ text }) =>
						text === place.text ||
						path.normalize(text) === place.text,
				)
				.slice(0, 1)

		case "extraFiles":
			return files.slice(1)
	}
}

// How many files each command needs, and how many it takes.
const FILE_COUNTS: Record<string, [least: number, most: number]> = {
	build: [1, Infinity],
	watch: [1, Infinity],
	check: [1, Infinity],
	format: [1, Infinity],
	run: [1, 1],
	dump: [1, 1],
	explain: [1, 1],
}

// Whether a command gets past its arguments, and does not write over a source.
function canRun({
	command,
	files,
	options,
	rawArguments,
}: Invocation): boolean {
	if (options.help || options.version) {
		return true
	}

	// Standard input stands in for the files of `format`.
	let [least, most] = options.stdin
		? [0, 0]
		: (FILE_COUNTS[command.name] ?? [0, Infinity])
	let count =
		command.passthrough === true ? rawArguments.length : files.length
	let { coverageOut, execute, junit, out } = options

	return (
		count >= least &&
		count <= (execute ? 1 : most) &&
		// `--ot a.es b.es` lost the value of `--out`, and `a.es` is not it.
		![out, coverageOut, junit].some((each) => each?.endsWith(".es")) &&
		(count < 2 || out === undefined || path.extname(out) === "")
	)
}

function applyCorrection(
	argv: Array<string>,
	{ correction }: UsageError,
	wrong: Piece,
	pieces: Array<Piece>,
): Array<string> | null {
	if (correction === null) {
		return null
	}

	let { over = "part", words } = correction
	let replaced =
		over === "part"
			? [
					pieces
						.filter(({ index }) => index === wrong.index)
						.map(
							(piece) =>
								(piece.glue ?? "") +
								(piece === wrong ? words.join("") : piece.text),
						)
						.join(""),
				]
			: words

	return argv.toSpliced(
		wrong.index,
		over === "argumentAndNext" ? 2 : 1,
		...replaced,
	)
}

export function readCommandLine(
	argv: Array<string>,
	error: UsageError,
	programName: string,
): Reading {
	let misspelt = error.places.find((place) => place.kind === "command")
	let pieces = readPieces(
		argv,
		misspelt === undefined
			? null
			: (findCommand(misspelt.closest) ?? defaultCommand),
	)
	let wrong = [
		...new Set(error.places.flatMap((place) => findPlace(place, pieces))),
	]

	// The message names these files already.
	for (let piece of wrong) {
		piece.isPublic ||= error.places.some(({ kind }) => kind === "file")
	}

	let corrected =
		wrong.length === 1
			? applyCorrection(argv, error, wrong[0]!, pieces)
			: null

	if (corrected !== null) {
		try {
			let invocation = parseArguments(corrected, programName)

			resolveProjectOptions(
				invocation.options,
				defaultConfiguration(),
				invocation.command,
			)

			let meant = readPieces(corrected, null)

			// A command with a part left out could not be run as printed.
			if (
				canRun(invocation) &&
				meant.every(
					({ isPublic, text }) => isPublic || text === wrong[0]!.text,
				)
			) {
				// It shows every word, so the typed command may too.
				for (let piece of pieces) {
					piece.isPublic = true
				}

				return { pieces, wrong, corrected: meant }
			}
		} catch {
			// It has another mistake.
		}
	}

	return { pieces, wrong, corrected: null }
}

// #endregion

// A piece as a shell reads it back. A shell writes out `~` before it starts a command,
// and reads it only at the start of a word and outside quotes.
export function shellPiece(piece: Piece, isWholeArgument: boolean): string {
	let short = abbreviateHome(piece.text)

	if (!isWholeArgument || short === piece.text) {
		return shellWord(piece.text)
	}

	return short === "~" ? short : `~/${shellWord(short.slice(2))}`
}

// The pieces of each argument together, in order.
export function argumentsOf(pieces: Array<Piece>): Array<Array<Piece>> {
	let words: Array<Array<Piece>> = []

	for (let piece of pieces) {
		if (piece.glue === null) {
			words.push([piece])
		} else {
			words.at(-1)!.push(piece)
		}
	}

	return words
}

export function shellCommand(
	programName: string,
	pieces: Array<Piece>,
): string {
	return [
		programName,
		...argumentsOf(pieces).map((word) =>
			word
				.map(
					(piece) =>
						(piece.glue ?? "") +
						shellPiece(piece, word.length === 1),
				)
				.join(""),
		),
	].join(" ")
}
