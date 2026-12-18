# Programs behind the reports on `guides/running-tests.mdx`

## Points.es:62:10 `test-failed`

```essence
import {
	from host { terminal }
}

implementation {
	choice Outcome {
		Win,
		Draw,
		Loss,
	}

	function outcomeOf(
		_ scored: Integer,
		against conceded: Integer,
	) -> Outcome {
		if scored::isGreaterThan(conceded) {
			<- #Win
		} else if scored::is(conceded) {
			<- #Draw
		} else {
			<- #Loss
		}
	}

	namespace Outcome for Outcome {
		points() -> Integer {
			<- match @ -> Integer {
				case #Win  { <- 3 }
				case #Draw { <- 1 }
				case #Loss { <- 0 }
			}
		}
	}

	function summary(_ results: List<Outcome>) -> String {
		constant total = results::map((outcome) { <- outcome::points() })::sum()

		<- "{results::length()} played, {total} pts"
	}

	terminal::print(summary([#Win])) // 1 played, 3 points
}

export {
	Outcome
	outcomeOf
	summary
}

tests {
	suite "outcomes" {
		test "calls a higher score a win" {
			expect outcomeOf(2, against 0)::is(#Win)
		}

		test "calls a level score a draw" {
			expect outcomeOf(1, against 1)::is(#Draw)
		}
	}

	test "sums up two wins" {
		expect summary([#Win, #Win]) matches snapshot "2 played, 6 points"
	}
}
```
