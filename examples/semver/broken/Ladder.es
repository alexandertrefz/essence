// Wrong on purpose. A walk leaves this directory out, so run it by name:
//
//   essence test broken/Ladder.es
//
// The snapshot beside this file was recorded when identifiers were compared
// as text. The report shows the lines that moved.

import {
	from "../Version.es" { Version }
}

tests {
	test "sorts four prereleases" {
		constant sorted = [
			"1.0.0-beta.11",
			"1.0.0-rc.1",
			"1.0.0-beta.2",
			"1.0.0-beta",
		]
			::map((text) { <- Version.parse(text) })
			::values()
			::sort()

		expect sorted::join(with "\n") matches snapshot from "prereleases"
	}
}
