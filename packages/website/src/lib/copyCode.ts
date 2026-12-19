/*
 * The copy buttons, on fences and code windows alike. One listener serves the
 * page. A `[data-copy]` button copies the `<pre>` its `[data-copy-frame]` is
 * showing, so no page carries its sources twice.
 */

const COPIED_FOR = 1600

let resets = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

function say(button: HTMLElement, text: string) {
	let label = button.querySelector<HTMLElement>("[data-copy-label]")

	if (label !== null) {
		label.textContent = text
	}
}

document.addEventListener("click", (event) => {
	let button = (event.target as Element | null)?.closest<HTMLElement>(
		"[data-copy]",
	)
	let frame = button?.closest("[data-copy-frame]")

	if (button == null || frame == null) {
		return
	}

	// A code window has a `<pre>` per tab, and all but one of them are hidden.
	let source = Array.from(frame.querySelectorAll("pre")).find(
		(pre) => pre.closest("[hidden]") === null,
	)?.textContent

	if (!source) {
		return
	}

	void navigator.clipboard.writeText(source).then(() => {
		clearTimeout(resets.get(button))
		say(button, "Copied")
		button.dataset.copied = ""

		resets.set(
			button,
			setTimeout(() => {
				say(button, "Copy")
				delete button.dataset.copied
			}, COPIED_FOR),
		)
	})
})
