# Programs behind the reports on `language/namespaces-and-methods.mdx`

## dot.es:8:24 `static-method-on-value`

```essence
implementation {
	namespace Money for Integer {
		static of(euros: Integer, and cents: Integer) -> Integer {
			<- euros::multiply(with 100)::add(cents)
		}
	}

	terminal::print(1205::of(euros 12, and 5))
}
```

## order.es:2:22 `use-before-declaration`

```essence
implementation {
	terminal::print(21::doubled())

	namespace Doubling for Integer {
		doubled() -> Integer {
			<- @::multiply(with 2)
		}
	}
}
```
