/*
 * The frame a fenced code block is published in: its copy button, and its file
 * name where the block opened with `// file: Name.es`. The Shiki transformer in
 * `astro.config.ts` puts it around every fence.
 *
 * The button stands beside the `<pre>` and never in it. It would scroll away
 * with a long line there, and `copyCode.ts` would copy its label.
 *
 * Nothing here imports Astro or Shiki, so the root `tsc` program can check it
 * on a fresh clone.
 */

/** As much of a hast node as a frame needs. */
export interface FrameElement {
	type: "element"
	tagName: string
	properties: Record<string, string | Array<string>>
	children: Array<FrameElement | { type: "text"; value: string }>
}

/** The copy button's icon. `CodeWindow.astro` draws the same one. */
export const COPY_ICON_PATHS = [
	"M8 8m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z",
	"M16 8v-2a2 2 0 0 0 -2 -2h-8a2 2 0 0 0 -2 2v8a2 2 0 0 0 2 2h2",
]

export function element(
	tagName: string,
	properties: FrameElement["properties"],
	children: FrameElement["children"],
): FrameElement {
	return { type: "element", tagName, properties, children }
}

function copyButton(): FrameElement {
	let icon = element(
		"svg",
		{
			width: "15",
			height: "15",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		COPY_ICON_PATHS.map((d) => element("path", { d }, [])),
	)
	let label = element(
		"span",
		{ className: ["copy-button__label"], "data-copy-label": "" },
		[{ type: "text", value: "Copy" }],
	)

	return element(
		"button",
		{ type: "button", className: ["copy-button"], "data-copy": "" },
		[icon, label],
	)
}

export function frameFence(
	pre: FrameElement,
	file: string | undefined,
): FrameElement {
	if (file === undefined) {
		return element(
			"div",
			{ className: ["code-fence"], "data-copy-frame": "" },
			[pre, copyButton()],
		)
	}

	let name = element("span", {}, [{ type: "text", value: file }])

	return element(
		"figure",
		{ className: ["code-file"], "data-copy-frame": "" },
		[
			element("figcaption", { className: ["code-file__name"] }, [
				name,
				copyButton(),
			]),
			pre,
		],
	)
}
