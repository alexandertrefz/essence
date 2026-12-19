import {
	from "./Greeting.es" { greet }
}

implementation {
	/// Something with an area. See https://example.com/area.
	protocol Shape {
		area() -> Integer
	}

	type Square = { side: Integer }

	namespace Square for Square is Shape {
		area() -> Integer {
			<- @.side::multiply(with @.side)
		}

		introduction() -> String {
			<- greet("Square")
		}
	}

	constant tile: Square = { side = 2 }
}

export {
	Shape
	Square
	tile
}
