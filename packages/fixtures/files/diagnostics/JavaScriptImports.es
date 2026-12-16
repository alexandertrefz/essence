// This file does not compile — on purpose.
//
// Each entry of a `from javascript` group is a Function the Module calls, and
// is checked as one. The file itself is never read here, since the showcase
// analyses one source:
//
//     bun packages/cli/bin/essence check packages/fixtures/files/diagnostics/JavaScriptImports.es
//
// Keep it broken. If a change makes one of these compile, the Diagnostic it was
// showcasing no longer has a home.

import {
	from javascript "./slug.js" {
		/// Joins the words of the text with the separator.
		slug(_ text: String, separator: String = "-") -> String
		// duplicate-import — the first entry of a name is the one bound.
		slug(_ count: Integer) -> String
	}
}

implementation {
	// argument-type-mismatch — the entry's Parameter Types are checked.
	constant counted = slug(4)

	// argument-label-mismatch — and so are its labels.
	constant joined = slug("Hello World", with "_")
}
