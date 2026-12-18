# Programs behind the reports on `language/functions.mdx`

## describe.es:6:11 `duplicate-variable`

```essence
implementation {
	function describe(_ value: Integer) -> String {
		<- "a number"
	}

	function describe(_ value: String) -> String {
		<- "text"
	}
}
```
