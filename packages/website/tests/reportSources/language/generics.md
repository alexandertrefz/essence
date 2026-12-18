# Programs behind the reports on `language/generics.mdx`

## names.es:6:19 `uninferable-type-parameter`

```essence
import {
	from host { terminal }
}

implementation {
	constant names = emptied()
	function emptied<Item>() -> List<Item> {
		<- []
	}

	function paired<First, Second>(
		_ first: First,
		with second: Second,
	) -> { first: First, second: Second } {
		<- { first, second }
	}

	constant names: List<String> = emptied()
	constant scores = emptied<Integer>()

	terminal::print(names::append("Ada")) // ["Ada"]
	terminal::print(scores::append(3)) // [3]
	terminal::print(paired<Rational, String>(1, with "one")) // { first = 1, second = "one" }
}
```
