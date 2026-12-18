# Programs behind the reports on `language/records.mdx`

## update.es:5:44 `partial-type-mismatch`

```essence
implementation {
	type Order = { id: Integer, paid: Boolean }

	constant order: Order = { id = 1, paid = false }
	constant shipped = { order with shipped = true }
}
```
