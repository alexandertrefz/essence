import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import {
	packageDirectory,
	PUBLISHED_PACKAGES,
	REPOSITORY_ROOT,
	stageDirectory,
} from "../../../../scripts/publishing/packages"
import { EXIT_SUCCESS, EXIT_USAGE } from "../actions"
import { emptyOptions, type OptionValues } from "../args"
import { type CLIContext, createContext } from "../context"
import { entriesFileFor, readEntries, renderEntry } from "../explain"
import { run } from "../index"
import { createPalette, createTheme } from "../theme"
import { capture, onTerminal } from "./harness"

const page = readFileSync(
	entriesFileFor(path.resolve(import.meta.dirname, "..")),
	"utf8",
)
const entries = readEntries(page)
const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))

// Resolved by hand, so the runner's own terminal decides nothing.
function contextWith(
	color: boolean,
	width = 88,
	options: Partial<OptionValues> = {},
): CLIContext {
	let context = createContext({ ...emptyOptions, ...options }, "essence")
	let theme = createTheme(color, true)
	let palette = createPalette(theme)

	return {
		...context,
		theme,
		palette,
		help: { ...context.help, palette, width },
	}
}

function rendered(markdown: string, color = false, width?: number): string {
	return renderEntry(
		"a-code",
		new Map([
			["a-code", markdown],
			["b-code", ""],
		]),
		contextWith(color, width),
	)
}

// The prose of an entry: everything but the samples, which stand further in.
function proseOf(text: string): Array<string> {
	return text.split("\n").filter((line) => !line.startsWith("    "))
}

describe("the entries", () => {
	it("are read for every code on the page", () => {
		let headings = [...page.matchAll(/^### (.*)$/gm)].map(
			(match) => match[1],
		)

		expect(headings.length).toBeGreaterThan(200)
		expect([...entries.keys()].map((code) => `\`${code}\``)).toEqual(
			headings as Array<string>,
		)
		expect([...entries].filter(([, markdown]) => markdown === "")).toEqual(
			[],
		)
	})

	// Only `bun run publish:smoke` runs the staged command, and CI does not.
	it("are shipped where the published command reads them", () => {
		let cli = PUBLISHED_PACKAGES.find(
			({ directory }) => directory === "cli",
		)
		let staged = stageDirectory("cli")

		expect(cli?.files).toEqual({
			[path.relative(staged, entriesFileFor(path.join(staged, "dist")))]:
				path.relative(
					REPOSITORY_ROOT,
					entriesFileFor(path.join(packageDirectory("cli"), "src")),
				),
		})
	})

	it("end where the next heading begins", () => {
		let read = readEntries(
			"## A\n\n### `one`\n\nFirst.\n\n```\n# not a heading\n```\n\n### `two`\n\nSecond.\n\n## B\n\nOther.\n",
		)

		expect([...read]).toEqual([
			["one", "First.\n\n```\n# not a heading\n```"],
			["two", "Second."],
		])
	})

	it("link to whole addresses and carry no markup of the page", () => {
		for (let [code, markdown] of entries) {
			let prose = markdown.replace(/^```[\s\S]*?^```$/gm, "")

			expect({ code, prose }).toEqual({
				code,
				prose: expect.not.stringMatching(/<\/?div|\]\([/#]/),
			})
		}
	})

	// A construct the renderer does not know would reach the reader as markup.
	it("are rendered without leftover Markdown, inside the width", () => {
		let context = contextWith(false, 60)
		let markup = /\]\(|\*\*|\\[{}<>]|&lt;|^ *(?:#|\||>|- |\d+\. )/m
		let leftovers = [...entries.keys()].flatMap((code) => {
			let prose = proseOf(renderEntry(code, entries, context))
			// A code span may hold anything, and may go on over a line break.
			let found = markup.exec(prose.join("\n").replace(/`[^`]*`/g, ""))

			return [
				...(found === null ? [] : [`${code}: ${found[0]}`]),
				...prose.filter(
					(line) => line.length > 60 && line.trim().includes(" "),
				),
			]
		})

		expect(leftovers).toEqual([])
	})
})

describe("rendering an entry", () => {
	it("wraps prose, keeps samples as they are and ends in its address", () => {
		expect(
			rendered(
				"**Error.** Write `value \\{` or\n*less* \\{ &lt; than **that**.\n\n```\nsome   `code`  \n\n  more\n```",
				false,
				40,
			).split("\n"),
		).toEqual([
			"",
			"  a-code",
			"",
			"  Error. Write `value \\{` or less { <",
			"  than that.",
			"",
			"    some   `code`",
			"",
			"      more",
			"",
			"  https://essencelang.org/docs/reference/diagnostics#a-code",
			"",
		])
	})

	it("puts the address of a linked page under its paragraph, once", () => {
		let url = "https://essencelang.org/docs/language/records#merging"
		let code = "https://essencelang.org/docs/reference/diagnostics#b-code"
		let text = rendered(
			`See [\`with\` and more](${url}), [again](${url}) and [\`b-code\`](${code}).`,
		)

		expect(text).toContain(
			`  See \`with\` and more, again and \`b-code\`.\n    ${url}\n\n`,
		)
		expect(text).not.toContain(code)
	})

	it("lists items and the rows of a table", () => {
		expect(
			rendered(
				"- One.\n- Two.\n\n| Name | Use |\n| --- | --- |\n| `a` | First |",
			),
		).toContain("  · One.\n  · Two.\n\n  · Name: `a`\n    Use: First\n")
	})

	it("colours what can be typed and the severity, a word at a time", () => {
		let { palette } = contextWith(true)
		let text = rendered("**Warning.** Write `a b` **now**.", true)

		expect(text).toContain(
			`  ${palette.lookHere("Warning.")} Write ${palette.typeable("a")} ${palette.typeable("b")} ${palette.strong("now")}.`,
		)
		expect(rendered("**Error.** No.", true)).toContain(
			palette.failed("Error."),
		)
	})
})

describe("essence explain", () => {
	function explain(...argv: Array<string>) {
		return capture(() => run(["explain", ...argv], "essence"))
	}

	it("prints the entry on stdout", async () => {
		let { code, out, err } = await explain(
			"missing-return",
			"--no-pager",
			"--color",
			"never",
		)

		expect(code).toBe(EXIT_SUCCESS)
		expect(err).toBe("")
		expect(out).toStartWith("\n  missing-return\n\n  Error. ")
		expect(out).toContain("https://essencelang.org/docs/language/")
	})

	it("takes a code in the brackets a report puts around it", async () => {
		expect(await explain("[missing-return]", "--no-pager")).toEqual(
			await explain("missing-return", "--no-pager"),
		)
	})

	it("writes one JSON document under --json", async () => {
		let { code, out } = await explain("missing-return", "--json")

		expect(code).toBe(EXIT_SUCCESS)
		expect(JSON.parse(out)).toEqual({
			version: expect.any(String),
			command: "explain",
			ok: true,
			code: "missing-return",
			url: "https://essencelang.org/docs/reference/diagnostics#missing-return",
			markdown: entries.get("missing-return"),
		})
	})

	it("suggests the closest code, or the page when none is close", async () => {
		let near = await explain("mising-return")
		let far = await explain("zzz")

		expect([near.code, far.code]).toEqual([EXIT_USAGE, EXIT_USAGE])
		expect(near.err).toContain(
			'There is no entry for the code "mising-return".',
		)
		expect(near.err).toContain(
			'Did you mean "essence explain missing-return"?',
		)
		expect(far.err).toContain(
			"Every entry is at https://essencelang.org/docs/reference/diagnostics.",
		)
		expect(JSON.parse((await explain("zzz", "--json")).out)).toMatchObject({
			command: "explain",
			ok: false,
			error: 'There is no entry for the code "zzz".',
		})
	})

	it("says how it is used without a code, and with two", async () => {
		let none = await explain()
		let two = await explain("missing-return", "unused-name")

		expect([none.code, two.code]).toEqual([EXIT_USAGE, EXIT_USAGE])
		expect(none.err).toContain("needs the code of a Diagnostic")
		expect(none.err).toContain("essence explain <code>")
		expect(two.err).toContain("takes a single code")
	})

	it("opens a long entry in the pager", async () => {
		await onTerminal(
			[process.execPath, binary, "explain", "unclosed-string"],
			{
				env: {
					PAGER: `"${process.execPath}" -e "process.stdout.write('paged ' + (await Bun.stdin.text()).includes('unclosed-string'))"`,
				},
			},
			async ({ exitCode, text }) => {
				expect(await exitCode).toBe(EXIT_SUCCESS)
				expect(text()).toBe("paged true")
			},
		)
	})
})
