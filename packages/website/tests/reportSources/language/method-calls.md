# Programs behind the reports on `language/method-calls.mdx`

## overload.es:4:18 `no-matching-overload`

```essence
implementation {
	variable temperature: Integer = 104

	terminal::print(temperature::clamp(0, and 100))
}
```
