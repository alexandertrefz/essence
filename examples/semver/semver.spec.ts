import { afterAll, describe, expect, it } from "bun:test"
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

// The example's own tests are Essence. This checks that `essence test` runs
// them, and that every report the README quotes is one a run still prints.
const EXAMPLE = import.meta.dirname
const ESSENCE = path.join(
	EXAMPLE,
	"..",
	"..",
	"packages",
	"cli",
	"bin",
	"essence",
)

// Bundle and result caches of this run's own, so the spec neither reads nor
// fills the user's.
const cache = mkdtempSync(path.join(tmpdir(), "essence-semver-cache-"))
const results = mkdtempSync(path.join(tmpdir(), "essence-semver-results-"))

let directories: Array<string> = [cache, results]

afterAll(() => {
	for (let directory of directories) {
		rmSync(directory, { recursive: true, force: true })
	}
})

async function essence(
	directory: string,
	essenceArguments: Array<string>,
	env: Record<string, string> = {},
): Promise<{ code: number | null; out: string; err: string }> {
	let run = await spawnAndWait(
		[
			process.execPath,
			ESSENCE,
			...essenceArguments,
			// CI gets dots otherwise. A mutation run takes no reporter.
			...(essenceArguments[0] === "test" &&
			!essenceArguments.includes("--mutate")
				? ["--reporter", "tree"]
				: []),
			"--color",
			"never",
		],
		{
			cwd: directory,
			env: {
				...process.env,
				ESSENCE_CLI_CACHE: cache,
				ESSENCE_RESULTS_CACHE: results,
				...env,
			},
		},
	)

	return { code: run.code, out: run.stdout, err: run.stderr }
}

// What a reader's own runs leave beside the sources, which is not the example.
const LEFT_BEHIND = [
	path.join("broken", "__counterexamples__"),
	"__benchmarks__",
	"node_modules",
]

// A failing property test stores what it found beside its source. So a run
// that is meant to fail runs in a copy.
function copyOfExample(): string {
	let directory = mkdtempSync(path.join(tmpdir(), "essence-semver-"))

	directories.push(directory)

	cpSync(EXAMPLE, directory, {
		recursive: true,
		filter: (source) =>
			!LEFT_BEHIND.includes(path.relative(EXAMPLE, source)),
	})

	return directory
}

describe("examples/semver", () => {
	it("passes its own tests", async () => {
		let { code, out } = await essence(EXAMPLE, ["test"])

		expect(out).toContain("Version.es")
		expect(out).toContain("Range.es")
		expect(out).toContain("Semver.tests.es")
		expect(out).toMatch(/\{bump\} takes \{start\} to \{result\} +4 rows/)
		expect(out).toContain("Version::parse example")
		expect(out).toContain(
			"skipped: npm's prerelease rule is not modelled here",
		)
		expect(out).not.toContain("failed")
		expect(out).not.toContain("broken/")
		expect(code).toBe(0)
	})

	it("replays the stored counterexample on a green run", async () => {
		let { out } = await essence(EXAMPLE, ["test", "Version.es"])

		expect(out).toMatch(
			/numeric identifiers order as their numbers +100 cases · 1 replayed/,
		)
	})

	it("builds without the tests", async () => {
		let directory = mkdtempSync(path.join(tmpdir(), "essence-semver-"))

		directories.push(directory)

		let output = path.join(directory, "version.js")
		let build = await essence(EXAMPLE, [
			"build",
			"Version.es",
			"-o",
			output,
			"-q",
		])

		expect(build.err).toBe("")
		expect(build.code).toBe(0)
		expect(readFileSync(output, "utf8")).not.toContain(
			"reads a number only without a leading zero",
		)
	})

	it("names the Case no test builds", async () => {
		let { code, out } = await essence(EXAMPLE, [
			"test",
			"--coverage",
			"Range.es",
		])

		expect(out).toContain("Range::admits › case #Any")
		expect(out).toContain("Choice Range: #Any never constructed by a test")
		expect(code).toBe(0)
	})

	it("prints the mutation report the README quotes", async () => {
		let { code, out } = await essence(EXAMPLE, ["test", "--mutate"])
		let readme = readFileSync(path.join(EXAMPLE, "README.md"), "utf8")
		let quoted = /\$ essence test --mutate\n([\s\S]*?)```/.exec(readme)

		expect(quoted?.[1]?.trim()).toBe(
			out
				.split("\n")
				.map((line) => line.trimEnd())
				.join("\n")
				.trim(),
		)
		expect(code).toBe(0)
	})

	it("prints the coverage table the README quotes", async () => {
		let { out } = await essence(EXAMPLE, ["test", "--coverage"], {
			COLUMNS: "80",
		})
		let quoted =
			/\$ essence test --coverage\n\n([^]*?)```/.exec(
				readFileSync(path.join(EXAMPLE, "README.md"), "utf8"),
			)?.[1] ?? "nothing is quoted"

		expect(out).toContain(quoted)
	})

	it("holds every Method to its declaration", async () => {
		let { code, out } = await essence(EXAMPLE, ["test", "--contracts"])

		expect(out).toContain("contracts")
		expect(out).toMatch(/Version::core\(\) +25 cases/)
		expect(out).toMatch(/Range::admits\(_\) +25 cases/)
		expect(out).not.toContain("failed")
		expect(code).toBe(0)
	})

	// The bug the stored counterexample is kept for, put back.
	it("catches the old bug on the stored counterexample", async () => {
		let directory = copyOfExample()
		let file = path.join(directory, "Version.es")
		let fixed = "case #Numeric(theirs) { <- mine::compare(to theirs) }"
		let source = readFileSync(file, "utf8")

		expect(source).toContain(fixed)

		writeFileSync(
			file,
			source.replace(
				fixed,
				"case #Numeric(theirs) { <- mine::toString()::compare(to theirs::toString()) }",
			),
		)

		let { code, err } = await essence(directory, ["test", "Version.es"])

		expect(err).toContain("0 cases · 1 replayed")
		expect(err).toContain(
			"failed on a stored counterexample (1 re-run): a = 10  b = 2",
		)
		expect(err).toContain("1 failed")
		expect(code).toBe(1)
	})
})

describe("examples/semver/broken", () => {
	let directory = copyOfExample()

	async function broken(
		file: string,
		essenceArguments: Array<string> = [],
	): Promise<{ code: number | null; out: string; err: string }> {
		return essence(directory, [
			"test",
			path.join("broken", file),
			...essenceArguments,
		])
	}

	it("shows what each part of a failed expect held", async () => {
		let { code, err } = await broken("Bump.es")

		expect(err).toContain("'a minor bump keeps the patch' failed")
		expect(err).toContain("{ major = 1, minor = 3, patch = 0")
		expect(err).toContain("`is` compared 0 with 3")
		expect(code).toBe(1)
	})

	it("ends a test at a constant that does not fit", async () => {
		let { code, err } = await broken("Parse.es")

		expect(err).toContain("this constant failed")
		expect(err).toContain("Optional#Empty")
		expect(err).not.toContain("version.minor")
		expect(code).toBe(1)
	})

	it("shows the difference between two Lists", async () => {
		let { err } = await broken("Parse.es")

		expect(err).toContain("-     Identifier#Numeric(1),")
		expect(err).toContain('+     Identifier#Word("1"),')
	})

	// A seed draws by the file's path, and this copy has a path of its own.
	// So the pair is read off the report, not pinned. Some seeds draw a pair
	// that is already the smallest, which the report gives unshrunk.
	it("shrinks a failing property and replays it", async () => {
		let first = await broken("Sorting.es")
		let shrunk =
			/(?:shrunk to|after \d+ cases?): a = (\d+) {2}b = (\d+)/.exec(
				first.err,
			)

		expect(first.err).toMatch(
			/^ {2}essence test broken\/Sorting\.es --seed \w+ -f "versions rank/m,
		)
		expect(shrunk).not.toBeNull()
		expect(first.code).toBe(1)

		let [, a = "", b = ""] = shrunk ?? []

		// The pair disproves the belief: its numbers and its texts disagree.
		expect(Number(a) < Number(b)).not.toBe(a < b)

		let second = await broken("Sorting.es")

		expect(second.err).toContain("0 cases · 1 replayed")
		expect(second.err).toContain(
			`failed on a stored counterexample (1 re-run): a = ${a}  b = ${b}`,
		)
		expect(second.code).toBe(1)
	})

	it("names the row of a table that failed", async () => {
		let { code, err } = await broken("Caret.es")

		expect(err).toContain("✓ ^0.2.3 takes 0.2.9")
		expect(err).toContain("✗ ^0.2.3 takes 0.3.0")
		expect(code).toBe(1)
	})

	it("shows the lines a stored snapshot no longer holds", async () => {
		let { code, err } = await broken("Ladder.es")

		expect(err).toContain("Accept this run with `essence test --update`")
		expect(err).toContain("- 1.0.0-beta.11")
		expect(err).toContain("+ 1.0.0-beta.11")
		expect(code).toBe(1)
	})
})
