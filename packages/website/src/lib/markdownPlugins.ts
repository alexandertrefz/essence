/*
 * What happens to a page's tree after its fences are highlighted. Each plugin
 * here only finds its place in the tree. What it puts there is built by the
 * module it calls, which a spec can check without a build.
 */

import type { SatteriProcessorOptions } from "@astrojs/markdown-satteri"

import type { FrameElement } from "./codeFence.ts"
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
