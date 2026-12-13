import {
	from "essence:randomness" {
		Generatable
		Randomness
	}
}

implementation {
	constant digits   = "0123456789"
	constant alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-"

	// Whether a text is one or more characters, all of them from `allowed`.
	function spelled(_ text: String, in allowed: String) -> Boolean {
		constant known = text::characters()
			::hasOnlyItems(where (character) {
				<- allowed::contains(character)
			})

		<- text::hasCharacters()::and(known)
	}

	// A number as semver writes one: digits only, and no leading zero.
	function numeral(_ text: String) -> Optional<NonNegativeInteger> {
		if spelled(text, in digits)
			::and(text::is("0")::or(text::doesNotStart(with "0")))
		{
			<- Integer.parse(text)::map((number) { <- number::absolute() })
		} else {
			<- #Empty
		}
	}

	function part(
		_ index: Integer,
		of parts: List<String>,
	) -> Optional<NonNegativeInteger> {
		<- parts::item(at index)::andThen(numeral)
	}

	// One dot-separated piece of a prerelease: `rc` and `1` in `1.2.3-rc.1`.
	choice Identifier {
		Numeric { value: NonNegativeInteger },
		Word { text: String },
	}

	namespace Identifier for Identifier is Comparable, is Printable {
		static parse(_ text: String) -> Optional<Identifier> {
			<- match numeral(text) -> Optional<Identifier> {
				case #Value(value) { <- #Value(#Numeric(value)) }
				case #Empty {
					if spelled(text, in alphabet)
						::and(spelled(text, in digits)::negate())
					{
						<- #Value(#Word(text))
					} else {
						<- #Empty
					}
				}
			}
		}

		toString() -> String {
			<- match @ -> String {
				case #Numeric(value) { <- value::toString() }
				case #Word(text)     { <- text }
			}
		}

		/// A number ranks below a word. Two numbers rank as numbers, and two
		/// words by code point.
		compare(to other: Identifier) -> Ordering {
			<- match @ -> Ordering {
				case #Numeric(mine) {
					<- match other -> Ordering {
						case #Numeric(theirs) { <- mine::compare(to theirs) }
						case #Word            { <- #Less }
					}
				}
				case #Word(mine) {
					<- match other -> Ordering {
						case #Numeric      { <- #Greater }
						case #Word(theirs) { <- mine::compare(to theirs) }
					}
				}
			}
		}
	}

	// The identifiers of a prerelease, or nothing where one of them is not
	// an identifier.
	function identifiers(_ text: String) -> Optional<List<Identifier>> {
		<- text::split(on ".")
			::map((tag) { <- Identifier.parse(tag) })
			::allValues()
	}

	type Version = {
		major: NonNegativeInteger,
		minor: NonNegativeInteger,
		patch: NonNegativeInteger,
		prerelease: List<Identifier>,
	}

	// Which part of a version a release moves on.
	choice Bump {
		Major,
		Minor,
		Patch,
	}

	// Prints as the name of its Case, so a test can be named after one.
	namespace Bump for Bump is Printable {}

	// How two versions of one core rank. A release outranks its prereleases,
	// and two prereleases rank by their identifiers.
	function precedence(
		of mine: List<Identifier>,
		against theirs: List<Identifier>,
	) -> Ordering {
		constant alike = mine::isEmpty()::is(theirs::isEmpty())

		<- define {
			as mine::compare(to theirs) if alike
			as #Greater if mine::isEmpty()
			as #Less    otherwise
		}
	}

	namespace Version for Version is Comparable, is Printable {
		/// Reads `1.2.3` or `1.2.3-rc.1`. Anything else is nothing.
		///
		/// @example
		///   constant #Value(version) = Version.parse("1.2.3-rc.1")
		///   expect version.minor::is(2)
		///   expect version::isPrerelease()
		///   expect Version.parse("1.2")::isEmpty()
		static parse(_ text: String) -> Optional<Version> {
			constant cut   = text::split(onFirst "-")
			constant parts = cut::map(.leading)
				::value(defaultingTo text)
				::split(on ".")
			constant tags  = match cut -> Optional<List<Identifier>> {
				case #Value(halves) { <- identifiers(halves.trailing) }
				case #Empty         { <- #Value([]) }
			}

			if parts::length()::is(3) {
				<- part(0, of parts)::andThen((major) {
					<- part(1, of parts)::andThen((minor) {
						<- part(2, of parts)::andThen((patch) {
							<- tags::map((prerelease) {
								<- { major, minor, patch, prerelease }
							})
						})
					})
				})
			} else {
				<- #Empty
			}
		}

		core() -> NonEmptyList<NonNegativeInteger> {
			<- [@.major, @.minor, @.patch]
		}

		isPrerelease() -> Boolean {
			<- @.prerelease::hasItems()
		}

		toString() -> String {
			constant core = @::core()::join(with ".")

			if @.prerelease::isEmpty() {
				<- core
			} else {
				<- "{core}-{@.prerelease::join(with ".")}"
			}
		}

		/// Ranks by the core, then by the prerelease. `sort()` and
		/// `isLessThan` both come from this.
		///
		/// @example
		///   constant #Value(candidate) = Version.parse("2.0.0-rc.1")
		///   constant #Value(release) = Version.parse("2.0.0")
		///   expect candidate::isLessThan(release)
		compare(to other: Version) -> Ordering {
			<- @::core()
				::compare(to other::core())
				::then(computedBy () -> Ordering {
					<- precedence(of @.prerelease, against other.prerelease)
				})
		}

		/// The next version of the kind asked for. The parts below the one
		/// moved go back to zero, and the result is a release.
		///
		/// @example
		///   constant #Value(version) = Version.parse("1.2.3")
		///   expect version::bumped(#Minor)::toString()::is("1.3.0")
		bumped(_ bump: Bump) -> Version {
			constant version = @

			<- match bump -> Version {
				case #Major {
					<- {
						version with
							major = version.major::add(1),
							minor = 0,
							patch = 0,
							prerelease = [],
					}
				}
				case #Minor {
					<- {
						version with
							minor = version.minor::add(1),
							patch = 0,
							prerelease = [],
					}
				}
				case #Patch {
					<- {
						version with
							patch = version.patch::add(1),
							prerelease = [],
					}
				}
			}
		}
	}
}

export {
	Bump
	Identifier
	Version
}

tests {
	// Setup is values. Every test starts from these, so no test can be changed
	// by one that ran before it.
	constant release: Version = {
		major = 1,
		minor = 2,
		patch = 3,
		prerelease = [],
	}

	// A helper answers a value, and the test does the expecting.
	function reversed(_ ordering: Ordering) -> Ordering {
		<- match ordering -> Ordering {
			case #Less    { <- #Greater }
			case #Equal   { <- #Equal }
			case #Greater { <- #Less }
		}
	}

	// The generator the runner derives for an Identifier draws any String as
	// a word: empty ones, spaces, digits only. This one draws the identifiers
	// semver allows, and every property below reads a Version's prerelease
	// through it.
	namespace Samples for Identifier is Generatable {
		static generate(from source: Randomness) -> Identifier {
			if source::drawBoolean() {
				<- #Numeric(source::drawInteger(below 12))
			} else {
				<- #Word(source::pick(from ["alpha", "beta", "rc", "x-1", "A"]))
			}
		}

		// Each candidate is simpler than the value it is offered for, so a
		// failing case walks down and stops.
		shrink() -> List<Identifier> {
			constant zero: List<Identifier>     = [#Numeric(0)]
			constant simplest: List<Identifier> = [#Numeric(0), #Word("a")]

			<- match @ -> List<Identifier> {
				case #Numeric(value) where value::is(0) { <- [] }
				case #Numeric { <- zero }
				case #Word(text) where text::is("a") { <- zero }
				case #Word { <- simplest }
			}
		}
	}

	suite "parsing" {
		// `numeral` is private to this file. A tests block reads it anyway.
		test "reads a number only without a leading zero" {
			expect numeral("0")::is(0)
			expect numeral("42")::is(42)
			expect numeral("042")::isEmpty()
		}

		// A `constant` takes a value apart, and what it binds is in scope
		// below it. One that does not fit ends the test.
		test "takes a parsed version apart" {
			constant #Value(version) = Version.parse("1.2.3-rc.1")
			constant { major = 1, prerelease } = version
			constant #Value(first) = prerelease::firstItem()
			constant #Word(text) = first
			require Version.parse("1.2")::is(#Empty)

			expect text::is("rc")
		}

		test "refuses \"{text}\"" across [
			"1.2",
			"1.2.3.4",
			"01.2.3",
			"1.2.3-",
			"1.2.3-01",
			"1.2.3-a..b",
			"v1.2.3",
			"+1.2.3",
			"1_0.0.0",
		] (text: String) {
			expect Version.parse(text)::isEmpty()
		}
	}

	suite "bumping" {
		test "{bump} takes {start} to {result}" across [
			{ bump = #Major, start = "1.2.3", result = "2.0.0" },
			{ bump = #Minor, start = "1.2.3", result = "1.3.0" },
			{ bump = #Patch, start = "1.2.3", result = "1.2.4" },
			{ bump = #Patch, start = "1.2.3-rc.1", result = "1.2.4" },
		] (
			{ bump, start, result }: {
				bump: Bump,
				start: String,
				result: String,
			},
		) {
			constant #Value(version) = Version.parse(start)

			expect version::bumped(bump)::toString()::is(result)
		}

		// The first run wrote the text after `snapshot` into this file.
		test "prints a bumped version" {
			constant next = release::bumped(#Minor) //?

			expect next matches snapshot "1.3.0"
		}
	}

	suite "precedence" tagged laws {
		// Nothing here is generated by hand. The runner reads each
		// Parameter's Type, and a NonNegativeInteger is never below zero.
		test "numeric identifiers order as their numbers" for any (
			a: NonNegativeInteger,
			b: NonNegativeInteger,
		) {
			constant left: Identifier  = #Numeric(a)
			constant right: Identifier = #Numeric(b)

			expect left::compare(to right)::is(a::compare(to b))
		}

		test "a longer prerelease outranks its prefix" for any (
			shared: NonEmptyList<Identifier>,
			extra: Identifier,
		) {
			constant shorter: Version = { release with prerelease = shared }
			constant longer: Version  = {
				release with
					prerelease = shared::append(extra),
			}

			expect shorter::isLessThan(longer)
		}

		test "a release outranks every prerelease of itself" for any (
			version: Version,
			tags: NonEmptyList<Identifier>,
		) {
			constant final: Version     = { version with prerelease = [] }
			constant candidate: Version = { version with prerelease = tags }

			expect candidate::isLessThan(final)
		}

		test "two identifiers rank one way round" for any (
			left: Identifier,
			right: Identifier,
		) {
			expect left::compare(to right)
				::is(reversed(right::compare(to left)))
		}

		// Two versions drawn apart almost never share a core, and then the
		// prerelease decides nothing. These two share theirs.
		test "two versions of one core rank one way round" for any (
			version: Version,
			tags: List<Identifier>,
		) {
			constant other: Version = { version with prerelease = tags }

			expect version
				::compare(to other)
				::is(reversed(other::compare(to version)))
		}

		test "a version reads back as it prints" for any (version: Version) {
			expect Version.parse(version::toString())::is(version)
		}

		test "a bump always moves a version up" for any (
			version: Version,
			bump: Bump,
		) {
			expect version::isLessThan(version::bumped(bump))
		}
	}
}
