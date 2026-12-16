// The exact irrationals, which a Program imports as `essence:irrational`.
// The Prelude's square roots and constants answer Rationals on a decimal
// grid. This Module holds the exact forms and the arithmetic that keeps a
// Number exact against them.

import {
	from "./Algebraic.es" { Algebraic }
	from "./Boolean.es" { Boolean }
	from "./Integer.es" { Integer }
	from "./Number.es" { Number }
	from "./Optional.es" { Optional }
	from "./Orderable.es" { Orderable }
	from "./Ordering.es" { Ordering }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Rational.es" { Rational }
	from "./String.es" { String }
	from "./Transcendental.es" { Transcendental }
}

declarations {
	/// The numbers that are not ratios of Integers: an Algebraic or a Transcendental.
	///
	/// Algebraic and Transcendental are complements, since transcendental means not algebraic. The alias covers exactly the irrationals the library holds.
	///
	/// @example
	///   constant golden: Real = Irrational.GoldenRatio
	///
	///   expect golden::isLessThan(Irrational.Pi)
	type Irrational = Algebraic | Transcendental

	// The exact constants. A Real holding one compares and prints through
	// `Real` below.
	namespace Irrational for Irrational {
		/// The ratio of a circle's circumference to its diameter, exactly.
		///
		/// @example
		///   expect Irrational.Pi::toString()::is("π")
		///   expect Irrational.Pi::approximate(toPlaces 5)::is(3.14159)
		static Pi: Transcendental

		/// Twice `Pi`, which is the ratio of a circle's circumference to its radius.
		///
		/// @example
		///   expect Irrational.Tau::is(Irrational.Pi::multiply(with 2))
		///   expect Irrational.Tau::toString()::is("2·π")
		static Tau: Transcendental

		/// Euler's number, the base of the natural logarithm, exactly.
		///
		/// @example
		///   expect Irrational.E::toString()::is("e")
		///   expect Irrational.E::approximate(toPlaces 5)::is(2.71828)
		static E: Transcendental

		/// The golden ratio `(1 + √5) / 2`, the positive solution of `x² = x + 1`, exactly.
		///
		/// @example
		///   constant golden = Irrational.GoldenRatio
		///
		///   expect golden::toString()::is("1/2 + 1/2·√5")
		///   expect golden::raise(to 2)::is(golden::add(1))
		static GoldenRatio: Algebraic
	}

	/// Every number the library holds exactly: a Number or an Irrational.
	///
	/// The name is for reading. Assignability ignores it, so a value of any member Type is a Real whether or not it was written as one. A Number kept exact against an irrational answers a Real, such as the `Number | Algebraic` that `exactSquareRoot` answers.
	///
	/// @example
	///   constant root: Real = 2::exactSquareRoot(defaultingTo 0)
	///
	///   expect root::isGreaterThan(1)
	///   expect root::toString()::is("√2")
	type Real = Number | Irrational

	// The cross-kind semantics of every number, which the Prelude's `Number`
	// answers for its two kinds alone. `compare` is native and orders every
	// pair of kinds exactly, through the enclosures the runtime refines.
	namespace Real for Real is Equatable, is Printable, is Orderable {
		/// Answers whether the Real has the same value as another Real.
		///
		/// An Integer and a Rational are the same Real when their values are equal, so `1 is 1/1` holds, and an irrational is never equal to either. The answer is read off `compare`. So two Transcendentals that both carry π and e can stop the Program at the precision cutoff `compare` names.
		///
		/// @example
		///   constant angle: Real = Irrational.Tau
		///   constant root: Real = 4::exactSquareRoot(defaultingTo 0)
		///
		///   expect angle::is(Irrational.Pi::multiply(with 2))
		///   expect root::is(2)
		///
		/// @param _ — the Real to compare against
		/// @returns — `true` when both have the same value.
		is(_ other: Real) -> Boolean {
			<- @::compare(to other)::is(#Equal)
		}

		/// Orders the Real against another Real by value, across every kind.
		///
		/// Every pair is ordered exactly, with one exception. A Transcendental carrying both π and e is ordered against another Real by refining enclosures, and the refinement stops at 32768 decimal places. A pair that still agrees there stops the Program with an error, since deciding it exactly is an open problem. The bounded form is `Transcendental::compare(to:withPrecision:)`, which answers empty instead.
		///
		/// @example
		///   constant three: Real = 3
		///
		///   expect three::compare(to Irrational.Pi)::is(#Less)
		///   expect Irrational.E::compare(to Irrational.GoldenRatio)::is(#Greater)
		///
		/// @param to — the Real to order against
		/// @returns — `Ordering#Less`, `Ordering#Equal` or `Ordering#Greater`.
		compare(to other: Real) -> Ordering

		/// Answers the Real as a String, in the notation of the kind it holds.
		///
		/// @example
		///   constant angle: Real = Irrational.Tau
		///   constant half: Real = 1/2
		///
		///   expect angle::toString()::is("2·π")
		///   expect half::toString()::is("1/2")
		///
		/// @returns — the String representation of the Real.
		toString() -> String {
			<- match @ -> String {
				case Integer        { <- @::toString() }
				case Rational       { <- @::toString() }
				case Algebraic      { <- @::toString() }
				case Transcendental { <- @::toString() }
			}
		}
	}

	// What keeps a Number exact against an irrational. Each body hands the
	// work to the irrational's own Method, which takes both kinds of Number.
	// A Program imports this Namespace by name, as a plain Method is never
	// reached without its Namespace.
	namespace Exact for Number {
		/// Adds an irrational to this Number, exactly.
		overload add {
			/// Adds an Algebraic to this Number.
			///
			/// Shifting the rational part of `a + b·√d` leaves the radical untouched.
			///
			/// @example
			///   expect 1::add(Irrational.GoldenRatio)::toString()::is("3/2 + 1/2·√5")
			///
			/// @param _ — the Algebraic to add
			/// @returns — the exact sum.
			(_ other: Algebraic) -> Algebraic {
				<- other::add(@)
			}

			/// Adds a Transcendental to this Number.
			///
			/// Shifting the rational part of `a + b·π + c·e` leaves the base terms untouched.
			///
			/// @example
			///   expect 1::add(Irrational.Pi)::toString()::is("1 + π")
			///
			/// @param _ — the Transcendental to add
			/// @returns — the exact sum.
			(_ other: Transcendental) -> Transcendental {
				<- other::add(@)
			}
		}

		/// Subtracts an irrational from this Number, exactly.
		overload subtract {
			/// Subtracts an Algebraic from this Number.
			///
			/// @example
			///   expect 1::subtract(Irrational.GoldenRatio)::toString()::is("1/2 − 1/2·√5")
			///
			/// @param _ — the Algebraic to subtract
			/// @returns — the exact difference.
			(_ other: Algebraic) -> Algebraic {
				<- other::negate()::add(@)
			}

			/// Subtracts a Transcendental from this Number.
			///
			/// @example
			///   expect 4::subtract(Irrational.Pi)::toString()::is("4 − π")
			///
			/// @param _ — the Transcendental to subtract
			/// @returns — the exact difference.
			(_ other: Transcendental) -> Transcendental {
				<- other::negate()::add(@)
			}
		}

		/// Multiplies this Number with an irrational, exactly.
		///
		/// A zero factor cancels the irrational, so each answer can be the Rational zero.
		overload multiply {
			/// Multiplies this Number with an Algebraic.
			///
			/// @example
			///   expect 2::multiply(with Irrational.GoldenRatio)::toString()::is("1 + √5")
			///
			/// @param with — the Algebraic to multiply with
			/// @returns — the exact product, an Algebraic or a Rational.
			(with other: Algebraic) -> Algebraic | Rational {
				<- other::multiply(with @)
			}

			/// Multiplies this Number with a Transcendental.
			///
			/// @example
			///   expect 2::multiply(with Irrational.Pi)::toString()::is("2·π")
			///
			/// @param with — the Transcendental to multiply with
			/// @returns — the exact product, a Transcendental or a Rational.
			(with other: Transcendental) -> Transcendental | Rational {
				<- other::multiply(with @)
			}
		}

		/// Divides this Number by an Algebraic, exactly.
		///
		/// An Algebraic is irrational, so it is never zero and the division can not fail. A zero receiver answers the Rational zero.
		///
		/// @example
		///   constant golden = Irrational.GoldenRatio
		///
		///   expect golden::multiply(with 2)::is(2::divide(by golden)::add(2))
		///   expect 0::divide(by golden)::toString()::is("0")
		///
		/// @param by — the divisor
		/// @returns — the exact quotient, an Algebraic or a Rational.
		divide(by other: Algebraic) -> Algebraic | Rational

		/// Answers the exact square root.
		///
		/// A ratio of two perfect squares answers a Number, and any other value that is not negative answers an exact Algebraic. A negative Number answers empty, and the `defaultingTo:` entry answers the given value instead. The Prelude's `squareRoot` answers a Rational on a decimal grid instead.
		overload exactSquareRoot {
			/// @example
			///   constant area: Number = 9/4
			///
			///   expect area::exactSquareRoot()::is(3/2)
			///   expect 2::exactSquareRoot()::toString()::is("Value(√2)")
			///   expect -4::exactSquareRoot()::isEmpty()
			///
			/// @returns — the root, or nothing for a negative Number.
			() -> Optional<Number | Algebraic>

			/// Answers the exact square root, with a value to answer for a negative Number.
			///
			/// @example
			///   expect 9::exactSquareRoot(defaultingTo 0)::is(3)
			///   expect -4::exactSquareRoot(defaultingTo 0)::is(0)
			///
			/// @param defaultingTo — the value to answer with when there is no root
			/// @returns — the root, or the given value in its place.
			(
				defaultingTo fallback: lazy Number | Algebraic,
			) -> Number | Algebraic {
				<- @::exactSquareRoot()::value(defaultingTo fallback)
			}
		}
	}
}

export {
	Exact
	Irrational
	Real
	from "./Algebraic.es" { Algebraic }
	from "./Transcendental.es" { Transcendental }
}
