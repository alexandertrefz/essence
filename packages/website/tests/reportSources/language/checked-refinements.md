# Programs behind the reports on `language/checked-refinements.mdx`

## party.es:4:56 `invalid-refinement-predicate`

```essence
implementation {
	constant largestTable = 8

	type PartySize = Integer where @::isLessThanOrEqualTo(largestTable)
}
```

## described.es:4:9 `refinement-as-matcher`

```essence
implementation {
	function inverse(_ n: Integer) -> Rational {
		<- match n -> Rational {
			case NonZeroInteger { <- "a party" }
			case _ { <- 1::divide(by @) }
		}
	}

	function perHead(_ total: Integer, _ size: Optional<Integer>) -> Rational {
		<- match size -> Rational {
			case #Value(count) where count::isNot(0) {
				<- total::divide(by count)
			}
			case _ { <- total::toRational() }
		}
	}

	terminal::print(inverse(4)) // 1/4
	terminal::print(inverse(0)) // 0
	terminal::print(perHead(12, #Value(4))) // 3
	terminal::print(perHead(12, #Value(0))) // 12
	terminal::print(perHead(12, #Empty)) // 12
}
```

## bill.es:4:40 `fallback-never-used`

```essence
implementation {
	constant guests: NonZeroInteger = 3

	terminal::print(12::divide(by guests, defaultingTo 0/1))
}
```
