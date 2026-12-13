// Wrong on purpose. A walk leaves this directory out, so run it by name:
//
//   essence test broken/Bump.es
//
// The report shows what every part of the failed `expect` held.

import {
	from "../Version.es" {
		Bump
		Version
	}
}

tests {
	test "a minor bump keeps the patch" {
		constant #Value(version) = Version.parse("1.2.3")

		expect version::bumped(Bump#Minor).patch::is(version.patch)
	}
}
