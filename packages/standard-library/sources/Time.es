import {
	from "./Integer.es" {
		Integer
		PositiveInteger
	}
	from "./Orderable.es" { Orderable }
	from "./Ordering.es" { Ordering }
	from "./Protocols.es" {
		Equatable
		Printable
	}
}

declarations {

	// The core of Temporal-shaped time: an exact point and an exact length.
	// Both count nanoseconds in an Integer, so no arithmetic rounds and no
	// range runs out. Calendar dates, wall-clock times and zones build on
	// these two later.
	//
	// The current time is a capability, as a terminal is. A Module reaches the
	// host's clock only through `from host { clock }` or a Parameter, so a
	// Module that never names one can not read the time.

	/// The unit a length of time is counted in.
	///
	/// A day is not among them. Where a zone moves its clocks, a day is not always 24 hours long, and an exact length can not say which day it means.
	choice TimeUnit {
		Nanoseconds,
		Microseconds,
		Milliseconds,
		Seconds,
		Minutes,
		Hours,
	}

	namespace TimeUnit for TimeUnit is Equatable, is Printable {
		/// Answers how many nanoseconds one of the unit is.
		///
		/// @example
		///   expect #Milliseconds::nanoseconds()::is(1000000)
		///   expect #Minutes::nanoseconds()::is(60000000000)
		///
		/// @returns — the nanoseconds in one of the unit.
		nanoseconds() -> PositiveInteger {
			<- match @ -> PositiveInteger {
				case #Nanoseconds  { <- 1 }
				case #Microseconds { <- 1000 }
				case #Milliseconds { <- 1000000 }
				case #Seconds      { <- 1000000000 }
				case #Minutes      { <- 60000000000 }
				case #Hours        { <- 3600000000000 }
			}
		}
	}

	/// An exact length of time, counted in nanoseconds.
	///
	/// A Duration can be negative: the time from a later Instant back to an earlier one is.
	type Duration = distinct { nanoseconds: Integer }

	namespace Duration for Duration is Equatable, is Printable, is Orderable {
		/// Answers the length of a count of the given unit.
		///
		/// @example
		///   constant pause = Duration.of(90, in #Seconds)
		///
		///   expect pause::is(Duration.of(3, in #Minutes)::subtract(Duration.of(90, in #Seconds)))
		///   expect pause::total(in #Minutes)::is(3/2)
		///
		/// @param _ — how many of the unit
		/// @param in — the unit counted
		/// @returns — the length.
		static of(_ count: Integer, in unit: TimeUnit) -> Duration {
			<- Duration({
				nanoseconds = count::multiply(with unit::nanoseconds()),
			})
		}

		/// Answers whether both lengths are the same.
		///
		/// @example
		///   expect Duration.of(1, in #Seconds)::is(Duration.of(1000, in #Milliseconds))
		///
		/// @param _ — the length to compare with
		/// @returns — `true` when the lengths are equal.
		is(_ other: Duration) -> Boolean {
			<- @.nanoseconds::is(other.nanoseconds)
		}

		/// Orders the length against another.
		///
		/// @example
		///   constant short = Duration.of(1, in #Seconds)
		///
		///   expect short::compare(to Duration.of(1, in #Minutes))::is(#Less)
		///
		/// @param to — the length to order against
		/// @returns — `Ordering#Less`, `Ordering#Equal` or `Ordering#Greater`.
		compare(to other: Duration) -> Ordering {
			<- @.nanoseconds::compare(to other.nanoseconds)
		}

		/// Answers the length as ISO 8601 writes it.
		///
		/// Hours, minutes and seconds are each written where they are not zero, and the seconds carry as many decimals as they need. A zero length is `PT0S`, and a negative one starts with `-`.
		///
		/// @example
		///   expect Duration.of(90, in #Minutes)::toString()::is("PT1H30M")
		///   expect Duration.of(1500, in #Milliseconds)::toString()::is("PT1.5S")
		///   expect Duration.of(-2, in #Seconds)::toString()::is("-PT2S")
		///
		/// @returns — the length, as `PT1H30M` writes one.
		toString() -> String

		/// Answers both lengths together.
		///
		/// @example
		///   constant both = Duration.of(1, in #Minutes)::add(Duration.of(30, in #Seconds))
		///
		///   expect both::is(Duration.of(90, in #Seconds))
		///
		/// @param _ — the length to add
		/// @returns — the sum.
		add(_ other: Duration) -> Duration {
			<- Duration({ nanoseconds = @.nanoseconds::add(other.nanoseconds) })
		}

		/// Answers the length with another taken away.
		///
		/// @example
		///   constant left = Duration.of(1, in #Minutes)::subtract(Duration.of(90, in #Seconds))
		///
		///   expect left::is(Duration.of(-30, in #Seconds))
		///
		/// @param _ — the length to take away
		/// @returns — the difference, which can be negative.
		subtract(_ other: Duration) -> Duration {
			<- Duration({
				nanoseconds = @.nanoseconds::subtract(other.nanoseconds),
			})
		}

		/// Answers the length taken a number of times.
		///
		/// @example
		///   expect Duration.of(20, in #Minutes)::multiply(with 3)::is(Duration.of(1, in #Hours))
		///
		/// @param with — how many times to take it
		/// @returns — the product.
		multiply(with factor: Integer) -> Duration {
			<- Duration({ nanoseconds = @.nanoseconds::multiply(with factor) })
		}

		/// Answers whether the length runs backwards.
		///
		/// @example
		///   expect Duration.of(-1, in #Seconds)::isNegative()
		///   expect Duration.of(0, in #Seconds)::isNegative()::negate()
		///
		/// @returns — `true` when the length is below zero.
		isNegative() -> Boolean {
			<- @.nanoseconds::isNegative()
		}

		/// Answers whether the length is zero.
		///
		/// @example
		///   expect Duration.of(0, in #Hours)::isZero()
		///
		/// @returns — `true` when no time passes in it.
		isZero() -> Boolean {
			<- @.nanoseconds::isZero()
		}

		/// Answers how many of the unit the length is, exactly.
		///
		/// A length that is not a whole number of the unit answers a fraction.
		///
		/// @example
		///   expect Duration.of(90, in #Seconds)::total(in #Minutes)::is(3/2)
		///   expect Duration.of(2, in #Hours)::total(in #Minutes)::is(120)
		///
		/// @param in — the unit to count in
		/// @returns — the length in that unit.
		total(in unit: TimeUnit) -> Rational {
			<- @.nanoseconds::divide(by unit::nanoseconds())
		}

		/// Answers the length run the other way.
		///
		/// @example
		///   expect Duration.of(5, in #Seconds)::negate()::is(Duration.of(-5, in #Seconds))
		///
		/// @returns — the length with its sign turned.
		negate() -> Duration {
			<- Duration({ nanoseconds = @.nanoseconds::negate() })
		}
	}

	/// An exact point in time, counted in nanoseconds from the Unix epoch.
	///
	/// An Instant belongs to no zone. It is the same moment wherever it is read, and it prints in UTC.
	type Instant = distinct { nanoseconds: Integer }

	namespace Instant for Instant is Equatable, is Printable, is Orderable {
		/// The Unix epoch, 1970-01-01T00:00:00Z.
		///
		/// It is where an Instant is counted from, and the Instant a test's clock is frozen at.
		///
		/// @example
		///   expect Instant.Epoch::toString()::is("1970-01-01T00:00:00Z")
		static Epoch: Instant

		/// Answers whether both Instants are the same moment.
		///
		/// @example
		///   constant later = Instant.Epoch::add(Duration.of(1, in #Seconds))
		///
		///   expect later::is(Instant.Epoch::add(Duration.of(1000, in #Milliseconds)))
		///
		/// @param _ — the Instant to compare with
		/// @returns — `true` when the moments are the same.
		is(_ other: Instant) -> Boolean {
			<- @.nanoseconds::is(other.nanoseconds)
		}

		/// Orders the Instant against another, earlier first.
		///
		/// @example
		///   constant later = Instant.Epoch::add(Duration.of(1, in #Seconds))
		///
		///   expect Instant.Epoch::compare(to later)::is(#Less)
		///
		/// @param to — the Instant to order against
		/// @returns — `Ordering#Less` when the receiver is earlier.
		compare(to other: Instant) -> Ordering {
			<- @.nanoseconds::compare(to other.nanoseconds)
		}

		/// Answers the Instant as ISO 8601 writes it, in UTC.
		///
		/// The seconds carry as many decimals as they need, up to nine.
		///
		/// @example
		///   constant moment = Instant.Epoch::add(Duration.of(1500, in #Milliseconds))
		///
		///   expect moment::toString()::is("1970-01-01T00:00:01.5Z")
		///
		/// @returns — the Instant, as `2026-12-15T09:30:00Z` writes one.
		toString() -> String

		/// Answers the Instant a length of time later.
		///
		/// A negative length answers an earlier Instant.
		///
		/// @example
		///   constant day = Duration.of(24, in #Hours)
		///
		///   expect Instant.Epoch::add(day)::toString()::is("1970-01-02T00:00:00Z")
		///
		/// @param _ — the length of time to move forward
		/// @returns — the later Instant.
		add(_ duration: Duration) -> Instant {
			<- Instant({
				nanoseconds = @.nanoseconds::add(duration.nanoseconds),
			})
		}

		/// Answers the Instant a length of time earlier.
		///
		/// @example
		///   constant before = Instant.Epoch::subtract(Duration.of(1, in #Seconds))
		///
		///   expect before::toString()::is("1969-12-31T23:59:59Z")
		///
		/// @param _ — the length of time to move back
		/// @returns — the earlier Instant.
		subtract(_ duration: Duration) -> Instant {
			<- @::add(duration::negate())
		}

		/// Answers the time from another Instant until this one.
		///
		/// The answer is negative when the other Instant is the later one.
		///
		/// @example
		///   constant start = Instant.Epoch
		///   constant end = start::add(Duration.of(90, in #Seconds))
		///
		///   expect end::since(start)::is(Duration.of(90, in #Seconds))
		///
		/// @param _ — the Instant to count from
		/// @returns — the length of time between them.
		since(_ other: Instant) -> Duration {
			<- Duration({
				nanoseconds = @.nanoseconds::subtract(other.nanoseconds),
			})
		}

		/// Answers the time from this Instant until another.
		///
		/// The answer is negative when the other Instant is the earlier one.
		///
		/// @example
		///   constant start = Instant.Epoch
		///   constant end = start::add(Duration.of(90, in #Seconds))
		///
		///   expect start::until(end)::is(Duration.of(90, in #Seconds))
		///
		/// @param _ — the Instant to count to
		/// @returns — the length of time between them.
		until(_ other: Instant) -> Duration {
			<- other::since(@)
		}
	}

	// A clock is a capability, as a terminal is. Its one primitive is the
	// reading, and the Method of the same name is written on it. See
	// "Capabilities" in packages/compiler/src/enricher/DEVELOPMENT.md.

	/// The host's clock: how a Program reads the current time.
	///
	/// A Module reaches it by naming it in `from host { clock }`, or by taking one as a Parameter. In a test, `clock` is frozen at `Instant.Epoch`, and `Clock.frozen(at:)` builds one frozen elsewhere.
	type Clock = distinct { now: () -> Instant }

	namespace Clock for Clock {
		/// Answers a clock that reads the same Instant at every reading.
		///
		/// @example
		///   constant noon = Instant.Epoch::add(Duration.of(12, in #Hours))
		///   constant clock = Clock.frozen(at noon)
		///
		///   expect clock::now()::is(noon)
		///
		/// @param at — the Instant every reading answers
		/// @returns — a clock that never moves.
		static frozen(at instant: Instant) -> Clock {
			<- Clock({ now = () { <- instant } })
		}

		/// Answers the current time.
		///
		/// Each reading asks the host again, so two readings can answer two Instants.
		///
		/// @returns — the Instant it is now.
		now() -> Instant {
			<- @.now()
		}
	}
}

export {
	opaque Clock
	opaque Duration
	opaque Instant
	TimeUnit
}
