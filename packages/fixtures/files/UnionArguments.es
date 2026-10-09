implementation {

	§ A call no Overload takes a Union-typed Argument for runs once per member
	§ of the Union, the way a call on a Union-typed receiver does. The emitted
	§ code tests which member the value holds and calls that member's own
	§ Overload. `Integer::subtract` has one Overload per kind of number, and
	§ none of them takes a `Scalar` whole.
	constant whole         = 5
	constant half: Scalar  = 1/2
	constant three: Scalar = 3

	§ 9/2, and then 2.
	Terminal.inspect(whole::subtract(half))
	Terminal.inspect(whole::subtract(three))

	§ The receiver may be a Union too. Each of its members is tried with each
	§ member of the Argument: here a Number with a Scalar. 3/2·√2 is √2 times
	§ three halves.
	constant root: Number = 2::squareRoot()

	Terminal.inspect(root::multiply(with half)::multiply(with three))

	§ The answer is the Union of what each pair answers.
	constant difference = root::subtract(half)

	Terminal.inspect(difference)

	§ A Choice splits into its Cases. Each Case reaches the Overload for its
	§ own Choice, so a Union of two Choices picks one per value.
	choice Shape {
		Circle { radius: Integer },
		Square { side: Integer },
	}

	choice Colour {
		Red,
		Green,
	}

	namespace Describe for String {
		overload describe {
			(_ shape: Shape) -> String {
				<- @::append("a shape")
			}

			(_ colour: Colour) -> String {
				<- @::append("a colour")
			}
		}
	}

	constant things: List<Shape | Colour> = [
		Shape#Circle({ radius = 1 }),
		Colour#Green,
	]

	§ "this is a shape", then "this is a colour".
	Terminal.inspect(things::map((thing) { <- "this is "::describe(thing) }))

	§ Every Argument is evaluated once, before the test that picks the
	§ Overload, and in the order it is written: the receiver, then "first",
	§ then "second".
	function said(_ text: String) -> Scalar {
		Terminal.print(text)

		<- 1/4
	}

	function receiver() -> Integer {
		Terminal.print("receiver")

		<- 1
	}

	Terminal.inspect(receiver()::subtract(said("first"))::add(said("second")))
}
