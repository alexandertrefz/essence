import { describe, expect, it } from "bun:test"

import { element, type FrameElement } from "../src/lib/codeFence.ts"
import { markFrame, textOf, wrapColumns } from "../src/lib/codeLines.ts"
import { programFrame } from "../src/lib/samples.ts"

// A block as Shiki writes it: a line is a run of tokens, and newlines stand
// between the lines. Here a token is a word with the space before it.
function highlighted(source: string): FrameElement {
	let lines = source.split("\n").map((line) =>
		element(
			"span",
			{ class: "line" },
			(line.match(/\s*\S+/g) ?? []).map((value) =>
				element("span", {}, [{ type: "text", value }]),
			),
		),
	)

	return element("pre", {}, [
		element(
			"code",
			{},
			lines.flatMap((line, index) =>
				index === 0 ? [line] : [{ type: "text", value: "\n" }, line],
			),
		),
	])
}

function textWithout(node: FrameElement, classes: Array<string>): string {
	return node.children
		.map((child) => {
			if (child.type === "text") {
				return child.value
			}

			let className = child.properties.className ?? []

			return classes.some((name) => className.includes(name))
				? ""
				: textWithout(child, classes)
		})
		.join("")
}

const PROGRAM = [
	"import {",
	"\tfrom host { terminal }",
	"}",
	"",
	"implementation {",
	"\tconstant total = 1::add(2)",
	"",
	"\tif total::isEven() {",
	"\t\tterminal::print(total)",
	"\t}",
	"}",
].join("\n")

const BODY = [
	"constant total = 1::add(2)",
	"",
	"if total::isEven() {",
	"\tterminal::print(total)",
	"}",
].join("\n")

describe("the frame of a program", () => {
	it("should be its host imports and its implementation block", () => {
		expect(programFrame(PROGRAM)).toEqual({ head: 5, tail: 1 })
		expect(programFrame("implementation {\n\tconstant a = 1\n}\n")).toEqual(
			{
				head: 1,
				tail: 1,
			},
		)
	})

	it("should not be there where a sample shows more than a body", () => {
		let others = [
			PROGRAM.replace("from host { terminal }", 'from "./A.es" { a }'),
			`${PROGRAM}\n\nexport {\n\ttotal\n}`,
			`${PROGRAM}\n\ntests {\n\texpect true\n}`,
			`// A comment.\n${PROGRAM}`,
			'implementation {\n\tconstant a = "one\ntwo"\n}',
			"constant a = 1",
		]

		for (let other of others) {
			expect(programFrame(other)).toBeUndefined()
		}
	})

	it("should leave the body one indent to the left when it is hidden", () => {
		let pre = highlighted(PROGRAM)

		markFrame(pre, programFrame(PROGRAM)!)

		expect(textWithout(pre, ["program-frame", "program-indent"])).toBe(BODY)
	})

	it("should still be in the text that is copied", () => {
		let pre = highlighted(PROGRAM)

		markFrame(pre, programFrame(PROGRAM)!)

		expect(textOf(pre)).toBe(PROGRAM)
	})
})

describe("a wrapped part of a line", () => {
	it("should split the tokens it starts and ends in", () => {
		let line = element("span", {}, [
			element("span", { style: "a" }, [{ type: "text", value: "abc" }]),
			element("span", { style: "b" }, [{ type: "text", value: "def" }]),
		])
		let wrapped = wrapColumns(line, 2, 4, "part")

		expect(textOf(wrapped)).toBe("cd")
		expect(textOf(line)).toBe("abcdef")
		expect(
			wrapped.children.map(
				(child) => child.type === "element" && child.properties.style,
			),
		).toEqual(["a", "b"])
	})
})
