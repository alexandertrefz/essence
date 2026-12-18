# Programs behind the reports on `guides/calling-from-javascript.mdx`

## Broken.es:4:6 `no-matching-overload`

```essence
implementation {
	namespace Money for Integer {}
	function total(of cents: Integer) -> Integer {
		<- cents::add("nineteen")
	}
}
```
