import { describe, expect, it } from "bun:test"

import { parseWithDiagnostics } from "@essence-lang/compiler/parser"

import { findCompletions } from "../completion"
import { renderPlaceholders } from "../snippets"
import { isPostfix } from "./postfixEntries"

// The source is written with a `|` where the cursor stands.
function completionsAt(marked: string) {
	let [before, after] = marked.split("|") as [string, string]
	let lines = before.split("\n")

	return findCompletions(before + after, {
		line: lines.length,
		column: lines.at(-1)!.length + 1,
	})
}

// The postfix entries by label, each as the document it leaves behind. Stops
// read as `…`, and the snippet's lines are indented as an Editor does it.
function accepted(marked: string): Record<string, string> {
	let [before, after] = marked.split("|") as [string, string]

	return Object.fromEntries(
		completionsAt(marked)
			.filter(isPostfix)
			.map(({ label, insertText, additionalEdits }) => {
				let [{ range }] = additionalEdits!
				let lines = before.split("\n")
				let line = lines[range.start.line - 1]!
				let head = [
					...lines.slice(0, range.start.line - 1),
					line.slice(0, range.start.column - 1),
				].join("\n")
				let indentation = /^\t*/.exec(line)![0]
				let written = renderPlaceholders(insertText!, "…").replaceAll(
					"\n",
					`\n${indentation}`,
				)

				return [label, `${head}${written}${after}`]
			}),
	)
}

// One line inside a Function that answers a Boolean, with a Choice in Scope.
function inFunction(line: string): string {
	return [
		"implementation {",
		"\tchoice Light { Red, Amber { left: Integer }, Green }",
		"\tfunction stops(at light: Light, after name: String) -> Boolean {",
		`\t\t${line}`,
		"\t}",
		"}",
	].join("\n")
}

describe("Postfix completions", () => {
	it("should write a match with an arm for every Case", () => {
		expect(accepted(inFunction("<- light.mat|"))["match"]).toBe(
			inFunction(
				[
					"<- match light -> Boolean {",
					"\t\t\tcase Light#Red { <- … }",
					"\t\t\tcase Light#Amber { <- … }",
					"\t\t\tcase Light#Green { <- … }",
					"\t\t}",
				].join("\n"),
			),
		)
	})

	it("should take the answer Type from where the value stands", () => {
		expect(
			accepted(inFunction("constant left: Integer = light.|"))["match"],
		).toContain("= match light -> Integer {")
	})

	it("should match on a call, and on a Choice declared further down", () => {
		expect(
			accepted(
				[
					"implementation {",
					"\tconstant first = read().|",
					"\tfunction read() -> Light { <- #Red }",
					"\tchoice Light { Red, Green }",
					"}",
				].join("\n"),
			)["match"],
		).toContain("constant first = match read() -> Light {")
	})

	it("should write every entry so that it parses", () => {
		let sources = [
			inFunction("light.|"),
			inFunction("<- light.|"),
			inFunction("<- name::isEmpty().|"),
			inFunction("constant shout = name::append(name.|)"),
		]

		for (let source of sources) {
			let entries = Object.entries(accepted(source))

			expect(entries.length).toBeGreaterThan(0)

			for (let [label, text] of entries) {
				expect([
					label,
					parseWithDiagnostics(
						text.replaceAll("…", "true"),
					).diagnostics.map((diagnostic) => diagnostic.message),
				]).toEqual([label, []])
			}
		}
	})

	it("should make a Boolean the condition of a define, and any other value its answer", () => {
		expect(
			accepted(inFunction("<- name::isEmpty().def|"))["define"],
		).toContain("\t\t\tas value if name::isEmpty()\n")
		expect(accepted(inFunction("<- name.def|"))["define"]).toContain(
			"\t\t\tas name if condition\n",
		)
	})

	it("should offer a constant only where a Statement starts", () => {
		expect(accepted(inFunction("name::length().con|"))["constant"]).toBe(
			inFunction("constant name = name::length()"),
		)
		expect(
			accepted(inFunction("<- name::length().con|")),
		).not.toHaveProperty("constant")
	})

	it("should keep a value of several lines, and what a snippet would read", () => {
		let value = [
			"name::characters()::map((character) {",
			'\t\t\t<- "$1}"::append(character)',
			"\t\t})",
		].join("\n")
		let written = accepted(inFunction(`${value}.|`))

		expect(written["constant"]).toBe(inFunction(`constant name = ${value}`))
		expect(written["define"]).toContain(
			`as ${value.replaceAll("\n", "\n\t")} if condition`,
		)
	})

	it("should not match on a value around the one typed", () => {
		// The call answers a Choice, and the value before the `.` a String.
		expect(
			accepted(
				inFunction(
					"constant next = name::characters()::firstItem()::defaulting(to name.|)",
				),
			),
		).not.toHaveProperty("match")
	})

	it("should offer nothing after a Type, a Namespace, a number or an update's key", () => {
		for (let line of [
			"constant red = Light.|",
			"constant list = List.|",
			"constant half = 4.|",
			"type Short = { a: Integer } where @.|",
			"constant port = { { tls = { port = 1 } } with tls.| }",
		]) {
			expect([line, accepted(inFunction(line))]).toEqual([line, {}])
		}
	})

	it("should rank behind the members of a Record", () => {
		let entries = completionsAt(
			inFunction("constant at = { x = 1 }\n\t\tconstant x = at.|"),
		)
		let member = entries.find((entry) => entry.label === "x")!
		let define = entries.find((entry) => entry.label === "define")!

		expect(member.kind).toBe("member")
		expect(define.tier).toBeGreaterThan(member.tier)
	})
})
