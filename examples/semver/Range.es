import {
	from "./Version.es" { Version }
}

implementation {

	// Which versions a dependency accepts, as a package manifest writes it.
	choice Range {
		Exact { version: Version },
		Caret { base: Version },
		Tilde { base: Version },
		Any,
	}

	namespace Range for Range is Printable {
		/// Reads `1.2.3`, `^1.2.3`, `~1.2.3` or `*`.
		///
		/// @example
		///   constant #Value(range) = Range.parse("^1.2.3")
		///   expect range::toString()::is("^1.2.3")
		static parse(_ text: String) -> Optional<Range> {
			if text::is("*") {
				<- #Value(#Any)
			} else if text::starts(with "^") {
				<- Version.parse(text::remove(prefix "^"))
					::map((_ base: Version) -> Range { <- #Caret(base) })
			} else if text::starts(with "~") {
				<- Version.parse(text::remove(prefix "~"))
					::map((_ base: Version) -> Range { <- #Tilde(base) })
			} else {
				<- Version.parse(text)::map((_ version: Version) -> Range {
					<- #Exact(version)
				})
			}
		}

		toString() -> String {
			<- match @ -> String {
				case #Any            { <- "*" }
				case #Exact(version) { <- "{version}" }
				case #Caret(base)    { <- "^{base}" }
				case #Tilde(base)    { <- "~{base}" }
			}
		}

		/// Whether the range accepts a version. A caret accepts what leaves
		/// the leftmost part that is not zero alone, and a tilde what leaves
		/// the major and the minor alone.
		///
		/// @example
		///   constant #Value(range) = Range.parse("^1.2.3")
		///   constant #Value(minor) = Version.parse("1.4.0")
		///   constant #Value(major) = Version.parse("2.0.0")
		///   expect range::admits(minor)
		///   expect range::admits(major)::negate()
		admits(_ version: Version) -> Boolean {
			<- match @ -> Boolean {
				case #Any { <- true }
				case #Exact(wanted) {
					<- version::compare(to wanted)::is(#Equal)
				}
				case #Tilde(base) {
					<- version
						::isGreaterThanOrEqualTo(base)
						::and(version.major::is(base.major))
						::and(version.minor::is(base.minor))
				}
				case #Caret(base) {
					constant sameMajor  = version.major::is(base.major)
					constant sameMinor  = version.minor::is(base.minor)
					constant samePatch  = version.patch::is(base.patch)
					constant upToMinor  = sameMajor::and(sameMinor)
					constant compatible = define {
						as sameMajor if base.major::isGreaterThan(0)
						as upToMinor if base.minor::isGreaterThan(0)
						as upToMinor::and(samePatch) otherwise
					}

					<- version::isGreaterThanOrEqualTo(base)::and(compatible)
				}
			}
		}

		/// The highest of the versions the range accepts, which is the one
		/// an install picks.
		highest(among versions: List<Version>) -> Optional<Version> {
			<- versions
				::everyItem(where (version) { <- @::admits(version) })
				::highestItem()
		}
	}
}

export {
	Range
}

tests {
	// A range and a version as a manifest writes them, and the answer.
	type Row = { range: String, version: String, admitted: Boolean }

	test "{range} on {version} is {admitted}" across [
		{ range = "1.2.3", version = "1.2.3", admitted = true },
		{ range = "1.2.3", version = "1.2.4", admitted = false },
		{ range = "~1.2.3", version = "1.2.3", admitted = true },
		{ range = "~1.2.3", version = "1.2.9", admitted = true },
		{ range = "~1.2.3", version = "1.2.2", admitted = false },
		{ range = "~1.2.3", version = "1.3.0", admitted = false },
		{ range = "^1.2.3", version = "1.2.3", admitted = true },
		{ range = "^1.2.3", version = "1.4.0", admitted = true },
		{ range = "^1.2.3", version = "1.2.2", admitted = false },
		{ range = "^1.2.3", version = "2.0.0", admitted = false },
		{ range = "^0.1.2", version = "0.1.9", admitted = true },
		{ range = "^0.1.2", version = "0.2.0", admitted = false },
		{ range = "^0.0.3", version = "0.0.3", admitted = true },
	] ({ range, version, admitted }: Row) {
		constant #Value(parsed) = Range.parse(range)
		constant #Value(candidate) = Version.parse(version)

		expect parsed::admits(candidate)::is(admitted)
	}

	test "prints {text} as it was read" across [
		"1.2.3",
		"^1.2.3",
		"~1.2.3-rc.1",
	] (text: String) {
		constant #Value(range) = Range.parse(text)

		expect range::toString()::is(text)
	}

	test "picks the highest version a range accepts" {
		constant #Value(range) = Range.parse("^1.2.0")

		constant published = ["1.1.9", "1.2.0", "1.4.2", "1.10.0", "2.0.0"]
			::map((text) { <- Version.parse(text) })
			::values()

		constant #Value(picked) = range::highest(among published)

		expect picked::toString()::is("1.10.0")
	}

	// A skipped test is still compiled, and its reason prints on every run.
	test "leaves a prerelease out unless the range names one"
		skipped "npm's prerelease rule is not modelled here"
	{
		constant #Value(range) = Range.parse("^1.2.3")
		constant #Value(candidate) = Version.parse("1.3.0-rc.1")

		expect range::admits(candidate)::negate()
	}

	// Nothing here asks about `*`. `essence test --coverage` says so, and the
	// README shows what it prints.
}
