import { describe, expect, it } from "bun:test"

import { readStdlibFiles } from "@essence-lang/standard-library"

import { analyseSource } from "../analysis"
import { effectFreeNamespaces } from "../validator/discardedValues"

// A Statement that drops a value other than `{}` is reported. See "Discarded
// values" in packages/compiler/src/validator/DEVELOPMENT.md.

function diagnosticsOf(source: string) {
	return analyseSource(source, undefined, { tests: true }).diagnostics.map(
		(diagnostic) => [diagnostic.code, diagnostic.severity],
	)
}

function reportsOf(body: string) {
	return diagnosticsOf(`implementation {\n${body}\n}`)
}

// The Library Namespaces whose Methods may have an effect.
const effectfulNamespaces = new Set([
	"Async",
	"Clock",
	"Files",
	"Future",
	"FutureList",
	"Http",
	"NonEmptyFutureList",
	"Randomness",
	"ResultFuture",
	"ResultFutureList",
	"Started",
	"Stream",
	"Terminal",
	"Timer",
])

describe("Discarded values", () => {
	it("refuses an effect-free value dropped by a Statement", () => {
		expect(
			reportsOf(`
				constant items = [3, 1, 2]
				items::sort()
				42
				Terminal.inspect(items)`),
		).toEqual([
			["unused-value", "error"],
			["unused-value", "error"],
		])
	})

	it("warns where the dropped value came from a call with an effect", () => {
		expect(
			reportsOf(`
				function logged(_ n: Integer) -> Integer {
					Terminal.inspect(n)
					<- n
				}

				logged(1)
				Terminal.describe(logged(2))`),
		).toEqual([
			["unused-result", "warning"],
			["unused-result", "warning"],
		])
	})

	it("judges a Function, a Method and a callback by its body", () => {
		expect(
			reportsOf(`
				function twice(_ n: Integer) -> Integer {
					<- n::multiply(with 2)
				}

				namespace Counter for Integer {
					next() -> Integer {
						<- @::add(1)
					}

					shout() -> Integer {
						Terminal.inspect(@)
						<- @
					}
				}

				constant items = [1, 2]

				twice(1)
				3::next()
				3::shout()
				items::map((n) { <- n::add(1) })
				items::map((n) {
					Terminal.inspect(n)
					<- n
				})`),
		).toEqual([
			["unused-value", "error"],
			["unused-value", "error"],
			["unused-result", "warning"],
			["unused-value", "error"],
			["unused-result", "warning"],
		])
	})

	it("leaves '{}', a List of '{}', an inspection and a discard alone", () => {
		expect(
			reportsOf(`
				constant items = [3, 1, 2]
				Terminal.inspect(items)
				items::map((item) { <- {} })
				Terminal.inspect(items::sort())
				constant _ = items::sort()
				constant _ = 42`),
		).toEqual([])
	})

	it("leaves a Statement a value comment asks about alone", () => {
		expect(
			diagnosticsOf(
				'implementation {}\n\ntests {\n\t[3, 1]::sort() //? [1, 3]\n\n\ttest "sums" {\n\t\texpect 1::is(1)\n\t}\n}',
			),
		).toEqual([])
	})

	it("gives way to a layout error on the Statement a slip split off", () => {
		expect(
			reportsOf(`
				constant primes = [2, 3]
				constant first = primes
				[0]
				Terminal.inspect(first)`),
		).toEqual([["index-on-new-line", "error"]])
	})

	it("knows every Library Namespace as effect-free or not", () => {
		let declared = readStdlibFiles().flatMap(({ sourceText }) =>
			[...sourceText.matchAll(/^\tnamespace (\w+)\b/gm)].map(
				(match) => match[1],
			),
		)
		let unknown = declared.filter(
			(name) =>
				name !== undefined &&
				!effectFreeNamespaces.has(name) &&
				!effectfulNamespaces.has(name),
		)

		expect(unknown).toEqual([])
		expect(
			[...effectFreeNamespaces].filter(
				(name) => !declared.includes(name),
			),
		).toEqual([])
	})
})
