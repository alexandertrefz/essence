// Wrong on purpose. A walk leaves this directory out, so run it by name:
//
//   essence test broken/Caret.es
//
// One row of three is wrong, and the report names it by what filled the
// holes of the test's name.

import {
	from "../Range.es" { Range }
	from "../Version.es" { Version }
}

tests {
	test "{range} takes {version}" across [
		{ range = "^1.2.3", version = "1.3.0" },
		{ range = "^0.2.3", version = "0.2.9" },
		{ range = "^0.2.3", version = "0.3.0" },
	] ({ range, version }: { range: String, version: String }) {
		constant #Value(parsed) = Range.parse(range)
		constant #Value(candidate) = Version.parse(version)

		expect parsed::admits(candidate)
	}
}
