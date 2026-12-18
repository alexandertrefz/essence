import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

import {
	experimentalCodes,
	isExperimentalCode,
	referencePage,
} from "@essence-lang/compiler/diagnostics/reference"
import type { common } from "@essence-lang/interfaces"

import { SITE_URL } from "../src/lib/site"

// Every `DiagnosticCode` must be documented, since every report prints its
// code. The union in `interfaces/common` is read from source, since string
// literal unions leave nothing to iterate at run time.

// The published page, read as a file, as a reader following a code finds it.
const DIAGNOSTICS_PAGE = path.resolve(
	import.meta.dirname,
	"../src/content/docs/reference/diagnostics.mdx",
)

function declaredCodes(): Array<string> {
	// Resolved as a module rather than as a relative path into another
	// package.
	let source = readFileSync(
		fileURLToPath(import.meta.resolve("@essence-lang/interfaces/common")),
		"utf8",
	)
	let union = source.match(
		/export type DiagnosticCode =\n((?:\t*(?:\|\s*"[^"]+"|\/\/.*)\n)+)/,
	)

	if (union === null) {
		throw new Error("Could not find the DiagnosticCode union")
	}

	return [...union[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])
}

function documentedCodes(): Array<string> {
	let documentation = readFileSync(DIAGNOSTICS_PAGE, "utf8")

	return [...documentation.matchAll(/^### `([^`]+)`$/gm)].map(
		(match) => match[1],
	)
}

describe("Diagnostic Codes", () => {
	it("should find every declared code", () => {
		// A guard on the parsing: a regex that stopped matching would turn this
		// gate into a no-op.
		expect(declaredCodes().length).toBeGreaterThan(50)
		expect(documentedCodes().length).toBeGreaterThan(50)
	})

	it("should document every declared code but the experimental ones", () => {
		let documented = new Set(documentedCodes())
		let undocumented = declaredCodes().filter(
			(code) => !isExperimentalCode(code) && !documented.has(code),
		)

		expect(undocumented).toEqual([])
	})

	it("should not document codes that no longer exist", () => {
		let declared = new Set(declaredCodes())
		let stale = documentedCodes().filter((code) => !declared.has(code))

		expect(stale).toEqual([])
	})

	it("should not document an experimental code", () => {
		expect(documentedCodes().filter(isExperimentalCode)).toEqual([])
	})

	// A report links its code to a heading of this page.
	it("should link every code to its own heading, and no other", () => {
		for (let code of declaredCodes() as Array<common.DiagnosticCode>) {
			expect(referencePage(code)?.href ?? null).toBe(
				documentedCodes().includes(code)
					? `${SITE_URL}/docs/reference/diagnostics#${code}`
					: null,
			)
		}
	})

	it("should allow only codes that exist by name", () => {
		// An exception must name a real code, or it would silently excuse the
		// next code given that name.
		let declared = new Set(declaredCodes())

		expect(
			[...experimentalCodes].filter((code) => !declared.has(code)),
		).toEqual([])
	})

	it("should not declare a code twice", () => {
		let codes = declaredCodes()

		expect(codes).toEqual([...new Set(codes)])
	})

	it("should not document a code twice", () => {
		let codes = documentedCodes()

		expect(codes).toEqual([...new Set(codes)])
	})
})
