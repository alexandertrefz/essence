// Deliberately broken: where a lazy Parameter is refused. Its Argument is
// evaluated inside the call, so nothing may carry it past the call.

implementation {

	// A Function the body creates could run after the call returned.
	function later(_ value: lazy Integer) -> () -> Integer {
		<- () { <- value }
	}

	// The caller moves on at the first `complete`, before the body reads it.
	function waited(
		_ work: Future<Integer>,
		_ value: lazy Integer,
	) -> Future<Integer> {
		constant _ = complete work

		<- value
	}

	function pick(
		_ first: Boolean,
		otherwise fallback: lazy Integer,
	) -> Integer {
		<- define {
			as 1        if first
			as fallback otherwise
		}
	}

	// Stored without a Function Type, nothing says how a call through it reads.
	constant stored = pick

	// A held-back Argument runs inside the call, which can not wait.
	function echoed(_ work: Future<Integer>) -> Future<Integer> {
		<- pick(false, otherwise complete work)
	}

	namespace OnInteger for Integer {
		choose(_ value: lazy Integer) -> Integer {
			<- value
		}
	}

	namespace OnBoolean for Boolean {
		choose(_ value: Integer) -> Integer {
			<- value
		}
	}

	// A dispatched call passes its Arguments once, so both Methods must hold one back.
	constant either: Integer | Boolean = 1
	constant chosen = either::choose(2)
}
