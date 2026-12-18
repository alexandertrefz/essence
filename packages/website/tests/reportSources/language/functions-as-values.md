# Programs behind the reports on `language/functions-as-values.mdx`

## promotion.es:9:18 `not-a-function`

```essence
import {
	from host { terminal }
}

implementation {
	type Promotion = { name: String, apply: (_: Integer) -> Integer }
	constant summerSale: Promotion = { name = "Summer", apply = (_ price: Integer) -> Integer { <- price } }

	terminal::print(summerSale.name(50))
}
```

## products.es:9:36 `path-without-context`

```essence
import {
	from host { terminal }
}

implementation {
	constant products = [{ name = "tea", price = 3 }, { name = "cake", price = 4 }]


	terminal::print(products::sort(by .price))
}
```

## customers.es:13:45 `path-step-not-a-record`

```essence
import {
	from host { terminal }
}

implementation {
	type Customer = { name: String, address: Optional<{ town: String }> }

	constant ada: Customer = { name = "Ada", address = #Value({ town = "London" }) }
	constant grace: Customer = { name = "Grace", address = #Empty }



	terminal::print([ada, grace]::map(.address.town))
}
```
