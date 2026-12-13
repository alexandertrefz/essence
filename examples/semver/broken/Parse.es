// Wrong on purpose. A walk leaves this directory out, so run it by name:
//
//   essence test broken/Parse.es
//
// The first test stops at its `constant`. The second compares two Lists,
// and the report shows both.

import {
	from "../Version.es" {
		Identifier
		Version
	}
}

tests {
	test "reads a part with a leading zero" {
		constant #Value(version) = Version.parse("1.02.3")

		expect version.minor::is(2)
	}

	test "reads rc.1 as two words" {
		constant #Value(version) = Version.parse("1.0.0-rc.1")

		constant words: List<Identifier> = [
			Identifier#Word("rc"),
			Identifier#Word("1"),
		]

		expect version.prerelease::is(words)
	}
}
