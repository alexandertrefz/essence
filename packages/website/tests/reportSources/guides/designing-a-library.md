# Programs behind the reports on `guides/designing-a-library.mdx`

## Money.es:26:27 `cyclic-load-time-use`

```essence
import {
	from "./Receipt.es" { Separator }
	from "essence:rational" { Rounding }
}

implementation {
	/// An amount of money, held in whole cents, the smallest amount a till counts.
	type Money = { cents: Integer }

	/// Why a text did not read as an amount of money.
	choice ParseFailure {
		Blank,
		NotANumber,
		TooPrecise,
	}

	namespace ParseFailure for ParseFailure is Printable {}

	namespace Money for Money is Printable, is Comparable {
		/// No money at all.
		///
		/// @example
		///   expect Money.Zero.cents::is(0)
		static Zero: Money = { cents = 0 }

		static Joiner: String = Separator
		///
		/// @example
		///   expect Money.of(euros 12, cents 50).cents::is(1250)
		static of(euros: Integer, cents: Integer) -> Money {
			<- { cents = euros::multiply(with 100)::add(cents) }
		}

		/// Reads an amount written in euros, such as "12.50".
		///
		/// @example
		///   expect Money.parse("12.5")::is(Money.of(euros 12, cents 50))
		///   expect Money.parse("12.505")::reason()::is(#TooPrecise)
		///   expect Money.parse("twelve", defaultingTo Money.Zero)::is(Money.Zero)
		overload static parse {
			(_ text: String) -> Result<Money, ParseFailure> {
				constant trimmed = text::trim()

				if trimmed::isEmpty() {
					<- #Failure(#Blank)
				}

				constant number = Rational.parse(trimmed)

				<- match number -> Result<Money, ParseFailure> {
					case #Value(euros) { <- wholeCents(euros) }
					case #Empty        { <- #Failure(#NotANumber) }
				}
			}

			(_ text: String, defaultingTo fallback: lazy Money) -> Money {
				<- Money.parse(text)::value(defaultingTo fallback)
			}
		}

		/// Adds up a list of amounts. An empty list adds up to `Money.Zero`.
		///
		/// @example
		///   constant coins = [Money.of(euros 1, cents 20), Money.of(euros 0, cents 80)]
		///   expect Money.sum(coins)::is(Money.of(euros 2, cents 0))
		static sum(_ amounts: List<Money>) -> Money {
			<- { cents = amounts::map(.cents)::sum() }
		}

		/// Orders two amounts by their value.
		///
		/// @example
		///   expect Money.of(euros 1, cents 0)::isLessThan(Money.of(euros 2, cents 0))
		compare(to other: Money) -> Ordering {
			<- @.cents::compare(to other.cents)
		}

		/// Writes the amount in euros, with two decimal places.
		///
		/// @example
		///   expect Money.of(euros 7, cents 5)::toString()::is("7.05")
		toString() -> String {
			<- @.cents::toString(scaledBy 2)
		}

		/// Adds another amount to this one.
		///
		/// @example
		///   constant total = Money.of(euros 1, cents 50)::add(Money.of(euros 0, cents 75))
		///   expect total::is(Money.of(euros 2, cents 25))
		add(_ other: Money) -> Money {
			<- { cents = @.cents::add(other.cents) }
		}

		/// Rounds the amount to whole euros, to the nearest one unless told otherwise.
		///
		/// @example
		///   expect Money.of(euros 4, cents 50)::round()::toString()::is("5.00")
		///   expect Money.of(euros 4, cents 50)::round(toward #Down)::toString()::is("4.00")
		round(toward direction: Rounding = #Nearest) -> Money {
			constant euros = @.cents::divide(by 100)::round(toward direction)

			<- { cents = euros::multiply(with 100) }
		}

		/// Splits the amount into equal parts. The cents left over go to the first parts.
		///
		/// @example
		///   expect Money.of(euros 10, cents 0)::split(into 3)::toString()::is("[3.34, 3.33, 3.33]")
		split(into parts: PositiveInteger) -> NonEmptyList<Money> {
			constant share = @.cents::quotient(dividingBy parts)
			constant extra = @.cents::remainder(dividingBy parts)

			<- List.repeat(share, times parts)
				::enumerate()
				::map(({ index, item }) {
					if index::isLessThan(extra) {
						<- { cents = item::add(1) }
					}

					<- { cents = item }
				})
		}
	}

	// Private: the export block does not list it.
	function wholeCents(_ euros: Rational) -> Result<Money, ParseFailure> {
		constant cents = euros::multiply(with 100)

		if cents::isWholeNumber() {
			<- #Value({ cents = cents::round() })
		}

		<- #Failure(#TooPrecise)
	}
}

export {
	Money
	ParseFailure
}
```

```essence
// file: Receipt.es
import {
	from "./Money.es" { Money }
}

implementation {
	constant Separator = ", "

	/// Writes the amounts one after another, then their total.
	///
	/// @example
	///   constant amounts = [Money.of(euros 2, cents 80), Money.of(euros 12, cents 50)]
	///   expect itemise(amounts)::is("2.80 + 12.50 = 15.30")
	function itemise(_ amounts: List<Money>) -> String {
		constant written = amounts::map((amount) { <- amount::toString() })

		<- "{written::join(with " + ")} = {Money.sum(amounts)}"
	}
}

export {
	Separator
	itemise
}
```

## Overlap.es:14:55 `ambiguous-overload-default`

```essence
import {
	from "essence:rational" { Rounding }
}

implementation {
	type Money = { cents: Integer }

	namespace Money for Money {
		overload multiply {
			(with factor: Rational) -> Money {
				<- { cents = @.cents::multiply(with factor)::round() }
			}

			(with rate: Rational, toward direction: Rounding = #Nearest) -> Money {
				<- { cents = @.cents::multiply(with rate)::round(toward direction) }
			}
		}
	}
}
```
