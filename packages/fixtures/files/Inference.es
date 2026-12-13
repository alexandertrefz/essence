implementation {

	constant numbers = [1, 2, 3, 4]

	// A Function literal passed as an Argument may leave its annotations out —
	// the parameter it is passed to says what they are.
	Terminal.inspect(
		numbers::removeEvery(where (item) { <- item::isGreaterThan(2) }),
	)

	// An unannotated Parameter takes its label from the expected Type too, so
	// these two spellings mean exactly the same thing. Neither has to know that
	// `removeEvery`'s callback is labelless.
	Terminal.inspect(
		numbers::removeEvery(where (_ item) { <- item::isGreaterThan(2) }),
	)

	// Annotations are still accepted, and still win where they are written.
	Terminal.inspect(
		numbers::removeEvery(where (item) -> Boolean {
			<- item::isGreaterThan(2)
		}),
	)

	Terminal.inspect(
		numbers::removeEvery(where (_ item: Integer) -> Boolean {
			<- item::isGreaterThan(2)
		}),
	)

	// The inferred Type reaches the body: `item` is an Integer here, which is
	// the only reason `toString` resolves at all.
	constant withoutTwo = numbers::removeEvery(where (item) {
		<- item::toString()::is("2")
	})

	Terminal.inspect(withoutTwo)

	namespace Mapper<Item> for List<Item> {
		transformFirst<Target>(
			_ transform: (_ item: Item) -> Target,
			fallback fallbackValue: Target,
		) -> Target {
			<- @::firstItem()::map(transform)::value(defaultingTo fallbackValue)
		}
	}

	// `Item` is bound by the receiver, which types the Parameter. `Target` is
	// bound by nothing but this literal's own body — so the body is what it is
	// read off, and it decides the Type of the whole invocation.
	Terminal.inspect(
		numbers::transformFirst(
			(item) { <- item::toString() },
			fallback "none",
		),
	)

	// The same call with a body returning a Boolean binds `Target` to Boolean.
	Terminal.inspect(
		numbers::transformFirst(
			(item) { <- item::isGreaterThan(0) },
			fallback false,
		),
	)

	// Several `<-` Statements give the Union of what they return.
	Terminal.inspect(
		numbers::transformFirst(
			(item) {
				if item::isGreaterThan(0) {
					<- item::multiply(with 2)
				}

				<- {}
			},
			fallback {},
		),
	)

	// A literal that is not an Argument has no expected signature anywhere, so
	// it writes its annotations in full — inferring a whole signature from a
	// body is what makes a Program hard to follow.
	constant halve = (_ value: Integer) -> Rational { <- value::divide(by 2) }

	Terminal.inspect(halve(9))
}
