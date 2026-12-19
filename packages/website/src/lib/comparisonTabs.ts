/*
 * The tabs of samples shown in two languages. A press on one switches every
 * comparison on the page, so a reader picks a language once.
 */

document.addEventListener("click", (event) => {
	let tab = (event.target as Element | null)?.closest<HTMLElement>(
		"[data-side-tab]",
	)

	if (tab == null) {
		return
	}

	let side = tab.dataset.sideTab
	let before = tab.getBoundingClientRect().top

	for (let sample of document.querySelectorAll("[data-comparison]")) {
		for (let each of sample.querySelectorAll<HTMLElement>(
			"[data-side-tab]",
		)) {
			each.setAttribute(
				"aria-pressed",
				String(each.dataset.sideTab === side),
			)
		}

		for (let panel of sample.querySelectorAll<HTMLElement>("[data-side]")) {
			panel.hidden = panel.dataset.side !== side
		}
	}

	// Every sample on the page may have changed its height. The pressed tab
	// stays where the reader pressed it.
	window.scrollBy({
		top: tab.getBoundingClientRect().top - before,
		behavior: "instant",
	})
})

export {}
