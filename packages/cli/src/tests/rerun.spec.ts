import { afterAll, describe, expect, it } from "bun:test"
import {
	chmodSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { TestRecord } from "@essence-lang/compiler/testing"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"
import type { TestEvent } from "@essence-lang/runtime/Testing"

import { createRerun, type RerunOptions } from "../rerun"
import { withFiles } from "./harness"

// The command a failed test prints has to run that test and no other. So these
// tests hand the printed line to a shell, as a person who pastes it does.

const ESSENCE = fileURLToPath(import.meta.resolve("../../bin/essence"))

// `essence` as a shell finds it, with caches of this spec's own.
const bin = mkdtempSync(path.join(tmpdir(), "essence-rerun-bin-"))

writeFileSync(
	path.join(bin, "essence"),
	`#!/bin/sh\nexec "${process.execPath}" "${ESSENCE}" "$@"\n`,
)
chmodSync(path.join(bin, "essence"), 0o755)

afterAll(() => {
	rmSync(bin, { recursive: true, force: true })
})

const environment = {
	...process.env,
	PATH: `${bin}${path.delimiter}${process.env.PATH}`,
	ESSENCE_CLI_CACHE: path.join(bin, "cache"),
	ESSENCE_RESULTS_CACHE: path.join(bin, "results"),
}

const DIVIDER = "=== next command ==="

async function printedCommands(
	directory: string,
	essenceArguments: Array<string> = [],
): Promise<Array<string>> {
	let { stderr } = await spawnAndWait(
		[
			process.execPath,
			ESSENCE,
			"test",
			...essenceArguments,
			"--color",
			"never",
		],
		{ cwd: directory, env: environment },
	)

	return stderr
		.split("\n")
		.filter((line) => line.startsWith("  essence test "))
		.map((line) => line.trim())
}

// The names of the tests that each command starts, in one run of the shell.
async function startedBy(
	shell: string,
	commands: Array<string>,
	directory: string,
): Promise<Array<Array<string>>> {
	let { stdout } = await spawnAndWait(
		[
			shell,
			"-c",
			commands
				.map((command) => `${command} --json`)
				.join(`\necho '${DIVIDER}'\n`),
		],
		{ cwd: directory, env: environment },
	)

	return stdout.split(`${DIVIDER}\n`).map((stream) =>
		stream
			.split("\n")
			.filter((line) => line.startsWith("{"))
			.map((line) => JSON.parse(line) as TestEvent)
			.flatMap((event) =>
				event.kind === "test-start"
					? [
							[
								path.basename(event.module ?? ""),
								...event.suitePath,
								event.name,
								...(event.row === null
									? []
									: [String(event.row)]),
							].join(" > "),
						]
					: [],
			),
	)
}

function failing(name: string, indent = "\t"): string {
	return [
		`${indent}test ${name} {`,
		`${indent}\texpect 1::is(2)`,
		`${indent}}`,
		"",
	].join("\n")
}

const names = [
	"tests {",
	failing('"adds"'),
	failing('"adds more"'),
	failing('"says \\"hello\\""'),
	failing('"costs $HOME and `date`"'),
	failing('"ends in a \\\\"'),
	failing('"it\'s great!"'),
	failing('"--watch is no flag here"'),
	failing('"km/h"'),
	failing('"*"'),
	failing('"shared"'),
	'\tsuite "outer" {',
	failing('"works"', "\t\t"),
	'\t\tsuite "inner" {',
	failing('"works"', "\t\t\t"),
	"\t\t}",
	"\t}",
	'\ttest "{size} doubles" across [1, 11] (size: Integer) {',
	"\t\texpect size::is(0)",
	"\t}",
	'\ttest "every size" across [1, 2] (size: Integer) {',
	"\t\texpect size::is(0)",
	"\t}",
	'\ttest "stays short" for any (numbers: List<Integer>) {',
	"\t\texpect numbers::length()::isLessThan(5)",
	"\t}",
	"}",
	"",
].join("\n")

const started = [
	"Names.es > adds",
	"Names.es > adds more",
	'Names.es > says "hello"',
	"Names.es > costs $HOME and `date`",
	"Names.es > ends in a \\",
	"Names.es > it's great!",
	"Names.es > --watch is no flag here",
	"Names.es > km/h",
	"Names.es > *",
	"Names.es > shared",
	"Names.es > outer > works",
	"Names.es > outer > inner > works",
	"Names.es > {size} doubles > 1 doubles > 0",
	"Names.es > {size} doubles > 11 doubles > 1",
	"Names.es > every size > every size > 0",
	"Names.es > every size > every size > 1",
	"Names.es > stays short",
]

const shells = ["sh", "bash", "zsh"].filter(
	(shell) => Bun.which(shell) !== null,
)

describe("The rerun command", () => {
	it(`runs its own test and no other in ${shells.join(", ")}`, async () => {
		await withFiles(
			{ "my tests/Names.es": names },
			async (directory) => {
				let commands = await printedCommands(directory)
				let answers = await Promise.all(
					shells.map((shell) =>
						startedBy(shell, commands, directory),
					),
				)

				for (let answer of answers) {
					expect(answer).toEqual(started.map((test) => [test]))
				}
			},
			"essence-rerun-",
		)
	}, 60_000)

	// An imported file's tests run too, and may have the same names.
	it("leaves out the same test of an imported file", async () => {
		let other = [
			"implementation { constant one = 1 }",
			"export { one }",
			"tests {",
			failing('"shared"'),
			"}",
			"",
		].join("\n")
		let importing = [
			'import { from "./Other.es" { one } }',
			"tests {",
			failing('"shared"').replace("1::is", "one::is"),
			"}",
			"",
		].join("\n")

		await withFiles(
			{ "Importing.es": importing, "Other.es": other },
			async (directory) => {
				let commands = await printedCommands(directory)

				expect(commands.toSorted()).toEqual([
					"essence test Importing.es --exact -f shared",
					"essence test Other.es --exact -f shared",
				])
				expect(
					await startedBy("sh", commands.toSorted(), directory),
				).toEqual([["Importing.es > shared"], ["Other.es > shared"]])
			},
			"essence-rerun-",
		)
	}, 60_000)

	// What draws nothing is spelled in the report, so the command spells it too.
	// Only `sh` may not read that spelling.
	it("spells a character that acts on the terminal", async () => {
		await withFiles(
			{
				"[slug].es": `tests {\n${failing('"erases\\u{1B}[2K it\'s\\nall"')}}\n`,
			},
			async (directory) => {
				let commands = await printedCommands(directory, ["[slug].es"])

				expect(commands).toEqual([
					"essence test \"[slug].es\" -f $'erases\\033[2K it\\'s\\012all'",
				])

				for (let shell of shells.filter((each) => each !== "sh")) {
					expect(await startedBy(shell, commands, directory)).toEqual(
						[["[slug].es > erases\x1b[2K it's\nall"]],
					)
				}
			},
			"essence-rerun-",
		)
	}, 60_000)

	it("repeats the flags without which the test would not run", async () => {
		let tagged = [
			"tests {",
			'\ttest "is slow" tagged slow {',
			"\t\texpect 1::is(2)",
			"\t}",
			"}",
			"",
		].join("\n")

		await withFiles(
			{
				"essence.json": '{ "test": { "skipTags": ["slow"] } }',
				"Tagged.es": tagged,
			},
			async (directory) => {
				let commands = await printedCommands(directory, [
					"--tag",
					"slow",
				])

				expect(commands).toEqual([
					'essence test Tagged.es --tag slow -f "is slow"',
				])
				expect(await startedBy("sh", commands, directory)).toEqual([
					["Tagged.es > is slow"],
				])
			},
			"essence-rerun-",
		)
	}, 60_000)

	describe("from a test's record", () => {
		let plain: RerunOptions = {
			programName: "essence",
			flags: [],
			cases: 100,
		}
		let record = (overrides: Partial<TestRecord> = {}): TestRecord => ({
			id: "\\/a\\/Season.es/adds",
			name: "adds",
			module: path.join(realpathSync(process.cwd()), "Season.es"),
			suitePath: [],
			row: null,
			state: "failed",
			reason: null,
			duration: 1,
			expectations: 1,
			failures: [],
			error: null,
			output: [],
			probes: [],
			snapshots: [],
			property: null,
			benchmark: null,
			...overrides,
		})
		let commandFor = (
			test: TestRecord,
			others: Array<TestRecord> = [],
			options: Partial<RerunOptions> = {},
		) => createRerun([test, ...others], { ...plain, ...options })(test)

		let property = {
			cases: 3,
			requested: 100,
			seed: "c0ffee",
			shrinks: 0,
			counterexample: [{ name: "a", value: "1" }],
			key: "adds",
			replayed: 0,
			stale: [],
			fromCorpus: false,
			encoded: null,
		}

		it("has none for a test without a file", () => {
			expect(commandFor(record({ module: null }))).toBeNull()
		})

		it("keeps the home directory outside the quotes", () => {
			expect(
				commandFor(
					record({ module: path.join(homedir(), "my app/A.es") }),
				),
			).toBe('essence test ~/"my app/A.es" -f adds')
		})

		it("draws a property's values again", () => {
			expect(commandFor(record({ property }))).toBe(
				"essence test Season.es --seed c0ffee -f adds",
			)
		})

		it("names the count of cases where a plain run has another", () => {
			expect(commandFor(record({ property }), [], { cases: 500 })).toBe(
				"essence test Season.es --seed c0ffee --cases 100 -f adds",
			)
		})

		it("does not mind a skipped test of a similar name", () => {
			expect(
				commandFor(record(), [
					record({
						id: "\\/a\\/Season.es/adds more",
						name: "adds more",
						state: "skipped",
					}),
				]),
			).toBe("essence test Season.es -f adds")
		})

		it("minds a test that a filter left out of this run", () => {
			expect(
				commandFor(record(), [
					record({
						id: "\\/a\\/Season.es/adds more",
						name: "adds more",
						state: "deselected",
					}),
				]),
			).toBe("essence test Season.es --exact -f adds")
		})
	})
})
