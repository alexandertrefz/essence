# Programs behind the reports on `language/modules.mdx`

## Cheat.es:10:8 `opaque-internals`

```essence
import {
	from "./Coupon.es" {
		Coupon
		Coupons
	}
}

implementation {
	function describe(_ coupon: Coupon) -> String {
		<- { coupon with percent = 90 }
	}

	terminal::print(describe(Coupons.issued(code "SPRING"))) // SPRING: 10% off
}
```

## Checkout.es:3:3 `not-exported`

```essence
import {
	from "./Pricing.es" {
		percentOf
		withVat
	}
}

implementation {
	terminal::print(withVat(1000)) // 1190
	terminal::print("VAT is {vatPercent}%") // VAT is 19%
}
```

## Shop.es:14:24 `unknown-method`

```essence
import {
	from host { terminal }
	from "./Catalogue.es" {
		Money
		discounted
	}
	from "./Report.es" { summary as basketSummary }
}

implementation {
	constant basket = [Money.of(euros 4, cents 50), Money.of(euros 12, cents 5)]
	constant sale   = discounted(Money.of(euros 20, cents 0), byPercent 15)

	terminal::print(sale::format())
	terminal::print(basketSummary(of basket)) // 2 items, 16.55
}
```

## Display.es:6:27 `orphan-conformance`

```essence
import {
	from "./Coins.es" { Purse }
}

implementation {
	namespace Loud for Purse is Printable {
		toString() -> String {
			<- "PURSE"
		}
	}
}
```

```essence
// file: Coins.es
implementation {
	type Purse = { coins: Integer }
}

export {
	Purse
}
```
