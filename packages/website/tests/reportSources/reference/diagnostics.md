# Programs behind the reports on `reference/diagnostics.mdx`

## Answer.es:4:3 `unexpected-token`

```essence
implementation {
	function answer() -> Integer {
		<- 42
	}}

	terminal::print(answer())
}
```

## Greeting.es:2:43 `unclosed-block`

```essence
implementation {
	function greet(_ name: String) -> String {
		<- "Hello, {name}"
}
```

## Server.es:5:32 `shorthand-in-combination`

```essence
implementation {
	constant base = { port = 1, host = "a" }
	constant port = 2
	constant host = "b"
	constant server = { base with port, host }
}
```

## Config.es:4:33 `shorthand-on-path-key`

```essence
implementation {
	constant config = { server = { port = 1 }, name = "api" }
	constant port = 2
	constant moved = { config with server.port, name = "cache" }
}
```

## Direction.es:3:8 `case-default-without-payload`

```essence
implementation {
	choice Direction {
		Up = { degrees = 0 },
		Down,
	}
}
```

## Answer.es:3:5 `case-payload-is-one-value`

```essence
implementation {
	constant answer: Optional<Integer> = #Value(
		42,
	)
}
```

## Applied.es:3:3 `case-application-across-lines`

```essence
implementation {
	constant applied = Optional<Integer>
		#Value(42)
}
```

## Total.es:3:45 `statements-on-one-line`

```essence
import { from host { terminal } }
implementation { constant total = 3
	constant doubled = total::multiply(with 2) terminal::print(doubled)
}
```

## First.es:4:2 `index-on-new-line`

```essence
implementation {
	constant primes = [2, 3]
	constant first = primes
	[0]
}
```

## Sorted.es:3:2 `unused-value`

```essence
implementation {
	constant scores = [3, 1, 2]
	scores::sort()
}
```

## Saved.es:7:2 `unused-result`

```essence
import {
	from host { terminal }
}

implementation {
	function saved(_ name: String) -> Boolean { terminal::print(name) <- true }
	saved("notes")
}
```

## Last.es:4:35 `negative-position`

```essence
implementation {
	constant scores = [3, 1, 2]

	Terminal.inspect(scores::item(at -1))
}
```

## Point.es:3:7 `duplicate-type`

```essence
implementation {
	type Point = { x: Integer, y: Integer }
	type Point = { x: Integer }
}
```

## Sized.es:6:11 `duplicate-protocol`

```essence
implementation {
	protocol Sized {
		size() -> Integer
	}

	protocol Sized {
		length() -> Integer
	}
}
```

## Colour.es:5:3 `duplicate-case`

```essence
implementation {
	choice Colour {
		Red,
		Green,
		Red,
	}
}
```

## Loud.es:7:3 `duplicate-method`

```essence
implementation {
	namespace Loud for String {
		shout() -> String {
			<- @::uppercase()
		}

		shout() -> String {
			<- "loud"
		}
	}
}
```

## Clash.es:10:38 `clashing-bounds`

```essence
implementation {
	protocol Named {
		label() -> String
	}

	protocol Tagged {
		label() -> String
	}

	function describe<Item is Named, is Tagged>(_ item: Item) -> String {
		<- item::label()
	}
}
```

## Stacks.es:4:8 `duplicate-associated-type`

```essence
implementation {
	protocol Stack {
		type Item
		type Item

		top() -> Optional<Item>
	}
}
```

## Shelves.es:10:12 `missing-associated-type`

```essence
implementation {
	protocol Stack {
		type Item

		size() -> Integer
	}

	type Shelf = { books: List<String> }

	namespace Shelves for Shelf is Stack {
		size() -> Integer {
			<- @.books::length()
		}
	}
}
```

## Crates.es:5:8 `unknown-associated-type`

```essence
implementation {
	type Crate = { items: List<Integer> }

	namespace Crates for Crate {
		type Item = Integer
	}
}
```

## Tops.es:8:55 `unknown-associated-type`

```essence
implementation {
	protocol Stack {
		type Item

		top() -> Optional<Item>
	}

	function topOf<S is Stack>(_ stack: S) -> Optional<S.Element> {
		<- stack::top()
	}
}
```

## Nexts.es:27:35 `unknown-associated-type`

```essence
implementation {
	protocol Stack {
		type Item

		top() -> Optional<Item>
	}

	type Shelf = { books: List<String> }

	namespace Shelves for Shelf is Stack {
		top() -> Optional<String> {
			<- @.books::firstItem()
		}
	}

	type Tally = { counts: List<Integer> }

	namespace Tallies for Tally is Stack {
		top() -> Optional<Integer> {
			<- @.counts::firstItem()
		}
	}

	constant tally: Tally = { counts = [3, 8] }

	// After the top.
	function nextAfterTop<S is Stack<Element = Integer>>(_ stack: S) -> Integer {
		<- 1
	}
}
```

## Pushes.es:24:18 `mismatched-associated-type`

```essence
import {
	from host { terminal }
}
implementation {
	protocol Stack {
		type Item

		top() -> Optional<Item>
	}

	type Shelf = { books: List<String> }

	namespace Shelves for Shelf is Stack {
		type Item = String

		top() -> Optional<String> { <- @.books::firstItem() }
	}

	constant shelf: Shelf = { books = ["a"] }

	function holdsIt<S is Stack>(_ stack: S, _ item: S.Item) -> Boolean { <- true }

	terminal::print(holdsIt(shelf, 3))
	terminal::print(holdsIt(shelf, 3))
```

## Tallies.es:35:18 `mismatched-associated-type`

```essence
import {
	from host { terminal }
}

implementation {
	protocol Stack {
		type Item

		top() -> Optional<Item>
	}

	type Shelf = { books: List<String> }

	namespace Shelves for Shelf is Stack {
		type Item = String

		top() -> Optional<String> {
			<- @.books::firstItem()
		}
	}

	constant shelf: Shelf = { books = ["a"] }

	function nextAfterTop<S is Stack<Item = Integer>>(_ stack: S) -> Integer {
		<- 1
	}







	terminal::print(nextAfterTop(shelf))
	terminal::print(nextAfterTop(shelf))
```

## Celsius.es:8:33 `wrong-protocol-argument-count`

```essence
implementation {
	type Celsius = { degrees: Integer }

	protocol Convertible<Target> {
		converted() -> Target
	}

	namespace Plain for Celsius is Convertible {
		converted() -> Integer {
			<- @.degrees
		}
	}
}
```

## Retries.es:4:10 `duplicate-property`

```essence
implementation {
	namespace Retries {
		static retries = 3
		static retries = 5
	}
}
```

## Loud.es:2:27 `use-before-declaration`

```essence
implementation {
	terminal::print("hello"::shout())

	namespace Loud for String {
		shout() -> String {
			<- @::uppercase()
		}
	}
}
```

## Shadow.es:6:12 `shadowing-after-read`

```essence
implementation {
	constant rate = 2
	//! unused-name: weight is priced from next quarter
	function shipping(for weight: Integer) -> Integer {
		constant base = amount::multiply(with rate)
		constant rate = 3

		<- 5
	}

	terminal::print(shipping(for 3)) // 5
}
```

## Clock.es:6:24 `unknown-name`

```essence
implementation {
	namespace Clock for Integer {
		static noon = 12

		isAfterNoon() -> Boolean {
			<- @::isGreaterThan(noon)
		}
	}
}
```

## Greeting.es:4:18 `unknown-name`

```essence
implementation {
	constant name = "Ada"

	terminal::print(nmae)
}
```

## Point.es:4:24 `unknown-member`

```essence
implementation {
	constant point = { x = 1, y = 2 }

	terminal::print(point.z)
}
```

## Character.es:4:18 `type-without-members`

```essence
implementation {
	constant text = "Ada"

	terminal::print(text.charAt(0))
}
```

## Spelling.es:4:18 `type-without-members`

```essence
implementation {
	constant text = "Ada"

	terminal::print(text.lenght)
}
```

## Length.es:4:23 `method-called-with-dot`

```essence
implementation {
	constant text = "Ada"

	terminal::print(text.length)
}
```

## Total.es:2:49 `unused-name`

```essence
implementation {
	function total(of prices: List<Integer>, times count: Integer) -> Integer {
		<- prices::sum()
	}
}
```

## Greet.es:6:24 `argument-type-mismatch`

```essence
implementation {
	function greet(_ name: String) -> String {
		<- "Hello, {name}"
	}

	terminal::print(greet(42))
}
```

## Connect.es:8:32 `incomplete-record-argument`

```essence
implementation {
	type Options = { host: String, port: Integer, retries: Integer }

	function connect(using options: Options = { retries = 3 }) -> String {
		<- options.host
	}

	terminal::print(connect(using { host = "example.com" }))
}
```

## Greet.es:6:27 `argument-label-mismatch`

```essence
implementation {
	function greet(_ name: String) -> String {
		<- "Hello, {name}"
	}

	terminal::print(greet(to "Ada"))
}
```

## Greet.es:6:18 `argument-count-mismatch`

```essence
implementation {
	function greet(_ name: String) -> String {
		<- "Hello, {name}"
	}

	terminal::print(greet("Ada", "Grace"))
}
```

## Half.es:3:6 `return-type-mismatch`

```essence
implementation {
	function half() -> Integer {
		<- "half"
	}
}
```

## Count.es:4:5 `condition-not-boolean`

```essence
implementation {
	constant count = 3

	if count {
		terminal::print("some")
	}
}
```

## Count.es:4:3 `captured-variable-assignment`

```essence
implementation {
	variable count = 0
	function increase() -> Integer {
		count = count::add(1)
		<- count
	}
}
```

## Rate.es:6:2 `captured-variable-reassigned`

```essence
implementation {
	variable rate = 10
	constant withRate = (_ price: Integer) -> Integer {
		<- price::add(rate)
	}
	rate = 20
}
```

## Countdown.es:3:3 `infinite-recursion`

```essence
implementation {
	namespace Countdown for Integer {
		forever() -> Integer {
			<- @::forever()
		}
	}
}
```

## Tree.es:2:9 `nonuniform-recursive-type`

```essence
implementation {
	choice Tree<Item> {
		Leaf,
		Node { item: Item, below: Tree<List<Item>> },
	}
}
```

## Total.es:4:18 `not-a-function`

```essence
implementation {
	constant total = 3

	terminal::print(total())
}
```

## Connect.es:9:34 `path-key-without-default`

```essence
implementation {
	type Server = { host: String, port: Integer }
	type Options = { server: Server, retries: Integer }

	function connect(using options: Options = { retries = 3 }) -> String {
		<- options.server.host
	}

	terminal::print(connect(using { server.port = 1 }))
}
```

## Config.es:6:22 `path-on-computed-value`

```essence
implementation {
	function load() -> { server: { port: Integer } } {
		<- { server = { port = 1 } }
	}

	constant config = { load() with server.port = 8080 }
}
```

## Answer.es:3:23 `uncombinable-types`

```essence
implementation {
	constant answer = 42
	constant changed = { answer with port = 1 }
}
```

## Point.es:3:36 `partial-type-mismatch`

```essence
implementation {
	constant point: { x: Integer, y: Integer } = { x = 1, y = 2 }
	constant moved = { point with x = "one" }
}
```

## Twice.es:6:26 `wrong-type-argument-count`

```essence
implementation {
	function identity<Value>(_ value: Value) -> Value {
		<- value
	}

	constant one = identity<Integer, String>(1)
}
```

## words.es:8:31 `opaque-predicate`

```essence
implementation {
	namespace Words for String {
		isShort() -> Boolean {
			<- @::length()::add(1)::isLessThan(5)
		}
	}

	type Short = String where @::isShort()
}
```

## Loud.es:14:18 `ambiguous-namespace`

```essence
import {
	from host { terminal }
}

implementation {
	namespace Loud for String { shout() -> String { <- "a" } }
	namespace Louder for String { shout() -> String { <- "b" } }






	terminal::print("hello"::shout())
}
```

## Tag.es:14:18 `undecided-receiver-type`

```essence
implementation {
	namespace Numbers for List<Integer> {
		tag() -> String {
			<- "numbers"
		}
	}

	namespace Words for List<String> {
		tag() -> String {
			<- "words"
		}
	}

	terminal::print([]::tag())
}
```

## Totals.es:4:26 `unknown-method`

```essence
implementation {
	constant prices: List<Integer> = [3, 4]

	terminal::print(prices::add(1)::toString())
}
```

## Report.es:8:29 `unknown-method`

```essence
import {
	from host { terminal }
	from "essence:async" { Async }
}
implementation {
	function fetched() -> Future<Integer> { <- Async.deferred(() { <- 1 }) }

	terminal::print(fetched()::add(1)::toString())
}
```

## Show.es:3:6 `no-namespace-for-value`

```essence
implementation {
	function show<Item>(_ item: Item) -> String {
		<- item::toString()
	}
}
```

## Describe.es:3:6 `undispatchable-method`

```essence
implementation {
	function describe<First is Printable, Second is Printable>(_ value: First | Second) -> String {
		<- value::toString()
	}
}
```

## Pairs.es:20:6 `undispatchable-method`

```essence
implementation {
	type Pair<First, Second> = { first: First, second: Second }

	namespace Pairs<First, Second> for Pair<First, Second> {
		overload put {
			(_ value: First) -> Pair<First, Second> {
				<- { @ with first = value }
			}

			(_ value: Second) -> Pair<First, Second> {
				<- { @ with second = value }
			}
		}
	}

	function store<First, Second>(
		_ pair: Pair<First, Second>,
		_ value: First | Second,
	) -> Pair<First, Second> {
		<- pair::put(value)
	}
}
```

## Tools.es:3:8 `untyped-namespace-method`

```essence
implementation {
	namespace Tools {
		shout() -> String {
			<- "HEY"
		}
	}
}
```

## Point.es:12:24 `static-method-on-value`

```essence
implementation {
	type Point = { x: Integer }

	namespace Points for Point {
		static origin() -> Integer {
			<- 0
		}
	}

	constant here: Point = { x = 1 }

	terminal::print(here::origin())
}
```

## Greeting.es:4:28 `ambiguous-overload-default`

```essence
implementation {
	namespace Greeting for String {
		overload greet {
			(times count: Integer = 1) -> String {
				<- @::repeat(count)
			}
			() -> String {
				<- @
			}
		}
	}
}
```

## Ages.es:4:5 `redundant-key-check`

```essence
implementation {
	constant ages = ["kim" = 3]

	if ages::hasKey("kim") {
		constant age = ages::value(at "kim", defaultingTo 0)
		Terminal.inspect(age)
	}
}
```

## Nested.es:4:29 `ambiguous-nesting-level`

```essence
implementation {
	constant nested: Optional<Optional<Integer>> = #Value(#Empty)

	terminal::print(nested::is(#Empty))
}
```

## Colour.es:8:29 `unknown-case`

```essence
implementation {
	choice Colour {
		Red,
		Green,
		Blue,
	}

	constant colour: Colour = #Purple
}
```

## Name.es:15:10 `unknown-case`

```essence
import {
	from "essence:async" { Async }
}

implementation {
	choice Colour {
		Red,
		Green,
	}

	function pick() -> Future<Colour> { <- Async.deferred(() -> Colour { <- #Red }) }

	function name() -> String {
		<- match pick() -> String {
			case #Red { <- "red" }
			case _ { <- "other" }
		}
	}
}
```

## Colour.es:12:19 `ambiguous-case`

```essence
implementation {
	choice Colour {
		Red,
		Green,
	}

	choice Signal {
		Red,
		Amber,
	}

	constant stop = #Red
}
```

## Main.es:6:26 `cases-not-exported`

```essence
import {
	from host { terminal }
	from "./Tokens.es" { reveal }
}
implementation {
	terminal::print(reveal(#Sealed({ secret = -1 })))
}
```

```essence
// file: Tokens.es
implementation {
	choice Token {
		Sealed { secret: Integer },
		Open,
	}

	function reveal(_ token: Token) -> String {
		<- "a"
	}
}

export {
	reveal
}
```

## Shape.es:7:26 `missing-payload`

```essence
implementation {
	choice Shape {
		Circle { radius: Integer },
		Dot,
	}

	constant shape: Shape = #Circle
}
```

## Shape.es:7:31 `unexpected-payload`

```essence
implementation {
	choice Shape {
		Circle { radius: Integer },
		Dot,
	}

	constant shape: Shape = #Dot(1)
}
```

## Shape.es:7:34 `payload-type-mismatch`

```essence
implementation {
	choice Shape {
		Circle { radius: Integer },
		Dot,
	}

	constant shape: Shape = #Circle({ radius = "big" })
}
```

## Shape.es:9:20 `unbindable-case-payload`

```essence
implementation {
	choice Shape {
		Rectangle { width: Integer, height: Integer },
		Dot,
	}

	function name(_ shape: Shape) -> String {
		<- match shape {
			case #Rectangle(size) {
				<- "rectangle"
			}
			case #Dot { <- "dot" }
		}
	}
}
```

## Shape.es:12:13 `unbindable-case-payload`

```essence
implementation {
	choice Shape {
		Rectangle { width: Integer, height: Integer },
		Dot,
	}

	function name(_ shape: Shape) -> String {
		<- match shape {
			case #Rectangle {
				<- "rectangle"
			}
		case #Dot(size) { <- "dot" }
		}
	}
}
```

## Attempt.es:7:55 `case-default-not-a-literal`

```essence
implementation {
	function standardRetries() -> Integer {
		<- 3
	}

	choice Attempt {
		Get { url: String, retries: Integer } = { retries = standardRetries() },
		Stop,
	}
}
```

## Holder.es:3:41 `case-default-on-generic-choice`

```essence
implementation {
	choice Holder<Item> {
		Full { item: Item, count: Integer } = { count = 1 },
		Nothing,
	}
}
```

## Val.es:7:6 `indistinguishable-union-arms`

```essence
implementation {
	choice Val<Item> {
		Held { value: Item | List<Item> },
	}

	function same<Item>(_ first: Val<Item>, _ second: Val<Item>) -> Boolean {
		<- first::is(second)
	}
}
```

## Left.es:7:18 `undecided-type-arguments`

```essence
implementation {
	choice Holder<Item> {
		Full { item: Item },
		Bare,
	}

	constant left = Holder#Bare
}
```

## Colour.es:9:6 `missing-case`

```essence
implementation {
	choice Colour {
		Red,
		Green,
		Blue,
	}

	function name(_ colour: Colour) -> String {
		<- match colour -> String {
			case #Red { <- "red" }
			case #Green { <- "green" }
		}
	}
}
```

## Colour.es:15:9 `unreachable-case`

```essence
implementation {
	choice Colour {
		Red,
		Green,
	}

	function name(_ colour: Colour) -> String {
		<- match colour -> String {
			case #Red {
				<- "red"
			}
			case #Green {
				<- "green"
			}
			case #Red {
				<- "red again"
			}
		}
	}
}
```

## Describe.es:5:9 `unreachable-case`

```essence
implementation {
	variable value: Integer | Boolean = 1

		constant described = match value -> String {
			case String { <- "never" }
			case Integer { <- "a" }
			case Boolean { <- "b" }
		}
}
```

## Describe.es:7:9 `erased-case-conflict`

```essence
implementation {
	function describe<Value>(_ value: Value | String) -> String {
		<- match value -> String {
			case Value {
				<- "a value"
			}
			case String {
				<- "text"
			}
		}
	}
}
```

## Show.es:8:9 `erased-case-conflict`

```essence
implementation {
	type Handler = { run: (_: Integer) -> Integer }
	type Logger = { run: (_: String) -> String }

	function show(_ value: Handler | Logger) -> String {
		<- match value -> String {
			case Handler { <- "a handler" }
			case Logger { <- "a logger" }
		}
	}
}
```

## Show.es:19:13 `erased-case-conflict`

```essence
implementation {
	type Handler = { run: (_: Integer) -> Integer }
	type Logger = { run: (_: String) -> String }

	namespace Handlers for Handler {
		describe() -> String {
			<- "a handler"
		}
	}

	namespace Loggers for Logger {
		describe() -> String {
			<- "a logger"
		}
	}


	function show(_ value: Handler | Logger) -> String {
		<- value::describe()
	}
}
```

## Describe.es:7:9 `empty-list-overlap`

```essence
implementation {
	function describe(_ value: List<String> | List<Integer>) -> String {
		<- match value -> String {
			case List<String> {
				<- "words"
			}
			case List<Integer> {
				<- "numbers"
			}
		}
	}
}
```

## Describe.es:7:9 `empty-dictionary-overlap`

```essence
implementation {
	function describe(_ value: Dictionary<String, Integer> | Dictionary<Integer, String>) -> String {
		<- match value -> String {
			case Dictionary<String, Integer> {
				<- "words"
			}
			case Dictionary<Integer, String> {
				<- "numbers"
			}
		}
	}
}
```

## Sides.es:18:13 `dispatch-overlap`

```essence
implementation {
	type Left = { a: Integer | String }
	type Right = { a: String | Boolean }

	namespace Lefts for Left {
		describe() -> String {
			<- "left"
		}
	}

	namespace Rights for Right {
		describe() -> String {
			<- "right"
		}
	}

	function show(_ value: Left | Right) -> String {
		<- value::describe()
	}
}
```

## Describe.es:4:9 `refinement-as-matcher`

```essence
implementation {
	function describe(_ value: Integer | String) -> String {
		<- match value -> String {
			case NonZeroInteger {
				<- "a number"
			}
			case _ { <- "other" }
		}
	}
}
```

## Ready.es:4:25 `match-on-non-union`

```essence
implementation {
	variable ready: Boolean = true

	constant label = match ready -> String {
		case _ { <- "a" }
	}
}
```

## Describe.es:3:6 `literal-match-shape`

```essence
implementation {
	function describe(_ count: Integer) -> String {
		<- match count -> String {
			case 0 {
				<- "none"
			}
			case 1 {
				<- "one"
			}
		}
	}
}
```

## Label.es:7:3 `unreachable-define-arm`

```essence
implementation {
	variable ready: Boolean = true

	constant label = define {
		as "go" if ready
		as "wait" otherwise
		as "stop" if ready::negate()
	}
}
```

## Point.es:5:17 `redundant-pattern-binder`

```essence
implementation {
	type Point = { x: Integer, y: Integer }
	function show(_ point: Point | String) -> String {
		<- match point -> String {
		case { x, y } as whole {
			<- "point"
		}
			case String { <- "text" }
		}
	}
}
```

## Shown.es:9:32 `alternative-binding-mismatch`

```essence
implementation {
	choice Shown {
		Count { value: Integer },
		Label { value: String },
	}

	function show(_ shown: Shown) -> String {
		<- match shown -> String {
			case #Count(value) | #Label(value) { <- "{value}" }
		}
	}
}
```

## Digits.es:6:9 `too-many-alternatives`

```essence
implementation {
	type Digits = { a: Integer, b: Integer, c: Integer, d: Integer }

	function small(_ digits: Digits) -> Boolean {
		<- match digits -> Boolean {
			case { a = 1 | 2 | 3, b = 1 | 2 | 3, c = 1 | 2 | 3, d = 1 | 2 | 3 } {
				<- true
			}
			case _ { <- false }
		}
	}
}
```

## Signal.es:10:18 `wildcard-alternative`

```essence
implementation {
	choice Signal {
		Red,
		Amber,
		Green,
	}

	function canGo(_ signal: Signal) -> Boolean {
		<- match signal -> Boolean {
			case #Green | _ { <- true }
		}
	}
}
```

## Podium.es:4:28 `second-list-rest`

```essence
implementation {
	function podium(_ names: List<String>) -> String {
		<- match names -> String {
			case [first, ...middle, ...last] { <- "{first} won" }
			case _ { <- "nobody" }
		}
	}
}
```

## Initial.es:4:9 `list-pattern-on-non-list`

```essence
implementation {
	function initial(_ name: String) -> String {
		<- match name -> String {
			case [first, ...] { <- first }
			case _ { <- "" }
		}
	}
}
```

## Measurable.es:3:11 `pattern-without-body`

```essence
implementation {
	protocol Measurable {
		area(of { width, height }: { width: Integer, height: Integer }) -> Integer
	}
}
```

## Empty.es:6:19 `uninferable-type-parameter`

```essence
implementation {
	function empty<Item>() -> List<Item> {
		<- []
	}

	constant items = empty()
}
```

## Convert.es:27:23 `uninferable-type-parameter`

```essence
implementation {
	type Celsius = { degrees: Integer }
	type Kelvin = { kelvin: Integer }
	type Tenths = { tenths: Integer }

	protocol Convertible<Target> {
		converted() -> Target
	}

	namespace ToKelvin for Celsius is Convertible<Kelvin> {
		converted() -> Kelvin {
			<- { kelvin = @.degrees::add(273) }
		}
	}

	namespace ToTenths for Celsius is Convertible<Tenths> {
		converted() -> Tenths {
			<- { tenths = @.degrees::multiply(with 10) }
		}
	}

	function convertTo<Target, Source is Convertible<Target>>(_ source: Source) -> Target {
		<- source::converted()
	}

	constant warm: Celsius = { degrees = 20 }
	constant converted = convertTo(warm)
}
```

## Items.es:5:6 `uninferable-item-type`

```essence
implementation {
	variable items = []

	constant count = () -> Integer {
		<- items::length()
	}
}
```

## Double.es:2:34 `uninferable-return-type`

```essence
implementation {
	constant doubled = [1, 2]::map((number) {
		number::multiply(with 2)
	})
}
```

## Square.es:9:10 `uninferable-property-type`

```essence
implementation {
	function perimeter() -> Integer {
		<- Square.side::multiply(with 4)
	}

	constant width = 3

	namespace Square {
		static side = width
	}
}
```

## Double.es:2:20 `missing-return-type`

```essence
implementation {
	constant double = (_ number: Integer) {
		<- number::multiply(with 2)
	}
}
```

## Clock.es:8:19 `namespace-as-value`

```essence
implementation {
	namespace Clock {
		static now() -> Integer {
			<- 12
		}
	}

	Terminal.inspect(Clock)
}
```

## Largest.es:6:18 `unsatisfied-bound`

```essence
implementation {
	function largest<Item is Comparable>(of items: List<Item>) -> Optional<Item> {
		<- items::highestItem()
	}

	terminal::print(largest(of [{ x = 1 }, { x = 2 }]))
}
```

## Show.es:3:15 `interpolation-not-printable`

```essence
implementation {
	function show(_ value: Integer | String) -> String {
		<- "value: {value}"
	}
}
```

## Report.es:8:28 `interpolation-not-printable`

```essence
import {
	from host { terminal }
	from "essence:async" { Async }
}
implementation {
	function fetched() -> Future<Integer> { <- Async.deferred(() { <- 1 }) }

	terminal::print("answer: {fetched()}")
}
```

## Boxes.es:6:18 `interpolation-not-printable`

```essence
implementation {
	type Box<Item> = { item: Item }

	namespace Boxes<Item> for Box<Item> is Printable {
		toString() -> String {
			<- "a box of {@.item}"
		}
	}
}
```

## Count.es:4:25 `redundant-interpolation-to-string`

```essence
implementation {
	variable count: Integer = 3

	terminal::print("{count::toString()} items")
}
```

## Point.es:18:20 `ambiguous-conformance`

```essence
implementation {
	type Point = { x: Integer, y: Integer }

	namespace Plain for Point is Printable {
		toString() -> String {
			<- "plain"
		}
	}

	namespace Fancy for Point is Printable {
		toString() -> String {
			<- "fancy"
		}
	}
	constant here = { x = 1, y = 2 }


	terminal::print("{here}")
```

## Colour.es:8:3 `undeclared-conformance`

```essence
implementation {
	choice Colour {
		Red,
		Green,
	}

	namespace Colours for Colour {
		is(_ other: Colour) -> Boolean {
			<- true
		}
	}
}
```

## Labels.es:8:29 `orphan-conformance`

```essence
import {
	from "./Point.es" { Point }
}

implementation {
	constant here: Point = { x = 1 }

	namespace Points for Point is Printable {
		toString() -> String {
			<- "a point"
		}
	}
}
```

```essence
// file: Point.es
implementation {
	type Point = { x: Integer }
}

export {
	Point
}
```

## Greeter.es:3:32 `default-on-protocol-method`

```essence
implementation {
	protocol Greeter {
		greet(times count: Integer = 1) -> String
	}
}
```

## Largest.es:6:21 `protocol-bound-function-value`

```essence
implementation {
	function largest<Item is Comparable>(_ items: List<Item>) -> Optional<Item> {
		<- items::highestItem()
	}

	constant measure = largest
}
```

## Boxes.es:5:11 `misplaced-method-bound`

```essence
implementation {
	type Box<Item> = { items: List<Item> }

	namespace Boxes<Item> for Box<Item> {
		biggest<Item is Comparable>() -> Optional<Item> {
			<- @.items::highestItem()
		}
	}
}
```

## Sized.es:5:14 `unwritable-provided-method`

```essence
implementation {
	protocol Sized {
		size() -> Integer

		static make() -> Integer {
			<- 0
		}
	}
}
```

## Listed.es:2:21 `recursive-protocol`

```essence
implementation {
	protocol Listed is Sorted {}

	protocol Sorted is Listed {}
}
```

## Sized.es:7:12 `method-not-on-protocol`

```essence
implementation {
	protocol Sized {
		size() -> Integer
	}

	function show<Item is Sized>(_ item: Item) -> String {
		<- item::toString()
	}
}
```

## Double.es:4:15 `missing-documentation-separator`

```essence

implementation {
	/// Answers what shipping costs.
	/// @param _ the number to double
	function shipping(for weight: Integer) -> Integer {
		//! unused-name: the surcharge returns in March
		constant surcharge = 2

		<- 5
	}

	terminal::print(shipping(for 3)) // 5
}
```

## Double.es:5:13 `unknown-documentation-parameter`

```essence
implementation {
	/// Doubles a number.
	///
	/// @param _ — the number to double
	/// @param by — how many times
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}
```

## Double.es:4:13 `misnamed-documentation-parameter`

```essence
implementation {
	/// Doubles a number.
	///
	/// @param number — the number to double
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}
```

## Scale.es:5:36 `undocumented-parameter`

```essence
implementation {
	/// Scales a number.
	///
	/// @param _ — the number to scale
	function scale(_ number: Integer, by factor: Integer) -> Integer {
		<- number::multiply(with factor)
	}
}
```

## Total.es:3:3 `nested-example`

```essence
implementation {
	function total(of price: Integer, times quantity: Integer) -> Integer {
		/// @example
		/// counted()::is(1)
		function counted() -> Integer {
			<- price::multiply(with quantity)
		}

		<- counted()
	}
}
```

## Main.es:2:7 `self-import`

```essence
import {
	from "./Main.es" { area }
}

implementation {
	constant area = 3
}
```

## Main.es:8:7 `self-import`

```essence
implementation {
	constant area = 3
}



export {
	from "./Main.es" { area }
}
```

## Main.es:2:25 `not-exported`

```essence
import {
	from "./Geometry.es" { area }
}

implementation {
	Terminal.inspect(area)
}
```

```essence
// file: Geometry.es
implementation {
	constant area = 3
	constant side = 2
}

export {
	side
}
```

## Main.es:2:25 `unknown-export`

```essence
import {
	from "./Geometry.es" { volume }
}

implementation {
	constant x = 1
}
```

```essence
// file: Geometry.es
implementation {
	constant area = 3
}

export {
	area
}
```

## Main.es:2:25 `unknown-export`

```essence
import {
	from "./Geometry.es" { aera }
}

implementation {
	constant x = 1
}
```

```essence
// file: Geometry.es
implementation {
	constant area = 3
}

export {
	area
}
```

## Main.es:2:23 `capability-type-mismatch`

```essence
import {
	from host { storage: KeyValueStore }
	from "./Cache.es" { cached }
}

implementation {
	type KeyValueStore = distinct { read: (_: String) -> String }
	constant x = cached
}
```

```essence
// file: Cache.es
import {
	from host { storage: Store }
}

implementation {
	type Store = distinct { read: () -> String }
	constant cached = 1
}

export {
	cached
}
```

## Main.es:2:25 `duplicate-import`

```essence
import {
	from "./Geometry.es" { area }
}

implementation {
	constant area = 4
}
```

```essence
// file: Geometry.es
implementation {
	constant area = 3
}

export {
	area
}
```

## Geometry.es:5:10 `export-of-unknown-name`

```essence
import {
	from host { terminal }
}

export { volume }
implementation {
	/// Answers what shipping costs.
	//! unused-name: weight is priced from next quarter
	function shipping(for weight: Integer) -> Integer {
		//! unused-name: the surcharge returns in March
		constant surcharge = 2

		<- 5
	}

	terminal::print(shipping(for 3)) // 5
}
```

## Counter.es:5:10 `export-of-variable`

```essence
implementation {
	variable count = 0
}

export { count }
```

## Shapes.es:5:17 `misplaced-opaque`

```essence
implementation {
	type Point = { x: Integer }
}

export { opaque Point }
```

## Main.es:6:20 `opaque-internals`

```essence
import {
	from "./Tokens.es" { Token }
}

implementation {
	constant forged = Token("guest")
}
```

```essence
// file: Tokens.es
implementation {
	type Token = distinct String

	function issue() -> Token {
		<- Token("a")
	}
}

export {
	opaque Token
	issue
}
```

## Ping.es:8:17 `cyclic-constant-import`

```essence
import {
	from "./Pong.es" { STEP }
}


implementation {
	function ping(_ value: Integer) -> Integer {
		<- value::add(STEP)
	}

	constant START = 1
}

export {
	ping
	START
}
```

```essence
// file: Pong.es
import {
	from "./Ping.es" { START }
}

implementation {
	constant first = START
	constant STEP = 2
}

export {
	STEP
}
```

## Ping.es:10:21 `cyclic-load-time-use`

```essence
import {
	from "./Pong.es" { pong }
}

implementation {
	function ping() -> Integer {
		<- 1
	}

	constant opening = pong()
}

export {
	ping
}
```

```essence
// file: Pong.es
import {
	from "./Ping.es" { ping }
}

implementation {
	function pong() -> Integer {
		<- ping()
	}
}

export {
	pong
}
```

## Ping.es:10:2 `cyclic-side-effects`

```essence
import {
	from host { terminal }
	from "./Pong.es" { pong }
}
implementation {
	function ping() -> Integer {
		<- pong()
	}

	terminal::print("Ping.es runs")
}

export {
	ping
}
```

```essence
// file: Pong.es
import {
	from "./Ping.es" { ping }
}

implementation {
	function pong() -> Integer {
		<- 1
	}

	function other() -> Integer {
		<- ping()
	}
}

export {
	pong
	other
}
```

## Main.es:2:25 `unused-import`

```essence
import {
	from "./Geometry.es" { area }
}

implementation {
	constant x = 1
}
```

```essence
// file: Geometry.es
implementation {
	constant area = 3
}

export {
	area
}
```

## Double.es:7:1 `misplaced-tests-section`

```essence
import {
}

implementation {
	terminal::print([3, 1, 2]::firstItem(defaultingTo 0)) // 3
}
tests {



}

export { double }
```

## Double.es:9:10 `expect-not-boolean`

```essence
implementation {
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}

tests {
	test "doubles" {
		expect double(2)
	}
}
```

## Points.es:8:12 `literal-in-constant`

```essence
implementation {}

tests {
	test "t" {



		constant 3 = points
}
}
```

## Rows.es:7:12 `type-test-in-constant`

```essence
implementation {}

tests {
	test "t" {


		constant List<Integer> = rows
}
}
```

## Scores.es:8:48 `snapshot-after-matcher`

```essence
implementation {}

tests {
	test "t" {



		constant #Value(first) = scores::firstItem() matches snapshot
}
}
```

## Table.es:10:7 `duplicate-test-name`

```essence
implementation {
	constant x = 1
}

tests {
	test "ranks the table" {
		expect true
	}

	test "ranks the table" {
		expect true
	}
}
```

## Double.es:9:10 `test-failed`

```essence
implementation {
	function double(_ number: Integer) -> Integer {
		<- number::add(2)
	}
}

tests {
	test "doubles" {
		expect double(3)::is(6)
	}
}
```

## Double.es:8:2 `focused-tests-remain`

```essence
implementation {
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}

tests {
	test "doubles" focused {
		expect double(3)::is(6)
	}
}
```

## Colour.es:12:10 `snapshot-not-printable`

```essence
implementation {
	choice Colour {
		Red,
		Green,
	}
}

tests {
	constant favourite: Colour = #Red

	test "a colour" {
		expect favourite matches snapshot
	}
}
```

## Double.es:9:25 `inline-snapshot-in-table`

```essence
implementation {
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}

tests {
	test "doubles {number}" across [1, 2] (number: Integer) {
		expect double(number) matches snapshot
	}
}
```

## Pair.es:22:35 `unreachable-conformance`

```essence
import {
	from "essence:randomness" { Generatable, Randomness }
}

implementation {
	type Pair<Item> = { held: Item, mark: Integer }
	type Twin = { first: Integer, second: Integer }

	namespace Pairs<Item> for Pair<Item> is Generatable {
		static generate(from source: Randomness) -> Pair<Item> {
			<- Pairs.generate(from source)
		}
	}
}






tests {
	test "a pair is marked" for any (pair: Pair<Twin>) {
		expect pair.mark::is(1)
	}
}
```

## Double.es:14:8 `reserved-suite-name`

```essence
implementation {
	/// Doubles a number.
	///
	/// @param _ — the number to double
	///
	/// @example
	/// double(2)::is(4)
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}

tests {
	suite "examples" {
		test "a" {
			expect true
		}
	}
}
```

## Double.es:9:25 `snapshot-in-property`

```essence
implementation {
	function double(_ number: Integer) -> Integer {
		<- number::multiply(with 2)
	}
}

tests {
	test "doubles" for any (number: Integer) {
		expect double(number) matches snapshot from "doubled"
	}
}
```

## Headline.es:3:23 `complete-outside-future`

```essence
implementation {
	function headline(url: String) -> String {
		constant answered = complete Async.deferred(() { <- url })

		<- answered
	}
}
```

## Report.es:8:2 `unused-future`

```essence
import {
	from "essence:async" { Async }
}

implementation {
	function delayed(_ text: String) -> Future<String> { <- Async.deferred(() { <- text }) }

	delayed("a")
}
```

## essence.json:2:2 `unknown-setting`

```jsonc
{
	"exclusions": ["build"]
}
```

## essence.json:3:15 `setting-shape`

```jsonc
{
	"test": {
		"skipTags": "slow"
	}
}
```

## essence.json:3:3 `moved-setting`

```jsonc
{
	"test": {
		"exclude": ["fixtures"]
	}
}
```

## essence.json:2:1 `unreadable-project-file`

```jsonc
{
	"exclude": ["build"
```

## Point.es:6:7 `at-in-static-method`

```essence
implementation {
	type Point = { x: Integer }

	namespace Points for Point {
		static origin() -> Point {
			<- @
		}
	}
}
```

## Main.es:3:3 `missing-capability`

```essence
import {
	from host {
		http
		terminal
	}
}

implementation {}
```
