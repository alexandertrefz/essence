§ The core of the language. Every name a Program can use without asking for
§ it is re-exported here, and only those names. Every other file is a library
§ Module too, which a Program imports by name, as `from "essence:http"`. Its
§ export block is what that import offers. Adding a name here adds it to the
§ language, and removing one leaves it to an import.

declarations {}

export {
	from "./Algebraic.es" { Algebraic }
	from "./Boolean.es" { Boolean }
	from "./Comparable.es" { Comparable }
	from "./Dictionary.es" {
		Dictionary
		GroupedList
		GroupedNonEmptyList
		NonEmptyDictionary
	}
	from "./Enumerable.es" { Enumerable }
	from "./Future.es" {
		Future
		FutureList
		NonEmptyFutureList
		ResultFuture
		ResultFutureList
		Started
	}
	from "./Integer.es" {
		Integer
		NonNegativeInteger
		NonZeroInteger
		PositiveInteger
	}
	from "./List.es" {
		List
		NestedList
		NonEmptyList
		NonEmptyNestedList
		OptionalList
		ResultList
	}
	from "./Loop.es" { loop }
	from "./Number.es" {
		Irrational
		Number
		Scalar
	}
	from "./NumberList.es" {
		IntegerList
		KeyedNumberList
		NonEmptyIntegerList
		NonEmptyKeyedNumberList
		NonEmptyNumberList
		NonEmptyRationalList
		NumberList
		RationalList
	}
	from "./Optional.es" {
		NestedOptional
		Optional
	}
	from "./Orderable.es" { Orderable }
	from "./Ordering.es" { Ordering }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Rational.es" {
		NonNegativeRational
		NonZeroRational
		PositiveRational
		Rational
	}
	from "./Record.es" { Record }
	from "./Result.es" {
		NestedResult
		Result
	}
	from "./Step.es" { Step }
	from "./String.es" {
		Character
		NonEmptyString
		String
	}
	from "./Terminal.es" { Terminal }
	from "./Transcendental.es" { Transcendental }
}
