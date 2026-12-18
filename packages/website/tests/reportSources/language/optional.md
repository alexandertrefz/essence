# Programs behind the reports on `language/optional.mdx`

## profile.es:8:53 `undecided-type-arguments`

```essence
implementation {
	type Named = { name: String }

	function label<Person is Printable>(_ person: Person) -> String {
		<- "a"
	}

	terminal::print(label({ name = "Grace", nickname = #Empty }))
}
```

## nesting.es:4:30 `ambiguous-nesting-level`

```essence
implementation {
	constant nested: Optional<Optional<Integer>> = #Value(#Empty)

	Terminal.inspect(nested::is(#Empty))
}
```
