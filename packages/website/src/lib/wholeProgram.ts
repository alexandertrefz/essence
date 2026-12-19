/*
 * The "Whole program" buttons. A sample shows the body of its program, and a
 * press shows the frame around it too. `shiki.css` does the hiding.
 */

document.addEventListener("click", (event) => {
	let button = (event.target as Element | null)?.closest<HTMLElement>(
		"[data-program-toggle]",
	)
	let sample = button?.closest<HTMLElement>("[data-program]")

	if (button == null || sample == null) {
		return
	}

	let isWhole = sample.dataset.program !== "whole"

	sample.dataset.program = isWhole ? "whole" : "body"
	button.setAttribute("aria-pressed", String(isWhole))
})

export {}
