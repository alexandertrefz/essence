import {
	from "./Algebraic.es" { Algebraic }
	from "./Boolean.es" { Boolean }
	from "./List.es" { List }
	from "./Optional.es" { Optional }
	from "./Orderable.es" { Orderable }
	from "./Ordering.es" { Ordering }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Rational.es" {
		NonZeroRational
		NumberFormat
		Rational
		Rounding
		SignStyle
	}
	from "./String.es" { String }
	from "./Transcendental.es" { Transcendental }
}

declarations {

	§§ The Integers that are not zero, as a checked refinement of `Integer`.
	§§
	§§ A value carries a proof of the predicate before it is one of these. The proof is what lets an operation say it can not fail. A division by one of these answers a Rational rather than an Optional, and `negate` and `absolute` stay within the proof.
	type NonZeroInteger = Integer where @::isNot(0)

	§§ The Integers from zero upward, as a checked refinement of `Integer`.
	§§
	§§ An exponent proven to be one of these raises any Integer to a whole power. A receiver proven to be one has a real square root. Both operations answer an Optional without the proof.
	type NonNegativeInteger = Integer where @::isGreaterThanOrEqualTo(0)

	§ `isPositive` is written `@::isGreaterThan(0)`, which is the reading the
	§ implication below rests on.

	§§ The Integers above zero, as a checked refinement of `Integer`.
	§§
	§§ A value above zero is neither zero nor below it, so one of these is accepted wherever a NonZeroInteger or a NonNegativeInteger is wanted. Addition, multiplication and `raise` answer one of these again.
	type PositiveInteger = Integer where @::isPositive()

	§ The Choice is declared beside its only user, as `Rounding` is beside
	§ `Rational::round`.
	§
	§ Two Cases rather than the four a survey of languages turns up. Flooring
	§ and ceiling divisions are `quotient(dividingBy:toward:)` beside this,
	§ where they are one Case each of a Choice the tower already had. What is
	§ left is the pairing a remainder is read under, and there are two of
	§ those.

	§§ How a division pairs its quotient with its remainder.
	§§
	§§ Under `#Euclidean` the remainder is never negative, so it is always below the divisor's magnitude. Under `#Truncating` the remainder takes the sign of the dividend, which is what an algorithm ported from another language expects.
	choice Division {
		Euclidean,
		Truncating,
	}

	§ `Equatable` and `Printable` are both derived for a Choice of Cases that
	§ carry no payload. This Namespace declares the two and writes neither; see
	§ DEVELOPMENT.md, Why bodies look the way they do.
	namespace Division for Division is Equatable, is Printable {}

	§ Whole numbers of arbitrary size, and the exact arithmetic over them.
	§ Nothing here rounds. An operation that leaves the Integers widens into
	§ a Rational, an Algebraic or a Transcendental instead.
	namespace Integer for Integer is Equatable, is Printable, is Orderable {
		§§ Reads an Integer from its text form.
		§§
		§§ The text form is the notation the language writes an Integer in, and a leading sign in front of it. It is digits, with an optional underscore between two digits. A leading `+` is read for text a Program was handed rather than wrote. Text of any other shape answers empty, and the `defaultingTo:` entry answers the given Integer instead.
		§§
		§§ @example
		§§   expect Integer.parse("-42")::is(-42)
		§§   expect Integer.parse("+1_000")::is(1000)
		§§   expect Integer.parse("1_")::isEmpty()
		overload static parse {
			§§ @param _ — the text to read
			§§ @returns — the Integer, or nothing when the text has any other shape.
			(_ text: String) -> Optional<Integer> {
				§ The whole body reads code points, so the sign and the
				§ separator are two more points rather than two more String
				§ searches. Asking the String instead — `starts(with "-")` and
				§ its two neighbours — reaches `String::is` and its `compare`.
				§ That cost 306 bytes of `Everyday.es`'s bundle, measured over
				§ this parse and `Rational.parse` together.
				§
				§ The points named here: 43 is `+`, 45 is `-`, 48 is `0`, and
				§ 95 is `_`.
				constant points   = text::codePoints()
				constant leading  = points::firstItem(defaultingTo 0)
				constant negative = leading::is(45)

				constant digitPoints = define {
					as points::removeFirst() if negative::or(leading::is(43))
					as points otherwise
				}

				§ An underscore stands between two digits and nowhere else,
				§ which is the rule the Lexer reads a written Integer by. A
				§ `1_000` is a Number, and `_1`, `1_` and `1__0` are not. So
				§ the notation the language writes reads back through here.
				§
				§ A leading `+` is read as well, which the Lexer refuses:
				§ `constant a = +42` is no Integer, and a `+42` handed to a
				§ Program is one. The `inBase:` entry reads the same shape,
				§ so an Overload does not read one text two ways.
				if digitPoints
					::isEmpty()
					::or(digitPoints::firstItem(defaultingTo 0)::is(95))
					::or(digitPoints::lastItem(defaultingTo 0)::is(95))
					::or(text::contains("__"))
				{
					<- #Empty
				} else {
					constant start: Optional<Integer> = #Value(0)

					§ A digit's value is its distance from the point of `0`.
					§ The body used to look each one up in a String of the ten
					§ of them, and that is not the slower of the two.
					§ Measured over 20,000 parses of a thirteen-digit numeral,
					§ best of five: 14 ms of parsing that way and 16 ms this
					§ way. The lookup stopped building anything the day
					§ `firstIndex` went native.
					constant magnitude = digitPoints::reduce(
						startingWith start,
						step (value, point) {
							constant digit = point::subtract(48)

							if digit::isBetween(0, and 9) {
								<- #Continue(
									#Value(
										value
											::value(defaultingTo 0)
											::multiply(with 10)
											::add(digit)
									)
								)
							}

							§ An underscore carries no digit. The guards
							§ above have already refused one standing
							§ anywhere but between two digits.
							if point::is(95) {
								<- #Continue(value)
							}

							<- #Done(#Empty)
						},
					)

					<- magnitude::map((parsedMagnitude) {
						<- define {
							as parsedMagnitude::negate() if negative
							as parsedMagnitude           otherwise
						}
					})
				}
			}

			§§ Reads an Integer from its text form, with a value to answer when the text has another shape.
			§§
			§§ @example
			§§   expect Integer.parse("42", defaultingTo 0)::is(42)
			§§   expect Integer.parse("forty-two", defaultingTo 0)::is(0)
			§§
			§§ @param _ — the text to read
			§§ @param defaultingTo — the value to answer with when the text is no Integer
			§§ @returns — the Integer, or the given value in its place.
			(_ text: String, defaultingTo fallback: Integer) -> Integer {
				<- Integer.parse(text)::value(defaultingTo fallback)
			}

			§ The base is an Integer rather than a Choice of named bases. A
			§ base is a count of digits rather than a mode a caller picks.
			§ The Cases `Binary`, `Octal`, `Decimal` and `Hexadecimal` name
			§ four of the thirty-five a positional notation has. They leave a
			§ caller writing base 32 with nothing to say.
			§
			§ Both entries read a base outside two through thirty-six as the
			§ nearer of the two. That is the reading `round(toPlaces:)` gives
			§ a count below one. The alternative was an Optional answer on the
			§ printer as well, which leaves `255::toString(inBase 16)` a value
			§ to unwrap at every call. Clamping keeps the pair a round trip at
			§ every base a Program can write down.

			§§ Reads an Integer from its text form in the given base.
			§§
			§§ The text form is the one the entries above read, in digits of that base: a leading sign, and an optional underscore between two digits. A digit above nine is a letter, and a capital letter reads as its lowercase. Text of any other shape answers empty. A base below two is read as two, and a base above thirty-six as thirty-six.
			§§
			§§ @example
			§§   expect Integer.parse("ff", inBase 16)::is(255)
			§§   expect Integer.parse("-1010", inBase 2)::is(-10)
			§§   expect Integer.parse("12", inBase 2)::isEmpty()
			§§
			§§ @param _ — the text to read
			§§ @param inBase — the base the digits are written in
			§§ @returns — the Integer, or nothing when the text has any other shape.
			(_ text: String, inBase base: Integer) -> Optional<Integer>

			§§ Reads an Integer from its text form in the given base, with a value to answer when the text has another shape.
			§§
			§§ @example
			§§   expect Integer.parse("FF", inBase 16, defaultingTo 0)::is(255)
			§§   expect Integer.parse("0x1F", inBase 16, defaultingTo 0)::is(0)
			§§
			§§ @param _ — the text to read
			§§ @param inBase — the base the digits are written in
			§§ @param defaultingTo — the value to answer with when the text is no Integer
			§§ @returns — the Integer, or the given value in its place.
			(
				_ text: String,
				inBase base: Integer,
				defaultingTo fallback: Integer,
			) -> Integer {
				<- Integer.parse(text, inBase base)
					::value(defaultingTo fallback)
			}
		}

		§ The Rational entry is the flipped call the mixed-kind inequalities
		§ below are, and it is here for their reason. Without it `count::is(1/2)`
		§ falls to the covering `Number`'s sixteen-cell table and pulls the
		§ whole tower in. The Integer entry stands first, because it is the
		§ `Equatable` witness; see DEVELOPMENT.md, Why bodies look the way
		§ they do.

		§§ Answers whether this Integer has the same value as a number.
		§§
		§§ An Integer equals a Rational when that Rational is whole and its numerator is this Integer.
		overload is {
			§§ Answers whether this Integer has the same value as another Integer.
			§§
			§§ @example
			§§   expect 3::is(3)
			§§   expect 3::is(-3)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when both are equal.
			(_ other: Integer) -> Boolean {
				<- @::compare(to other)::is(#Equal)
			}

			§§ Answers whether this Integer has the same value as a Rational.
			§§
			§§ @example
			§§   expect 2::is(4/2)
			§§   expect 2::is(5/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when both are equal.
			(_ other: Rational) -> Boolean {
				<- other::is(@)
			}
		}

		§ `Equatable` provides an `isNot` over `Self` alone, and a written
		§ Method replaces a provided one whole. So the Rational entry above
		§ needs its contrary written here, as `Optional`'s does and for the
		§ same reason.

		§§ Answers whether this Integer differs from a number.
		§§
		§§ Every Integer differs from a Rational that is not whole.
		overload isNot {
			§§ Answers whether this Integer differs from another Integer.
			§§
			§§ @example
			§§   expect 3::isNot(4)
			§§   expect 3::isNot(3)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when the two differ.
			(_ other: Integer) -> Boolean {
				<- @::is(other)::negate()
			}

			§§ Answers whether this Integer differs from a Rational.
			§§
			§§ @example
			§§   expect 2::isNot(5/2)
			§§   expect 2::isNot(4/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when the two differ.
			(_ other: Rational) -> Boolean {
				<- @::is(other)::negate()
			}
		}

		§§ Orders the Integer against another Integer.
		§§
		§§ @example
		§§   expect 1::compare(to 2)::is(#Less)
		§§   expect 2::compare(to 2)::is(#Equal)
		§§   expect 3::compare(to 2)::is(#Greater)
		§§
		§§ @param to — the Integer to order against
		§§ @returns — `Ordering#Less`, `Ordering#Equal` or `Ordering#Greater`.
		compare(to other: Integer) -> Ordering

		§ The `as:` entries are Integer's rung of a Method a `Scalar` receiver
		§ dispatches over, and each hands the Integer to `Rational` over one. A
		§ Program that never names a format never reaches them, and pays none
		§ of the formatter they bring.

		§§ Answers the Integer as a String.
		§§
		§§ The plain entry writes the decimal digits, and the `as:` entries write what `Rational` writes for the same value.
		overload toString {
			§§ Answers the Integer as a String, in decimal digits.
			§§
			§§ @example
			§§   expect 42::toString()::is("42")
			§§   expect -7::toString()::is("-7")
			§§
			§§ @returns — the String representation of the Integer.
			() -> String

			§§ Answers the Integer in the named format.
			§§
			§§ The `#Decimal` and `#Fraction` formats both write the digits alone, since an Integer is whole. The `#Percent` format writes one hundred times the value, with a `%` after it. The `#Scientific` format writes one digit before the point, and the power of ten after an `e`.
			§§
			§§ @example
			§§   expect 42::toString(as #Fraction)::is("42")
			§§   expect 3::toString(as #Percent)::is("300%")
			§§   expect 1500::toString(as #Scientific)::is("1.5e3")
			§§
			§§ @param as — the form to represent the Integer in
			§§ @returns — the String representation of the Integer.
			(as format: NumberFormat) -> String {
				<- Rational.of(@, over 1)::toString(as format)
			}

			§§ Answers the Integer in the named format, with exactly that many places.
			§§
			§§ The places are written as zeroes for the `#Decimal` format, so `5` over two places is `5.00`. The `#Fraction` format ignores both the count and the direction. The count and the direction reach the other two formats as they reach `Rational`.
			§§
			§§ @example
			§§   expect 5::toString(as #Decimal, toPlaces 2)::is("5.00")
			§§   expect 5::toString(as #Fraction, toPlaces 2)::is("5")
			§§   expect 1234::toString(as #Scientific, toPlaces 1)::is("1.2e3")
			§§
			§§ @param as — the form to represent the Integer in
			§§ @param toPlaces — how many digits to write after the point
			§§ @param toward — the direction to round the last digit in, `#Nearest` when it is left out
			§§ @returns — the String representation of the Integer.
			(
				as format: NumberFormat,
				toPlaces count: Integer,
				toward direction: Rounding = #Nearest,
			) -> String {
				<- Rational.of(@, over 1)
					::toString(as format, toPlaces count, toward direction)
			}

			§§ Answers the Integer in the named format, with a separator between the digit groups.
			§§
			§§ The separator goes between every three digits, counted from the right, so `1234567` is `1,234,567` under a comma.
			§§
			§§ @example
			§§   constant written = 1234567::toString(as #Decimal, groupingWith ",")
			§§
			§§   expect written::is("1,234,567")
			§§
			§§ @param as — the form to represent the Integer in
			§§ @param groupingWith — the text to write between the digit groups
			§§ @returns — the String representation of the Integer.
			(
				as format: NumberFormat,
				groupingWith separator: String,
			) -> String {
				<- Rational.of(@, over 1)
					::toString(as format, groupingWith separator)
			}

			§§ Answers the Integer in the named format, with that many places and a separator between the digit groups.
			§§
			§§ Only the digits before the point are grouped, so `1234567` over two places is `1,234,567.00` under a comma.
			§§
			§§ @example
			§§   constant total = 1234567::toString(
			§§   	as #Decimal,
			§§   	toPlaces 2,
			§§   	groupingWith ",",
			§§   )
			§§
			§§   expect total::is("1,234,567.00")
			§§
			§§ @param as — the form to represent the Integer in
			§§ @param toPlaces — how many digits to write after the point
			§§ @param groupingWith — the text to write between the digit groups
			§§ @param toward — the direction to round the last digit in, `#Nearest` when it is left out
			§§ @returns — the String representation of the Integer.
			(
				as format: NumberFormat,
				toPlaces count: Integer,
				groupingWith separator: String,
				toward direction: Rounding = #Nearest,
			) -> String {
				<- Rational.of(@, over 1)
					::toString(
						as format,
						toPlaces count,
						groupingWith separator,
						toward direction,
					)
			}

			§ The rendering money always needs: minor units held as an
			§ Integer, written as a major-unit decimal. It is an entry
			§ because the divisor is a power of ten a caller would otherwise
			§ build. The alternative leaves that power, and the sign in front
			§ of it, at every render site that holds cents.

			§§ Answers the Integer as a decimal scaled down by that many places.
			§§
			§§ The receiver is read as a count of the last place, so `1234` scaled by two places is `12.34`. A count of zero writes the digits alone. The sign is written in front, so `-1234` scaled by two places is `-12.34`.
			§§
			§§ @example
			§§   expect 1234::toString(scaledBy 2)::is("12.34")
			§§   expect -1234::toString(scaledBy 2)::is("-12.34")
			§§   expect 1234::toString(scaledBy 0)::is("1234")
			§§
			§§ @param scaledBy — how many decimal places to scale the Integer down by
			§§ @returns — the String representation of the scaled Integer.
			(scaledBy places: NonNegativeInteger) -> String {
				§ A written `10` is a PositiveInteger and `raise` answers one
				§ of those. That is the proof `Rational.of` needs to answer a
				§ Rational rather than an Optional.
				constant scale = 10::raise(to places)

				<- Rational.of(@, over scale)
					::toString(as #Decimal, toPlaces places)
			}

			§§ Answers the Integer with its sign written in the named style.
			§§
			§§ The `#Always` Case writes a `+` in front of a value that is not negative, so `3` is `+3` and zero is `+0`. The `#Negative` Case writes what the plain `toString()` writes.
			§§
			§§ @example
			§§   expect 3::toString(showingSign #Always)::is("+3")
			§§   expect 0::toString(showingSign #Always)::is("+0")
			§§   expect -3::toString(showingSign #Always)::is("-3")
			§§
			§§ @param showingSign — whether to write a sign in front of a value that is not negative
			§§ @returns — the String representation of the Integer.
			(showingSign style: SignStyle) -> String {
				§ `@` is rebound inside `match`; see DEVELOPMENT.md, Why
				§ bodies look the way they do.
				constant text       = @::toString()
				constant isNegative = @::isNegative()

				<- match style -> String {
					case #Negative { <- text }

					case #Always {
						if isNegative {
							<- text
						} else {
							<- "+"::append(text)
						}
					}
				}
			}

			§§ Answers the Integer in the given base.
			§§
			§§ A digit above nine is written as a lowercase letter, so `255` in base sixteen is `ff`. The sign is written in front. A base below two is read as two, and a base above thirty-six as thirty-six. `Integer.parse(_ , inBase:)` reads back what this writes.
			§§
			§§ @example
			§§   expect 255::toString(inBase 16)::is("ff")
			§§   expect -5::toString(inBase 2)::is("-101")
			§§
			§§ @param inBase — the base to write the digits in
			§§ @returns — the String representation of the Integer.
			(inBase base: Integer) -> String
		}

		§ The mixed-kind entries of `add` and `multiply` are flipped calls.
		§ The other operand's Namespace already declares the same sum or
		§ product with an Integer, and both operations are commutative.

		§§ Adds a number to this Integer.
		overload add {
			§§ Adds an Integer to this Integer.
			§§
			§§ The sum is an Integer.
			§§
			§§ @example
			§§   expect 2::add(3)::is(5)
			§§   expect 2::add(-5)::is(-3)
			§§
			§§ @param _ — the Integer to add
			§§ @returns — the sum.
			(_ other: Integer) -> Integer

			§§ Adds a Rational to this Integer.
			§§
			§§ The sum is a Rational, since it need not be whole.
			§§
			§§ @example
			§§   expect 1::add(1/2)::is(3/2)
			§§
			§§ @param _ — the Rational to add
			§§ @returns — the sum.
			(_ other: Rational) -> Rational {
				<- other::add(@)
			}

			§§ Adds an Algebraic to this Integer.
			§§
			§§ The sum stays exact. Shifting the rational part of `a + b·√d` leaves the radical untouched.
			§§
			§§ @example
			§§   match 2::squareRoot() -> {} {
			§§   	case Algebraic { expect 1::add(@)::toString()::is("1 + √2") }
			§§   	case Integer { expect false }
			§§   }
			§§
			§§ @param _ — the Algebraic to add
			§§ @returns — the exact sum.
			(_ other: Algebraic) -> Algebraic {
				<- other::add(@)
			}

			§§ Adds a Transcendental to this Integer.
			§§
			§§ The sum stays exact. Shifting the rational part of `a + b·π + c·e` leaves the base terms untouched.
			§§
			§§ @param _ — the Transcendental to add
			§§ @returns — the exact sum.
			(_ other: Transcendental) -> Transcendental {
				<- other::add(@)
			}
		}

		§§ Subtracts a number from this Integer, staying exact for every member of the numeric tower.
		overload subtract {
			§§ Subtracts an Integer from this Integer.
			§§
			§§ The difference is an Integer.
			§§
			§§ @example
			§§   expect 5::subtract(8)::is(-3)
			§§
			§§ @param _ — the Integer to subtract
			§§ @returns — the difference.
			(_ other: Integer) -> Integer {
				<- @::add(other::negate())
			}

			§§ Subtracts a Rational from this Integer.
			§§
			§§ The difference is a Rational, since it need not be whole.
			§§
			§§ @example
			§§   expect 1::subtract(1/4)::is(3/4)
			§§
			§§ @param _ — the Rational to subtract
			§§ @returns — the difference.
			(_ other: Rational) -> Rational {
				<- @::add(other::negate())
			}

			§§ Subtracts an Algebraic from this Integer.
			§§
			§§ The difference stays exact. Negating `a + b·√d` flips both parts and leaves the radical itself in place.
			§§
			§§ @example
			§§   match 2::squareRoot() -> {} {
			§§   	case Algebraic { expect 3::subtract(@)::toString()::is("3 − √2") }
			§§   	case Integer { expect false }
			§§   }
			§§
			§§ @param _ — the Algebraic to subtract
			§§ @returns — the exact difference.
			(_ other: Algebraic) -> Algebraic {
				<- @::add(other::negate())
			}

			§§ Subtracts a Transcendental from this Integer.
			§§
			§§ The difference stays exact. Negating `a + b·π + c·e` flips every part and leaves the base terms in place.
			§§
			§§ @param _ — the Transcendental to subtract
			§§ @returns — the exact difference.
			(_ other: Transcendental) -> Transcendental {
				<- @::add(other::negate())
			}
		}

		§§ Multiplies this Integer with a number, staying exact for every member of the numeric tower.
		overload multiply {
			§§ Multiplies this Integer with another Integer.
			§§
			§§ The product is an Integer.
			§§
			§§ @example
			§§   expect 6::multiply(with 7)::is(42)
			§§   expect 6::multiply(with -7)::is(-42)
			§§
			§§ @param with — the Integer to multiply with
			§§ @returns — the product.
			(with other: Integer) -> Integer

			§§ Multiplies this Integer with a Rational.
			§§
			§§ The product is a Rational, since it need not be whole.
			§§
			§§ @example
			§§   expect 3::multiply(with 1/2)::is(3/2)
			§§   expect 4::multiply(with 1/2)::is(2)
			§§
			§§ @param with — the Rational to multiply with
			§§ @returns — the product.
			(with other: Rational) -> Rational {
				<- other::multiply(with @)
			}

			§§ Multiplies this Integer with an Algebraic.
			§§
			§§ The product stays exact. A zero factor collapses it to the Rational zero, so the answer is a Union of both kinds.
			§§
			§§ @example
			§§   match 2::squareRoot() -> {} {
			§§   	case Algebraic {
			§§   		expect 3::multiply(with @)::toString()::is("3·√2")
			§§   		expect 0::multiply(with @)::toString()::is("0")
			§§   	}
			§§
			§§   	case Integer { expect false }
			§§   }
			§§
			§§ @param with — the Algebraic to multiply with
			§§ @returns — the exact product, an Algebraic or a Rational.
			(with other: Algebraic) -> Algebraic | Rational {
				<- other::multiply(with @)
			}

			§§ Multiplies this Integer with a Transcendental.
			§§
			§§ The product stays exact. A zero factor collapses it to the Rational zero, so the answer is a Union of both kinds.
			§§
			§§ @param with — the Transcendental to multiply with
			§§ @returns — the exact product, a Transcendental or a Rational.
			(with other: Transcendental) -> Transcendental | Rational {
				<- other::multiply(with @)
			}
		}

		§§ Divides this Integer by a number, exactly.
		§§
		§§ Dividing by an Integer or a Rational answers empty for a zero divisor. Dividing this Integer by a NonZeroInteger, by a NonZeroRational or by an Algebraic can not fail. The first two divisors are proven, and an Algebraic is irrational and so never zero. The `defaultingTo:` entries answer the given value in place of empty.
		overload divide {
			§§ Divides this Integer by an Integer.
			§§
			§§ The quotient is a Rational, since it need not be whole. A zero divisor answers empty.
			§§
			§§ @example
			§§   constant guests: Integer = 4
			§§
			§§   expect 10::divide(by guests)::is(5/2)
			§§   expect 10::divide(by 0)::isEmpty()
			§§
			§§ @param by — the divisor
			§§ @returns — the exact quotient, or nothing when the divisor is zero.
			(by other: Integer) -> Optional<Rational> {
				<- Rational.of(@, over other)
			}

			§§ Divides this Integer by a Rational.
			§§
			§§ The quotient is a Rational, since it need not be whole. A zero divisor answers empty.
			§§
			§§ @example
			§§   constant share: Rational = 2/3
			§§
			§§   expect 1::divide(by share)::is(3/2)
			§§   expect 1::divide(by 0/1)::isEmpty()
			§§
			§§ @param by — the divisor
			§§ @returns — the exact quotient, or nothing when the divisor is zero.
			(by other: Rational) -> Optional<Rational> {
				constant dividend = @

				<- other
					::reciprocal()
					::map((reciprocal) {
						<- dividend::multiply(with reciprocal)
					})
			}

			§§ Divides this Integer by an Algebraic.
			§§
			§§ An Algebraic is irrational, so it is never zero and the division can not fail. A zero receiver answers the Rational zero.
			§§
			§§ @example
			§§   match 2::squareRoot() -> {} {
			§§   	case Algebraic {
			§§   		expect 2::divide(by @)::toString()::is("√2")
			§§   		expect 0::divide(by @)::toString()::is("0")
			§§   	}
			§§
			§§   	case Integer { expect false }
			§§   }
			§§
			§§ @param by — the divisor
			§§ @returns — the exact quotient, an Algebraic or a Rational.
			(by other: Algebraic) -> Algebraic | Rational

			§§ Divides this Integer by a divisor proven not to be zero.
			§§
			§§ The division can not fail, so the answer is the quotient itself rather than an Optional.
			§§
			§§ @example
			§§   expect 7::divide(by 2)::is(7/2)
			§§   expect 6::divide(by -3)::is(-2)
			§§
			§§ @param by — the divisor, proven not to be zero
			§§ @returns — the exact quotient.
			(by other: NonZeroInteger) -> Rational

			§§ Divides by an Integer, and answers the given value when the divisor is zero.
			§§
			§§ @example
			§§   constant guests: Integer = 4
			§§
			§§   expect 10::divide(by guests, defaultingTo 0/1)::is(5/2)
			§§   expect 10::divide(by 0, defaultingTo 0/1)::is(0)
			§§
			§§ @param by — the divisor
			§§ @param defaultingTo — the value to answer with when there is no quotient
			§§ @returns — the quotient, or the given value in its place.
			(by other: Integer, defaultingTo fallback: Rational) -> Rational {
				<- @::divide(by other)::value(defaultingTo fallback)
			}

			§§ Divides by a Rational, and answers the given value when the divisor is zero.
			§§
			§§ @example
			§§   constant share: Rational = 2/3
			§§
			§§   expect 1::divide(by share, defaultingTo 0/1)::is(3/2)
			§§   expect 1::divide(by 0/1, defaultingTo 0/1)::is(0)
			§§
			§§ @param by — the divisor
			§§ @param defaultingTo — the value to answer with when there is no quotient
			§§ @returns — the quotient, or the given value in its place.
			(by other: Rational, defaultingTo fallback: Rational) -> Rational {
				<- @::divide(by other)::value(defaultingTo fallback)
			}

			§§ Divides this Integer by a Rational proven not to be zero.
			§§
			§§ The division can not fail, so the answer is the quotient itself rather than an Optional.
			§§
			§§ @example
			§§   expect 3::divide(by 3/4)::is(4)
			§§   expect 1::divide(by 2/3)::is(3/2)
			§§
			§§ @param by — the divisor, proven not to be zero
			§§ @returns — the exact quotient.
			(by other: NonZeroRational) -> Rational {
				§ The reciprocal of a Rational that is not zero is proven
				§ too, so the product below is the whole of the division.
				<- @::multiply(with other::reciprocal())
			}
		}

		§§ Answers what is left over after taking out every whole divisor that fits.
		§§
		§§ The division is Euclidean, so the remainder is never negative and always below the divisor's magnitude. For example, `7::remainder(dividingBy 3)` is `1`, and `-7::remainder(dividingBy 3)` is `2` rather than the `-1` truncating division leaves. A zero divisor answers empty, and the `defaultingTo:` entry answers the given Integer instead.
		overload remainder {
			§§ Answers the remainder over a divisor nothing is known about.
			§§
			§§ @example
			§§   constant teamSize: Integer = 3
			§§
			§§   expect 7::remainder(dividingBy teamSize)::is(1)
			§§   expect 7::remainder(dividingBy 0)::isEmpty()
			§§
			§§ @param dividingBy — the divisor
			§§ @returns — the remainder, or nothing when dividing by zero.
			(dividingBy divisor: Integer) -> Optional<Integer>

			§§ Answers the remainder over a divisor proven not to be zero.
			§§
			§§ The division can not fail, so the answer is the remainder itself rather than an Optional.
			§§
			§§ @example
			§§   expect 7::remainder(dividingBy 3)::is(1)
			§§   expect -7::remainder(dividingBy 3)::is(2)
			§§
			§§ @param dividingBy — the divisor, proven not to be zero
			§§ @returns — the remainder.
			(dividingBy divisor: NonZeroInteger) -> Integer

			§§ Answers the remainder, with a value to answer when the divisor is zero.
			§§
			§§ @example
			§§   constant teamSize: Integer = 3
			§§
			§§   expect 7::remainder(dividingBy teamSize, defaultingTo 0)::is(1)
			§§   expect 7::remainder(dividingBy 0, defaultingTo 0)::is(0)
			§§
			§§ @param dividingBy — the divisor
			§§ @param defaultingTo — the value to answer with when there is no remainder
			§§ @returns — the remainder, or the given value in its place.
			(
				dividingBy divisor: Integer,
				defaultingTo fallback: Integer,
			) -> Integer {
				<- @::remainder(dividingBy divisor)
					::value(defaultingTo fallback)
			}

			§§ Answers what is left over, paired with the quotient in the named way.
			§§
			§§ The entries above answer the `#Euclidean` pairing, which is why this one names no default. The `#Truncating` Case answers a remainder carrying the sign of the dividend, so `-7::remainder(dividingBy 3, as #Truncating)` is `-1` rather than `2`. The two agree wherever the dividend is not negative.
			§§
			§§ @example
			§§   expect -7::remainder(dividingBy 3, as #Truncating)::is(-1)
			§§   expect -7::remainder(dividingBy 3, as #Euclidean)::is(2)
			§§
			§§ @param dividingBy — the divisor, proven not to be zero
			§§ @param as — the pairing to read the remainder under
			§§ @returns — the remainder.
			(dividingBy divisor: NonZeroInteger, as kind: Division) -> Integer {
				§ `@` is rebound inside `match`; see DEVELOPMENT.md, Why
				§ bodies look the way they do.
				constant dividend  = @
				constant euclidean = @::remainder(dividingBy divisor)

				<- match kind -> Integer {
					case #Euclidean { <- euclidean }

					case #Truncating {
						§ The Euclidean remainder is the truncating one for a
						§ dividend that is not negative, and one whole divisor
						§ above it otherwise. A remainder of zero is its own
						§ truncating form under either sign.
						if dividend::isNegative()::and(euclidean::isNot(0)) {
							<- euclidean::subtract(divisor::absolute())
						} else {
							<- euclidean
						}
					}
				}
			}
		}

		§§ Answers how many whole divisors fit.
		§§
		§§ This is the other half of the same Euclidean division as `remainder`, and the two agree: `quotient · divisor + remainder` is the original Integer. The remainder is never negative, so the quotient floors towards negative infinity rather than truncating towards zero. For example, `7::quotient(dividingBy 3)` is `2`, and `-7::quotient(dividingBy 3)` is `-3`, leaving a remainder of `2`. A zero divisor answers empty, and the `defaultingTo:` entry answers the given Integer instead.
		overload quotient {
			§§ Answers the quotient over a divisor nothing is known about.
			§§
			§§ @example
			§§   constant teamSize: Integer = 3
			§§
			§§   expect 7::quotient(dividingBy teamSize)::is(2)
			§§   expect 7::quotient(dividingBy 0)::isEmpty()
			§§
			§§ @param dividingBy — the divisor
			§§ @returns — the quotient, or nothing when dividing by zero.
			(dividingBy divisor: Integer) -> Optional<Integer>

			§§ Answers the quotient over a divisor proven not to be zero.
			§§
			§§ The division can not fail, so the answer is the quotient itself rather than an Optional.
			§§
			§§ @example
			§§   expect 7::quotient(dividingBy 3)::is(2)
			§§   expect -7::quotient(dividingBy 3)::is(-3)
			§§
			§§ @param dividingBy — the divisor, proven not to be zero
			§§ @returns — the quotient.
			(dividingBy divisor: NonZeroInteger) -> Integer

			§§ Answers the quotient, with a value to answer when the divisor is zero.
			§§
			§§ @example
			§§   constant teamSize: Integer = 3
			§§
			§§   expect 7::quotient(dividingBy teamSize, defaultingTo 0)::is(2)
			§§   expect 7::quotient(dividingBy 0, defaultingTo 0)::is(0)
			§§
			§§ @param dividingBy — the divisor
			§§ @param defaultingTo — the value to answer with when there is no quotient
			§§ @returns — the quotient, or the given value in its place.
			(
				dividingBy divisor: Integer,
				defaultingTo fallback: Integer,
			) -> Integer {
				<- @::quotient(dividingBy divisor)::value(defaultingTo fallback)
			}

			§ The direction is labelled `toward:`, the label `round` already
			§ carries a `Rounding` under. The other spelling was `rounding:`.
			§ One concept under two labels is what the `places` to `toPlaces`
			§ rename took out of this file.
			§
			§ The body is the exact division and the rounding the library
			§ already has, rather than five directions written again over
			§ bigints. It builds a Rational the entries above never build,
			§ which a Program dividing two Integers already links: `divide`
			§ answers one.

			§§ Answers how many whole divisors fit, rounded in the named direction.
			§§
			§§ The answer is the exact quotient rounded in that direction, so `7::quotient(dividingBy 2, toward #Up)` is `4`. The entries above pair their quotient with a remainder that is never negative. That pairing is the floor for a positive divisor and the ceiling for a negative one. So `#Down` answers what they answer for every divisor above zero.
			§§
			§§ @example
			§§   expect 7::quotient(dividingBy 2, toward #Up)::is(4)
			§§   expect -7::quotient(dividingBy 2, toward #TowardZero)::is(-3)
			§§
			§§ @param dividingBy — the divisor, proven not to be zero
			§§ @param toward — the direction to round the quotient in
			§§ @returns — the quotient.
			(
				dividingBy divisor: NonZeroInteger,
				toward direction: Rounding,
			) -> Integer {
				<- @::divide(by divisor)::round(toward direction)
			}
		}

		§§ Raises the Integer to the given power.
		§§
		§§ A non-negative exponent answers an Integer, and a negative one answers the exact reciprocal as a Rational. Zero to the power of zero is one. Raising this Integer to an exponent proven not to be negative can not fail. A receiver proven not to be zero can not fail either, and answers through `NonZeroInteger`. Zero raised to a negative power answers empty, and the `defaultingTo:` entry answers the given value instead.
		overload raise {
			§§ @example
			§§   constant base: Integer = 10
			§§
			§§   expect base::raise(to 3)::is(1000)
			§§   expect base::raise(to -2)::is(1/100)
			§§   expect 0::raise(to -1)::isEmpty()
			§§
			§§ @param to — the exponent
			§§ @returns — the power, or nothing when raising zero to a negative power.
			(to exponent: Integer) -> Optional<Integer | Rational>

			§§ Raises the Integer to the given power, and answers the given value when there is no power.
			§§
			§§ @example
			§§   constant base: Integer = 10
			§§
			§§   expect base::raise(to -1, defaultingTo 0)::is(1/10)
			§§   expect 0::raise(to -1, defaultingTo 0)::is(0)
			§§
			§§ @param to — the exponent
			§§ @param defaultingTo — the value to answer with when there is no power
			§§ @returns — the power, or the given value in its place.
			(
				to exponent: Integer,
				defaultingTo fallback: Integer | Rational,
			) -> Integer | Rational {
				<- @::raise(to exponent)::value(defaultingTo fallback)
			}

			§§ Raises the Integer to an exponent proven not to be negative.
			§§
			§§ Every Integer has such a power and every one of them is whole. So the answer is the power itself rather than an Optional, and it is an Integer rather than a Rational.
			§§
			§§ @example
			§§   expect 3::raise(to 4)::is(81)
			§§   expect 0::raise(to 0)::is(1)
			§§
			§§ @param to — the exponent, proven not to be negative
			§§ @returns — the power.
			(to exponent: NonNegativeInteger) -> Integer
		}

		§§ Answers the exact square root.
		§§
		§§ A perfect square answers an Integer, and any other non-negative Integer answers an exact Algebraic. A negative Integer answers empty, and the `defaultingTo:` entry answers the given value instead. A receiver proven not to be negative answers the root itself, through `NonNegativeInteger`.
		overload squareRoot {
			§§ @example
			§§   constant area: Integer = 9
			§§
			§§   expect area::squareRoot()::is(3)
			§§   expect -4::squareRoot()::isEmpty()
			§§
			§§ @returns — the root, or nothing for a negative Integer.
			() -> Optional<Integer | Algebraic>

			§§ Answers the exact square root, with a value to answer for a negative Integer.
			§§
			§§ @example
			§§   constant area: Integer = 9
			§§
			§§   expect area::squareRoot(defaultingTo 0)::is(3)
			§§   expect -4::squareRoot(defaultingTo 0)::is(0)
			§§
			§§ @param defaultingTo — the value to answer with when there is no root
			§§ @returns — the root, or the given value in its place.
			(
				defaultingTo fallback: Integer | Algebraic,
			) -> Integer | Algebraic {
				<- @::squareRoot()::value(defaultingTo fallback)
			}
		}

		§ These four override `Comparable`'s provided Methods of the same
		§ names. The Integer entries are written on Integer's own `compare`, a
		§ bigint comparison, rather than on `Number::compare`, the sixteen-cell
		§ cross-kind table. See DEVELOPMENT.md, Why bodies look the way they
		§ do. The Rational entries answer here what the covering `Number`'s
		§ rung would otherwise be reached for. Each is the flipped call, since
		§ `@` is below a Rational exactly when that Rational is above `@`.
		§
		§ An override is in the conformance witness, so a bounded
		§ `<Item is Orderable>` runs these entries where `1::isLessThan(2)`
		§ runs them. Agreeing with `Comparable`'s bodies is a promise about
		§ speed rather than one the language leans on, and both read `compare`
		§ either way.
		§
		§ These bodies are read as well as run, and only two of the six come
		§ out as a comparison. Both `…OrEqualTo` entries are `isGreaterThan`
		§ or `isLessThan` negated, over the bound each was handed. The Integer
		§ one says so directly. The Rational one is a flipped call, and its
		§ converse is taken of the leaf its target resolves to, which is the
		§ strict comparison. The flipped `isLessThan` and `isGreaterThan`
		§ entries converse back to the very name they were read off. So they
		§ say nothing, and stay questions of their own as `compare` makes
		§ their Integer siblings. A refinement written on either `…OrEqualTo`
		§ name is one Type with the comparison it negates. See
		§ DEVELOPMENT.md, Why bodies look the way they do.

		§§ Answers whether this Integer is strictly below the given number.
		overload isLessThan {
			§§ Answers whether this Integer is strictly below another Integer.
			§§
			§§ @example
			§§   expect 1::isLessThan(2)
			§§   expect 2::isLessThan(2)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when this Integer is below the other.
			(_ other: Integer) -> Boolean {
				<- @::compare(to other)::is(#Less)
			}

			§§ Answers whether this Integer is strictly below a Rational.
			§§
			§§ @example
			§§   expect 1::isLessThan(3/2)
			§§   expect 2::isLessThan(3/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when this Integer is below the Rational.
			(_ other: Rational) -> Boolean {
				<- other::isGreaterThan(@)
			}
		}

		§§ Answers whether this Integer is below the given number, or equal to it.
		overload isLessThanOrEqualTo {
			§§ Answers whether this Integer is below another Integer, or equal to it.
			§§
			§§ @example
			§§   expect 2::isLessThanOrEqualTo(2)
			§§   expect 3::isLessThanOrEqualTo(2)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when this Integer is not above the other.
			(_ other: Integer) -> Boolean {
				<- @::isGreaterThan(other)::negate()
			}

			§§ Answers whether this Integer is below a Rational, or equal to it.
			§§
			§§ An Integer equals a Rational only when that Rational is whole.
			§§
			§§ @example
			§§   expect 2::isLessThanOrEqualTo(4/2)
			§§   expect 2::isLessThanOrEqualTo(3/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when this Integer is not above the Rational.
			(_ other: Rational) -> Boolean {
				<- @::isGreaterThan(other)::negate()
			}
		}

		§§ Answers whether this Integer is strictly above the given number.
		overload isGreaterThan {
			§§ Answers whether this Integer is strictly above another Integer.
			§§
			§§ @example
			§§   expect 3::isGreaterThan(2)
			§§   expect 2::isGreaterThan(2)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when this Integer is above the other.
			(_ other: Integer) -> Boolean {
				<- @::compare(to other)::is(#Greater)
			}

			§§ Answers whether this Integer is strictly above a Rational.
			§§
			§§ @example
			§§   expect 2::isGreaterThan(3/2)
			§§   expect 1::isGreaterThan(3/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when this Integer is above the Rational.
			(_ other: Rational) -> Boolean {
				<- other::isLessThan(@)
			}
		}

		§§ Answers whether this Integer is above the given number, or equal to it.
		overload isGreaterThanOrEqualTo {
			§§ Answers whether this Integer is above another Integer, or equal to it.
			§§
			§§ @example
			§§   expect 2::isGreaterThanOrEqualTo(2)
			§§   expect 1::isGreaterThanOrEqualTo(2)::negate()
			§§
			§§ @param _ — the Integer to compare against
			§§ @returns — `true` when this Integer is not below the other.
			(_ other: Integer) -> Boolean {
				<- @::isLessThan(other)::negate()
			}

			§§ Answers whether this Integer is above a Rational, or equal to it.
			§§
			§§ An Integer equals a Rational only when that Rational is whole.
			§§
			§§ @example
			§§   expect 2::isGreaterThanOrEqualTo(4/2)
			§§   expect 1::isGreaterThanOrEqualTo(3/2)::negate()
			§§
			§§ @param _ — the Rational to compare against
			§§ @returns — `true` when this Integer is not below the Rational.
			(_ other: Rational) -> Boolean {
				<- @::isLessThan(other)::negate()
			}
		}

		§§ Answers whether the Integer is divisible by two.
		§§
		§§ Zero is even.
		§§
		§§ @example
		§§   expect 4::isEven()
		§§   expect 0::isEven()
		§§   expect 7::isEven()::negate()
		isEven() -> Boolean {
			§ `2` is a literal, so it is a NonZeroInteger and `remainder`
			§ answers a bare Integer.
			<- @::remainder(dividingBy 2)::is(0)
		}

		§§ Answers whether the Integer is not divisible by two.
		§§
		§§ @example
		§§   expect 7::isOdd()
		§§   expect -3::isOdd()
		§§   expect 4::isOdd()::negate()
		isOdd() -> Boolean {
			<- @::isEven()::negate()
		}

		§§ Answers whether the Integer is above zero.
		§§
		§§ Zero is neither positive nor negative.
		§§
		§§ @example
		§§   expect 5::isPositive()
		§§   expect 0::isPositive()::negate()
		isPositive() -> Boolean {
			<- @::isGreaterThan(0)
		}

		§§ Answers whether the Integer is below zero.
		§§
		§§ Zero is neither positive nor negative.
		§§
		§§ @example
		§§   expect -5::isNegative()
		§§   expect 0::isNegative()::negate()
		isNegative() -> Boolean {
			<- @::isLessThan(0)
		}

		§§ Answers whether the Integer is exactly zero.
		§§
		§§ @example
		§§   expect 0::isZero()
		§§   expect 3::isZero()::negate()
		isZero() -> Boolean {
			§ This body is read as well as run. A predicate written as one
			§ call on `@` is that call, so the `else` of an `if` asking
			§ `isZero` proves `NonZeroInteger`. The same holds of `isOdd`,
			§ `isPositive` and `isNegative` above. See DEVELOPMENT.md, Why
			§ bodies look the way they do.
			<- @::is(0)
		}

		§ This and `round` below answer for an Integer what `Rational` already
		§ answers. Both are Integer's rung of a Method a Union receiver
		§ dispatches over. So `numbers::sum()::round()` is one call rather
		§ than a `match` written at the use site.

		§§ Answers whether the Integer is a whole number.
		§§
		§§ Every Integer is whole, so the answer is always `true`.
		§§
		§§ @example
		§§   expect 7::isWholeNumber()
		isWholeNumber() -> Boolean {
			<- true
		}

		§§ Answers whether the Integer is a whole multiple of the given divisor.
		§§
		§§ Zero is a multiple of every Integer. A zero divisor answers `false`: there is no remainder to read, and an empty answer is not zero.
		§§
		§§ @example
		§§   expect 12::isMultiple(of 4)
		§§   expect 0::isMultiple(of 7)
		§§   expect 12::isMultiple(of 0)::negate()
		§§
		§§ @param of — the divisor
		§§ @returns — `true` when the division leaves no remainder.
		isMultiple(of divisor: Integer) -> Boolean {
			§ The divisor carries no proof, so `remainder` answers an
			§ Optional. `Optional::is` takes a bare item, and an empty
			§ Optional is not zero. So the zero divisor answers `false`
			§ without a Case of its own here.
			<- @::remainder(dividingBy divisor)::is(0)
		}

		§ Native, because an Essence body would divide by every candidate in
		§ turn, and the divisors it would try are a List it has to build. The
		§ witnesses are the first twelve primes, which decide every Integer
		§ below the bound the block below names. Above that bound no composite
		§ passing all twelve is known, and deciding every Integer exactly means
		§ factoring it.

		§§ Answers whether the Integer has exactly two whole divisors above zero.
		§§
		§§ Two is the lowest prime. Zero, one and every negative Integer are not prime. The test is a Miller-Rabin test over the first twelve primes as witnesses. It decides every Integer below 3317044064679887385961981 exactly. A larger Integer it accepts is a strong probable prime to those twelve witnesses.
		§§
		§§ @example
		§§   expect 97::isPrime()
		§§   expect 2::isPrime()
		§§   expect 1::isPrime()::negate()
		§§
		§§ @returns — `true` when the Integer is prime.
		isPrime() -> Boolean

		§ Native, because the promise is about the answer. An Essence body is
		§ an `if` asking `isNegative`. Its `else` proves the receiver is not
		§ negative, but its other arm answers a negation nothing has proven
		§ anything about. So the body answers a bare Integer, where a
		§ distance from zero is never negative.

		§§ Answers the Integer without its sign, which is its distance from zero.
		§§
		§§ @example
		§§   expect -7::absolute()::is(7)
		§§   expect 0::absolute()::is(0)
		§§
		§§ @returns — the distance, which is never negative.
		absolute() -> NonNegativeInteger

		§§ Answers the Integer with its sign flipped.
		§§
		§§ @example
		§§   expect 7::negate()::is(-7)
		§§   expect -7::negate()::is(7)
		negate() -> Integer

		§§ Answers the Integer, rounded in the named direction.
		§§
		§§ An Integer is already whole and is on every decimal grid, so every entry here answers the receiver itself. The direction is `#Nearest` when a call names none.
		overload round {
			§§ Answers the Integer, rounded in the named direction.
			§§
			§§ @example
			§§   expect 7::round()::is(7)
			§§   expect 7::round(toward #Up)::is(7)
			§§
			§§ @param toward — the direction to round in, `#Nearest` when it is left out
			§§ @returns — the Integer itself.
			(toward direction: Rounding = #Nearest) -> Integer {
				<- @
			}

			§ The Rational rung of this answers a Rational, and this one
			§ answers an Integer rather than `Rational.of(@, over 1)`. A
			§ `Scalar` receiver then answers a Scalar, which is what it
			§ already was. A Program that rounds an Integer to places and
			§ prints it is 3,077 bytes smaller for it. It never builds the
			§ Rational, and never links the formatter behind it. A Program
			§ that inspects the value links that formatter anyway, and still
			§ saves 491.

			§§ Answers the Integer, rounded to a decimal grid of the given width.
			§§
			§§ @example
			§§   expect 1234::round(toPlaces 2)::is(1234)
			§§
			§§ @param toPlaces — how many decimal places to keep
			§§ @param toward — the direction to round in, `#Nearest` when it is left out
			§§ @returns — the Integer itself.
			(
				toPlaces places: Integer,
				toward direction: Rounding = #Nearest,
			) -> Integer {
				<- @
			}
		}

		§ The Integer rung of the approximation family. Its answer is a
		§ Rational rather than an Integer, so that every kind in the tower
		§ answers one Type for the name. An irrational rung can answer
		§ nothing else.

		§§ Answers the Integer read off a decimal grid of the given width.
		§§
		§§ An Integer is on every decimal grid, so the answer is the receiver itself as a Rational. The entries of this name on `Algebraic` and on `Transcendental` are what make an irrational readable as a number. This one is what lets a `Number` receiver reach the family.
		§§
		§§ @example
		§§   expect 3::approximate(toPlaces 2)::is(3)
		§§
		§§ @param toPlaces — how many decimal places to keep
		§§ @param toward — the direction to round in, `#Nearest` when it is left out
		§§ @returns — the Integer itself, as a Rational.
		approximate(
			toPlaces places: NonNegativeInteger,
			toward direction: Rounding = #Nearest,
		) -> Rational {
			<- Rational.of(@, over 1)
		}

		§ The three below are native for one reason: each promises something
		§ about its answer that no Essence body can mint. A common divisor and
		§ a common multiple are never negative, and a factorial is above zero.
		§ The divisor is Euclid's walk exported from `bigRational.ts`, which
		§ every Rational already reduces through, rather than a second copy of
		§ the same loop.

		§§ Answers the largest Integer that divides both this Integer and the given one.
		§§
		§§ The sign of either Integer is ignored, so the answer is never negative. Zero is divided by every Integer, so the divisor of zero and an Integer is that Integer without its sign. The divisor of two zeroes is zero.
		§§
		§§ @example
		§§   expect 12::greatestCommonDivisor(with 18)::is(6)
		§§   expect -4::greatestCommonDivisor(with 6)::is(2)
		§§   expect 0::greatestCommonDivisor(with -5)::is(5)
		§§
		§§ @param with — the Integer to share a divisor with
		§§ @returns — the greatest common divisor, which is never negative.
		greatestCommonDivisor(with other: Integer) -> NonNegativeInteger

		§§ Answers the smallest Integer above zero that both this Integer and the given one divide.
		§§
		§§ The sign of either Integer is ignored, so the answer is never negative. Zero has no multiple above zero, so a zero operand answers zero. The product of the two answers holds for every pair: `leastCommonMultiple · greatestCommonDivisor` is the product of the two Integers without its sign.
		§§
		§§ @example
		§§   expect 4::leastCommonMultiple(with 6)::is(12)
		§§   expect -4::leastCommonMultiple(with 6)::is(12)
		§§   expect 0::leastCommonMultiple(with 6)::is(0)
		§§
		§§ @param with — the Integer to share a multiple with
		§§ @returns — the least common multiple, which is never negative.
		leastCommonMultiple(with other: Integer) -> NonNegativeInteger

		§§ Answers the product of every Integer from one up to this Integer.
		§§
		§§ The factorial of zero is one. A negative Integer has no factorial, and the `defaultingTo:` entry answers the given Integer instead. A receiver proven not to be negative answers the factorial itself, through `NonNegativeInteger`.
		overload factorial {
			§§ @example
			§§   constant guests: Integer = 4
			§§
			§§   expect guests::factorial()::is(24)
			§§   expect -1::factorial()::isEmpty()
			§§
			§§ @returns — the factorial, or nothing for a negative Integer.
			() -> Optional<PositiveInteger>

			§§ Answers the factorial, with a value to answer for a negative Integer.
			§§
			§§ @example
			§§   constant guests: Integer = 4
			§§
			§§   expect guests::factorial(defaultingTo 0)::is(24)
			§§   expect -1::factorial(defaultingTo 0)::is(0)
			§§
			§§ @param defaultingTo — the value to answer with when there is no factorial
			§§ @returns — the factorial, or the given value in its place.
			(defaultingTo fallback: Integer) -> Integer {
				§ The entry above answers an `Optional<PositiveInteger>`, and
				§ `value(defaultingTo:)` takes the payload's own Type. The
				§ Constant widens the payload so that any Integer stands in
				§ for a factorial there is none of.
				constant factorial: Optional<Integer> = @::factorial()

				<- factorial::value(defaultingTo fallback)
			}
		}

		§ The Integer half of the pair that crosses between the two exact
		§ kinds. What it spells is `Rational.of(@, over 1)`. That is a poor
		§ thing to have to write for a widening that never fails. The Rational
		§ half answers its own receiver, so a `Scalar` receiver reaches the
		§ name as it reaches `round` and `isWholeNumber`.

		§§ Answers the Integer as a Rational.
		§§
		§§ Every Integer is a Rational over one, so the crossing never fails. The Rational is whole, and prints as the digits alone.
		§§
		§§ @example
		§§   expect 3::toRational()::is(3/1)
		§§   expect 3::toRational()::toString()::is("3")
		§§
		§§ @returns — the Rational holding this value.
		toRational() -> Rational {
			<- Rational.of(@, over 1)
		}

		§ `clamp` and `isBetween` are `Orderable`'s provided Methods now. Both
		§ are written on the four inequalities `Comparable` provides. Those
		§ read `compare` through the conformance, so an Integer receiver
		§ reaches Integer's `compare` and no other kind.
	}

	§ A refinement adds Methods and takes none away, so a NonZeroInteger
	§ answers every Method above. This Namespace holds the entries the proof
	§ changes the answer of, and it changes it in three ways.
	§
	§ One is closure: the answer carries a proof too. A product is zero
	§ exactly when one of its factors is. Negation keeps a value away from
	§ zero, and a distance from zero is above it. So `multiply`, `negate` and
	§ `absolute` close. A quotient of two non-zero Integers is a non-zero
	§ Rational, which is what lets it reach `NonZeroRational::reciprocal`
	§ bare. A sum or a difference of two non-zero Integers can be zero, as
	§ `1` and `-1` show, so neither is written here.
	§
	§ The second tightens another kind's answer. An irrational times an Integer
	§ is a Union, because a zero factor collapses it to a Rational. A proven
	§ factor can not, so the two multiply entries hand the receiver to the
	§ irrational's own refined entry and answer that kind itself.
	§
	§ The third is totality: zero is the only base with a missing power, so
	§ `raise` answers the power itself rather than an Optional. Its second
	§ entry repeats `Integer::raise(to NonNegativeInteger)`, which this
	§ Namespace would otherwise hide. A refined target beats the base target
	§ for a Method both declare. Without the repeat, a proven receiver would
	§ answer the Union where an unproven one answers an Integer.
	namespace NonZeroInteger for NonZeroInteger {
		§§ Multiplies this NonZeroInteger with a number.
		§§
		§§ A product of two non-zero Integers is never zero. An irrational scaled by a non-zero Integer stays irrational, so those two entries answer the irrational kind itself.
		overload multiply {
			§§ Multiplies this NonZeroInteger with another.
			§§
			§§ The product is never zero, so the answer is a NonZeroInteger too.
			§§
			§§ @example
			§§   expect -3::multiply(with 4)::is(-12)
			§§
			§§ @param with — the NonZeroInteger to multiply with
			§§ @returns — the product, which is not zero.
			(with other: NonZeroInteger) -> NonZeroInteger

			§§ Multiplies this NonZeroInteger with an Algebraic.
			§§
			§§ The factor is proven, so the radical survives and the answer is an Algebraic rather than a Union.
			§§
			§§ @example
			§§   match 2::squareRoot() -> {} {
			§§   	case Algebraic {
			§§   		expect 3::multiply(with @)::toString()::is("3·√2")
			§§   	}
			§§
			§§   	case Integer { expect false }
			§§   }
			§§
			§§ @param with — the Algebraic to multiply with
			§§ @returns — the exact product.
			(with other: Algebraic) -> Algebraic {
				<- other::multiply(with @)
			}

			§§ Multiplies this NonZeroInteger with a Transcendental.
			§§
			§§ The factor is proven, so every base term survives and the answer is a Transcendental rather than a Union.
			§§
			§§ @param with — the Transcendental to multiply with
			§§ @returns — the exact product.
			(with other: Transcendental) -> Transcendental {
				<- other::multiply(with @)
			}
		}

		§§ Divides this NonZeroInteger by a divisor proven not to be zero.
		§§
		§§ Neither operand is zero, so the quotient is not zero either. So the answer is a NonZeroRational, and it reaches `reciprocal` without an Optional in between.
		§§
		§§ @example
		§§   expect 6::divide(by 4)::is(3/2)
		§§   expect 6::divide(by 4)::reciprocal()::is(2/3)
		§§
		§§ @param by — the divisor, proven not to be zero
		§§ @returns — the exact quotient, which is not zero.
		divide(by other: NonZeroInteger) -> NonZeroRational

		§§ Raises this NonZeroInteger to the given power.
		§§
		§§ A base that is not zero has every power, so the answer is the power itself rather than an Optional. An exponent proven not to be negative narrows that answer to an Integer.
		overload raise {
			§§ Raises this NonZeroInteger to the given power.
			§§
			§§ A non-negative exponent answers an Integer, and a negative one answers the exact reciprocal as a Rational.
			§§
			§§ @example
			§§   expect 2::raise(to -2)::is(1/4)
			§§   expect -2::raise(to -1)::is(-1/2)
			§§
			§§ @param to — the exponent
			§§ @returns — the power.
			(to exponent: Integer) -> Integer | Rational

			§§ Raises this NonZeroInteger to an exponent proven not to be negative.
			§§
			§§ Every such power is whole, so the answer is an Integer rather than a Union. The entry is `Integer`'s own, declared here as well, because a receiver carrying more proof must not answer wider than one carrying none.
			§§
			§§ @example
			§§   expect -2::raise(to 3)::is(-8)
			§§   expect -2::raise(to 0)::is(1)
			§§
			§§ @param to — the exponent, proven not to be negative
			§§ @returns — the power.
			(to exponent: NonNegativeInteger) -> Integer
		}

		§§ Answers this NonZeroInteger without its sign, which is its distance from zero.
		§§
		§§ The receiver is not zero, so its distance from zero is above zero. So the answer is a PositiveInteger.
		§§
		§§ @example
		§§   expect -7::absolute()::is(7)
		§§
		§§ @returns — the distance, which is above zero.
		absolute() -> PositiveInteger

		§§ Answers this NonZeroInteger with its sign flipped.
		§§
		§§ Negation keeps a value away from zero, so the answer is a NonZeroInteger too.
		§§
		§§ @example
		§§   expect 7::negate()::is(-7)
		§§   expect -7::negate()::is(7)
		§§
		§§ @returns — the negation, which is not zero.
		negate() -> NonZeroInteger
	}

	§ The other half of the sign. A negative Integer is the only one with no
	§ real square root, so a receiver proven not to be negative answers the
	§ root itself. Two operations close over the proof. A sum and a product
	§ of two non-negative Integers are non-negative, and a sum with a
	§ positive one is positive. A difference is not, as `1` and `2` show.
	§
	§ The `add` entry taking a PositiveInteger stands first. Both entries ask
	§ for a proof, so they are probed in the order they are written. A
	§ positive Argument fits the wider entry as well. See DEVELOPMENT.md, Why
	§ bodies look the way they do.
	namespace NonNegativeInteger for NonNegativeInteger {
		§§ Adds an Integer proven not to be negative to this NonNegativeInteger.
		§§
		§§ A sum of two non-negative Integers is never negative, and a positive summand makes it positive.
		overload add {
			§§ Adds an Integer proven to be positive.
			§§
			§§ The receiver is not negative and the other summand is above zero, so the sum is above zero.
			§§
			§§ @example
			§§   expect 0::add(5)::is(5)
			§§
			§§ @param _ — the PositiveInteger to add
			§§ @returns — the sum, which is above zero.
			(_ other: PositiveInteger) -> PositiveInteger

			§§ Adds an Integer proven not to be negative.
			§§
			§§ Neither summand is negative, so the sum is not negative either.
			§§
			§§ @example
			§§   constant finished: NonNegativeInteger = 3
			§§   constant remaining: NonNegativeInteger = 4
			§§
			§§   expect finished::add(remaining)::is(7)
			§§
			§§ @param _ — the NonNegativeInteger to add
			§§ @returns — the sum, which is never negative.
			(_ other: NonNegativeInteger) -> NonNegativeInteger
		}

		§§ Multiplies this NonNegativeInteger with an Integer proven not to be negative.
		§§
		§§ Neither factor is negative, so the product is not negative either.
		§§
		§§ @example
		§§   constant rows: NonNegativeInteger = 3
		§§
		§§   expect rows::multiply(with 4)::is(12)
		§§
		§§ @param with — the NonNegativeInteger to multiply with
		§§ @returns — the product, which is never negative.
		multiply(with other: NonNegativeInteger) -> NonNegativeInteger

		§§ Answers the exact square root of this NonNegativeInteger.
		§§
		§§ A negative Integer is the only one with no real root, and the receiver is proven not to be one. So the answer is the root itself rather than an Optional. A perfect square answers an Integer, and every other value answers an exact Algebraic.
		§§
		§§ @example
		§§   constant area: NonNegativeInteger = 49
		§§
		§§   expect area::squareRoot()::is(7)
		§§   expect 0::squareRoot()::is(0)
		§§
		§§ @returns — the root.
		squareRoot() -> Integer | Algebraic

		§§ Answers the product of every Integer from one up to this NonNegativeInteger.
		§§
		§§ A negative Integer is the one receiver with no factorial, and the receiver is proven not to be one. So the answer is the factorial itself rather than an Optional. The factorial of zero is one.
		§§
		§§ @example
		§§   expect 5::factorial()::is(120)
		§§   expect 0::factorial()::is(1)
		§§
		§§ @returns — the factorial, which is above zero.
		factorial() -> PositiveInteger
	}

	§ Both halves of the sign at once. A PositiveInteger reaches every entry
	§ of the two Namespaces above, and this one holds the entries where
	§ holding both proofs tightens the answer further. A sum with a
	§ non-negative Integer, a product with a positive one and a power at a
	§ non-negative exponent are all positive. So is the root of a positive
	§ perfect square.
	§
	§ Every entry is native, and is Integer's own operation under this
	§ Namespace's name. The reason is the one `NonZeroInteger` gives. A
	§ refinement erases before anything runs, and the proof was spent while
	§ compiling.
	§
	§ `multiply` has to be written here as much as `add`. A written `2` is a
	§ PositiveInteger, and `2::multiply(with 3)` fits the `NonZeroInteger`
	§ entry and the `NonNegativeInteger` entry alike. Neither of those two
	§ targets is narrower than the other, so without an entry on the
	§ narrowest target the call would be `ambiguous-namespace`.
	namespace PositiveInteger for PositiveInteger {
		§§ Adds an Integer proven not to be negative to this PositiveInteger.
		§§
		§§ The receiver is above zero and the other summand is not below it, so the sum is above zero.
		§§
		§§ @example
		§§   expect 2::add(3)::is(5)
		§§   expect 2::add(0)::is(2)
		§§
		§§ @param _ — the NonNegativeInteger to add
		§§ @returns — the sum, which is above zero.
		add(_ other: NonNegativeInteger) -> PositiveInteger

		§§ Multiplies this PositiveInteger with another.
		§§
		§§ Both factors are above zero, so the product is above zero.
		§§
		§§ @example
		§§   expect 6::multiply(with 7)::is(42)
		§§
		§§ @param with — the PositiveInteger to multiply with
		§§ @returns — the product, which is above zero.
		multiply(with other: PositiveInteger) -> PositiveInteger

		§§ Raises this PositiveInteger to an exponent proven not to be negative.
		§§
		§§ Every such power is whole and above zero. Zero as an exponent answers one.
		§§
		§§ @example
		§§   expect 2::raise(to 10)::is(1024)
		§§   expect 5::raise(to 0)::is(1)
		§§
		§§ @param to — the exponent, proven not to be negative
		§§ @returns — the power, which is above zero.
		raise(to exponent: NonNegativeInteger) -> PositiveInteger

		§§ Answers the exact square root of this PositiveInteger.
		§§
		§§ A perfect square above zero has a root above zero, and every other value answers an exact Algebraic.
		§§
		§§ @example
		§§   expect 49::squareRoot()::is(7)
		§§   expect 2::squareRoot()::toString()::is("√2")
		§§
		§§ @returns — the root.
		squareRoot() -> PositiveInteger | Algebraic
	}
}

export {
	Division
	Integer
	NonNegativeInteger
	NonZeroInteger
	PositiveInteger
}
