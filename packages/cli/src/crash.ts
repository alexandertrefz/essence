import { createHash } from "node:crypto"
import {
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

import { cacheDirectory } from "@essence-lang/compiler/cache"
import { displayPath } from "@essence-lang/compiler/diagnostics/render"

import type { CLIContext } from "./context"
import { crashIssueAddress } from "./crashIssue"
import { wrap } from "./help"
import { link, visibleLength } from "./layout"
import { shownPath } from "./paths"
import { type CompileOutcome, ownDiagnostics, type StageName } from "./pipeline"
import { nameFiles } from "./report"
import {
	headOf,
	shownFrame,
	systemFailureOf,
	topFrame,
	withoutRuntimeFrames,
} from "./trace"

// What the command line says when the toolchain itself throws. See "Crash reports" in
// DEVELOPMENT.md.

// `format` is no stage of a compile, but it works on one file too.
type CrashStage = StageName | "format"

export type Crash = {
	// The stage that threw, where one did. A crash outside of a compile has neither
	// a stage nor a file.
	stage: CrashStage | null
	fileName: string | null
	trace: string
}

// A crash report keeps what a bug needs, and a compiler that crashes does so again. So
// a few are enough.
export const KEPT_REPORTS = 20

// How many crashes of different causes the screen shows. The report has them all.
const SHOWN_CRASHES = 3

const INDENT = "    "

// The crashes of a run, read off the Diagnostics that hold the trace of a throw.
export function crashesOf(
	outcomes: Array<
		Pick<CompileOutcome, "inputFileName" | "modules" | "diagnostics">
	>,
): Array<Crash> {
	return outcomes.flatMap((outcome) =>
		[
			...outcome.modules,
			{
				fileName: outcome.inputFileName,
				diagnostics: ownDiagnostics(outcome),
			},
		].flatMap(({ fileName, diagnostics }) =>
			diagnostics.flatMap(({ stack, stage }) =>
				stack === undefined
					? []
					: [
							{
								stage: (stage as StageName | undefined) ?? null,
								fileName,
								trace: stack,
							},
						],
			),
		),
	)
}

// What the toolchain was doing, such as `while inferring types in Standings.es`.
export function renderCrashPlace(
	stage: CrashStage | null,
	fileNames: Array<string>,
	name: (fileName: string) => string = shownPath,
): string {
	let doing: Record<CrashStage, string> = {
		read: "reading",
		parse: "parsing",
		enrich: "inferring types in",
		validate: "validating",
		simplify: "simplifying",
		optimise: "optimising",
		generate: "generating JavaScript for",
		bundle: "bundling",
		write: "writing the output of",
		format: "formatting",
	}

	return `while ${stage === null ? "compiling" : doing[stage]} ${nameFiles(
		fileNames.map(name),
	)}`
}

// #region The report file

function reportsDirectory(): string {
	return path.join(cacheDirectory("cli"), "crashes")
}

// The arguments as typed. Those of the program that `run` starts are left out, since
// they are no part of the crash and may hold a secret.
export function typedCommand({
	argv,
	programName,
}: Pick<CLIContext, "argv" | "programName">): string {
	let end = argv.indexOf("--")
	let own = end === -1 ? argv : argv.slice(0, end + 1)

	return [
		programName,
		...own.map((each) =>
			/[\s'"]/.test(each) ? JSON.stringify(each) : each,
		),
		...(own.length < argv.length
			? [`(${argv.length - own.length} more)`]
			: []),
	].join(" ")
}

function runtimeName(): string {
	return process.versions.bun === undefined
		? `Node ${process.versions.node}`
		: `Bun ${process.versions.bun}`
}

function issueAddress(context: CLIContext, crashes: Array<Crash>): URL {
	return crashIssueAddress(context, runtimeName(), crashes)
}

function reportText(context: CLIContext, crashes: Array<Crash>): string {
	return [
		"Essence crash report",
		"",
		"It names files and folders of this computer. Look through it before you share",
		"it. This address opens a new issue, filled in without any of them:",
		"",
		issueAddress(context, crashes).href,
		"",
		`version   ${context.version}`,
		`command   ${typedCommand(context)}`,
		`runtime   ${runtimeName()}`,
		`platform  ${process.platform} ${process.arch} ${os.release()}`,
		`time      ${new Date().toISOString()}`,
		...crashes.flatMap(({ stage, fileName, trace }) => [
			"",
			fileName === null
				? `while running ${context.programName}`
				: renderCrashPlace(stage, [fileName], (name) =>
						path.resolve(name),
					),
			"",
			trace,
		]),
		"",
	].join("\n")
}

function prune(directory: string, keep: string): void {
	let others = readdirSync(directory)
		.filter((name) => name.endsWith(".txt"))
		.map((name) => path.join(directory, name))
		.filter((file) => file !== keep)
		.map((file) => ({ file, modified: statSync(file).mtimeMs }))
		.sort((left, right) => right.modified - left.modified)

	for (let { file } of others.slice(KEPT_REPORTS - 1)) {
		rmSync(file, { force: true })
	}
}

type WrittenReport = { fileName: string } | { problem: string }

// Writes the report. Its name follows from the crashes, so the same crash after every
// save of a watch session takes one file. It writes at once, since the process may be
// about to end.
function writeReport(
	context: CLIContext,
	crashes: Array<Crash>,
): WrittenReport {
	let id = createHash("sha256")
		.update(
			JSON.stringify([
				context.version,
				crashes.map((each) => ({
					...each,
					trace: withoutRuntimeFrames(each.trace),
				})),
			]),
		)
		.digest("hex")
		.slice(0, 8)

	try {
		let directory = reportsDirectory()
		let fileName = path.join(directory, `crash-${id}.txt`)

		mkdirSync(directory, { recursive: true })
		writeFileSync(fileName, reportText(context, crashes))

		try {
			prune(directory, fileName)
		} catch {
			// A report too many only costs disk, and another run may be pruning too.
		}

		return { fileName }
	} catch (error) {
		return {
			problem:
				systemFailureOf(error)?.message ??
				(error instanceof Error ? error.message : String(error)),
		}
	}
}

// #endregion

// #region What the screen shows

// The crashes with the same cause as one entry, in the order they came.
function byCause(crashes: Array<Crash>): Array<{
	stage: CrashStage | null
	fileNames: Array<string>
	trace: string
}> {
	let causes = new Map<
		string,
		{ stage: CrashStage | null; fileNames: Set<string>; trace: string }
	>()

	for (let { stage, fileName, trace } of crashes) {
		let frame = topFrame(trace)
		let key = JSON.stringify([stage, frame ?? headOf(trace)])
		let cause = causes.get(key) ?? { stage, fileNames: new Set(), trace }

		if (fileName !== null) {
			cause.fileNames.add(fileName)
		}

		causes.set(key, cause)
	}

	return [...causes.values()].map((cause) => ({
		...cause,
		fileNames: [...cause.fileNames],
	}))
}

// The lines under a badge: where each crash was, and where the full report is. `isNamed`
// is whether the badge's own line says already what the toolchain was doing.
function renderDetails(
	context: CLIContext,
	crashes: Array<Crash>,
	report: WrittenReport,
	isNamed: boolean,
): Array<string> {
	let { palette, terminal } = context
	let causes = byCause(crashes)
	// The line above a batch only counts its files.
	let isPlaceKnown =
		isNamed && causes.length === 1 && causes[0]!.fileNames.length < 2
	let lines: Array<string> = []

	for (let { stage, fileNames, trace } of causes.slice(0, SHOWN_CRASHES)) {
		let frame = topFrame(trace)

		if (fileNames.length > 0 && !isPlaceKnown) {
			lines.push(renderCrashPlace(stage, fileNames))
		}

		if (frame !== null) {
			lines.push(palette.context(shownFrame(frame)))
		}
	}

	if (causes.length > SHOWN_CRASHES) {
		lines.push(
			palette.context(
				`and ${causes.length - SHOWN_CRASHES} more, which the report has`,
			),
		)
	}

	if ("problem" in report) {
		lines.push(
			palette.context(`The report was not saved. ${report.problem}`),
		)
	} else {
		let label = palette.context("full report")
		let shown = shownPath(report.fileName)
		let target = context.report.locationTarget(report.fileName, 1, 1)
		let file = palette.path(shown)
		let linked = target === null ? file : link(context.report, target, file)

		// A path that wraps is hard to copy, so it gets a line of its own.
		lines.push(
			...(INDENT.length + visibleLength(`${label}  ${shown}`) <=
			terminal.width
				? [`${label}  ${linked}`]
				: [label, linked]),
		)
	}

	// Without a file, the screen is the only place that has the trace.
	if (context.options.verbose || "problem" in report) {
		for (let { trace } of causes) {
			lines.push("", ...trace.split("\n").map(palette.chrome))
		}
	}

	return [
		...lines.map((line) => (line === "" ? line : `${INDENT}${line}`)),
		...renderInvitation(context, crashes),
	]
}

// The addresses that this process has printed whole.
const printed = new Set<string>()

// How to report a crash. Where the terminal draws no link, the address stands whole on a
// line of its own, so that it can be copied. A session prints each one once.
function renderInvitation(
	context: CLIContext,
	crashes: Array<Crash>,
): Array<string> {
	let { palette, terminal } = context
	let address = issueAddress(context, crashes)
	let say = (text: string): Array<string> =>
		wrap(text, terminal.width - INDENT.length).map(
			(line) => `${INDENT}${palette.context(line)}`,
		)
	let promise =
		"Nothing is sent by itself. Look through the text before you post it."

	if (context.report.hyperlinks) {
		return [
			`${INDENT}${link(
				context.report,
				address,
				palette.typeable("Open a new issue on GitHub"),
			)}`,
			...say(promise),
		]
	}

	if (printed.has(address.href)) {
		return []
	}

	printed.add(address.href)

	return [
		"",
		...say(`To report it, open this address in a browser. ${promise}`),
		"",
		address.href,
	]
}

// Writes the report of a run that crashed, and prints what goes under the line that
// says so. It does nothing where nothing crashed.
export function printCrashes(
	context: CLIContext,
	crashes: Array<Crash>,
	{
		print = context.terminal.err,
		isNamed = false,
	}: { print?: (text: string) => void; isNamed?: boolean } = {},
): void {
	if (crashes.length > 0) {
		print(
			renderDetails(
				context,
				crashes,
				writeReport(context, crashes),
				isNamed,
			).join("\n"),
		)
	}
}

// #endregion

// #region JSON

// What a tool is told of a crash. `report` is null where it could not be written.
export type JSONCrash = {
	report: string | null
	// The address of a new issue, filled in. Nothing opens it.
	issue: string
	places: Array<{
		file: string | null
		stage: CrashStage | null
		message: string
		frame: string | null
	}>
}

// The same for a tool, or null where nothing crashed. The trace goes to stderr where
// it was asked for, or where there is no file that has it.
export function crashForJSON(
	context: CLIContext,
	crashes: Array<Crash>,
): JSONCrash | null {
	if (crashes.length === 0) {
		return null
	}

	let report = writeReport(context, crashes)

	if (context.options.verbose || "problem" in report) {
		context.terminal.err(crashes.map(({ trace }) => trace).join("\n\n"))
	}

	return {
		report: "fileName" in report ? report.fileName : null,
		issue: issueAddress(context, crashes).href,
		places: crashes.map(({ fileName, stage, trace }) => {
			let frame = topFrame(trace)

			return {
				file: fileName === null ? null : displayPath(fileName),
				stage,
				message: headOf(trace),
				frame: frame === null ? null : shownFrame(frame),
			}
		}),
	}
}

// The line that `test --json` writes between its events.
export function crashEvent(crash: JSONCrash): string {
	return JSON.stringify({ schema: 1, kind: "crash", ...crash })
}

// #endregion
