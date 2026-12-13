// Deliberately broken: where the Parser refuses `lazy`. Only a declared
// Function's or Method's Parameter can be lazy, since only a direct call to
// it can hold an Argument back.

implementation {

	// A Function literal is a value, and a call through a value can not
	// hold an Argument back.
	constant doubled = (_ value: lazy Integer) -> Integer { <- value::add(value) }

	// A value of a Function Type is called like any other.
	function applied(_ f: (_: lazy Integer) -> Integer) -> Integer {
		<- f(1)
	}

	// A Pattern takes the value apart before the body runs.
	function summed(_ { a, b }: lazy { a: Integer, b: Integer }) -> Integer {
		<- a::add(b)
	}
}
