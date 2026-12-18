import { describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { drawnDiff, unifiedDiff } from "../diff"
import { format } from "../index"
import { plainStyle } from "../report"

const style = plainStyle("esfmt")

function patchFor(source: string, name = "App.es"): string {
	let { refusal, text } = format(source)

	expect(refusal).toBeNull()

	return unifiedDiff(name, source, text)
}

function drawnFor(source: string): Array<string> {
	return drawnDiff(source, format(source).text, style)
}

async function inDirectory(
	body: (directory: string) => Promise<void>,
): Promise<void> {
	let directory = await mkdtemp(path.join(os.tmpdir(), "esfmt-diff-"))

	try {
		await body(directory)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

describe("the plain diff", () => {
	it("is the one that diff -u writes", () => {
		expect(
			patchFor(
				"implementation {\n  constant a = 1\n\n\n  // note\n  constant b = 2\n}\n",
			),
		).toBe(
			[
				"--- a/App.es",
				"+++ b/App.es",
				"@@ -1,7 +1,6 @@",
				" implementation {",
				"-  constant a = 1",
				"+\tconstant a = 1",
				" ",
				"-",
				"-  // note",
				"-  constant b = 2",
				"+\t// note",
				"+\tconstant b = 2",
				" }",
				"",
			].join("\n"),
		)
	})

	it("is empty where nothing changes", () => {
		expect(patchFor("implementation {\n\tconstant a = 1\n}\n")).toBe("")
	})

	it("says that the source has no final line break", () => {
		expect(patchFor("implementation {\n\tconstant a = 1\n}")).toBe(
			[
				"--- a/App.es",
				"+++ b/App.es",
				"@@ -1,3 +1,3 @@",
				" implementation {",
				" \tconstant a = 1",
				"-}",
				"\\ No newline at end of file",
				"+}",
				"",
			].join("\n"),
		)
	})

	it("keeps changes that are far apart in hunks of their own", () => {
		let constants = Array.from(
			{ length: 20 },
			(_, index) => `\t// ${index}`,
		).join("\n")
		let patch = patchFor(
			`implementation {\n  // first\n${constants}\n  // last\n}\n`,
		)

		expect(patch.match(/^@@ .* @@$/gm)).toEqual([
			"@@ -1,5 +1,5 @@",
			"@@ -20,5 +20,5 @@",
		])
	})

	let long =
		'constant parts = [{ name = "bolt", count = 4 }, { name = "washer", count = 30 }, { name = "nut", count = 0 }]'

	for (let [name, fileName, source] of [
		[
			"a source without a final line break",
			"App.es",
			"implementation {\n  constant a = 1\n}",
		],
		[
			"one that only lacks it",
			"App.es",
			"implementation {\n\tconstant a = 1\n}",
		],
		[
			"Windows line endings",
			"App.es",
			"implementation {\r\n  constant a = 1\r\n}\r\n",
		],
		[
			"a name with a space",
			"My App.es",
			"implementation {\n  constant a = 1\n}\n",
		],
		[
			"a name that has to be quoted",
			'My "App".es',
			"implementation {\n  constant a = 1\n}\n",
		],
		[
			"blank lines at both ends",
			"App.es",
			"\n\n\nimplementation {\n\n\tconstant a = 1\n\n\n}\n\n\n",
		],
		[
			"lines that are broken up and joined",
			"App.es",
			`implementation {\n  ${long}\n  constant names = [\n    "a",\n    "b"\n  ]\n}\n`,
		],
		[
			"sections that are sorted",
			"App.es",
			'import {\n  from "./B.es" { d c }\n  from "./A.es" { b a }\n}\n\nimplementation {\n  constant x = a\n}\n\nexport {\n  x\n  a\n}\n',
		],
	] as Array<[string, string, string]>) {
		it(`is applied by git for ${name}`, async () => {
			await inDirectory(async (directory) => {
				let target = path.join(directory, fileName)

				await writeFile(target, source)

				let { code, stderr } = await spawnAndWait(
					["git", "apply", "--whitespace=nowarn", "-"],
					{ cwd: directory, input: patchFor(source, fileName) },
				)

				expect(stderr).toBe("")
				expect(code).toBe(0)
				expect(await readFile(target, "utf8")).toBe(format(source).text)
			})
		})
	}

	it("is applied by git for a long source with its layout taken apart", async () => {
		await inDirectory(async (directory) => {
			let patch = ""
			let wanted = new Map<string, string>()

			// One patch for several files, as a pipe gets it.
			for (let name of ["List.es", "Match.es", "Patterns.es"]) {
				let source = (await readFile(fixturePath(name), "utf8"))
					.replaceAll("\t", "  ")
					.replaceAll("\n\n", "\n\n\n")

				await writeFile(path.join(directory, name), source)
				patch += patchFor(source, name)
				wanted.set(name, format(source).text)
			}

			let { code, stderr } = await spawnAndWait(
				["git", "apply", "--whitespace=nowarn", "-"],
				{ cwd: directory, input: patch },
			)

			expect(stderr).toBe("")
			expect(code).toBe(0)

			for (let [name, text] of wanted) {
				expect(await readFile(path.join(directory, name), "utf8")).toBe(
					text,
				)
			}
		})
	})

	it.skipIf(Bun.which("patch") === null)(
		"is applied by patch, without a final line break too",
		async () => {
			await inDirectory(async (directory) => {
				let source = "implementation {\n  constant a = 1\n}"
				let target = path.join(directory, "App.es")

				await writeFile(target, source)

				let { code } = await spawnAndWait(["patch", "-p1"], {
					cwd: directory,
					input: patchFor(source),
				})

				expect(code).toBe(0)
				expect(await readFile(target, "utf8")).toBe(format(source).text)
			})
		},
	)
})

describe("the drawn diff", () => {
	it("draws the whitespace that changed, and no other", () => {
		expect(
			drawnFor(
				"implementation {\n  constant a = 1\n  constant bcd=2 \n}\n",
			),
		).toEqual([
			"    1   implementation {",
			"    2 - ··constant·a·=·1",
			"      + →   constant·a···=·1",
			"    3 - ··constant·bcd=2·",
			"      + →   constant·bcd·=·2",
			"    4   }",
		])
	})

	it("folds lines that are re-indented the same way, and says how many", () => {
		let body = (indent: string) =>
			[
				`${indent}// one`,
				`${indent}choice Level {`,
				`${indent}${indent}Empty,`,
				`${indent}${indent}Low,`,
				`${indent}}`,
				"",
				`${indent}constant a = 1`,
			].join("\n")

		expect(drawnFor(`implementation {\n${body("  ")}\n}\n`)).toEqual([
			"    1   implementation {",
			"    2 - ··// one",
			"      + →   // one",
			"      … 5 more lines re-indented the same way, and 1 blank line between them",
			"    9   }",
		])
	})

	it("does not fold a line that changes in another way", () => {
		let drawn = drawnFor(
			"implementation {\n  // a\n  // b\n   // c\n  // d\n  // e\n}\n",
		)

		expect(drawn.join("\n")).toContain("- ···// c")
		expect(drawn.join("\n")).not.toContain("more lines")
	})

	it("draws line endings and a missing final line break", () => {
		let drawn = drawnFor("implementation {\r\n\tconstant a = 1\r\n}")

		expect(drawn[0]).toBe("    1 - implementation {␍")
		expect(drawn.at(-2)).toBe("    3 - } (no final line break)")
		expect(drawn.at(-1)).toBe("      + }")
	})
})
