import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { emptyOptions } from "../args"
import { createContext } from "../context"
import { run } from "../index"
import { openListCache } from "../listCache"
import type { ListedRecord } from "../testList"
import {
	closestName,
	drawMatches,
	rangesOf,
	renderList,
	renderListSummary,
} from "../testListReport"
import { stripAnsi } from "../theme"
import { createPalette, createTheme } from "../theme"
import { capture, withFiles, within } from "./harness"

// `essence test --list`. What it names is held to what real runs of the same project say.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const NAMES = ["ESSENCE_CLI_CACHE", "ESSENCE_RESULTS_CACHE"] as const
const before = NAMES.map((name) => process.env[name])
let caches: string

beforeAll(() => {
	caches = mkdtempSync(path.join(tmpdir(), "essence-list-caches-"))
	process.env.ESSENCE_CLI_CACHE = path.join(caches, "cli")
	process.env.ESSENCE_RESULTS_CACHE = path.join(caches, "results")
})

afterAll(() => {
	for (let [index, name] of NAMES.entries()) {
		if (before[index] === undefined) {
			delete process.env[name]
		} else {
			process.env[name] = before[index]
		}
	}

	rmSync(caches, { recursive: true, force: true })
})

async function essence(directory: string, ...argv: Array<string>) {
	return await within(directory, () => capture(() => run(["test", ...argv])))
}

async function events(
	directory: string,
	...argv: Array<string>
): Promise<Array<any>> {
	let { out } = await essence(directory, "--json", ...argv)

	return out
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
}

function kinds(all: Array<any>, kind: string): Array<any> {
	return all.filter((event) => event.kind === kind)
}

const project = {
	"essence.json": '{ "test": { "skipTags": ["slow"] } }\n',
	// Holds tests, and stands in the graph of two other files.
	"Score.es": `implementation {
	namespace Score for { points: Integer } {
		doubled() -> Integer {
			<- @.points::multiply(with 2)
		}

		raised(by amount: Integer) -> Integer {
			<- @.points::add(amount)
		}
	}

	/// Answers three.
	///
	/// @example
	///   expect three()::is(3)
	///
	/// @returns — three.
	function three() -> Integer {
		<- 3
	}
}

export {
	Score
}

tests {
	test "doubles a score" {
		expect { points = 2 }::doubled()::is(4)
	}

	benchmark "doubling" {
		expect { points = 2 }::doubled()::is(4)
	}
}
`,
	"Score.tests.es": `import {
	from "./Score.es" { Score }
}

tests {
	constant limit = 12

	suite "totals" tagged fast {
		test "adds up to {limit}" {
			expect { points = 6 }::doubled()::is(limit)
		}

		suite "by 3/4" {
			test "km/h" tagged slow {
				expect { points = 1 }::raised(by 1)::is(2)
			}
		}

		test "waits" skipped "not yet" {
			expect { points = 1 }::raised(by 1)::is(2)
		}
	}

	test "{left} plus {right}" across [
		{ left = 1, right = "one" },
		{ left = 20, right = "two" },
	] ({ left, right }: { left: Integer, right: String }) {
		expect right::length()::is(3)
	}

	test "any sum" for any (n: Integer) {
		expect { points = n }::raised(by 0)::is(n)
	}
}
`,
	"nested/Names.tests.es": `import {
	from "../Score.es" { Score }
}

tests {
	test "sum {n::add(1)}" across [1, 41] (n: Integer) {
		expect { points = n }::raised(by 1)::is(n::add(1))
	}

	test "list {items}" across [["totals"], ["a", "b"]] (items: List<String>) {
		expect items::hasItems()
	}

	test "stays itself" tagged slow, odd {
		expect 1::is(1)
	}
}
`,
}

const focused = {
	"A.tests.es": `tests {
	suite "one" {
		test "alone" focused tagged fast {
			expect true
		}

		test "silent" skipped "later" {
			expect true
		}
	}

	test "beside it" {
		expect true
	}
}
`,
	"B.tests.es": `tests {
	test "elsewhere" tagged fast {
		expect true
	}

	benchmark "timed" focused {
		expect true
	}
}
`,
}

// Every way to narrow a run, alone and together.
const narrowed: Array<Array<string>> = [
	[],
	["--contracts"],
	["--no-contracts"],
	["--tag", "slow"],
	["--tag", "fast"],
	["--tag", "fast", "--skip-tag", "odd"],
	["--tag", "slow", "--tag", "fast"],
	["--skip-tag", "fast"],
	["--tag", "nobody"],
	["-f", "totals"],
	["-f", "totals/adds up to 12"],
	["-f", "adds up to {limit}"],
	["-f", "3/4/km"],
	["-f", "by 3/4", "--tag", "slow"],
	["-f", "20 plus"],
	["-f", "{left}"],
	["-f", " plus "],
	["-f", "sum 4"],
	["-f", 'list ["totals'],
	["-f", "nothing of the kind"],
	["-f", "doubl"],
	["-f", "doubl", "--bench"],
	["-f", "Score::raised", "--contracts"],
	["-f", "examples"],
	["-f", "{left} plus {right}/1"],
	["-f", "waits"],
	["--exact", "-f", "{left} plus {right}/1"],
	["--exact", "-f", "totals/by 3\\/4/km\\/h", "--tag", "slow"],
	["--exact", "-f", "doubles a score"],
	["--exact", "-f", "doubles a score", "Score.tests.es"],
	["--exact", "-f", "doubles"],
	["Score.tests.es"],
	["Score.es"],
	["Score.tests.es", "Score.es"],
	["nested"],
	["nested", "-f", "doubles"],
	["nested/Names.tests.es", "--contracts", "--tag", "odd"],
]

// The tests that a run started, left out and skipped, and what a list says of each.
async function compare(
	directory: string,
	argv: Array<string>,
): Promise<{ undecided: number }> {
	let ran = await events(directory, ...argv)
	let listed = await events(directory, "--list", ...argv)
	let started = kinds(ran, "test-start")
	let ids = (all: Array<any>): Array<string> => all.map(({ id }) => id)
	let selected = kinds(listed, "list-test")
	let undecided = new Set(ids(kinds(listed, "list-undecided")))

	// A project that does not compile would hold nothing to compare.
	expect(kinds(ran, "not-compiled")).toEqual([])
	expect(ran.length).toBeGreaterThan(2)

	// What the list names runs, in its order. Anything else that runs may match.
	expect(ids(selected)).toEqual(
		ids(started).filter((id) => !undecided.has(id)),
	)

	let names = new Map(started.map(({ id, name }) => [id, name]))

	for (let test of selected) {
		expect(test.module).toBe(
			started.find(({ id }) => id === test.id).module,
		)

		if (test.name !== null) {
			expect(test.name).toBe(names.get(test.id))
		}
	}

	// No test is missing, and every reason is the run's own.
	let tests = listed.filter(({ id }) => id !== undefined)
	let all = ran.filter(({ kind }) =>
		["test-start", "test-skip", "test-deselected"].includes(kind),
	)

	expect(ids(tests).toSorted()).toEqual(ids(all).toSorted())

	for (let { id, reason } of kinds(ran, "test-deselected")) {
		let test = tests.find((each) => each.id === id)

		expect([test.kind, test.reason]).toEqual(
			undecided.has(id)
				? ["list-undecided", undefined]
				: ["list-deselected", reason],
		)
	}

	expect(listed[0]).toMatchObject({
		kind: "list-start",
		tests: selected.length,
		focused: ran[0].focused,
	})
	expect(listed.at(-1)).toMatchObject({
		kind: "list-end",
		selected: selected.length,
		undecided: undecided.size,
		notCompiled: 0,
	})

	return { undecided: undecided.size }
}

describe("essence test --list — beside a run", () => {
	it("names the tests that a run with the same flags would run", async () => {
		await withFiles(project, async (directory) => {
			for (let argv of narrowed) {
				await compare(directory, argv)
			}
		})
	})

	it("does so where a test is focused", async () => {
		await withFiles(focused, async (directory) => {
			for (let argv of [
				[],
				["--bench"],
				["-f", "e"],
				["-f", "elsewhere"],
				["--tag", "fast"],
				["--skip-tag", "fast"],
				["B.tests.es"],
				["B.tests.es", "--bench"],
			]) {
				expect(await compare(directory, argv)).toEqual({ undecided: 0 })
			}
		})
	})

	it("leaves open only what a run alone can tell", async () => {
		await withFiles(project, async (directory) => {
			for (let [filter, count] of [
				// The two sums, and the two lists, which can print as anything.
				["sum 42", 4],
				["list", 0],
				["4", 4],
				["leader", 2],
				["stays", 2],
			] as const) {
				expect([
					filter,
					await compare(directory, ["-f", filter]),
				]).toEqual([filter, { undecided: count }])
			}
		})
	})
})

describe("essence test --list — the program", () => {
	it("runs nothing of it", async () => {
		await withFiles(
			{
				"Loud.es": `import {
	from host { terminal }
}

implementation {
	constant _seen = terminal::print("the module ran")
}

tests {
	constant _also = terminal::print("the setup ran")

	test "adds {1::add(1)}" {
		constant _last = terminal::print("the test ran")

		expect 1::is(1)
	}
}
`,
			},
			async (directory) => {
				for (let argv of [[], ["-f", "2"], ["--json"], ["--bench"]]) {
					let { code, err, out } = await essence(
						directory,
						"--list",
						...argv,
					)

					expect(out + err).not.toContain(" ran")
					expect(code).toBe(0)
				}

				let { err, out } = await essence(directory)

				expect(out + err).toContain("the module ran")
			},
		)
	})

	it("makes no bundle", async () => {
		await withFiles(project, async (directory) => {
			let cache = path.join(directory, "cli")
			let held = process.env.ESSENCE_CLI_CACHE

			process.env.ESSENCE_CLI_CACHE = cache

			try {
				await essence(directory, "--list")
			} finally {
				process.env.ESSENCE_CLI_CACHE = held
			}

			expect(() => readdirSync(cache)).toThrow()
		})
	})
})

describe("essence test --list — files that do not compile", () => {
	const broken = {
		"Broken.es": `implementation {
	constant wrong = missing
}

export { wrong }

tests {
	test "stops" {
		expect wrong::is(1)
	}
}
`,
		"Follows.tests.es": `import {
	from "./Broken.es" { wrong }
}

tests {
	test "follows" {
		expect wrong::is(1)
	}
}
`,
		"Fine.tests.es": `tests {
	test "holds" {
		expect 1::is(1)
	}
}
`,
	}

	it("names them, reports their errors and fails", async () => {
		await withFiles(broken, async (directory) => {
			// Twice, since what did not compile is never remembered.
			for (let _ of [1, 2]) {
				let { code, err, out } = await essence(directory, "--list")

				expect(code).toBe(1)
				expect(out).toBe("")
				expect(err).toContain("· holds")
				expect(err).toMatch(/✗ \S*Broken\.es {2}did not compile/)
				expect(err).toMatch(
					/✗ \S*Follows\.tests\.es {2}did not compile/,
				)
				expect(err.match(/error\[/g)).toHaveLength(1)
				expect(err).toContain("its tests are not listed")
				expect(err).toEndWith(
					"\n  LIST INCOMPLETE  1 of 1 test selected · 2 files did not compile\n",
				)
			}
		})
	})

	it("writes the event of a run for each", async () => {
		await withFiles(broken, async (directory) => {
			let listed = await events(directory, "--list")

			expect(kinds(listed, "not-compiled")).toEqual(
				kinds(await events(directory), "not-compiled"),
			)
			expect(listed.map(({ kind }) => kind)).toEqual([
				"list-start",
				"not-compiled",
				"not-compiled",
				"list-test",
				"list-end",
			])
			expect(listed.at(-1)).toMatchObject({ notCompiled: 2 })
		})
	})

	it("keeps the warnings for a run", async () => {
		await withFiles(
			{
				"Warns.tests.es": `tests {
	test "holds" {
		constant unused = 1

		expect 1::is(1)
	}
}
`,
			},
			async (directory) => {
				let run = await essence(directory)
				let list = await essence(directory, "--list")

				expect(run.err).toContain("warning[")
				expect(list).toMatchObject({ code: 0, err: "" })

				// One that is denied is an error, and the remembered list knows.
				let denied = await essence(
					directory,
					"--list",
					"--deny-warnings",
				)

				expect(denied.code).toBe(1)
				expect(denied.err).toContain("did not compile")
			},
		)
	})
})

// #region What is remembered

const imported = `implementation {
	constant half = 2
}

export { half }

tests {
	test "of the import" {
		expect half::is(2)
	}
}
`
const entry = (name: string, from = "./Half.es"): string => `import {
	from "${from}" { half }
}

tests {
	test "${name}" {
		expect half::is(2)
	}
}
`

async function names(directory: string): Promise<Array<string>> {
	let read = async () =>
		(await events(directory, "--list")).flatMap((event) =>
			event.kind === "list-test"
				? [event.name]
				: event.kind === "not-compiled"
					? [`✗ ${path.basename(event.entry)}`]
					: [],
		)
	let remembered = await read()
	let held = process.env.ESSENCE_RESULTS_CACHE

	process.env.ESSENCE_RESULTS_CACHE = "off"

	try {
		expect(remembered).toEqual(await read())
	} finally {
		process.env.ESSENCE_RESULTS_CACHE = held
	}

	return remembered
}

function listsOf(directory: string): string {
	let folder = path.join(caches, "results", "lists")
	let [file] = readdirSync(folder)
		.map((name) => path.join(folder, name))
		.filter((name) =>
			readFileSync(name, "utf8").includes(realpathSync(directory)),
		)

	return file!
}

describe("essence test --list — what it remembers", () => {
	it("checks an unchanged project only once", async () => {
		await withFiles(
			{ "Half.es": imported, "A.tests.es": entry("first") },
			async (directory) => {
				expect(await names(directory)).toEqual([
					"of the import",
					"first",
				])

				// A word that only the record has shows that it answered.
				let file = listsOf(directory)

				writeFileSync(
					file,
					readFileSync(file, "utf8").replaceAll("first", "held"),
				)

				let { out } = await essence(directory, "--list")

				expect(out).toContain("· held")

				// Only the changed file is asked again.
				writeFileSync(
					path.join(directory, "A.tests.es"),
					entry("second"),
				)
				expect(await names(directory)).toEqual([
					"of the import",
					"second",
				])
			},
		)
	})

	it("sees every change, also to an imported file", async () => {
		await withFiles(
			{
				"essence.json": "{}\n",
				"Half.es": imported,
				"A.tests.es": entry("first"),
				"B.tests.es": entry("other"),
			},
			async (directory) => {
				let write = (name: string, text: string): void =>
					writeFileSync(path.join(directory, name), text)

				expect(await names(directory)).toEqual([
					"of the import",
					"first",
					"other",
				])

				// A test that is renamed, and one that is gone.
				write(
					"Half.es",
					imported.replace("of the import", "a new name"),
				)
				expect(await names(directory)).toEqual([
					"a new name",
					"first",
					"other",
				])
				write("Half.es", imported.replace(/tests \{[^]*/, ""))
				expect(await names(directory)).toEqual(["first", "other"])

				// Another type of the same name stops both importers.
				write("Half.es", imported.replace("= 2", '= "two"'))
				expect(await names(directory)).toEqual([
					"✗ A.tests.es",
					"✗ B.tests.es",
					"✗ Half.es",
				])
				write("Half.es", imported)
				expect(await names(directory)).toEqual([
					"of the import",
					"first",
					"other",
				])

				// An entry that is gone, an import that is gone, and a new file.
				rmSync(path.join(directory, "B.tests.es"))
				expect(await names(directory)).toEqual([
					"of the import",
					"first",
				])
				renameSync(
					path.join(directory, "Half.es"),
					path.join(directory, "Whole.es"),
				)
				expect(await names(directory)).toEqual([
					"✗ A.tests.es",
					"of the import",
				])
				write("A.tests.es", entry("first", "./Whole.es"))
				write("C.tests.es", entry("third", "./Whole.es"))
				expect(await names(directory)).toEqual([
					"of the import",
					"first",
					"third",
				])

				// The project says which directories are its own.
				write("essence.json", '{ "exclude": ["C.tests.es"] }\n')
				expect(await names(directory)).toEqual(
					await withoutMemory(directory),
				)
			},
		)
	})

	it("sees a link that leads to another file", async () => {
		await withFiles(
			{
				"left/Half.es": imported.replace("of the import", "left"),
				"right/Half.es": imported.replace("of the import", "right"),
				"A.tests.es": entry("first", "./linked/Half.es"),
			},
			async (directory) => {
				let linked = path.join(directory, "linked")

				symlinkSync(path.join(directory, "left"), linked)
				await names(directory)
				expect(
					(await essence(directory, "--list", "A.tests.es")).out,
				).toContain("· left")

				// Neither file changes.
				rmSync(linked)
				symlinkSync(path.join(directory, "right"), linked)
				expect(
					(await essence(directory, "--list", "A.tests.es")).out,
				).toContain("· right")
				await names(directory)
			},
		)
	})

	it("sees a JavaScript file that is gone", async () => {
		await withFiles(
			{
				"lower.js": "export let lower = (text) => text.toLowerCase()\n",
				"A.es": `import {
	from javascript "./lower.js" {
		lower(_ text: String) -> Result<String, JavaScriptFailure>
	}
}

tests {
	test "lowers" {
		expect 1::is(1)
	}
}
`,
			},
			async (directory) => {
				let first = await names(directory)

				expect(await names(directory)).toEqual(first)
				rmSync(path.join(directory, "lower.js"))
				expect(await names(directory)).toEqual(["✗ A.es"])
			},
		)
	})

	it("starts over where the file of the lists can not be read", async () => {
		await withFiles(
			{ "Half.es": imported, "A.tests.es": entry("first") },
			async (directory) => {
				let expected = await names(directory)

				for (let text of ["", "{", "null", '{"format":"older"}']) {
					writeFileSync(listsOf(directory) ?? "", text)
					expect(await names(directory)).toEqual(expected)
				}
			},
		)
	})

	it("keeps the text that was checked, not the one on the disk by then", async () => {
		await withFiles({ "A.es": "new\n" }, async (directory) => {
			let file = path.join(realpathSync(directory), "A.es")
			let open = () =>
				openListCache({
					root: directory,
					contracts: false,
					policy: { denyWarnings: false, severity: {} },
				})
			let listing = (text: string) => ({
				modules: [],
				texts: new Map([[file, text]]),
				links: new Map(),
			})

			await open().write([[file, listing("old\n")]])
			expect(open().read(file)).toBeNull()
			await open().write([[file, listing("new\n")]])
			expect(open().read(file)).toEqual([])
		})
	})
})

async function withoutMemory(directory: string): Promise<Array<string>> {
	let held = process.env.ESSENCE_RESULTS_CACHE

	process.env.ESSENCE_RESULTS_CACHE = "off"

	try {
		return await names(directory)
	} finally {
		process.env.ESSENCE_RESULTS_CACHE = held
	}
}

// #endregion

// #region What it shows

describe("essence test --list — the text", () => {
	it("folds a table, unless only the name of a row matched", async () => {
		await withFiles(project, async (directory) => {
			let all = await essence(directory, "--list", "Score.tests.es")

			expect(all.out).toContain("    · {left} plus {right}  2 rows\n")
			expect(all.out).toMatch(/– waits +skipped: not yet\n/)

			let one = await essence(directory, "--list", "-f", "20 plus")

			expect(one).toMatchObject({ code: 0, err: "" })
			expect(one.out).toContain(
				"    {left} plus {right}\n      · 20 plus two\n",
			)
			expect(one.out).not.toContain("waits")
		})
	})

	it("says what was left out, and why", async () => {
		await withFiles(project, async (directory) => {
			let { out } = await essence(directory, "--list")

			expect(out).toEndWith(
				"\n  10 of 14 tests selected · 1 skipped · 2 left out by tag · 1 only with --bench\n",
			)

			let verbose = await essence(directory, "--list", "--verbose")

			expect(verbose.out).toMatch(/– doubling +only with --bench\n/)
			expect(verbose.out).toMatch(/– km\/h +left out by tag\n/)
		})

		await withFiles(focused, async (directory) => {
			let { code, out } = await essence(directory, "--list")

			expect(code).toBe(0)
			expect(out).toMatch(/· alone +focused\n/)
			expect(out).toEndWith(
				"\n  1 of 5 tests selected · 3 not focused · 1 only with --bench\n",
			)
		})
	})

	it("helps with a filter or a tag that picks nothing", async () => {
		await withFiles(project, async (directory) => {
			let hint = async (...argv: Array<string>): Promise<string> => {
				let { code, err, out } = await essence(
					directory,
					"--list",
					"Score.tests.es",
					...argv,
				)

				expect(code).toBe(0)
				expect(out).toContain("\n  NO TESTS SELECTED  ")

				return err.trim()
			}

			expect(await hint("-f", "Totals")).toBe(
				'⚠ no test matches "Totals" · did you mean -f totals?',
			)
			expect(await hint("-f", "douples a")).toBe(
				'⚠ no test matches "douples a" · did you mean -f "doubles a"?',
			)
			expect(await hint("-f", "entirely different")).toBe(
				'⚠ no test matches "entirely different"',
			)
			expect(await hint("--tag", "fasst")).toBe(
				'⚠ no test carries tag "fasst" · did you mean fast?',
			)
			expect(await hint("--exact", "-f", "totals/wait")).toBe(
				'⚠ no test is called "totals/wait" · did you mean -f totals/waits?',
			)
		})
	})

	it("says so where there is no test at all", async () => {
		await withFiles(
			{ "A.es": "implementation {}\n" },
			async (directory) => {
				expect(await essence(directory, "--list")).toMatchObject({
					code: 0,
					err: "",
					out: "\n  NO TESTS SELECTED  no tests under the working directory\n\n",
				})
				expect(await events(directory, "--list")).toHaveLength(2)
			},
		)
	})

	it("prints nothing under --quiet where nothing is wrong", async () => {
		await withFiles(project, async (directory) => {
			expect(await essence(directory, "--list", "--quiet")).toMatchObject(
				{ code: 0, out: "", err: "" },
			)
		})
	})

	it("refuses what needs a run", async () => {
		await withFiles(project, async (directory) => {
			for (let flag of [
				["--watch"],
				["--mutate"],
				["--coverage"],
				["--coverage-report", "lcov"],
				["--coverage-out", "x"],
				["--update"],
				["--reporter", "dots"],
				["--reporter", "junit"],
				["--reporter", "junit", "--reporter-out", "x.xml"],
			]) {
				let { code, err } = await essence(directory, "--list", ...flag)

				expect([flag, code]).toEqual([flag, 2])
				expect(err).toContain(`--list and ${flag[0]} contradict`)
			}
		})
	})
})

describe("essence test --list — on GitHub Actions", () => {
	it("reports a broken file to the runner, and writes no job summary", async () => {
		await withFiles(
			{
				"Broken.tests.es":
					'tests {\n\ttest "::error::x" {\n\t\texpect missing\n\t}\n}\n',
				"Fine.tests.es":
					'tests {\n\ttest "::error::y" {\n\t\texpect true\n\t}\n}\n',
			},
			async (directory) => {
				let summary = path.join(directory, "summary.md")
				let { code, stderr } = await spawnAndWait(
					[process.execPath, binary, "test", "--list"],
					{
						cwd: directory,
						env: {
							...process.env,
							NO_COLOR: "1",
							CI: "true",
							GITHUB_ACTIONS: "true",
							GITHUB_WORKSPACE: directory,
							GITHUB_STEP_SUMMARY: summary,
						},
					},
				)

				expect(code).toBe(1)
				expect(
					stderr.match(/^::error file=Broken\.tests\.es/gm),
				).toHaveLength(1)
				// The name of a test is no command.
				expect(stderr).not.toMatch(/^\s*::error::/m)
				expect(readdirSync(directory)).not.toContain("summary.md")
			},
		)
	})
})

function record(
	name: string,
	overrides: Partial<ListedRecord> = {},
): ListedRecord {
	return {
		id: `A.es/${name.replaceAll("/", "\\/")}`,
		name,
		template: name,
		module: "/A.es",
		suitePath: [],
		row: null,
		tags: [],
		focused: false,
		benchmark: false,
		position: {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 2 },
		},
		state: "selected",
		reason: null,
		...overrides,
	}
}

describe("the text that a filter matched", () => {
	let mark = (text: string): string => `[${text}]`

	it("is marked wherever it stands", () => {
		for (let [text, filter, drawn] of [
			["a goal, a win", "a", "[a] go[a]l, [a] win"],
			["banana", "ana", "b[anana]"],
			["日本と日本", "日本", "[日本]と[日本]"],
			["👩‍👩‍👧 wins", "👩‍👩‍👧", "[👩‍👩‍👧] wins"],
			["é", "é", "[é]"],
			["b\nc", "\n", "b[\\u{A}]c"],
			["none", "x", "none"],
			["none", "", "none"],
		] as const) {
			expect(drawMatches(text, rangesOf(text, filter), mark)).toBe(drawn)
		}
	})

	let context = (color: boolean, inverse = color) => {
		let theme = createTheme(color, true, inverse)
		let { report } = createContext({ ...emptyOptions, color: "never" })

		return { ...report, theme, palette: createPalette(theme) }
	}
	let filters = {
		filter: "totals/sums",
		exact: false,
		tags: [],
		skipTags: [],
		bench: false,
	}
	let tests = [
		record("sums a row", {
			id: "A.es/totals/sums a row",
			suitePath: ["totals"],
		}),
	]
	let list = { tests, focused: false, matched: 1 }

	it("runs on from a suite into its test", () => {
		let [, suite, test] = renderList(list, [], filters, context(true))

		expect(suite).toContain("\x1b[4m\x1b[1mtotals\x1b[22m\x1b[24m")
		expect(test).toContain("\x1b[4msums\x1b[24m a row")
	})

	it("is underlined under NO_COLOR too, and is plain in a pipe", () => {
		let shown = renderList(list, [], filters, context(false, true)).join("")

		expect(shown).toContain("\x1b[4msums\x1b[24m a row")

		let piped = renderList(list, [], filters, context(false)).join("")

		expect(piped).toBe(stripAnsi(shown))
		expect(piped).not.toContain("\x1b")
	})

	it("keeps the column behind names of wide characters", () => {
		let wide = ["日本", "ab", "👍"].map((name) =>
			record(name, { benchmark: true }),
		)
		let lines = renderList(
			{ tests: wide, focused: false, matched: 3 },
			[],
			{ ...filters, filter: null },
			context(false),
		)

		expect(lines.slice(1)).toEqual([
			"    · 日本  benchmark",
			"    · ab    benchmark",
			"    · 👍    benchmark",
		])
	})

	it("stays within 60 columns without Unicode", () => {
		let theme = createTheme(false, false)
		let narrow = {
			...context(false),
			theme,
			palette: createPalette(theme),
		}

		expect(renderList(list, ["/B.es"], filters, narrow)).toEqual([
			"  /A.es",
			"    totals",
			"      * sums a row",
			"  x /B.es  did not compile",
		])
		expect(
			renderListSummary(list, narrow, {
				notCompiled: 0,
				hasCrashed: false,
			}),
		).toBe("  1 of 1 test selected")
	})

	it("names the closest text in the names", () => {
		let named = [
			record("puts the leader first"),
			record("Über alles"),
			record("sums", { id: "A.es/totals/sums", suitePath: ["totals"] }),
		]

		for (let [filter, meant] of [
			["leadr", "leader"],
			["the laeder", "the leader"],
			["the leaderr", "the leader"],
			["LEADER FIRST", "leader first"],
			["über", "Über"],
			["total/sums", "totals/sums"],
			["x", null],
		] as const) {
			expect([filter, closestName(named, filter, false)]).toEqual([
				filter,
				meant,
			])
		}
	})
})

// #endregion
