// This file does not compile — on purpose.
//
// Every declaration below triggers a different Enricher Diagnostic from the
// generic-Choice slice, so that the Compiler's error output can be read end to
// end in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/GenericChoice.es
//
// The value-level Diagnostics of the same slice live one stage later, in
// GenericChoiceValues.es — the Validator never runs once the Enricher has
// reported, so a file can only ever showcase one stage.
//
// Keep it broken. If a change makes one of these compile, the Diagnostic it was
// showcasing no longer has a home.

implementation {
	// wrong-type-argument-count — `Step` takes two Type Arguments, `State` and
	// `Answer`; one is not enough.
	type OneArgument = Step<Integer>

	// nonuniform-recursive-type — a generic Choice may name itself in a
	// payload, but only passing its Type Parameters on as they are. Each level
	// of `Nested<List<Item>>` would be a new Type.
	choice Nested<Item> {
		Wrap { inner: Nested<List<Item>> },
		Bare,
	}

	// uninferable-type-parameter — the general loop's `Answer` is inferred from
	// the `#Done` its callback answers with, and this callback only ever
	// answers `#Continue`, so nothing binds `Answer`.
	constant never = loop(startingWith 0,
		step (state) { <- #Continue(state::add(1)) })

	// unsatisfied-bound — a `Step` whose `Answer` is a Function has no equality,
	// because a Function is not Equatable; the because-chain names each level of
	// the failure.
	constant boxed: Step<Integer, (_ x: Integer) -> Integer> =
		#Done((_ x: Integer) -> Integer { <- x })

	constant same = boxed::is(boxed)
}
