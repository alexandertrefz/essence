import { describe, expect, it } from "bun:test"

import { readStdlibFiles } from "@essence-lang/standard-library"

import { analyseSource } from "../analysis"
import { positionLabels } from "../validator/negativePositions"

// A written negative position is refused. See "Negative positions" in
// packages/compiler/src/validator/DEVELOPMENT.md.

function diagnosticsOf(body: string) {
	return analyseSource(
		`implementation {\n\tconstant items = [3, 1, 2]\n\tconstant text = "Ada"\n${body}\n}`,
		undefined,
		{ tests: true },
	).diagnostics.filter((diagnostic) => diagnostic.severity === "error")
}

function codesOf(body: string): Array<string> {
	return diagnosticsOf(body).map((diagnostic) => diagnostic.code)
}

// Each Library Method's members, split at the lines that open one.
function membersOf(namespace: string): Map<string, string> {
	let members = new Map<string, string>()

	for (let { sourceText } of readStdlibFiles()) {
		let head = new RegExp(
			`^\\tnamespace ${namespace}\\b[^\\n]* for\\b`,
			"m",
		).exec(sourceText)

		if (head === null) {
			continue
		}

		let rest = sourceText.slice(head.index)
		let end = rest.slice(1).search(/^\t(?:namespace|protocol|type) /m)
		let block = end === -1 ? rest : rest.slice(0, end + 1)

		for (let chunk of block.split(
			/\n(?=\t\t(?:overload |static )?[a-z])/,
		)) {
			let name = /^\t\t(?:overload |static )?([a-z]\w*)/.exec(chunk)?.[1]

			if (name !== undefined) {
				members.set(name, `${members.get(name) ?? ""}\n${chunk}`)
			}
		}
	}

	return members
}

describe("Negative positions", () => {
	it("refuses a written negative position wherever a position goes", () => {
		expect(
			codesOf(`
	Terminal.inspect(items::item(at -1))
	Terminal.inspect(items::item(fromEnd -1))
	Terminal.inspect(items::item(at -2, defaultingTo 0))
	Terminal.inspect(items::remove(at -1))
	Terminal.inspect(items::replace(9, at -1))
	Terminal.inspect(items::insert(9, at -1))
	Terminal.inspect(items::slice(from -2, to -1))
	Terminal.inspect(items::partition(at -1))
	Terminal.inspect(text::character(at -1))
	Terminal.inspect(text::slice(to -1))`),
		).toEqual(Array.from({ length: 11 }, () => "negative-position"))
	})

	it("offers 'fromEnd' with the count one lower in place of 'at'", () => {
		let [diagnostic] = diagnosticsOf(
			"\tTerminal.inspect(items::item(at -2))",
		)

		expect(diagnostic?.helps).toEqual([
			"Write 'item(fromEnd 1)' to count back from the end.",
		])
		expect(diagnostic?.data).toEqual({
			kind: "essence-spelling",
			position: {
				start: { line: 4, column: 31 },
				end: { line: 4, column: 36 },
			},
			spelling: "fromEnd 1",
		})
	})

	it("leaves a computed position, a positive one and an exponent alone", () => {
		expect(
			codesOf(`
	constant back = 0::subtract(1)

	Terminal.inspect(items::item(at back))
	Terminal.inspect(items::item(at 2))
	Terminal.inspect(items::item(fromEnd 0))
	Terminal.inspect(2::raise(to -1))`),
		).toEqual([])
	})

	it("names only Methods the Library declares with those labels", () => {
		let missing: Array<string> = []

		for (let [namespace, methods] of Object.entries(positionLabels)) {
			let members = membersOf(namespace)

			for (let [method, labels] of Object.entries(methods)) {
				for (let label of labels) {
					let declared = new RegExp(`\\b${label} \\w+: Integer\\b`)

					if (!declared.test(members.get(method) ?? "")) {
						missing.push(`${namespace}::${method}(${label}:)`)
					}
				}
			}
		}

		expect(missing).toEqual([])
	})
})
