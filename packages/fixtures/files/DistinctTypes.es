// Distinct Types — a new Type over a base, built only by its constructor.
//
// A distinct Type keeps everything its base offers, so a value passes where
// the base is asked for. Nothing flows the other way: a literal, a value of
// the base and a value of another distinct Type are all refused. A distinct
// Integer erases to the Integer at run time. A distinct Record carries its
// identity, so a Match tells it from another Record of its shape.

import {
	from host { terminal }
}

implementation {
	type UserId = distinct Integer
	type OrderId = distinct Integer
	type Port = distinct Integer where @::isBetween(1, and 65535)
	type Id<Of> = distinct Integer
	type User = { name: String }
	type Meters = distinct { value: Rational }
	type Feet = distinct { value: Rational }

	// A Namespace written for the distinct Type adds to what its base offers,
	// and wins over the base's where both declare a name.
	namespace UserIds for UserId is Printable {
		toString() -> String {
			<- "user #{@::add(0)}"
		}
	}

	function lookUp(_ id: UserId) -> String {
		<- "{id}"
	}

	function same<T is Equatable>(_ first: T, _ second: T) -> Boolean {
		<- first::is(second)
	}

	// The base's Methods still answer, with the base's Types.
	function doubled(_ id: OrderId) -> Integer {
		<- id::multiply(with 2)
	}

	function named(_ id: Id<User>) -> String {
		<- "user {id::add(0)}"
	}

	function inMeters(_ distance: Meters | Feet) -> Rational {
		<- match distance -> Rational {
			case Meters { <- @.value }
			case Feet   { <- @.value::multiply(with 3048/10000) }
		}
	}

	function portOf(_ number: Integer) -> Optional<Port> {
		if number::isBetween(1, and 65535) {
			<- #Value(Port(number))
		}

		<- #Empty
	}

	constant user   = UserId(42)
	constant order  = OrderId(42)
	constant author = Id<User>(7)

	terminal::print(lookUp(user)) // user #42
	terminal::print(doubled(order)) // 84
	terminal::print(same(user, UserId(42))) // true
	terminal::print(named(author)) // user 7
	terminal::print(portOf(8080)) // Value(8080)
	terminal::print(portOf(0)) // Empty

	// A distinct Record keeps its members, and an update is still one.
	constant run   = Feet({ value = 1000 })
	constant track = { Meters({ value = 400 }) with value = 800 }

	terminal::print(inMeters(run)) // 1524/5
	terminal::print(inMeters(track)) // 800

	// Records of one shape built as different distinct Types are different
	// keys, as they are different values.
	constant labels = [Meters({ value = 1 }) = "m", Feet({ value = 1 }) = "ft"]

	terminal::print(labels::length()) // 2
}
