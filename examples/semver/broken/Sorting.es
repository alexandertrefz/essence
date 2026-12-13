// Wrong on purpose. A walk leaves this directory out, so run it by name:
//
//   essence test broken/Sorting.es
//
// This is what `versions.sort()` does in JavaScript. The runner finds two
// versions that disprove it, and shrinks them to the smallest pair that does.

import {
	from "../Version.es" { Version }
}

tests {
	test "versions rank the way their text does" for any (
		a: NonNegativeInteger,
		b: NonNegativeInteger,
	) {
		constant left: Version  = {
			major = a,
			minor = 0,
			patch = 0,
			prerelease = [],
		}
		constant right: Version = {
			major = b,
			minor = 0,
			patch = 0,
			prerelease = [],
		}

		expect left::compare(to right)
			::is(left::toString()::compare(to right::toString()))
	}
}
