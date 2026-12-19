/*
 * What happens to a page's tree after its fences are highlighted. Each plugin
 * here only finds its place in the tree. What it puts there is built by the
 * module it calls, which a spec can check without a build.
 */

import type { SatteriProcessorOptions } from "@astrojs/markdown-satteri"

import { type Fence, type FrameElement, frameComparison } from "./codeFence.ts"
import { comparisonsIn, type Sibling } from "./comparisons.ts"
import { foldReport, headlineOf } from "./reports.ts"

type HastPlugin = NonNullable<SatteriProcessorOptions["hastPlugins"]>[number]

// The page that explains every report, so there they are what a reader is after.
const SHOWS_REPORTS = "/reference/diagnostics.mdx"

/** Folds each compiler report in an `.error-output` block under its headline. */
export const foldReports: HastPlugin = {
	name: "essence:fold-reports",
	mdxJsxFlowElement: {
		filter: ["div"],
		visit(node, context) {
			let isOutput = node.attributes.some(
				(attribute) =>
					attribute.type === "mdxJsxAttribute" &&
					attribute.name === "class" &&
					attribute.value === "error-output",
			)

			if (
				!isOutput ||
				context.fileURL?.pathname.endsWith(SHOWS_REPORTS)
			) {
				return
			}

			let children = node.children.map((child) => {
				let headline =
					child.type === "element"
						? headlineOf(context.textContent(child))
						: undefined

				return headline === undefined
					? child
					: foldReport(headline, child as FrameElement)
			})

			return { ...node, children } as typeof node
		},
	},
}

const MARKER = "Compared with JavaScript."

const LABELS: Record<string, string> = { ts: "TypeScript", js: "JavaScript" }

type Child = { type: string; tagName?: string; children?: Array<Child> }

function isElement(node: Child): node is Child & FrameElement {
	return node.type === "element"
}

function elementIn(
	node: Child,
	test: (each: FrameElement) => boolean,
): FrameElement | undefined {
	if (isElement(node) && test(node)) {
		return node
	}

	for (let child of node.children ?? []) {
		let found = elementIn(child, test)

		if (found !== undefined) {
			return found
		}
	}

	return undefined
}

let isPre = (each: FrameElement) => each.tagName === "pre"

// A property as it was written. The tree may spell it in camel case.
function property(node: FrameElement, name: string): unknown {
	let camel = name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())

	return node.properties[name] ?? node.properties[camel]
}

function hasClass(node: FrameElement, name: string): boolean {
	let value = node.properties.className ?? node.properties.class ?? []

	return (Array.isArray(value) ? value : value.split(" ")).includes(name)
}

function siblingOf(node: Child, text: string): Sibling {
	if (!isElement(node)) {
		return { kind: "other" }
	}

	if (/^h[1-6]$/.test(node.tagName)) {
		return { kind: "heading" }
	}

	if (node.tagName === "p") {
		return { kind: text.trim() === MARKER ? "marker" : "paragraph" }
	}

	let pre = ["code-fence", "code-file"].some((name) => hasClass(node, name))
		? elementIn(node, isPre)
		: undefined

	if (pre === undefined) {
		return { kind: "other" }
	}

	return {
		kind: "code",
		language: String(property(pre, "data-language")),
		isNamed: node.tagName === "figure" || text.startsWith("// file: "),
		isAlone: property(pre, "data-alone") !== undefined,
	}
}

/** Puts each comparison into the sample it compares with, as a second tab. */
export const pairComparisons: HastPlugin = {
	name: "essence:pair-comparisons",
	element: {
		filter: ["div", "figure"],
		visit(node, context) {
			let parent = context.parent(node)
			let nodes = parent.children.filter(
				(child) => child.type !== "text" || child.value.trim() !== "",
			)
			let index = context.indexOf(node)
			let position = nodes.indexOf(parent.children[index!]!)
			let comparison = comparisonsIn(
				nodes.map((each) =>
					siblingOf(each as Child, context.textContent(each)),
				),
			).find(({ sample }) => sample === position)

			if (comparison === undefined) {
				return
			}

			let sample = node as unknown as FrameElement
			let other = nodes[comparison.other]!
			let samplePre = elementIn(sample, isPre)!
			let otherPre = elementIn(other as Child, isPre)!
			let name = elementIn(sample, (each) =>
				hasClass(each, "code-file__name"),
			)
			let program = property(sample, "data-program") as Fence["program"]

			context.removeNode(other)

			if (comparison.marker !== undefined) {
				let marker = nodes[comparison.marker]!

				// The words open the paragraph that follows, since the block
				// they announced is now above them.
				if (comparison.comment !== undefined) {
					context.prependChild(nodes[comparison.comment]!, [
						{
							type: "element",
							tagName: "strong",
							properties: {},
							children: [{ type: "text", value: MARKER }],
						},
						{ type: "text", value: " " },
					])
				}

				context.removeNode(marker)
			}

			return frameComparison(
				[
					{
						label:
							name === undefined
								? "Essence"
								: context.textContent(name as never),
						side: "essence",
						pre: samplePre,
					},
					{
						label: LABELS[
							String(property(otherPre, "data-language"))
						]!,
						side: "javascript",
						pre: otherPre,
					},
				],
				program,
			) as never
		},
	},
}
