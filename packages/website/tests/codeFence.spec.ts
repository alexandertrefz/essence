import { describe, expect, it } from "bun:test"

import { type FrameElement, frameFence } from "../src/lib/codeFence.ts"

// The frame around every fence. `copyCode.ts` finds the button and the source
// by these attributes, so a frame that loses one copies nothing.

let pre: FrameElement = {
	type: "element",
	tagName: "pre",
	properties: {},
	children: [{ type: "text", value: "implementation {}" }],
}

function elementsIn(node: FrameElement): Array<FrameElement> {
	return [
		node,
		...node.children.flatMap((child) =>
			child.type === "element" ? elementsIn(child) : [],
		),
	]
}

function textOf(node: FrameElement | undefined): string {
	return (node?.children ?? [])
		.map((child) => (child.type === "text" ? child.value : textOf(child)))
		.join("")
}

describe("the frame of a fence", () => {
	for (let file of [undefined, "Prices.es"]) {
		let frame = frameFence(pre, file)
		let elements = elementsIn(frame)
		let buttons = elements.filter((node) => "data-copy" in node.properties)

		describe(file === undefined ? "without a file" : "with a file", () => {
			it("should have one copy button, named by its label", () => {
				expect("data-copy-frame" in frame.properties).toBe(true)
				expect(buttons.map((node) => node.tagName)).toEqual(["button"])
				expect(textOf(buttons[0])).toBe("Copy")
			})

			it("should keep the button and the caption out of the source", () => {
				let sources = elements.filter((node) => node.tagName === "pre")

				expect(sources).toEqual([pre])
				expect(textOf(sources[0])).toBe("implementation {}")
			})
		})
	}

	it("should show the name of the file", () => {
		let caption = elementsIn(frameFence(pre, "Prices.es")).find(
			(node) => node.tagName === "figcaption",
		)

		expect(textOf(caption?.children[0] as FrameElement)).toBe("Prices.es")
	})
})
