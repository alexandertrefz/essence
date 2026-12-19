import { readFileSync } from "node:fs"

import { satteri } from "@astrojs/markdown-satteri"
import mdx from "@astrojs/mdx"
import { defineConfig } from "astro/config"

import {
	type Fence,
	type FrameElement,
	frameFence,
} from "./src/lib/codeFence.ts"
import { markFrame, markLines, markResults } from "./src/lib/codeLines.ts"
import { foldReports, pairComparisons } from "./src/lib/markdownPlugins.ts"
import {
	markedLines,
	type ProgramFrame,
	programFrame,
	readSampleMarker,
} from "./src/lib/samples.ts"
import { SITE_URL } from "./src/lib/site.ts"

// Read as a file rather than imported: the TextMate grammar belongs to the
// editor extension's package.
function readJson(relativePath: string): any {
	return JSON.parse(
		readFileSync(new URL(relativePath, import.meta.url), "utf8"),
	)
}

let essenceGrammar = readJson(
	"../vscode-extension/syntaxes/essence.tmLanguage.json",
)
let essenceLight = readJson("./src/lib/shiki/essence-light.json")
let essenceDark = readJson("./src/lib/shiki/essence-dark.json")

// What a block's source says about it, carried from the hook that reads the
// source to the one that draws the frame. Keyed by `meta`, the one object Shiki
// shares between a block's hooks.
let samples = new WeakMap<object, Fence & { frame?: ProgramFrame }>()

export default defineConfig({
	site: SITE_URL,
	output: "static",

	// A port of its own, and no drifting off it. A browser caches redirects per
	// origin, so a dev server on another project's port would inherit its
	// redirects. `strictPort` fails instead of moving.
	server: { port: 4322, strictPort: true },

	integrations: [mdx()],
	vite: {
		build: {
			// WARNING: the CSS minifier's default target drops
			// `-webkit-backdrop-filter`, which Safari before 18 needs for every
			// frosted surface. This floor keeps the prefix in the bundle.
			cssTarget: ["chrome107", "edge107", "firefox104", "safari16"],
		},
	},
	markdown: {
		processor: satteri({ hastPlugins: [foldReports, pairComparisons] }),
		shikiConfig: {
			langs: [{ ...essenceGrammar, name: "essence", aliases: ["es"] }],
			// Both themes become CSS variables with no inline colour, so
			// `prefers-color-scheme` picks one in `src/styles/shiki.css`. Both
			// themes set a bare `foreground`, since an unthemed token gets none.
			themes: { light: essenceLight, dark: essenceDark },
			defaultColor: false,
			// A sample's marker line is for the docs-examples gate, read through
			// `src/lib/samples.ts`. It is dropped before highlighting, so a reader
			// neither sees nor copies it. A named file becomes the block's caption.
			transformers: [
				{
					name: "essence:fences",
					preprocess(code, options) {
						if (
							options.lang !== "essence" &&
							options.lang !== "es"
						) {
							return
						}

						let marker = readSampleMarker(code)

						// A named file is one of several, so its imports say
						// how they hang together.
						let frame =
							marker.fragment || marker.file !== undefined
								? undefined
								: programFrame(marker.code)
						let isWhole = /\bwhole\b/.test(
							options.meta?.__raw ?? "",
						)

						samples.set(this.meta, {
							file: marker.file,
							...(frame === undefined
								? {}
								: {
										frame,
										program: isWhole ? "whole" : "body",
									}),
						})

						return marker.code
					},
					root(hast) {
						let pre = hast.children[0]

						if (pre?.type !== "element") {
							return
						}

						let block = pre as FrameElement
						let sample = samples.get(this.meta)

						if (/\balone\b/.test(this.options.meta?.__raw ?? "")) {
							block.properties["data-alone"] = ""
						}

						markLines(
							block,
							markedLines(this.options.meta?.__raw ?? ""),
						)

						// Only a sample has one, so a block in another
						// language keeps its comments as they are.
						if (sample !== undefined) {
							markResults(block)
						}

						if (sample?.frame !== undefined) {
							markFrame(block, sample.frame)
						}

						hast.children = [frameFence(block, sample)]
					},
				},
			],
		},
	},
})
