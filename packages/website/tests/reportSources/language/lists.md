# Programs behind the reports on `language/lists.mdx`

## cheapest.es:7:18 `unsatisfied-bound`

```essence
implementation {
	constant products = [
		{ name = "tea", price = 3 },
		{ name = "cake", price = 4 },
	]

	terminal::print(products::sort())
}
```
