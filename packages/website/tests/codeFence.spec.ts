import { describe, expect, it } from "bun:test"

import {
	type Fence,
	type FrameElement,
	frameFence,
} from "../src/lib/codeFence.ts"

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
	let fences: Record<string, Fence> = {
		"on its own": {},
		"with a file": { file: "Prices.es" },
		"with a frame that folds": { program: "body" },
	}

	for (let [name, fence] of Object.entries(fences)) {
		let frame = frameFence(pre, fence)
		let elements = elementsIn(frame)
		let buttons = elements.filter((node) => "data-copy" in node.properties)

		describe(name, () => {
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
		let caption = elementsIn(frameFence(pre, { file: "Prices.es" })).find(
			(node) => node.tagName === "figcaption",
		)

		expect(textOf(caption?.children[0] as FrameElement)).toBe("Prices.es")
	})

	it("should have a button that says whether the whole program shows", () => {
		for (let program of ["body", "whole"] as const) {
			let frame = frameFence(pre, { program })
			let toggle = elementsIn(frame).find(
				(node) => "data-program-toggle" in node.properties,
			)

			expect(frame.properties["data-program"]).toBe(program)
			expect(toggle?.properties["aria-pressed"]).toBe(
				String(program === "whole"),
			)
		}
	})
})
