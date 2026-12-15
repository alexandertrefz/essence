// This file does not compile — on purpose.
//
// It holds exactly one mistake, because a block Comment that never closes
// takes the rest of the input with it, so there is nothing left to read and no
// second Diagnostic to showcase. Read the report in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/UnclosedComment.es
//
// Keep it broken. If a change makes this compile, the Diagnostic it was
// showcasing no longer has a home.

import {
	from host { terminal }
}

implementation {
	// unclosed-comment — block Comments nest, so the inner '*/' closes only
	// the inner '/*', and the outer one is still open at the end.
	/* the greeting, /* kept short */
	constant greeting = "hello"
	terminal::print(greeting)
}
