/*
 * The grammar and the two themes, for Essence outside a Markdown fence, such as
 * the signature card. `<Code>` cannot read `markdown.shikiConfig`, so this
 * repeats what `astro.config.ts` loads, and both change together.
 *
 * Imported rather than read: the build bundles this module into a chunk, where
 * a path relative to `import.meta.url` misses.
 */

import type { ShikiTransformer } from "shiki"

import essenceGrammar from "../../../../vscode-extension/syntaxes/essence.tmLanguage.json"
import essenceDark from "../../lib/shiki/essence-dark.json"
import essenceLight from "../../lib/shiki/essence-light.json"

export const ESSENCE_LANG: any = {
	...essenceGrammar,
	name: "essence",
	aliases: ["es"],
}

export const ESSENCE_THEMES: any = {
	light: essenceLight,
	dark: essenceDark,
}

/**
 * Turns a name in highlighted code into a link to where it is documented. The
 * token that spells the name is wrapped rather than replaced, so it keeps the
 * colour the grammar gave it.
 */
export function nameLinker(links: Record<string, string>): ShikiTransformer {
	return {
		name: "essence-library-links",
		span(node) {
			let text = node.children
				.map((child) => (child.type === "text" ? child.value : ""))
				.join("")
				.trim()
			let href = Object.hasOwn(links, text) ? links[text] : undefined

			if (href !== undefined) {
				node.children = [
					{
						type: "element",
						tagName: "a",
						properties: { href, class: "sig__link" },
						children: node.children,
					},
				]
			}
		},
	}
}
