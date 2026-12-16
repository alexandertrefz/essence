import {
	from "./Integer.es" {
		Integer
		NonNegativeInteger
		PositiveInteger
	}
	from "./Optional.es" { Optional }
	from "./Orderable.es" { Orderable }
	from "./Ordering.es" { Ordering }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./String.es" { String }
}

declarations {

	// Temporal-shaped time. The core is an exact point and an exact length.
	// Both count nanoseconds in an Integer, so no arithmetic rounds and no
	// range runs out.
	//
	// The calendar types are wall-clock readings: a Date, a Time of day, and
	// a DateTime joining them. None of them belongs to a zone. A Zone turns
	// an Instant into a DateTime and back, and every such turn is written.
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

		/// Reads an Instant from text ISO 8601 writes it in.
		///
		/// The text is a date and a time joined by `T`, and then `Z` or an offset from UTC such as `+01:00`. Text of any other shape answers empty.
		///
		/// @example
		///   constant start = Instant.parse("1970-01-01T01:00:00+01:00")
		///
		///   expect start::is(Instant.Epoch)
		///   expect Instant.parse("1970-01-01T00:00:00")::isEmpty()
		///
		/// @param _ — the text to read
		/// @returns — the Instant, or nothing when the text has any other shape.
		static parse(_ text: String) -> Optional<Instant>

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

		/// Answers the date and time a zone's clocks read at the Instant.
		///
		/// Without a zone, the clocks read are UTC's.
		///
		/// @example
		///   constant tokyo = Zone.named("Asia/Tokyo")::value(defaultingTo Zone.Utc)
		///
		///   expect Instant.Epoch::dateTime(in tokyo)::toString()::is("1970-01-01T09:00:00")
		///   expect Instant.Epoch::dateTime()::toString()::is("1970-01-01T00:00:00")
		///
		/// @param in — the zone whose clocks are read, UTC when left out
		/// @returns — the wall-clock reading.
		dateTime(in zone: Zone = Zone.Utc) -> DateTime {
			<- DateTime({
				nanoseconds = @.nanoseconds::add(
					zone::offset(at @).nanoseconds,
				),
			})
		}
	}

	/// A time zone: the rules a region's clocks follow, named by its IANA identifier.
	///
	/// The rules come from the host's zone database, so they are as current as the host is.
	type Zone = distinct { identifier: String }

	namespace Zone for Zone is Equatable, is Printable {
		/// Coordinated Universal Time, whose clocks never move.
		///
		/// @example
		///   expect Zone.Utc::toString()::is("UTC")
		static Utc: Zone

		/// Answers the zone with an IANA identifier, such as `Europe/Berlin`.
		///
		/// The identifier is spelled as the host's database spells it, whatever its case was. An identifier the database does not know answers empty.
		///
		/// @example
		///   expect Zone.named("europe/berlin")::map((zone) { <- zone::toString() })::is("Europe/Berlin")
		///   expect Zone.named("Atlantis/Capital")::isEmpty()
		///
		/// @param _ — the identifier
		/// @returns — the zone, or nothing when the host does not know it.
		static named(_ identifier: String) -> Optional<Zone>

		/// Answers whether both zones carry the same identifier.
		///
		/// @example
		///   expect Zone.named("UTC")::is(Zone.Utc)
		///
		/// @param _ — the zone to compare with
		/// @returns — `true` when the identifiers are equal.
		is(_ other: Zone) -> Boolean {
			<- @.identifier::is(other.identifier)
		}

		/// Answers the zone's identifier.
		///
		/// @example
		///   expect Zone.Utc::toString()::is("UTC")
		///
		/// @returns — the IANA identifier.
		toString() -> String {
			<- @.identifier
		}

		/// Answers how far the zone's clocks are ahead of UTC at an Instant.
		///
		/// A zone west of Greenwich answers a negative length. An Instant outside the years 1 to 9999 reads the offset at the nearer of the two.
		///
		/// @example
		///   constant newYork = Zone.named("America/New_York")::value(defaultingTo Zone.Utc)
		///
		///   expect newYork::offset(at Instant.Epoch)::is(Duration.of(-5, in #Hours))
		///
		/// @param at — the Instant to read the offset at
		/// @returns — the offset, as a length.
		offset(at instant: Instant) -> Duration
	}

	/// A month of the year.
	choice Month {
		January,
		February,
		March,
		April,
		May,
		June,
		July,
		August,
		September,
		October,
		November,
		December,
	}

	namespace Month for Month is Equatable, is Printable {
		/// Answers the month's place in the year, 1 for January.
		///
		/// @example
		///   expect #March::number()::is(3)
		///
		/// @returns — the month's number.
		number() -> PositiveInteger {
			<- match @ -> PositiveInteger {
				case #January   { <- 1 }
				case #February  { <- 2 }
				case #March     { <- 3 }
				case #April     { <- 4 }
				case #May       { <- 5 }
				case #June      { <- 6 }
				case #July      { <- 7 }
				case #August    { <- 8 }
				case #September { <- 9 }
				case #October   { <- 10 }
				case #November  { <- 11 }
				case #December  { <- 12 }
			}
		}
	}

	/// A day of the week.
	choice Weekday {
		Monday,
		Tuesday,
		Wednesday,
		Thursday,
		Friday,
		Saturday,
		Sunday,
	}

	namespace Weekday for Weekday is Equatable, is Printable {
		/// Answers the day's place in the week as ISO 8601 counts it, 1 for Monday.
		///
		/// @example
		///   expect #Sunday::number()::is(7)
		///
		/// @returns — the day's number.
		number() -> PositiveInteger {
			<- match @ -> PositiveInteger {
				case #Monday    { <- 1 }
				case #Tuesday   { <- 2 }
				case #Wednesday { <- 3 }
				case #Thursday  { <- 4 }
				case #Friday    { <- 5 }
				case #Saturday  { <- 6 }
				case #Sunday    { <- 7 }
			}
		}
	}

	/// The unit a Date is moved and measured in.
	///
	/// A month and a year are not fixed lengths, so a Duration can not count them.
	choice CalendarUnit {
		Days,
		Weeks,
		Months,
		Years,
	}

	namespace CalendarUnit for CalendarUnit is Equatable, is Printable {}

	/// A day on the calendar, in no zone.
	///
	/// The calendar is the proleptic Gregorian one, so a Date before 1582 is counted as if it had always been in use.
	type Date = distinct { days: Integer }

	namespace Date for Date is Equatable, is Printable, is Orderable {
		/// Answers the Date with a year, month and day.
		///
		/// A day the month does not have answers empty.
		///
		/// @example
		///   expect Date.of(year 2024, month #February, day 29)::map((date) { <- date::toString() })::is("2024-02-29")
		///   expect Date.of(year 2026, month #February, day 29)::isEmpty()
		///
		/// @param year — the year, which can be zero or negative
		/// @param month — the month
		/// @param day — the day of the month, from 1
		/// @returns — the Date, or nothing when the month has no such day.
		static of(year: Integer, month: Month, day: Integer) -> Optional<Date>

		/// Reads a Date from text ISO 8601 writes it in.
		///
		/// The year is four digits, or a sign and six digits, and the month and day are two digits each. Text of any other shape answers empty, as does a day the month does not have.
		///
		/// @example
		///   expect Date.parse("2026-12-16")::map((date) { <- date::weekday() })::is(#Wednesday)
		///   expect Date.parse("2026-02-30")::isEmpty()
		///
		/// @param _ — the text to read
		/// @returns — the Date, or nothing when the text has any other shape.
		static parse(_ text: String) -> Optional<Date>

		/// Answers whether both Dates are the same day.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///
		///   expect date::is(date::add(0, in #Days))
		///
		/// @param _ — the Date to compare with
		/// @returns — `true` when the days are the same.
		is(_ other: Date) -> Boolean {
			<- @.days::is(other.days)
		}

		/// Orders the Date against another, earlier first.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///
		///   expect date::compare(to date::add(1, in #Days))::is(#Less)
		///
		/// @param to — the Date to order against
		/// @returns — `Ordering#Less` when the receiver is earlier.
		compare(to other: Date) -> Ordering {
			<- @.days::compare(to other.days)
		}

		/// Answers the Date as ISO 8601 writes it.
		///
		/// A year outside 0 to 9999 is written with a sign and six digits.
		///
		/// @example
		///   constant #Value(date) = Date.of(year 2026, month #December, day 16)
		///
		///   expect date::toString()::is("2026-12-16")
		///
		/// @returns — the Date, as `2026-12-16` writes one.
		toString() -> String

		/// Answers the Date a count of units later.
		///
		/// Days and weeks move by a fixed count of days. Months and years keep the day of the month, and a day the month lacks becomes its last.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-01-31")
		///
		///   expect date::add(1, in #Months)::toString()::is("2026-02-28")
		///   expect date::add(-2, in #Weeks)::toString()::is("2026-01-17")
		///
		/// @param _ — how many units to move, which can be negative
		/// @param in — the unit to move in
		/// @returns — the moved Date.
		add(_ count: Integer, in unit: CalendarUnit) -> Date

		/// Answers the year.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///
		///   expect date::year()::is(2026)
		///
		/// @returns — the year, which can be zero or negative.
		year() -> Integer

		/// Answers the month.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///
		///   expect date::month()::is(#December)
		///
		/// @returns — the month.
		month() -> Month

		/// Answers the day of the month.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///
		///   expect date::day()::is(16)
		///
		/// @returns — the day, from 1.
		day() -> PositiveInteger

		/// Answers the day of the week.
		///
		/// @example
		///   constant #Value(date) = Date.parse("1970-01-01")
		///
		///   expect date::weekday()::is(#Thursday)
		///
		/// @returns — the day of the week.
		weekday() -> Weekday

		/// Answers how many whole units lie from this Date until another.
		///
		/// A unit counts once it is complete, so the count is rounded towards zero. It is negative when the other Date is the earlier one.
		///
		/// @example
		///   constant #Value(start) = Date.parse("2026-01-31")
		///   constant #Value(end) = Date.parse("2026-03-30")
		///
		///   expect start::until(end, in #Days)::is(58)
		///   expect start::until(end, in #Months)::is(1)
		///
		/// @param _ — the Date to count to
		/// @param in — the unit to count
		/// @returns — the whole units between them.
		until(_ other: Date, in unit: CalendarUnit) -> Integer

		/// Answers the DateTime at a time of day on the Date.
		///
		/// @example
		///   constant #Value(date) = Date.parse("2026-12-16")
		///   constant #Value(time) = Time.of(hour 9, minute 30)
		///
		///   expect date::at(time)::toString()::is("2026-12-16T09:30:00")
		///
		/// @param _ — the time of day
		/// @returns — the Date at that time.
		at(_ time: Time) -> DateTime {
			<- DateTime({
				nanoseconds = @.days
					::multiply(with 86400000000000)
					::add(time.nanoseconds),
			})
		}
	}

	/// A time of day on a wall clock, in no zone.
	///
	/// It runs from midnight to a nanosecond before the next one.
	type Time = distinct { nanoseconds: Integer }

	namespace Time for Time is Equatable, is Printable, is Orderable {
		/// The start of the day, 00:00:00.
		///
		/// @example
		///   expect Time.Midnight::toString()::is("00:00:00")
		static Midnight: Time

		/// Answers the Time with an hour, minute and second.
		///
		/// An hour past 23, or a minute or second past 59, answers empty.
		///
		/// @example
		///   expect Time.of(hour 9, minute 30)::map((time) { <- time::toString() })::is("09:30:00")
		///   expect Time.of(hour 24, minute 0)::isEmpty()
		///
		/// @param hour — the hour, from 0 to 23
		/// @param minute — the minute, from 0 to 59
		/// @param second — the second, from 0 to 59
		/// @returns — the Time, or nothing when a part is out of range.
		static of(
			hour: Integer,
			minute: Integer,
			second: Integer = 0,
		) -> Optional<Time>

		/// Reads a Time from text ISO 8601 writes it in.
		///
		/// The hours and minutes are two digits each. The seconds can follow, with up to nine decimals. Text of any other shape answers empty.
		///
		/// @example
		///   expect Time.parse("09:30")::map((time) { <- time::toString() })::is("09:30:00")
		///   expect Time.parse("23:59:59.5")::map((time) { <- time::second() })::is(59)
		///   expect Time.parse("9:30")::isEmpty()
		///
		/// @param _ — the text to read
		/// @returns — the Time, or nothing when the text has any other shape.
		static parse(_ text: String) -> Optional<Time>

		/// Answers whether both Times are the same.
		///
		/// @example
		///   expect Time.of(hour 0, minute 0)::is(Time.Midnight)
		///
		/// @param _ — the Time to compare with
		/// @returns — `true` when the times are equal.
		is(_ other: Time) -> Boolean {
			<- @.nanoseconds::is(other.nanoseconds)
		}

		/// Orders the Time against another, earlier in the day first.
		///
		/// @example
		///   constant #Value(noon) = Time.of(hour 12, minute 0)
		///
		///   expect Time.Midnight::compare(to noon)::is(#Less)
		///
		/// @param to — the Time to order against
		/// @returns — `Ordering#Less` when the receiver is earlier.
		compare(to other: Time) -> Ordering {
			<- @.nanoseconds::compare(to other.nanoseconds)
		}

		/// Answers the Time as ISO 8601 writes it.
		///
		/// The seconds are always written, and carry as many decimals as they need, up to nine.
		///
		/// @example
		///   constant late = Time.Midnight::add(Duration.of(-500, in #Milliseconds))
		///
		///   expect late::toString()::is("23:59:59.5")
		///
		/// @returns — the Time, as `09:30:00` writes one.
		toString() -> String

		/// Answers the Time a length of time later, running round past midnight.
		///
		/// @example
		///   constant #Value(late) = Time.of(hour 23, minute 0)
		///
		///   expect late::add(Duration.of(2, in #Hours))::toString()::is("01:00:00")
		///
		/// @param _ — the length of time to move, which can be negative
		/// @returns — the Time on the clock afterwards.
		add(_ duration: Duration) -> Time

		/// Answers the hour.
		///
		/// @example
		///   expect Time.parse("09:30")::map((time) { <- time::hour() })::is(9)
		///
		/// @returns — the hour, from 0 to 23.
		hour() -> NonNegativeInteger

		/// Answers the minute.
		///
		/// @example
		///   expect Time.parse("09:30")::map((time) { <- time::minute() })::is(30)
		///
		/// @returns — the minute, from 0 to 59.
		minute() -> NonNegativeInteger

		/// Answers the whole second.
		///
		/// @example
		///   expect Time.parse("09:30:15.25")::map((time) { <- time::second() })::is(15)
		///
		/// @returns — the second, from 0 to 59.
		second() -> NonNegativeInteger
	}

	/// A date and a time of day on a wall clock, in no zone.
	///
	/// A DateTime does not name a moment until a Zone is given. `instant(in:)` turns it into an Instant.
	type DateTime = distinct { nanoseconds: Integer }

	namespace DateTime for DateTime is Equatable, is Printable, is Orderable {
		/// Reads a DateTime from text ISO 8601 writes it in.
		///
		/// The text is a Date and a Time joined by `T`, each as its own `parse` reads it. Text of any other shape answers empty.
		///
		/// @example
		///   expect DateTime.parse("2026-12-16T09:30")::map((moment) { <- moment::toString() })::is("2026-12-16T09:30:00")
		///   expect DateTime.parse("2026-12-16 09:30")::isEmpty()
		///
		/// @param _ — the text to read
		/// @returns — the DateTime, or nothing when the text has any other shape.
		static parse(_ text: String) -> Optional<DateTime>

		/// Answers whether both DateTimes read the same.
		///
		/// @example
		///   constant #Value(moment) = DateTime.parse("2026-12-16T09:30")
		///
		///   expect moment::is(moment::date()::at(moment::time()))
		///
		/// @param _ — the DateTime to compare with
		/// @returns — `true` when the readings are equal.
		is(_ other: DateTime) -> Boolean {
			<- @.nanoseconds::is(other.nanoseconds)
		}

		/// Orders the DateTime against another, earlier first.
		///
		/// @example
		///   constant #Value(moment) = DateTime.parse("2026-12-16T09:30")
		///
		///   expect moment::compare(to moment::add(1, in #Days))::is(#Less)
		///
		/// @param to — the DateTime to order against
		/// @returns — `Ordering#Less` when the receiver is earlier.
		compare(to other: DateTime) -> Ordering {
			<- @.nanoseconds::compare(to other.nanoseconds)
		}

		/// Answers the DateTime as ISO 8601 writes it.
		///
		/// @example
		///   constant #Value(moment) = DateTime.parse("2026-12-16T09:30:00.125")
		///
		///   expect moment::toString()::is("2026-12-16T09:30:00.125")
		///
		/// @returns — the DateTime, as `2026-12-16T09:30:00` writes one.
		toString() -> String

		overload add {
			/// Answers the DateTime a length of time later on the same wall clock.
			///
			/// The length is counted on the clock, as if no zone ever moved it.
			///
			/// @example
			///   constant #Value(moment) = DateTime.parse("2026-12-16T23:30")
			///
			///   expect moment::add(Duration.of(1, in #Hours))::toString()::is("2026-12-17T00:30:00")
			///
			/// @param _ — the length of time to move, which can be negative
			/// @returns — the moved DateTime.
			(_ duration: Duration) -> DateTime {
				<- DateTime({
					nanoseconds = @.nanoseconds::add(duration.nanoseconds),
				})
			}

			/// Answers the DateTime a count of calendar units later, at the same time of day.
			///
			/// The Date moves as `Date::add` moves it.
			///
			/// @example
			///   constant #Value(moment) = DateTime.parse("2026-01-31T09:30")
			///
			///   expect moment::add(1, in #Months)::toString()::is("2026-02-28T09:30:00")
			///
			/// @param _ — how many units to move, which can be negative
			/// @param in — the unit to move in
			/// @returns — the moved DateTime.
			(_ count: Integer, in unit: CalendarUnit) -> DateTime {
				<- @::date()::add(count, in unit)::at(@::time())
			}
		}

		/// Answers the date.
		///
		/// @example
		///   constant #Value(moment) = DateTime.parse("2026-12-16T09:30")
		///
		///   expect moment::date()::toString()::is("2026-12-16")
		///
		/// @returns — the Date of the reading.
		date() -> Date

		/// Answers the time of day.
		///
		/// @example
		///   constant #Value(moment) = DateTime.parse("2026-12-16T09:30")
		///
		///   expect moment::time()::toString()::is("09:30:00")
		///
		/// @returns — the Time of the reading.
		time() -> Time

		/// Answers the Instant at which a zone's clocks read the DateTime.
		///
		/// Without a zone, the reading is taken as UTC's. Where the clocks were turned back, the reading happens twice, and the earlier Instant is answered. Where they were turned forward, the reading never happens. The offset from before the jump applies then, so the answer lands as far past the jump as the reading was into it.
		///
		/// @example
		///   constant #Value(berlin) = Zone.named("Europe/Berlin")
		///   constant #Value(skipped) = DateTime.parse("2026-03-29T02:30")
		///
		///   expect skipped::instant()::toString()::is("2026-03-29T02:30:00Z")
		///   expect skipped::instant(in berlin)::toString()::is("2026-03-29T01:30:00Z")
		///   expect skipped::instant(in berlin)::dateTime(in berlin)::toString()::is("2026-03-29T03:30:00")
		///
		/// @param in — the zone whose clocks read it, UTC when left out
		/// @returns — the Instant.
		instant(in zone: Zone = Zone.Utc) -> Instant
	}

	// A clock is a capability, as a terminal is. Its two primitives are the
	// reading and the host's zone, and the Methods of the same names are
	// written on it. See "Capabilities" in
	// packages/compiler/src/enricher/DEVELOPMENT.md.

	/// The host's clock: how a Program reads the current time, and the zone the host's own clocks keep.
	///
	/// A Module reaches it by naming it in `from host { clock }`, or by taking one as a Parameter. In a test, `clock` is frozen at `Instant.Epoch` in UTC, and `Clock.frozen(at:in:)` builds one frozen elsewhere.
	type Clock = distinct { now: () -> Instant, zone: () -> Zone }

	namespace Clock for Clock {
		/// Answers a clock that reads the same Instant at every reading.
		///
		/// @example
		///   constant noon = Instant.Epoch::add(Duration.of(12, in #Hours))
		///   constant #Value(tokyo) = Zone.named("Asia/Tokyo")
		///
		///   expect Clock.frozen(at noon)::now()::is(noon)
		///   expect Clock.frozen(at noon)::zone()::is(Zone.Utc)
		///   expect Clock.frozen(at noon, in tokyo)::zone()::is(tokyo)
		///
		/// @param at — the Instant every reading answers
		/// @param in — the zone the clock keeps, UTC when left out
		/// @returns — a clock that never moves.
		static frozen(at instant: Instant, in zone: Zone = Zone.Utc) -> Clock {
			<- Clock({ now = () { <- instant }, zone = () { <- zone } })
		}

		/// Answers the current time.
		///
		/// Each reading asks the host again, so two readings can answer two Instants.
		///
		/// @returns — the Instant it is now.
		now() -> Instant {
			<- @.now()
		}

		/// Answers the zone the host's own clocks keep.
		///
		/// It is the zone the machine or browser is set to, so a Program reads local time with `clock::now()::dateTime(in clock::zone())`. Each reading asks the host again.
		///
		/// @example
		///   constant #Value(berlin) = Zone.named("Europe/Berlin")
		///   constant clock = Clock.frozen(at Instant.Epoch, in berlin)
		///
		///   expect clock::now()::dateTime(in clock::zone())::toString()::is("1970-01-01T01:00:00")
		///
		/// @returns — the host's zone.
		zone() -> Zone {
			<- @.zone()
		}

		/// Answers the Date it is now in a zone.
		///
		/// Without a zone, the Date is UTC's. `clock::today(in clock::zone())` answers the host's own.
		///
		/// @example
		///   constant clock = Clock.frozen(at Instant.Epoch::subtract(Duration.of(1, in #Hours)))
		///   constant #Value(tokyo) = Zone.named("Asia/Tokyo")
		///
		///   expect clock::today()::toString()::is("1969-12-31")
		///   expect clock::today(in tokyo)::toString()::is("1970-01-01")
		///
		/// @param in — the zone whose calendar is read, UTC when left out
		/// @returns — today's Date there.
		today(in zone: Zone = Zone.Utc) -> Date {
			<- @::now()::dateTime(in zone)::date()
		}
	}
}

export {
	CalendarUnit
	opaque Clock
	opaque Date
	opaque DateTime
	opaque Duration
	opaque Instant
	Month
	opaque Time
	TimeUnit
	Weekday
	opaque Zone
}
