import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { findCommand, globalOptions } from "./commands"
import { type CLIContext, issuesPage } from "./context"
import type { Crash } from "./crash"
import { stageLabels } from "./pipeline"
import { type Frame, framesOf, headOf, packagePath, shownFrame } from "./trace"

// The address of a new issue about a crash, with its text filled in.
//
// WARNING: what goes in here can end up in public. So it is put together from the
// toolchain's own words, and nothing is taken over from the program, its files or the
// machine. The message of the error is left out too, since it can quote the source.

const SHOWN_FRAMES = 6

// GitHub refuses a long address with an error, and some terminals draw no link past
// about 2000 characters.
export const LONGEST_ADDRESS = 2000

// The names of errors that the language has. Any other first word of a trace may be a
// text that something threw.
const ERRORS = new Set([
	"AggregateError",
	"Error",
	"EvalError",
	"RangeError",
	"ReferenceError",
	"SyntaxError",
	"TypeError",
	"URIError",
])

export function errorName(trace: string): string {
	let name = /^\w+/.exec(headOf(trace))?.[0] ?? ""

	return ERRORS.has(name) ? name : "Error"
}

// The name of a function can be computed, so it could come from the program. Only one
// that stands in the file of the toolchain is shown.
function isOwnName({ name, fileName }: Frame): boolean {
	let own = name?.split(/[.\s]/).at(-1) ?? ""

	if (!/^[\w$#]+$/.test(own)) {
		return false
	}

	try {
		return readFileSync(fileName, "utf8").includes(own)
	} catch {
		return false
	}
}

export function ownFrames(trace: string): Array<string> {
	// Those of the causes are in the report file.
	let [first = ""] = trace.split("\nCaused by: ")

	return framesOf(first)
		.filter(({ fileName }) => packagePath(fileName) !== null)
		.slice(0, SHOWN_FRAMES)
		.map((frame) =>
			shownFrame(isOwnName(frame) ? frame : { ...frame, name: null }),
		)
}

// The command and the names of its options, without files and values.
export function commandOutline({
	argv,
	programName,
}: Pick<CLIContext, "argv" | "programName">): string {
	let end = argv.indexOf("--")
	let command = findCommand(argv[0] ?? "") ?? findCommand("build")!
	let known = [...globalOptions, ...command.options]
	let { tokens } = parseArgs({
		args: end === -1 ? argv : argv.slice(0, end),
		options: Object.fromEntries(
			known.map(({ name, short, type }) => [
				name,
				{ type, ...(short === undefined ? {} : { short }) },
			]),
		),
		strict: false,
		allowPositionals: true,
		tokens: true,
	})
	let names = tokens.flatMap((token) =>
		token.kind === "option" && known.some(({ name }) => name === token.name)
			? [`--${token.name}`]
			: [],
	)

	return [programName, command.name, ...new Set(names)].join(" ")
}

function queryOf(title: string, body: string): string {
	// These two are allowed as they are, and the address stays shorter and readable.
	return new URLSearchParams({ title, body })
		.toString()
		.replaceAll("%2F", "/")
		.replaceAll("%3A", ":")
}

export function crashIssueAddress(
	context: CLIContext,
	runtime: string,
	crashes: Array<Crash>,
): URL {
	let [{ stage, trace } = { stage: null, trace: "" }] = crashes
	let doing =
		stage === null
			? ""
			: ` while ${stage === "format" ? "formatting" : stageLabels[stage]}`
	let name = errorName(trace)
	let frames = ownFrames(trace)
	let address = (shown: Array<string>): URL =>
		new URL(
			`${issuesPage}/new?${queryOf(
				`Compiler crash${doing}: ${name}`,
				[
					"```",
					`version: ${context.version}`,
					`command: ${commandOutline(context)}`,
					`platform: ${process.platform} ${process.arch}`,
					`runtime: ${runtime}`,
					"",
					name,
					...shown,
					"```",
					"",
					"The message of the error and the program are left out, since they can be private. Please add what you may share.",
				].join("\n"),
			)}`,
		)

	while (frames.length > 0 && address(frames).href.length > LONGEST_ADDRESS) {
		frames.pop()
	}

	return address(frames)
}
