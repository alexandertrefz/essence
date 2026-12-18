# Programs behind the reports on `language/numbers.mdx`

## share.es:5:29 `assignment-type-mismatch`

```essence

implementation {
	constant bill   = 90
	constant guests = 4
	constant share: Rational = bill::divide(by guests)
	// a divisor written as a literal is proven not to be zero
	terminal::print(bill::divide(by 4)) // 45/2

	// a constant is a plain Integer, so the result is an Optional
	terminal::print(bill::divide(by guests)) // Value(45/2)
	terminal::print(bill::divide(by 0)) // Empty

	// the defaultingTo: twin returns the fallback for a zero divisor
	terminal::print(bill::divide(by guests, defaultingTo 0/1)) // 45/2
}
```
