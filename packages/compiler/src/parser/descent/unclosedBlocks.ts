import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../../diagnostics/index"
import type { TokenStream } from "./tokenStream"

// Reports where the brace is missing, which is not where its absence is
// noticed. See "Unclosed blocks" in DEVELOPMENT.md.
export function reportUnclosedBlock(
	openingPosition: common.Position | null,
	tokens: TokenStream,
	diagnostics: Diagnostics,
): void {
	let outdented = tokens.outdentedClose()
	let endPosition = tokens.endPosition()

	if (outdented === null) {
		diagnostics.reportError("This block is never closed", endPosition, {
			code: "unclosed-block",
			labels: [
				primary(endPosition, "the input ends here"),
				...(openingPosition === null
					? []
					: [secondary(openingPosition, "opened here")]),
			],
			helps: [tokens.missingBracesHelp()],
		})

		return
	}

	diagnostics.reportError(
		"This block is never closed",
		outdented.opened.position,
		{
			code: "unclosed-block",
			labels: [
				primary(
					outdented.opened.position,
					"this block is never closed",
				),
				secondary(
					outdented.closed.position,
					"this '}' is written further out, so it closes the block around it",
				),
			],
			notes: [
				"Which block a '}' closes is counted rather than read off the indentation, so a file one brace short hands every '}' below the mistake to the block above the one it was written for — and the end of the input is where that is noticed.",
			],
			helps: ["Write the '}' where this block's Statements end."],
		},
	)
}
