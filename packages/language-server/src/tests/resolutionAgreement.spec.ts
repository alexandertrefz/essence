import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import * as path from "node:path"

import { containsErrors } from "@essence-lang/compiler/diagnostics"
import { FIXTURES_DIRECTORY } from "@essence-lang/fixtures"
import type { common } from "@essence-lang/interfaces"

import { analyseDocument } from "../analyse"
import { type Occurrence, indexProgram } from "../rename"

// The rename index resolves names through a Scope model of its own, which
// mirrors the enricher's binding rules. The enricher records where each value
// read was declared, and here the two must agree. See "Scopes" in
// DEVELOPMENT.md.

const EXAMPLES_DIRECTORY = path.join(
	import.meta.dirname,
	"..",
	"..",
	"..",
	"..",
	"examples",
)

function essenceFilesUnder(directory: string): Array<string> {
	return readdirSync(directory)
		.sort()
		.flatMap((name) => {
			let full = path.join(directory, name)

			if (statSync(full).isDirectory()) {
				return name === "node_modules" ? [] : essenceFilesUnder(full)
			}

			return name.endsWith(".es") ? [full] : []
		})
}

function spanKey(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

// Every typed Identifier carrying a declaration. Walked over every field, so a
// read kept anywhere in the typed tree is found.
function declaredReads(
	node: unknown,
	found: Array<common.typed.IdentifierNode>,
	seen = new Set<unknown>(),
): Array<common.typed.IdentifierNode> {
	if (node === null || typeof node !== "object" || seen.has(node)) {
		return found
	}

	seen.add(node)

	let fields = node as Record<string, unknown>

	if (fields.nodeType === "Identifier" && fields.declaration !== undefined) {
		found.push(node as common.typed.IdentifierNode)
	}

	for (let [field, value] of Object.entries(fields)) {
		if (field !== "type" && field !== "declaration") {
			declaredReads(value, found, seen)
		}
	}

	return found
}

// What the source spells at a read. A read the compiler made up, such as a
// property test's generator, stands at a span that spells something else.
function spelledAt(lines: Array<string>, position: common.Position): string {
	let { line, column } = position.start

	return (lines[line - 1] ?? "").slice(column - 1, position.end.column - 1)
}

// The mismatches in one file, as lines a failure prints.
function disagreements(file: string): Array<string> {
	let source = readFileSync(file, "utf8")
	let lines = source.split("\n")
	let analysis = analyseDocument(source, file, { tests: true })

	if (analysis.program === null || analysis.enrichedProgram === null) {
		return []
	}

	let { index } = indexProgram(analysis.program, analysis.enrichedProgram)
	let occurrencesAt = new Map<string, Array<Occurrence>>()

	for (let occurrence of index) {
		let key = spanKey(occurrence.position)

		occurrencesAt.set(key, [...(occurrencesAt.get(key) ?? []), occurrence])
	}

	// A broken Program keeps names the enricher binds to quiet its reads, such
	// as a refused Pattern member's, which the index need not bind.
	let refused = containsErrors(analysis.diagnostics)
	let found: Array<string> = []

	for (let read of declaredReads(analysis.enrichedProgram, [])) {
		let line = lines[read.position.start.line - 1] ?? ""

		// An `@example` is enriched as a test, but no walk of the language
		// server reads inside a comment. See "Sections" in DEVELOPMENT.md.
		if (
			spelledAt(lines, read.position) !== read.content ||
			line.trimStart().startsWith("§")
		) {
			continue
		}

		let at = `${spanKey(read.position)} '${read.content}'`
		let occurrences = occurrencesAt.get(spanKey(read.position))

		if (occurrences === undefined) {
			if (!refused) {
				found.push(`${at} is not indexed`)
			}

			continue
		}

		let agrees = occurrences.some(
			(occurrence) =>
				occurrence.declaration.definition !== null &&
				spanKey(occurrence.declaration.definition) ===
					spanKey(read.declaration!),
		)

		if (!agrees) {
			found.push(
				`${at}: the enricher reads ${spanKey(read.declaration!)}, the index ${occurrences
					.map((occurrence) =>
						occurrence.declaration.definition === null
							? "a builtin"
							: spanKey(occurrence.declaration.definition),
					)
					.join(" or ")}`,
			)
		}
	}

	return found
}

describe("The rename index and the enricher", () => {
	for (let file of [
		...essenceFilesUnder(FIXTURES_DIRECTORY),
		...essenceFilesUnder(EXAMPLES_DIRECTORY),
	]) {
		let name = path.relative(path.join(FIXTURES_DIRECTORY, ".."), file)

		it(`resolve every value read in ${name} to one Declaration`, () => {
			expect(disagreements(file)).toEqual([])
		})
	}
})
