// A file of nothing but imports and tests, for the questions that cross
// Modules. It reaches only what the two files export.

import {
	from "./Range.es" { Range }
	from "./Version.es" {
		Bump
		Version
	}
	from "essence:randomness" { Randomness }
}

tests {
	// The order semver.org spells out in its section 11, written out of order.
	constant ladder = [
		"1.0.0",
		"1.0.0-beta.11",
		"1.0.0-alpha.1",
		"1.0.0-rc.1",
		"1.0.0-alpha",
		"1.0.0-beta.2",
		"1.0.0-alpha.beta",
		"1.0.0-beta",
	]
		::map((text) { <- Version.parse(text) })
		::values()

	// The sorted ladder is kept in `__snapshots__`, where a reviewer reads it
	// as eight lines.
	test "sorts the ladder semver.org spells out" {
		require ladder::length()::is(8)

		expect ladder::sort()::join(with "\n")
			matches snapshot from "precedence"
	}

	// A caret range is a promise about bumps, so the test says it about every
	// version from 1.0.0 up. Below that the rule is another one, and
	// `PositiveInteger` is how the test says which side it is about.
	test "a caret range takes a minor or a patch bump and refuses a major one"
		tagged laws
	for any (
		major: PositiveInteger,
		minor: NonNegativeInteger,
		patch: NonNegativeInteger,
		bump: Bump,
	) {
		constant base: Version = { major, minor, patch, prerelease = [] }
		constant range: Range  = #Caret(base)

		expect range::admits(base::bumped(bump))::is(bump::isNot(#Major))
	}

	suite "sorting" {
		// Built once, outside what is timed. The seed makes it the same
		// thousand versions in the same order on every run.
		constant thousand = List.of(integersFrom 0, upTo 1000)
			::map((number) {
				constant major = number::remainder(dividingBy 7)
				constant minor = number::remainder(dividingBy 13)
				constant tag   = number::remainder(dividingBy 3)

				<- Version.parse("{major}.{minor}.{number}-rc.{tag}")
			})
			::values()
		constant shuffled = Randomness.seeded("semver")::shuffle(thousand)

		// Timed only under `essence test --bench`. A plain run leaves it out.
		benchmark "sorts a thousand versions" {
			expect shuffled::sort()::length()::is(1000)
		}
	}
}
