# Programs behind the reports on `language/unions-and-type-aliases.mdx`

## subject.es:6:27 `unknown-method`

```essence
implementation {
	type Greetable = String | Integer

	variable subject: Greetable = "Ada"

	terminal::print(subject::hasCharacters())
}
```

## input.es:7:18 `type-without-members`

```essence
implementation {
	type Click = { target: String }
	type KeyPress = { key: String }

	variable input: Click | KeyPress = { key = "a" }

	terminal::print(input.target)
}
```

## reading.es:7:24 `match-on-non-union`

```essence
implementation {
	type Celsius = { degrees: Integer }


	constant reading: Celsius = { degrees = 3 }

	terminal::print(match reading -> String {
		case _ { <- "a" }
	})
}
```
