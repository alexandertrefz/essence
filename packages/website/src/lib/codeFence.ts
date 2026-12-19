/*
 * The frame a fenced code block is published in: its buttons, and its file name
 * where the block opened with `// file: Name.es`. The Shiki transformer in
 * `astro.config.ts` puts it around every fence.
 *
 * The buttons stand beside the `<pre>` and never in it. They would scroll away
 * with a long line there, and `copyCode.ts` would copy their labels.
 *
 * Nothing here imports Astro or Shiki, so the root `tsc` program can check it
 * on a fresh clone.
 */

/** As much of a hast node as a frame needs. */
export interface FrameElement {
	type: "element"
	tagName: string
	properties: Record<string, string | Array<string>>
	children: Array<FrameChild>
}

export type FrameChild = FrameElement | { type: "text"; value: string }

export interface Fence {
	/** The file name the block is captioned with. */
	file?: string | undefined
	/** Whether the block is a program whose frame folds. See `programFrame`. */
	program?: "body" | "whole" | undefined
}

/** The copy button's icon. `CodeWindow.astro` draws the same one. */
export const COPY_ICON_PATHS = [
	"M8 8m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z",
	"M16 8v-2a2 2 0 0 0 -2 -2h-8a2 2 0 0 0 -2 2v8a2 2 0 0 0 2 2h2",
]

export function element(
	tagName: string,
	properties: FrameElement["properties"],
	children: Array<FrameChild>,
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

function programToggle(program: "body" | "whole"): FrameElement {
	return element(
		"button",
		{
			type: "button",
			className: ["code-toggle"],
			"data-program-toggle": "",
			"aria-pressed": program === "whole" ? "true" : "false",
		},
		[{ type: "text", value: "Whole program" }],
	)
}

export interface Panel {
	/** What the panel's tab says. */
	label: string
	/** Which side of every comparison on a page it is on. */
	side: "essence" | "javascript"
	pre: FrameElement
}

/** A sample and the same thing in another language, one tab each. */
export function frameComparison(
	panels: [Panel, Panel],
	program: Fence["program"],
): FrameElement {
	let tabs = panels.map(({ label, side }, index) =>
		element(
			"button",
			{
				type: "button",
				className: ["code-tab"],
				"data-side-tab": side,
				"aria-pressed": index === 0 ? "true" : "false",
			},
			[{ type: "text", value: label }],
		),
	)

	return element(
		"div",
		{
			className: ["code-file"],
			"data-copy-frame": "",
			"data-comparison": "",
			...(program === undefined ? {} : { "data-program": program }),
		},
		[
			element("div", { className: ["code-file__bar"] }, [
				element("div", { className: ["code-tabs"] }, tabs),
				...(program === undefined ? [] : [programToggle(program)]),
				copyButton(),
			]),
			...panels.map(({ side, pre }, index) =>
				element(
					"div",
					{
						className: ["code-panel"],
						"data-side": side,
						...(index === 0 ? {} : { hidden: "" }),
					},
					[pre],
				),
			),
		],
	)
}

export function frameFence(
	pre: FrameElement,
	{ file, program }: Fence = {},
): FrameElement {
	if (file === undefined && program === undefined) {
		return element(
			"div",
			{ className: ["code-fence"], "data-copy-frame": "" },
			[pre, copyButton()],
		)
	}

	let name =
		file === undefined
			? []
			: [
					element("span", { className: ["code-file__name"] }, [
						{ type: "text", value: file },
					]),
				]
	let toggle = program === undefined ? [] : [programToggle(program)]
	let isFile = file !== undefined

	return element(
		isFile ? "figure" : "div",
		{
			className: ["code-file"],
			"data-copy-frame": "",
			...(program === undefined ? {} : { "data-program": program }),
		},
		[
			element(
				isFile ? "figcaption" : "div",
				{ className: ["code-file__bar"] },
				[...name, ...toggle, copyButton()],
			),
			pre,
		],
	)
}
