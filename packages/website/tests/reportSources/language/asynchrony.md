# Programs behind the reports on `language/asynchrony.mdx`

## headline.es:3:23 `complete-outside-future`

```essence
implementation {
	function headline(url: String) -> String {
		constant answered = complete Async.deferred(() { <- url })

		<- answered
	}
}
```

## report.es:8:2 `unused-future`

```essence
import {
	from "essence:async" { Async }
}

implementation {
	function delayed(_ text: String) -> Future<String> { <- Async.deferred(() { <- text }) }

	delayed("a")
}
```

## total.es:8:27 `assignment-type-mismatch`

```essence

implementation {
	function delayed(
		_ label: String,
		milliseconds pause: Integer,
	) -> Future<String> {
		complete timer::sleep(milliseconds pause)
	constant label: String = delayed("a")
		<- label
	}

	constant first  = complete delayed("a", milliseconds 20)
	constant second = complete delayed("b", milliseconds 20)

	constant left  = start delayed("c", milliseconds 20)
	constant right = start delayed("d", milliseconds 20)

	constant third  = complete left
	constant fourth = complete right

	terminal::print("{first}{second}{third}{fourth}") // abcd
}
```
