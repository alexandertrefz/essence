import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import * as path from "node:path"

import {
	projectFileTemplate,
	renderCreated,
	renderSurvey,
} from "@essence-lang/cli/src/init.ts"
import {
	projectSteps,
	renderNextSteps,
} from "@essence-lang/cli/src/nextSteps.ts"
import { createPalette, createTheme } from "@essence-lang/cli/src/theme.ts"
import {
	projectSchema,
	projectSettings,
	type Setting,
} from "@essence-lang/compiler/configuration"
import GithubSlugger from "github-slugger"

// The site serves the JSON Schema for `essence.json` at the URL its `$schema`
// names, so editors validate against what the toolchain reads. This spec
// re-renders the copy and compares, never writing; `bun run generate:schema`
// fixes a drifted copy.
const SERVED_COPY = path.resolve(
	import.meta.dirname,
	"../public/schemas/essence.schema.json",
)

const DOCS_DIRECTORY = path.resolve(import.meta.dirname, "../src/content/docs")
const PROJECT_FILE_PAGE = path.join(
	DOCS_DIRECTORY,
	"reference/project-file.mdx",
)
const PROJECTS_GUIDE = path.join(DOCS_DIRECTORY, "guides/projects.mdx")
const CLI_PAGE = path.join(DOCS_DIRECTORY, "reference/cli.mdx")

describe("the served project-file Schema", () => {
	it("is in sync with the reader's catalogue", () => {
		let rendered = `${JSON.stringify(projectSchema(), null, "\t")}\n`
		let served = readFileSync(SERVED_COPY, "utf8")

		if (served !== rendered) {
			throw new Error(
				"public/schemas/essence.schema.json is out of date. Run `bun run generate:schema` to regenerate it.",
			)
		}

		expect(JSON.parse(served).$id).toBe(
			"https://essencelang.org/schemas/essence.schema.json",
		)
	})
})

// The catalogue's keys the settings page has no entry for: `test.contracts`
// switches an undocumented experimental mode, and `$schema` is no setting. Every
// other key needs an entry, and every entry a key.
const UNDOCUMENTED_KEYS = new Set(["$schema", "test.contracts"])

/** Every setting a project file can hold, by its dotted path. A table is not a setting; its members are. */
function settingKeys(setting: Setting, prefix = ""): Array<string> {
	if (setting.shape.kind !== "table") {
		return [prefix]
	}

	return Object.entries(setting.shape.members).flatMap(([name, member]) =>
		settingKeys(member, prefix === "" ? name : `${prefix}.${name}`),
	)
}

// The address a `###` is reached by. The slugger drops dots, so a dotted key's
// address is a `<span id>` inside its heading. Otherwise the slug is the
// address.
function entryIds(page: string): Array<string> {
	let slugger = new GithubSlugger()

	return [...page.matchAll(/^### (.+)$/gm)].map((match) => {
		let heading = match[1] as string
		let span = /^<span id="([^"]+)">/.exec(heading)

		return span === null
			? slugger.slug(heading.replaceAll("`", ""))
			: (span[1] as string)
	})
}

// What a page shows between an opening line and the end of its fence.
function shownAfter(page: string, opening: string): string {
	let start = page.indexOf(opening)

	if (start === -1) {
		throw new Error(`Could not find ${JSON.stringify(opening)}`)
	}

	start += opening.length

	return page.slice(start, page.indexOf("```", start))
}

describe("the project-file reference", () => {
	let page = readFileSync(PROJECT_FILE_PAGE, "utf8")

	it("has one entry per setting, under the setting's address", () => {
		let expected = settingKeys(projectSettings)
			.filter((key) => !UNDOCUMENTED_KEYS.has(key))
			.map((key) => key.replaceAll(".", "-"))

		expect(entryIds(page).sort()).toEqual(expected.sort())
	})

	it("leaves out only keys the catalogue still has", () => {
		// An exception must name a real key, or it would silently excuse the
		// next key given that name.
		let keys = new Set(settingKeys(projectSettings))

		expect([...UNDOCUMENTED_KEYS].filter((key) => !keys.has(key))).toEqual(
			[],
		)
	})
})

describe("what `essence init` does, as the pages show it", () => {
	let theme = createTheme(false, true)
	let palette = createPalette(theme)

	let help = {
		palette,
		width: 80,
		version: "0.0.0",
		programName: "essence",
		projectFile: null,
	}

	it.each([
		{
			page: PROJECT_FILE_PAGE,
			sources: ["A.es", "B.es", "C.es", "D.es", "E.es"],
			files: 4,
			count: 49,
		},
		{
			page: PROJECTS_GUIDE,
			sources: ["src/Main.es", "src/Report.es"],
			files: 0,
			count: 0,
		},
	])("prints it on $page", ({ page, sources, files, count }) => {
		let root = path.resolve("project")
		let survey = {
			root,
			sources: sources.map((file) => path.join(root, file)),
			isWhole: true,
			tests: { files, count, unparsed: [] },
		}
		let printed = [
			renderCreated(
				{ target: path.resolve("essence.json"), outer: null },
				help,
			),
			renderSurvey(survey, { palette, theme }, 80),
			"",
			...renderNextSteps(projectSteps(survey), help),
			"",
		].join("\n")

		expect(shownAfter(readFileSync(page, "utf8"), "$ essence init\n")).toBe(
			printed,
		)
	})

	it("names a page that the site has for a first program", () => {
		let shown = renderSurvey(
			{
				root: "/",
				sources: [],
				isWhole: true,
				tests: { files: 0, count: 0, unparsed: [] },
			},
			{ palette, theme },
			80,
		)
		let [, page = ""] =
			/https:\/\/essencelang\.org\/docs\/(\S+)/.exec(shown) ?? []

		expect(existsSync(path.join(DOCS_DIRECTORY, `${page}.mdx`))).toBe(true)
	})

	it("writes the file on the command-line reference", () => {
		let page = readFileSync(CLI_PAGE, "utf8")

		expect(
			shownAfter(page.slice(page.indexOf("\n## init\n")), "```jsonc\n"),
		).toBe(projectFileTemplate())
	})
})
