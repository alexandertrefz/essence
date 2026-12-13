// A distinct Type is a new Type over its base, built only by its constructor.
// Every mistake here hands a distinct Type something that merely looks like
// one: a literal, a value of the base, or a value of another distinct Type.
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/DistinctTypes.es
//
// Keep each mistake on its own line, so each report points at one.

implementation {
	type UserId = distinct Integer
	type OrderId = distinct Integer
	type Meters = distinct { value: Rational }

	function lookUp(_ id: UserId) -> String {
		<- "user {id}"
	}

	constant user  = UserId(42)
	constant order = OrderId(42)

	// assignment-type-mismatch — a literal builds nothing, so the annotation
	// asks for the constructor.
	constant written: UserId = 42

	// argument-type-mismatch — an `OrderId` is an Integer too, but it is no
	// `UserId`.
	constant found = lookUp(order)

	// distinct-self-mismatch — `Integer`'s `is` takes any Integer, but
	// `Equatable` asks a `UserId` about another `UserId`.
	constant same = user::is(order)

	// The same for a literal, which builds no `UserId` either.
	constant answer = user::is(42)

	// A distinct Record is no plain Record to compare with.
	constant level = Meters({ value = 0 })::is({ value = 0 })

	// refinement-as-matcher — a distinct Integer erases to its base, so no
	// Matcher could tell a `UserId` from an `OrderId`.
	function kind(_ id: UserId | OrderId) -> String {
		<- match id {
			case UserId  { <- "user" }
			case OrderId { <- "order" }
		}
	}
}
