import {
	from host { terminal }
}

implementation {

	/// Anything with an area to measure.
	protocol Measurable {
		area() -> Number

		// A Method written with a BODY is provided rather than required: every
		// conforming Type answers it without writing anything, and the body is
		// emitted once for all of them. It is written on `@` and may call what
		// this Protocol declares and nothing else.
		/// Answers whether the area is nothing at all.
		///
		/// @returns — `true` when the area is zero.
		isEmpty() -> Boolean {
			<- @::area()::is(0)
		}
	}

	type Rectangle = { width: Integer, height: Integer }
	type Circle = { radius: Integer }

	namespace RectangleMeasurable for Rectangle is Measurable {
		area() -> Number {
			<- @.width::multiply(with @.height)
		}
	}

	namespace CircleMeasurable for Circle is Measurable {
		area() -> Number {
			// Close enough to π for a demonstration.
			<- @.radius::multiply(with @.radius)::multiply(with 355/113)
		}
	}

	/// Works for any Type with a Measurable conformance in scope.
	function describeArea<Shape is Measurable>(_ shape: Shape) -> String {
		<- match shape::area() -> String {
			case Integer  { <- @::toString() }
			case Rational { <- @::toString() }
		}
	}

	terminal::print(describeArea({ width = 3, height = 4 }))
	terminal::print(describeArea({ radius = 2 }))

	// `isEmpty` is nobody's Method and everybody's — neither Namespace above
	// writes it, and both answer it.
	terminal::print({ width = 0, height = 4 }::isEmpty())
	terminal::print({ radius = 2 }::isEmpty())

	// A Protocol may EXTEND others. Conforming to `Ordered` owes every
	// requirement of `Comparable` too, and grants conformance to it — so a
	// Namespace declaring only `is Ordered` answers an `is Comparable` bound.
	protocol Ordered is Comparable {
		/// Answers whether this value sorts before another.
		///
		/// @param _ — the value to compare with
		/// @returns — `true` when this value sorts first.
		isBefore(_ other: Self) -> Boolean {
			<- @::compare(to other)::is(Ordering#Less)
		}
	}

	type Weight = { grams: Integer }

	namespace Weights for Weight is Ordered {
		compare(to other: Weight) -> Ordering {
			<- @.grams::compare(to other.grams)
		}
	}

	// `sort` asks for `Comparable`; the bound below names only `Ordered`. The
	// one conformance answers both.
	function lightestOf<Item is Ordered>(
		_ items: List<Item>,
	) -> Optional<Item> {
		<- items::sort()::firstItem()
	}

	terminal::print({ grams = 1 }::isBefore({ grams = 2 }))
	terminal::print(
		lightestOf([{ grams = 3 }, { grams = 1 }])
			::value(defaultingTo { grams = 0 }).grams,
	)

	// The builtin Types conform to the core Protocols — Equatable and
	// Printable for all of them, and Comparable for the ordered ones:
	// Integer, Rational, String, Boolean and a List of items that are
	// themselves Comparable. Comparable provides the four inequalities, and
	// the numeric ones say `is Orderable`, which extends it and adds
	// `isBetween` and `clamp` — so the bound below is satisfied by a
	// conformance that never names it.

	function smallerOf<Item is Comparable>(_ a: Item, _ b: Item) -> Item {
		<- match a::compare(to b) -> Item {
			case #Less    { <- a }
			case #Equal   { <- a }
			case #Greater { <- b }
		}
	}

	terminal::print(smallerOf(5, 3))
	terminal::print(smallerOf(1/2, 1/3))
	terminal::print(1::compare(to 2))
	terminal::print(Ordering#Less::is(1::compare(to 2)))

	// A Type Parameter may carry several bounds. `labelOf` asks for both
	// Protocols, and a Crate answers each from a different Namespace.
	protocol Named {
		name() -> String
	}

	type Crate = { label: String, kilos: Integer }

	namespace CrateNames for Crate is Named {
		name() -> String {
			<- @.label
		}
	}

	namespace CrateMeasures for Crate is Measurable {
		area() -> Number {
			<- @.kilos
		}
	}

	function labelOf<Item is Named, is Measurable>(_ item: Item) -> String {
		<- "{item::name()}: {describeArea(item)}"
	}

	terminal::print(labelOf({ label = "crate", kilos = 12 }))

	// A Protocol may leave a Type open for each conformance to fix. `Shelf`
	// fixes `Item` as `String`, so `topOf` answers a String for a Shelf.
	protocol Stack {
		type Item

		top() -> Optional<Item>
	}

	type Shelf = { books: List<String> }

	namespace Shelves for Shelf is Stack {
		type Item = String

		top() -> Optional<String> {
			<- @.books::lastItem()
		}
	}

	function topOf<S is Stack>(_ stack: S) -> Optional<S.Item> {
		<- stack::top()
	}

	terminal::print(
		topOf({ books = ["Dune", "Emma"] })
			::value(defaultingTo "")
			::uppercase(),
	)

	// A Protocol may take Type Parameters, which each conformance fills. A
	// Type conforms once per Type Argument, and a bound names the one it needs.
	protocol Convertible<Target> {
		convert() -> Target
	}

	type Celsius = { degrees: Integer }
	type Kelvin = { kelvins: Integer }

	namespace CelsiusToKelvin for Celsius is Convertible<Kelvin> {
		convert() -> Kelvin {
			<- { kelvins = @.degrees::add(273) }
		}
	}

	function kelvinsOf<C is Convertible<Kelvin>>(_ value: C) -> Integer {
		<- value::convert().kelvins
	}

	terminal::print(kelvinsOf({ degrees = 20 }))
}
