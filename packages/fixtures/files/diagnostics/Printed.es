// This file does not compile — on purpose.
//
// It reads `printed` where a test records nothing for it to read. Like
// `Tests.es`, it is read by `diagnosticShowcase.spec.ts`, which compiles the
// tests section the way `essence test` does.
//
// Keep it broken. If a change makes this compile, the Diagnostic it was
// showcasing no longer has a home.

import {
	from host { terminal }
}

implementation {
	function greet(_ name: String, on terminal: Terminal) -> {} {
		<- terminal::print("Hello, {name}!")
	}
}

tests {
	// misplaced-printed — a benchmark runs its body many times and records
	// none of what it prints.
	benchmark "greeting" {
		greet("Ada", on terminal)

		expect printed::is("Hello, Ada!\n")
	}

	// misplaced-printed — a terminal handed in takes the output, so the
	// test's own recording is empty.
	test "greets through another terminal" with { terminal = terminal } {
		greet("Ada", on terminal)

		expect printed::is("Hello, Ada!\n")
	}
}
