# Programs behind the reports on `language/result.mdx`

## report.es:15:6 `missing-case`

```essence
import {
	from host { terminal }
}

implementation {
	function checkAge(_ age: Integer) -> Result<Integer, String> {
		if age::isNegative() {
			<- #Failure("an age can not be negative")
		}

		<- #Value(age)
	}

	function report(_ age: Integer) -> String {
		<- match checkAge(age) -> String {
			case #Value(checked) { <- "{checked} years" }
		}
	}

	terminal::print(checkAge(36)) // Value(36)
	terminal::print(checkAge(-1)) // Failure("an age can not be negative")
}
```

## chain.es:13:19 `no-matching-overload`

```essence
implementation {
	choice Problem {
		NotANumber,
		TooBig,
	}

	function isSmall(_ number: Integer) -> Boolean {
		<- number::isLessThanOrEqualTo(100)
	}

	constant parsed = Integer.parse("42")::toResult(failingWith #NotANumber)

	Terminal.inspect(parsed::keep(where isSmall, failingWith #TooBig))
}
```

## steps.es:17:19 `no-matching-overload`

```essence
implementation {
	choice SeatProblem {
		NotANumber,
		NoSuchSeat,
	}

	constant seats = ["1A", "1B", "2A"]

	function readNumber(_ text: String) -> Result<Integer, SeatProblem> {
		<- Integer.parse(text)::toResult(failingWith #NotANumber)
	}

	function seat(_ index: Integer) -> Result<String, String> {
		<- seats::item(at index)::toResult(failingWith "no such seat")
	}

	Terminal.inspect(readNumber("1")::andThen(seat))
```

## print.es:11:2 `unsatisfied-conformance-condition`

```essence
import {
	from host { terminal }
}

implementation {
	choice Problem { NotANumber }

	function readNumber(_ text: String) -> Result<Integer, Problem> {
		<- Integer.parse(text)::toResult(failingWith #NotANumber)
	}
	terminal::print(readNumber("42"))
}
```
