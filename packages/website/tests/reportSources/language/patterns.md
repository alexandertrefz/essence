# Programs behind the reports on `language/patterns.mdx`

## input.es:7:45 `unknown-member`

```essence
import {
	from host { terminal }
}

implementation {
		<- match shape -> Integer {
			case { x = 0 } { <- "on the y axis at {@.y}" }
				<- width::multiply(with height)
			}
			case #Square({ side }) { <- side::multiply(with side) }
			case #Empty            { <- 0 }
		}
	}

	function describe(_ shape: Shape) -> String {
		<- match shape -> String {
			case #Rectangle({ width = 0 }) { <- "a flat rectangle" }
			case #Rectangle({ width, height } as box) {
				<- "{width} by {height}, area {area(of box)}"
			}
			case #Square({ side } as square) {
				<- "side {side}, area {area(of square)}"
			}
			case #Empty { <- "nothing" }
		}
	}

	terminal::print(describe(#Rectangle({ width = 3, height = 4 }))) // 3 by 4, area 12
	terminal::print(describe(#Rectangle({ width = 0, height = 4 }))) // a flat rectangle
	terminal::print(describe(#Square({ side = 2 }))) // side 2, area 4
}
```

## shapes.es:10:20 `unbindable-case-payload`

```essence
implementation {
	choice Shape {
		Circle { radius: Integer },
		Rectangle { width: Integer, height: Integer },
	}

	function name(_ shape: Shape) -> String {
		<- match shape -> String {
			case #Circle { <- "a circle" }
			case #Rectangle(box) { <- "a rectangle" }
		}
	}
}
```

## lights.es:18:6 `missing-case`

```essence
import {
	from host { terminal }
}

implementation {
	choice Light {
		Red,
		Yellow,
		Green,
	}

	choice Event {
		Tick,
		Reset,
	}

	function next(after light: Light, on event: Event) -> String {
		<- match { light, event } {
			case { light = #Red, event = #Tick }    { <- "green" }
			case { light = #Green, event = #Tick }  { <- "yellow" }
			case { event = #Reset }                 { <- "red" }
		}
	}

	terminal::print(next(after #Red, on #Tick)) // green
	terminal::print(next(after #Yellow, on #Reset)) // red
}
```

## scores.es:7:6 `missing-case`

```essence
import {
	from host { terminal }
}

implementation {
	function describe(_ scores: List<Integer>) -> String {
		<- match scores {
			case []     { <- "no scores" }
			case [first, ...rest, last] {
				<- "{first} first, {last} last, {rest::length()} between"
			}
		}
	}

	function opening(_ moves: List<String>) -> String {
		<- match moves {
			case ["e4", "e5", ...] { <- "an open game" }
			case ["e4", _, ...]    { <- "a king's pawn game" }
			case [_, ..., "mate"]  { <- "a game that ended in mate" }
			case _                 { <- "something else" }
		}
	}

	terminal::print(describe([])) // no scores
	terminal::print(describe([7])) // one score, 7
	terminal::print(describe([3, 1, 4, 1])) // 3 first, 1 last, 2 between
	terminal::print(opening(["e4", "c5"])) // a king's pawn game
	terminal::print(opening(["d4", "f5", "mate"])) // a game that ended in mate
}
```

## input.es:7:13 `type-without-members`

```essence
implementation {
	type Click = { x: Integer, y: Integer }
	type KeyPress = { key: String }

	variable input: Click | KeyPress = { key = "a" }

	constant { x } = input
}
```
