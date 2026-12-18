import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { run } from "../index"
import { classNameOf, distinctNames, xmlAttribute, xmlText } from "../junit"
import { capture, withFiles, within } from "./harness"

const caches = mkdtempSync(path.join(tmpdir(), "essence-junit-"))
const own = {
	ESSENCE_CLI_CACHE: path.join(caches, "cli"),
	ESSENCE_RESULTS_CACHE: path.join(caches, "results"),
}
let previous: Record<string, string | undefined> = {}

beforeAll(() => {
	for (let [name, value] of Object.entries(own)) {
		previous[name] = process.env[name]
		process.env[name] = value
	}
})

afterAll(() => {
	for (let [name, value] of Object.entries(previous)) {
		if (value === undefined) {
			delete process.env[name]
		} else {
			process.env[name] = value
		}
	}

	rmSync(caches, { recursive: true, force: true })
})

// #region A strict reader

type Node = {
	name: string
	attributes: Record<string, string>
	children: Array<Node>
	text: string
}

const CHARACTER =
	// oxlint-disable-next-line no-control-regex
	/^[\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]*$/u
const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
}

function unescape(text: string): string {
	let read = text.replace(/&([^;&]*;?)/g, (whole, body: string) => {
		let [, number, name] = /^(?:#(\d+)|(\w+));$/.exec(body) ?? []
		let character =
			number === undefined
				? NAMED[name ?? ""]
				: String.fromCodePoint(Number(number))

		if (character === undefined) {
			throw new Error(`Not a reference: ${whole}`)
		}

		return character
	})

	if (!CHARACTER.test(read)) {
		throw new Error(`A character that XML forbids: ${JSON.stringify(read)}`)
	}

	return read
}

// Reads a document by the rules of XML 1.0, as far as the report uses them, and throws
// on whatever breaks one.
function readXML(document: string): Node {
	let declaration = '<?xml version="1.0" encoding="UTF-8"?>\n'

	if (!document.startsWith(declaration) || !document.isWellFormed()) {
		throw new Error("No declaration, or half a character")
	}

	let top: Node = { name: "", attributes: {}, children: [], text: "" }
	let open = [top]
	let rest = document.slice(declaration.length)

	for (let [token] of rest.matchAll(/<[^>]*>|[^<]+|</g)) {
		let parent = open.at(-1)!

		if (!token.startsWith("<")) {
			if (token.includes("]]>") || (parent === top && token.trim())) {
				throw new Error(`Text that can not stand here: ${token}`)
			}

			parent.text += unescape(token)
		} else if (token.startsWith("</")) {
			if (open.length === 1 || token !== `</${parent.name}>`) {
				throw new Error(`${token} closes <${parent.name}>`)
			}

			open.pop()
		} else {
			let [, name, written, isEmpty] =
				/^<([\w-]+)((?: [\w-]+="[^"<]*")*)(\/)?>$/.exec(token) ?? []

			if (name === undefined) {
				throw new Error(`Not a tag: ${token}`)
			}

			let pairs = [...written!.matchAll(/([\w-]+)="([^"]*)"/g)].map(
				([, key, value]) => {
					// A reader makes spaces of these.
					expect(value).not.toMatch(/[\t\n\r]/)

					return [key!, unescape(value!)] as const
				},
			)
			let node: Node = {
				name,
				attributes: Object.fromEntries(pairs),
				children: [],
				text: "",
			}

			expect(Object.keys(node.attributes)).toHaveLength(pairs.length)
			parent.children.push(node)

			if (isEmpty === undefined) {
				open.push(node)
			}
		}
	}

	if (open.length !== 1 || top.children.length !== 1) {
		throw new Error("Not one whole element")
	}

	return top.children[0]!
}

// The numbers a host shows have to be those of the cases.
function readReport(fileName: string): { root: Node; cases: Array<Node> } {
	let root = readXML(readFileSync(fileName, "utf8"))
	let cases = root.children.flatMap(({ children }) => children)
	let count = (nodes: Array<Node>, name: string): string =>
		`${nodes.filter((node) => node.children.some((each) => each.name === name)).length}`

	for (let { attributes, children, name } of [
		{ ...root, children: cases },
		...root.children,
	]) {
		expect(attributes).toMatchObject({
			tests: `${children.length}`,
			failures: count(children, "failure"),
			errors: count(children, "error"),
			skipped: count(children, "skipped"),
		})
		expect(name).toStartWith("testsuite")
	}

	for (let node of cases) {
		expect(node.name).toBe("testcase")
		expect(node.attributes.classname).not.toBe("")
		expect(node.attributes.time).toMatch(/^\d+\.\d{6}$/)
	}

	return { root, cases }
}

// #endregion

async function report(
	directory: string,
	...argv: Array<string>
): Promise<{ code: number; out: string; err: string }> {
	return within(directory, () =>
		capture(() =>
			run(
				[
					"test",
					"--reporter",
					"junit",
					"--jobs",
					"1",
					"--color",
					"never",
					...argv,
				],
				"essence",
			),
		),
	)
}

const varied = [
	"import {",
	"\tfrom host { terminal }",
	"}",
	"",
	"tests {",
	'\tsuite "a & <b>" {',
	'\t\ttest "prints" {',
	'\t\t\tterminal::print("]]> & <x> \\u{1B}[31mred\\u{1B}[0m \\u{0}")',
	'\t\t\tterminal::print("beside", to #Error)',
	"",
	"\t\t\texpect 1::is(1)",
	"\t\t}",
	"",
	'\t\ttest "row" across [1, 2] (n: Integer) {',
	"\t\t\texpect n::is(1)",
	"\t\t}",
	"\t}",
	"",
	'\ttest "later" skipped "not yet, \\"soon\\"" {',
	"\t\texpect 1::is(2)",
	"\t}",
	"}",
	"",
].join("\n")
const fine = 'tests {\n\ttest "holds" {\n\t\texpect 1::is(1)\n\t}\n}\n'
const broken = 'tests {\n\ttest "stops" {\n\t\texpect missing\n\t}\n}\n'

describe("essence test --reporter junit", () => {
	it("writes every test, and lists them as ever", async () => {
		await withFiles(
			{ "league/Varied.tests.es": varied },
			async (directory) => {
				mkdirSync(path.join(directory, ".git"))

				let folder = path.join(directory, "league")
				let { code, out, err } = await report(folder)
				let { root, cases } = readReport(path.join(folder, "junit.xml"))

				expect(code).toBe(1)
				expect(err).toContain("TESTS FAILED  2 passed · 1 failed")
				expect(out).toBe("  test report written to junit.xml\n")
				expect(root.name).toBe("testsuites")
				expect(
					root.children.map(({ attributes }) => attributes),
				).toEqual([
					expect.objectContaining({
						name: "league/Varied.tests.es",
						tests: "4",
						timestamp: expect.stringMatching(
							/^\d{4}-\d\d-\d\dT[\d:.]+Z$/,
						),
					}),
				])
				expect(cases.map(({ attributes }) => attributes.name)).toEqual([
					"a & <b> › prints",
					"a & <b> › row (row 1)",
					"a & <b> › row (row 2)",
					"later",
				])

				for (let { attributes } of cases) {
					expect(attributes).toMatchObject({
						file: "league/Varied.tests.es",
						classname: "league.Varied_tests",
					})
				}

				let [prints, first, second, later] = cases

				expect(prints!.children).toEqual([
					{
						name: "system-out",
						attributes: {},
						children: [],
						text: "]]> & <x> red \\u{0}\n",
					},
					{
						name: "system-err",
						attributes: {},
						children: [],
						text: "beside\n",
					},
				])
				expect(first!.children).toEqual([])
				expect(second!.children).toHaveLength(1)
				expect(second!.children[0]).toMatchObject({
					name: "failure",
					attributes: {
						type: "test-failed",
						message:
							"'a & <b> › row' (row 2) failed\nValue: n is 2\nNote: `is` compared 2 with 1",
					},
				})
				expect(second!.children[0]!.text).toContain("expect n::is(1)")
				expect(later!.children).toEqual([
					{
						name: "skipped",
						attributes: { message: 'not yet, "soon"' },
						children: [],
						text: 'not yet, "soon"',
					},
				])
			},
		)
	})

	it("has an error for a file that did not compile", async () => {
		await withFiles(
			{
				"Broken.tests.es": broken,
				"Fine.tests.es": fine,
				"Table.es":
					"implementation {\n\tconstant rows = missing\n}\n\nexport {\n\trows\n}\n",
				"Reader.tests.es": `import {\n\tfrom "./Table.es" { rows }\n}\n\n${fine.replace("1::is(1)", "rows::is(1)")}`,
			},
			async (directory) => {
				let { code } = await report(directory)
				let { cases } = readReport(path.join(directory, "junit.xml"))
				let errors = cases.filter(({ children }) =>
					children.some(({ name }) => name === "error"),
				)

				expect(code).toBe(1)
				expect(cases).toHaveLength(3)
				expect(
					errors.map(({ attributes }) => [
						attributes.classname,
						attributes.name,
					]),
				).toEqual([
					["Broken_tests", "did not compile"],
					["Reader_tests", "did not compile"],
				])
				expect(errors[0]!.children[0]).toMatchObject({
					attributes: {
						type: "unknown-name",
						message: "'missing' is not declared",
					},
					text: expect.stringContaining("expect missing"),
				})
				expect(errors[1]!.children[0]!.text).toContain("Table.es")
			},
		)
	})

	it("has an error for a file that no test reaches and that did not compile", async () => {
		await withFiles(
			{
				"Broken.es": "implementation {\n\tconstant rows = missing\n}\n",
				"Fine.tests.es": fine,
			},
			async (directory) => {
				let { code } = await report(directory, "--coverage")
				let { cases } = readReport(path.join(directory, "junit.xml"))

				expect(code).toBe(1)
				expect(
					cases.map(({ attributes, children }) => [
						attributes.classname,
						children.map(({ name }) => name),
					]),
				).toEqual([
					["Broken", ["error"]],
					["Fine_tests", []],
				])
			},
		)
	})

	it("is the same for results from the cache", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			let file = path.join(directory, "junit.xml")
			let read = () => readFileSync(file, "utf8")

			await report(directory)

			let live = read()
			let { out } = await report(directory)
			let steady = (text: string) =>
				text.replace(/ (time|timestamp)="[^"]*"/g, "")

			expect(out).toContain("1 of 1 entry cached")
			expect(steady(read())).toBe(steady(live))
			// The time is the one the test took when it ran.
			expect(/<testcase.*/.exec(read())![0]).toBe(
				/<testcase.*/.exec(live)![0],
			)
		})
	})

	it("fails where a focused test or the coverage fails the run", async () => {
		await withFiles(
			{
				"essence.json":
					'{ "test": { "coverage": { "minimum": { "lines": 100 } } } }\n',
				"Focused.tests.es": fine.replace('"holds"', '"holds" focused'),
				"Half.es": `implementation {\n\tfunction half(_ value: Integer) -> Integer {\n\t\t<- value::add(1)\n\t}\n}\n\n${fine}`,
			},
			async (directory) => {
				let file = path.join(directory, "junit.xml")
				let stated = ({ cases }: ReturnType<typeof readReport>) =>
					cases.map(({ attributes, children }) => [
						attributes.classname,
						attributes.name,
						children[0]?.attributes.type ??
							children[0]?.name ??
							"passed",
					])

				expect((await report(directory)).code).toBe(2)
				expect(stated(readReport(file))).toEqual([
					["Focused_tests", "holds", "passed"],
					[
						"Focused_tests",
						"has focused tests",
						"focused-tests-remain",
					],
					["Half", "holds", "skipped"],
				])

				writeFileSync(path.join(directory, "Focused.tests.es"), fine)

				expect((await report(directory, "--coverage")).code).toBe(3)
				expect(stated(readReport(file)).at(-1)).toEqual([
					"coverage",
					"reaches the minimum",
					"coverage-too-low",
				])
			},
		)
	})

	it("leaves out what a filter leaves out, and measures benchmarks", async () => {
		let bench =
			'tests {\n\tbenchmark "adding" {\n\t\texpect 2::is(2)\n\t}\n\n\ttest "holds" {\n\t\texpect 1::is(1)\n\t}\n}\n'

		await withFiles({ "Both.tests.es": bench }, async (directory) => {
			let file = path.join(directory, "junit.xml")
			let names = () =>
				readReport(file).cases.map(({ attributes }) => attributes.name)

			await report(directory)
			expect(names()).toEqual(["holds"])

			await report(directory, "--bench")
			expect(names()).toEqual(["adding", "holds"])
		})
	})

	it("says nothing under --quiet, and goes beside --json", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			let file = path.join(directory, "reports/unit.xml")
			let named = ["--reporter-out", "reports/unit.xml"]
			let quiet = await report(directory, "--quiet", ...named)

			expect(quiet).toEqual({ code: 0, out: "", err: "" })
			expect(readReport(file).cases).toHaveLength(1)
			rmSync(file)

			let { out } = await report(directory, "--json", ...named)

			expect(
				out
					.trimEnd()
					.split("\n")
					.map((line) => JSON.parse(line).kind)
					.at(-1),
			).toBe("run-end")
			expect(readReport(file).cases).toHaveLength(1)
		})
	})

	it("never leaves the report of an earlier run", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			let file = path.join(directory, "junit.xml")

			writeFileSync(file, "old")

			// Nothing matches, which ends the run before any test.
			expect((await report(directory, "gone/*.es")).code).not.toBe(0)
			expect(existsSync(file)).toBe(false)

			expect((await report(directory, "Gone.es")).code).toBe(1)
			expect(readReport(file).root.attributes.errors).toBe("1")

			rmSync(path.join(directory, "Fine.tests.es"))
			writeFileSync(file, "old")

			expect((await report(directory)).code).toBe(0)
			expect(readReport(file).cases).toEqual([])
		})
	})

	it("warns where the file can not be written", async () => {
		await withFiles({ "Fine.tests.es": fine }, async (directory) => {
			mkdirSync(path.join(directory, "junit.xml"))

			let { code, err } = await report(directory)

			expect(code).toBe(0)
			expect(err).toContain("could not write junit.xml: ")
		})
	})
})

describe("the parts of the report", () => {
	it("holds no character that XML 1.0 forbids", () => {
		let odd = "\0\b\t\n\v\r\x1b\ud800 \ufffe\uffff\x85 😀 & < > \" ' ]]>"
		let document = (content: string) =>
			`<?xml version="1.0" encoding="UTF-8"?>\n${content}\n`
		let shown =
			"\\u{0}\\u{8}\t\n\\u{B}\r\\u{1B}\ufffd \\u{FFFE}\\u{FFFF}\x85 😀 & < > \" ' ]]>"

		expect(readXML(document(`<a>${xmlText(odd)}</a>`)).text).toBe(shown)
		expect(
			readXML(document(`<a b="${xmlAttribute(odd)}"/>`)).attributes.b,
		).toBe(shown)
		expect(() => readXML(document("<a>\x1b</a>"))).toThrow()
		expect(() => readXML(document("<a>&#0;</a>"))).toThrow()
	})

	it("names a class by its file, and folders as packages", () => {
		expect(classNameOf("src/league/Table.tests.es")).toBe(
			"src.league.Table_tests",
		)
		expect(classNameOf("Main.es")).toBe("Main")
		expect(classNameOf("v1.2/Main.es")).toBe("v1_2.Main")
	})

	it("gives every case of a file a name of its own", () => {
		let named = (...names: Array<string>) =>
			distinctNames(
				names.map((name) => ({
					name,
					outcome: "passed",
					duration: 0,
					details: [],
				})),
			).map(({ name }) => name)

		expect(named("a", "a", "a (2)", "b", "a")).toEqual([
			"a",
			"a (2)",
			"a (2) (2)",
			"b",
			"a (3)",
		])
	})
})
