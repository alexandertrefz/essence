import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { analyseSource } from "../analysis"
import {
	configurableWarnings,
	defaultPolicy,
	type DiagnosticPolicy,
	underPolicy,
} from "../diagnostics/policy"

// A project weighs its warnings with `diagnostics` in essence.json. See
// "Warning levels" in packages/compiler/DEVELOPMENT.md.

const DOCS = path.join(
	import.meta.dir,
	"../../../website/src/content/docs/reference/diagnostics.mdx",
)

// The warnings no level reaches: the project file's own, and the bundler's.
const UNWEIGHED: ReadonlyArray<string> = [
	"bundler-warning",
	"moved-setting",
	"setting-shape",
	"unknown-setting",
	"unreadable-project-file",
]

// One unused name, a warning, and one Error beside it.
const SOURCE = `implementation {
	function run() -> Integer {
		constant unused = 1
		<- 2
	}

	Terminal.inspect(run())
}`

function weighed(policy: DiagnosticPolicy) {
	let drawn: Array<common.Diagnostic> = [
		...analyseSource(SOURCE, undefined, { tests: true }).diagnostics,
		{
			severity: "error",
			code: "argument-type-mismatch",
			message: "an Error",
			position: null,
			labels: [],
			notes: [],
			helps: [],
		},
	]

	return underPolicy(drawn, policy).map((diagnostic) => ({
		code: diagnostic.code,
		severity: diagnostic.severity,
		notes: diagnostic.notes,
	}))
}

describe("Warning levels", () => {
	it("leaves every Diagnostic as drawn by default", () => {
		expect(weighed(defaultPolicy)).toEqual([
			{ code: "unused-name", severity: "warning", notes: [] },
			{ code: "argument-type-mismatch", severity: "error", notes: [] },
		])
	})

	it("leaves out a warning turned off, and never an Error", () => {
		expect(
			weighed({
				denyWarnings: false,
				severity: {
					"unused-name": "off",
					"argument-type-mismatch": "off",
				},
			}),
		).toEqual([
			{ code: "argument-type-mismatch", severity: "error", notes: [] },
		])
	})

	it("raises a warning to an Error and says who raised it", () => {
		expect(
			weighed({
				denyWarnings: false,
				severity: { "unused-name": "error" },
			}),
		).toEqual([
			{
				code: "unused-name",
				severity: "error",
				notes: ["essence.json raises 'unused-name' to an Error."],
			},
			{ code: "argument-type-mismatch", severity: "error", notes: [] },
		])
	})

	it("counts every warning left as an Error where warnings are denied", () => {
		expect(weighed({ denyWarnings: true, severity: {} })[0]).toEqual({
			code: "unused-name",
			severity: "error",
			notes: ["Warnings are denied, so this one counts as an Error."],
		})
		// A level still turns one off.
		expect(
			weighed({ denyWarnings: true, severity: { "unused-name": "off" } }),
		).toEqual([
			{ code: "argument-type-mismatch", severity: "error", notes: [] },
		])
	})

	it("weighs every warning the reference page lists, but the unweighed", () => {
		let page = readFileSync(DOCS, "utf8")
		let warnings = [
			...page.matchAll(/^### `([a-z-]+)`\n+\*\*Warning\.\*\*/gm),
		].map((match) => match[1]!)

		expect([...configurableWarnings, ...UNWEIGHED].toSorted()).toEqual(
			warnings.toSorted(),
		)
	})
})
