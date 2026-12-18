import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { compileFile } from "@essence-lang/cli/src/pipeline.ts"
import { parseProjectConfiguration } from "@essence-lang/compiler/configuration"
import { renderDiagnostics } from "@essence-lang/compiler/diagnostics/render"
import { missingCapabilities } from "@essence-lang/compiler/embed/capabilities"
import { diskModuleHost, loadModuleGraph } from "@essence-lang/compiler/modules"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"
import { format } from "@essence-lang/formatter"

import { essenceSamples, javascriptFiles } from "../src/lib/samples"

// The reports a documentation page quotes, and what the compiler reports for
// the programs they could come from. `diagnosticReports.spec.ts` compares them.

/** Source files by name. */
export type Files = Record<string, string>

export interface Quote {
	/** The report without the spaces that end a line. */
	report: string
	code: string
	fileName: string
	/** The line and column the report gives, as `4:12`. */
	location: string
	/** The source lines the report shows, by line number. */
	lines: Map<number, string>
	/** The page line the quote starts on, counted from 1. */
	line: number
}

const REPORT =
	/(?:^ {2}FAIL .*\n(?: {2}essence test .*\n)?\n)?^\w+\[[a-z-]+\]: .*\n *╭─┤[\s\S]*?^─+╯/gm

// What `essence test` writes above the first report of a failed test.
const TEST_HEADING = /^ {2}FAIL .*\n(?: {2}essence test .*\n)?\n/

const HEADING = /^\w+\[([a-z-]+)\].*\n *╭─┤ (\S+?):(\d+:\d+) │/m

const CLI = path.resolve(import.meta.dirname, "../../cli/bin/essence")

// Where the pages pretend their programs are.
const SHOWN_DIRECTORY = "/Users/ada/shop"

// What a seed draws depends on the file's path, so a count of cases is not held
// to the page.
const CASES = /after \d+ cases?(?:, shrunk to)?/

/** A report as it is compared, whatever spaces and counts it holds. */
export function comparable(report: string): string {
	return report
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(CASES, "after some cases")
}

export function quotesOf(page: string): Array<Quote> {
	return [...page.matchAll(REPORT)].map((match) => {
		let [, code, fileName, location] = HEADING.exec(match[0])!

		return {
			report: comparable(match[0]),
			code: code!,
			fileName: fileName!,
			location: location!,
			lines: quotedLines(match[0]),
			line: page.slice(0, match.index).split("\n").length,
		}
	})
}

// A report that spans lines draws its arrows between the gutter and the source.
// The source then starts behind the arrow's head.
function quotedLines(report: string): Map<number, string> {
	let [excerpt] = report.split(/^ *│ (?:Help|Note)(?: \d+)?: /m)
	let rows = excerpt!.replace(TEST_HEADING, "").split("\n").slice(2)
	let arrow = rows
		.map((row) => row.indexOf("▶"))
		.find((column) => column !== -1)
	let lines = new Map<number, string>()

	for (let row of rows) {
		let numbered = /^ *(\d+) │ ?(.*)$/.exec(row)

		if (numbered !== null) {
			let shown =
				arrow === undefined ? numbered[2]! : row.slice(arrow + 2)

			lines.set(Number(numbered[1]), withTabs(shown.trimEnd()))
		}
	}

	return lines
}

// A report draws the tabs that open a line 4, 3, 2 and 1 cells wide.
function withTabs(shown: string): string {
	let source = shown.trimStart()
	let cells = shown.length - source.length
	let tabs = 0

	while (cells >= 4 - (tabs % 4)) {
		cells -= 4 - (tabs % 4)
		tabs += 1
	}

	return "\t".repeat(tabs) + " ".repeat(cells) + source
}

// The quoted lines stand in for the program's own, so a program a page changes
// by a line is recovered from the one it shows.
function withQuotedLines(program: string, quote: Quote): string {
	let lines = program.trimEnd().split("\n")

	for (let [number, text] of quote.lines) {
		while (lines.length < number) {
			lines.push("")
		}

		lines[number - 1] = text
	}

	return `${lines.join("\n")}\n`
}

const IS_TEST_RUN = new Set(["test-failed", "focused-tests-remain"])

/** The files a page names, which its other programs import. */
export function filesOn(page: string): Files {
	return Object.fromEntries([
		...javascriptFiles(page),
		...essenceSamples(page).flatMap(({ file, code }) =>
			file === undefined ? [] : [[file, code]],
		),
	])
}

/** The programs a quote could come from, read off its page. */
export function programsOf(page: string, quote: Quote): Array<Files> {
	let samples = essenceSamples(page).filter((sample) => !sample.fragment)
	let last = Math.max(...quote.lines.keys())
	let named = filesOn(page)
	let distance = (sample: { file: string | undefined; line: number }) =>
		sample.file === quote.fileName
			? 0
			: Math.abs(sample.line - quote.line) +
				(sample.line > quote.line ? page.length : 0)
	let shown = samples
		.filter(({ code }) => code.split("\n").length > last)
		.toSorted((one, other) => distance(one) - distance(other))
		.map(({ code }) => code)
	// A quote of a line or two needs no more around it than a block.
	let bare = IS_TEST_RUN.has(quote.code)
		? []
		: ["implementation {", "implementation {}\n\ntests {"].map(
				(opening) =>
					`${withQuotedLines(opening, quote).trimEnd()}\n}\n`,
			)

	return [...shown, ...bare, ""].map((program) => ({
		...named,
		[quote.fileName]: withQuotedLines(program, quote),
	}))
}

const SOURCE_FENCE = /^```\w*\n(?:\/\/ file: (\S+)\n)?([\s\S]*?)^```$/gm

/** The programs a file in `reportSources/` holds, by the report each gives. */
export function storedSources(text: string): Map<string, Array<Files>> {
	let stored = new Map<string, Array<Files>>()

	for (let section of text.split(/^## /m).slice(1)) {
		let heading = section.slice(0, section.indexOf("\n"))
		let [place] = heading.split(" ")
		let entry = place!.slice(0, place!.indexOf(":"))
		let files = Object.fromEntries(
			[...section.matchAll(SOURCE_FENCE)].map((fence) => [
				fence[1] ?? entry,
				fence[2]!,
			]),
		)

		stored.set(heading, [...(stored.get(heading) ?? []), files])
	}

	return stored
}

export function headingOf(quote: Quote): string {
	return `${quote.fileName}:${quote.location} \`${quote.code}\``
}

let reported = new Map<string, Promise<Array<string>>>()

/** Every report of the files, as the command that gives the quote prints it. */
export function reportsOf(files: Files, quote: Quote): Promise<Array<string>> {
	let seed = /--seed (\w+)/.exec(quote.report)?.[1]
	let key = JSON.stringify([files, quote.fileName, seed, quote.code])
	let known = reported.get(key)

	if (known === undefined) {
		known = report(files, quote, seed)
		reported.set(key, known)
	}

	return known
}

async function report(
	files: Files,
	{ fileName, code }: Quote,
	seed: string | undefined,
): Promise<Array<string>> {
	let directory = realpathSync(
		mkdtempSync(path.join(tmpdir(), "essence-quoted-")),
	)

	try {
		for (let [name, source] of Object.entries(files)) {
			let filePath = path.join(directory, name)

			mkdirSync(path.dirname(filePath), { recursive: true })
			writeFileSync(filePath, source)
		}

		let reports =
			fileName === "essence.json"
				? projectFileReports(files[fileName]!)
				: code === "missing-capability"
					? hostReports(path.join(directory, fileName), files)
					: code === "comment-before-code"
						? formatReports(files[fileName]!, fileName)
						: IS_TEST_RUN.has(code)
							? await testReports(directory, fileName, seed)
							: await checkReports(path.join(directory, fileName))

		return reports.map((each) =>
			comparable(each.replaceAll(directory, SHOWN_DIRECTORY).trimEnd()),
		)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

// As `essence check` prints them, with the tests and the line each Help asks
// for.
export async function checkReports(filePath: string): Promise<Array<string>> {
	let outcome = await compileFile({
		inputFileName: filePath,
		outputFileName: null,
		minify: false,
		sourcemap: false,
		tests: true,
		previewFixes: true,
	})

	return outcome.modules.flatMap(
		({ diagnostics, previews, sourceText, fileName }) =>
			diagnostics.map((diagnostic) =>
				// A page quotes a report without the tally that closes it.
				renderDiagnostics(
					[diagnostic],
					sourceText,
					path.basename(fileName),
					{
						color: false,
						previews: (each) => previews?.get(each) ?? [],
						tally: false,
					},
				),
			),
	)
}

async function testReports(
	directory: string,
	fileName: string,
	seed: string | undefined,
): Promise<Array<string>> {
	let { stderr } = await spawnAndWait(
		[
			process.execPath,
			CLI,
			"test",
			fileName,
			...(seed === undefined ? [] : ["--seed", seed]),
			"--color",
			"never",
		],
		{ cwd: directory },
	)

	// A page may quote a report with what stands above it, or alone.
	return [...stderr.matchAll(REPORT)].flatMap(([report]) => [
		report,
		report.replace(TEST_HEADING, ""),
	])
}

function projectFileReports(source: string): Array<string> {
	return parseProjectConfiguration(source, "/essence.json").problems.flatMap(
		({ diagnostics, sourceText }) =>
			diagnostics.map((diagnostic) =>
				renderDiagnostics([diagnostic], sourceText, "essence.json", {
					color: false,
					tally: false,
				}),
			),
	)
}

// What `essence format` refuses, which no compile reports.
function formatReports(source: string, fileName: string): Array<string> {
	return (format(source).refusal?.diagnostics ?? []).map((diagnostic) =>
		renderDiagnostics([diagnostic], source, fileName, {
			color: false,
			tally: false,
		}),
	)
}

// What a JavaScript host that hands in its terminal alone is told.
function hostReports(filePath: string, files: Files): Array<string> {
	let fileName = path.basename(filePath)
	let missing = missingCapabilities(
		loadModuleGraph(filePath, diskModuleHost).modules.values(),
		["terminal"],
	)

	return [...missing.values()].flat().map((diagnostic) =>
		renderDiagnostics([diagnostic], files[fileName]!, fileName, {
			color: false,
			tally: false,
		}),
	)
}
