# Programs behind the reports on `language/conditions.mdx`

## seats.es:4:5 `condition-not-boolean`

```essence
implementation {
	variable remaining: Integer = 3

	if remaining {
		terminal::print("seats")
	}
}
```

## bonus.es:6:6 `return-type-mismatch`

```essence
implementation {
	variable points: Integer = 3

	constant bonus = define -> Integer {
		as 10 if points::isGreaterThan(5)
		as "none" otherwise
	}
}
```
