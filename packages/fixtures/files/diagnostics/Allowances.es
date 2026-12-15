// This file does not compile — on purpose.
//
// Every '//!' line below is written wrong: one holds a note, one gives no
// reason, one names a code that is no warning, and one has nothing to cover.
// Read the reports in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/Allowances.es
//
// Keep it broken. If a change makes this compile, the Diagnostic it was
// showcasing no longer has a home.

import {
	from host { terminal }
}

implementation {
	function count(of prices: List<Integer>) -> Integer {
		// malformed-allow — a '//!' line holds only the warnings it allows. A
		// note for a reader is a '//' Comment.
		//! the sum starts at nothing
		variable sum = 0

		// malformed-allow — the reason is required.
		//! unused-name
		constant draft = 1

		// unallowable-code — a misspelt code would allow nothing, so it is
		// refused, with the closest warning's code as a suggestion.
		//! unused-nam: the next version reads it
		constant spare = 2

		sum = sum::add(prices::length())::add(draft)::add(spare)

		<- sum
		// misplaced-allow — the block closes after it, so it covers nothing.
		//! unused-name: kept for later
	}

	terminal::print(count(of [1, 2, 3]))
}
