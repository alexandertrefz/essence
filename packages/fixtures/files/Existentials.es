// Existentials — `any P` holds a value of any Type that conforms to `P`.
//
// The value goes in a box with its own Type's witness, so a List can hold
// Shapes of different Types. A call on the box reaches the value inside. A
// Method answering `Self` answers another box. A box passes where a Type
// Parameter bounded by `P` is wanted.

import {
	from host { terminal }
}

implementation {
	protocol Shape {
		area() -> Integer
		named() -> String

		described() -> String {
			<- "{@::named()} of {@::area()}"
		}
	}

	protocol Grower {
		grown() -> Self
		size() -> Integer
	}

	type Square = { side: Integer }
	type Rectangle = { width: Integer, height: Integer }
	type Plant = { height: Integer }

	namespace Squares for Square is Shape {
		area() -> Integer {
			<- @.side::multiply(with @.side)
		}

		named() -> String {
			<- "square"
		}
	}

	namespace Rectangles for Rectangle is Shape {
		area() -> Integer {
			<- @.width::multiply(with @.height)
		}

		named() -> String {
			<- "rectangle"
		}
	}

	namespace Plants for Plant is Grower {
		grown() -> Plant {
			<- { height = @.height::add(1) }
		}

		size() -> Integer {
			<- @.height
		}
	}

	function areaOf<T is Shape>(_ shape: T) -> Integer {
		<- shape::area()
	}

	function grownTwice(_ grower: any Grower) -> any Grower {
		<- grower::grown()::grown()
	}

	constant shapes: List<any Shape> = [{ side = 3 }, { width = 2, height = 5 }]

	terminal::print(shapes::map((shape) { <- shape::area() })) // [9, 10]
	terminal::print(shapes::map((shape) { <- shape::described() })) // ["square of 9", "rectangle of 10"]

	constant first: any Shape = { side = 4 }

	terminal::print(areaOf(first)) // 16

	constant plant: any Grower = { height = 1 }

	terminal::print(grownTwice(plant)::size()) // 3

	// `Printable` boxes, so a List can hold values of any Printable Types.
	constant shown: List<any Printable> = [1, "two", true]

	terminal::print(shown) // [1, "two", true]
}
