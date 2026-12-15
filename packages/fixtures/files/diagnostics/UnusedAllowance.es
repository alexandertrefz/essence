// This file compiles, but draws a warning — on purpose.
//
// A '//!' line is judged unused only once the file has no Error, since some
// warnings wait for that, so this showcase stands apart from 'Allowances.es'.
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/UnusedAllowance.es
//
// Keep the warning. If a change takes it away, the Diagnostic it was
// showcasing no longer has a home.

import {
	from host { terminal }
}

implementation {
	/// Counts the prices.
	//! unused-name: callers pass a currency the next version converts
	function count(of prices: List<Integer>, in currency: String) -> Integer {
		// unused-allow — the constant below is read, so the line takes nothing
		// off, and would hide the warning if the read went away.
		//! unused-name: the next version reads it
		constant start = 0

		<- start::add(prices::length())
	}

	terminal::print(count(of [1, 2, 3], in "EUR"))
}
