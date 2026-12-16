import {
	from "./Boolean.es" { Boolean }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Result.es" { Result }
}

declarations {

	// Optional is what every Method that can come back empty answers. It is a
	// nominal Choice, not a Union holding a `Nothing` Type. A Choice nests, so
	// `#Value(#Empty)` is not `#Empty` and a `List<Optional<Integer>>` can say
	// whether `firstItem()` found an empty Optional or found nothing. A Choice
	// conforms: `Optional<ItemType>` is one Type with a Namespace, and it
	// conforms exactly when its payload does. An `Integer | Nothing` belongs to
	// no Namespace at all. A Choice has one spelling, because `Nothing` does
	// not exist. The cost is that widening is gone: a Method answering
	// `Optional<Integer>` writes `<- #Value(0)`, not `<- 0`.

	/// A value that is there or is not: `#Value` holds an item, and `#Empty` holds nothing.
	///
	/// Every Method that can come back empty answers one of these. The Choice nests, so `#Value(#Empty)` is not `#Empty`.
	choice Optional<ItemType> {
		Value { item: ItemType },
		Empty,
	}

	// The payload member is `item`, not `value`, because `Value { value: … }`
	// doubles the word at every site that writes it. The Method that reads the
	// payload out is still `value`, which doubles nothing.
	//
	// `Equatable` is written here rather than derived, because `is` takes a
	// bare item as well as another Optional, and no derivation offers that. A
	// Namespace that writes its own `is` replaces the derived conformance, so
	// the whole-Optional entry is spelled out too. The `Printable` conformance
	// is written here because `#Value` carries a payload, and only a Choice of
	// Cases that carry none derives a `toString`.
	namespace Optional<ItemType> for Optional<ItemType>
		is Equatable where ItemType is Equatable,
		is Printable where ItemType is Printable
	{
		// `is` reads at either level. Against another Optional it compares Case
		// and payload. Against a bare item it asks whether the Optional holds
		// that item: `#Value(x)::is(y)` is `x::is(y)`, and `#Empty::is(y)` is
		// false. One Expression then tests a lookup,
		// `codes::item(at index)::is(code)`. The alternative was collapsing
		// through a default the item can genuinely equal. The whole-Optional
		// entry stands first, and the order decides `#Empty::is(#Empty)`; see
		// DEVELOPMENT.md, Why bodies look the way they do.

		/// Answers whether the Optional is the given one, or whether it holds the given bare value.
		///
		/// Two Optionals are equal when they are the same Case and hold equal values. An empty Optional is never equal to a bare value. An Optional holding an Optional reaches the first entry, so `#Value(#Empty)::is(#Empty)` asks about the receiver and answers `false`. The Method is available whenever the payload conforms to `Equatable`.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect found::is(#Value(3))
		///   expect found::is(3)
		///   expect missing::is(3)::negate()
		overload is {
			/// @param _ — the Optional to compare against
			/// @returns — `true` when both are empty, or both hold equal values.
			(_ other: Optional<ItemType>) -> Boolean
				where ItemType is Equatable {
				<- match @ -> Boolean {
					case #Value(item) {
						<- match other -> Boolean {
							case #Value(otherItem) { <- item::is(otherItem) }
							case #Empty            { <- false }
						}
					}
					case #Empty { <- other::isEmpty() }
				}
			}

			/// @param _ — the bare value to compare against
			/// @returns — `true` when the Optional holds a value equal to it; `false` when it is empty.
			(_ other: ItemType) -> Boolean where ItemType is Equatable {
				<- match @ -> Boolean {
					case #Value(item) { <- item::is(other) }
					case #Empty       { <- false }
				}
			}
		}

		// A Protocol provides a body every conformer answers with, and a written
		// Method replaces a provided one whole. Optional's takes a bare item as
		// well as another Optional, and a provided Method over `Self` can not
		// offer that entry. The same holds of `Integer` and `Rational`, each
		// over the other numeric kind.
		/// Answers whether the Optional differs from the given one, or whether it does not hold the given bare value.
		///
		/// An empty Optional holds no bare value, so it always differs from one. The Method is available whenever the payload conforms to `Equatable`.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect found::isNot(#Empty)
		///   expect found::isNot(4)
		///   expect missing::isNot(3)
		overload isNot {
			/// @param _ — the Optional to compare against
			/// @returns — `true` when the two differ in Case or in value.
			(_ other: Optional<ItemType>) -> Boolean
				where ItemType is Equatable {
				<- @::is(other)::negate()
			}

			/// @param _ — the bare value to compare against
			/// @returns — `true` when the Optional is empty or holds a different value.
			(_ other: ItemType) -> Boolean where ItemType is Equatable {
				<- @::is(other)::negate()
			}
		}

		// Native, and the one Method here that is. An Essence body renders the
		// payload through a hole, and a hole renders a String bare, so the body
		// could not quote a String payload. A helper it could reach instead
		// would have to be a Method of the language, which costs more than the
		// native does.

		/// Answers the Optional as a String, written `Value(…)` or `Empty`.
		///
		/// The payload renders through its own `toString`, and a String payload is quoted: `#Value("a")` answers `Value("a")`. A String prints bare on its own and quoted inside a structure. The Method is available whenever the payload conforms to `Printable`.
		///
		/// @example
		///   constant found: Optional<String> = #Value("Ada")
		///   constant missing: Optional<String> = #Empty
		///
		///   expect found::toString()::is("Value(\"Ada\")")
		///   expect missing::toString()::is("Empty")
		///
		/// @returns — the text `Value(…)` around the payload, or `Empty`.
		toString() -> String where ItemType is Printable

		// These two let a Program ask, rather than only collapse. The
		// alternative is to match the Optional apart at the use site, or to
		// pick a fallback that can not occur and compare against it. That
		// fallback is wrong whenever the payload can equal it.
		//
		// The quantified entry stands beside the bare one as
		// `List::hasItems(where:)` stands beside `hasItems()`, and the
		// predicate Parameter carries the same `where` label. The alternative
		// was `keep(where check)::hasValue()`, which builds an Optional per
		// call to ask a question about it.

		/// Answers whether the Optional holds a value, or holds a value the check accepts.
		///
		/// @returns — `true` when there is a value, or when the check accepts the value.
		overload hasValue {
			/// Answers whether the Optional holds a value.
			///
			/// @example
			///   constant found: Optional<Integer> = #Value(3)
			///   constant missing: Optional<Integer> = #Empty
			///
			///   expect found::hasValue()
			///   expect missing::hasValue()::negate()
			///
			/// @returns — `true` when there is a value.
			() -> Boolean {
				<- match @ -> Boolean {
					case #Value { <- true }
					case #Empty { <- false }
				}
			}

			/// Answers whether the Optional holds a value the check accepts.
			///
			/// An empty Optional answers `false`, and the check does not run.
			///
			/// @example
			///   constant found: Optional<Integer> = #Value(3)
			///   constant missing: Optional<Integer> = #Empty
			///
			///   expect found::hasValue(where (count) { <- count::isOdd() })
			///   expect missing::hasValue(where (count) { <- count::isOdd() })::negate()
			///
			/// @param where — the question asked of the value
			/// @returns — `true` when there is a value and the check accepts it.
			(where check: (_: ItemType) -> Boolean) -> Boolean {
				<- match @ -> Boolean {
					case #Value(item) { <- check(item) }
					case #Empty       { <- false }
				}
			}
		}

		/// Answers whether the Optional holds no value, the opposite of `hasValue`.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect missing::isEmpty()
		///   expect found::isEmpty()::negate()
		///
		/// @returns — `true` when there is no value.
		isEmpty() -> Boolean {
			<- @::hasValue()::negate()
		}

		/// Answers the value, or the given fallback when there is none.
		///
		/// The call collapses an Optional back to a bare value: `list::firstItem()::value(defaultingTo 0)`.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect found::value(defaultingTo 0)::is(3)
		///   expect missing::value(defaultingTo 0)::is(0)
		///
		/// @param defaultingTo — the value to answer with when there is none, evaluated only then
		/// @returns — the value, or the fallback in its place.
		value(defaultingTo fallback: lazy ItemType) -> ItemType {
			<- match @ -> ItemType {
				case #Value(item) { <- item }
				case #Empty       { <- fallback }
			}
		}

		/// Answers the value transformed, wrapped in an Optional.
		///
		/// An empty Optional answers empty, and the transform does not run. This is `List::map` for the at-most-one case.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect found::map((count) { <- count::add(1) })::is(4)
		///   expect missing::map((count) { <- count::add(1) })::isEmpty()
		///
		/// @param _ — the transform to run on the value
		/// @returns — the transformed value in an Optional, or an empty Optional.
		map<Other>(_ transform: (_: ItemType) -> Other) -> Optional<Other> {
			<- match @ -> Optional<Other> {
				case #Value(item) { <- #Value(transform(item)) }
				case #Empty       { <- #Empty }
			}
		}

		/// Answers with the Optional the step answers for the value.
		///
		/// The two Optionals do not nest: the answer has one level. An empty Optional answers empty, and the step does not run.
		///
		/// @example
		///   constant typed: Optional<String> = #Value("42")
		///   constant missing: Optional<String> = #Empty
		///
		///   expect typed::andThen((text) { <- Integer.parse(text) })::is(42)
		///   expect missing::andThen((text) { <- Integer.parse(text) })::isEmpty()
		///
		/// @param _ — the step to run on the value
		/// @returns — the Optional the step answers, or an empty Optional.
		andThen<Other>(
			_ step: (_: ItemType) -> Optional<Other>,
		) -> Optional<Other> {
			<- match @ -> Optional<Other> {
				case #Value(item) { <- step(item) }
				case #Empty       { <- #Empty }
			}
		}

		/// Answers the Optional when its value passes the check, and empty otherwise.
		///
		/// An empty Optional answers empty, and the check does not run. This is `List::everyItem(where:)` for the at-most-one case.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///
		///   expect found::keep(where (count) { <- count::isOdd() })::is(3)
		///   expect found::keep(where (count) { <- count::isEven() })::isEmpty()
		///
		/// @param where — the question asked of the value
		/// @returns — the Optional unchanged when the value passes, an empty Optional otherwise.
		keep(where check: (_: ItemType) -> Boolean) -> Optional<ItemType> {
			<- match @ -> Optional<ItemType> {
				case #Value(item) {
					if check(item) {
						<- #Value(item)
					} else {
						<- #Empty
					}
				}
				case #Empty { <- #Empty }
			}
		}

		// Falling back has two spellings, one per shape. The Method `or` takes
		// an Optional and answers one. The Method `value(defaultingTo:)` takes
		// a bare value and answers one. Neither is an entry of the other: on a
		// nested Optional an Argument of `#Empty` fits both readings. That
		// ambiguity kept an `orElse` out of this Namespace.

		/// Answers the Optional when it holds a value, and the given Optional otherwise.
		///
		/// A chain of calls reads as a list of fallbacks, and the first value in it decides the answer. Two empty Optionals answer empty. The Argument is evaluated only when the receiver is empty.
		///
		/// @example
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect missing::or(#Value(2))::is(2)
		///
		/// @param _ — the Optional to fall back on
		/// @returns — the receiver when it holds a value, and the Argument in its place otherwise.
		or(_ other: lazy Optional<ItemType>) -> Optional<ItemType> {
			<- match @ -> Optional<ItemType> {
				case #Value(item) { <- #Value(item) }
				case #Empty       { <- other }
			}
		}

		// The Record of `first` and `second` is the shape `List::pair(with:)`
		// answers, because Essence has no tuple. Two Optionals are combined
		// here rather than at the use site, where the alternative is a nested
		// `match` per pair of values a Program reads.
		//
		// This is the one Method here with no counterpart on `Result`. What
		// holds it back is which reason survives when both Results failed.
		// Nothing in the library settles that. The `or` entry drops the
		// receiver's reason and keeps the Argument's, `map`, `andThen` and
		// `keep` never hold two, and `ResultList::allValues` accumulates every
		// one. A `Result::pair(with:)` is due once the question is decided.

		/// Answers the two values in one Record, and empty when either Optional is empty.
		///
		/// This is `List::pair(with:)` for the at-most-one case. Both values are needed, so one empty Optional answers empty.
		///
		/// @example
		///   constant age: Optional<Integer> = #Value(36)
		///   constant name: Optional<String> = #Value("Ada")
		///   constant missing: Optional<String> = #Empty
		///
		///   expect age::pair(with name)::is({ first = 36, second = "Ada" })
		///   expect age::pair(with missing)::isEmpty()
		///
		/// @param with — the Optional to pair the value with
		/// @returns — a Record holding this value under `first` and the other under `second`, or an empty Optional.
		pair<Other>(
			with other: Optional<Other>,
		) -> Optional<{ first: ItemType, second: Other }> {
			<- match @ -> Optional<{ first: ItemType, second: Other }> {
				case #Value(item) {
					<- match other
						-> Optional<{ first: ItemType, second: Other }>
					{
						case #Value(otherItem) {
							<- #Value({ first = item, second = otherItem })
						}
						case #Empty { <- #Empty }
					}
				}
				case #Empty { <- #Empty }
			}
		}

		// A List literal is a language primitive, so the body names no
		// Namespace. Naming `List` would close a cycle in the import graph,
		// since `List.es` imports this file. See DEVELOPMENT.md, The shape of
		// the graph is frozen.

		/// Answers a List holding the value, and the empty List when there is none.
		///
		/// The answer holds one item at most. It is the bridge to the Methods a List answers, and `OptionalList::values()` is the bridge back.
		///
		/// @example
		///   constant found: Optional<Integer> = #Value(3)
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect found::toList()::is([3])
		///   expect missing::toList()::isEmpty()
		///
		/// @returns — the List of the value, or the empty List.
		toList() -> List<ItemType> {
			<- match @ -> List<ItemType> {
				case #Value(item) { <- [item] }
				case #Empty       { <- [] }
			}
		}

		// The bridge to the carrier that carries a reason. It is why
		// `Result.es` and this file are the one pair of standard library files
		// that name each other. An Optional says there is nothing, and a Result
		// says what went wrong, so crossing from here supplies the reason the
		// Optional never had. The alternative was a static
		// `Result.of(_ optional, failingWith:)`, which keeps the graph a tree
		// and reads backwards in the chains this language is written in. See
		// DEVELOPMENT.md, The shape of the graph is frozen.

		/// Answers the value as a Result, failing with the given reason where there is none.
		///
		/// An Optional says that there is no value, and a Result says why. The reason is evaluated only when there is no value.
		///
		/// The reason's own Type decides the Result's failure Type. A bare `#NotFound` binds it to that Case alone, and a `Problem#NotFound` written out does the same. The next call in the chain then works on a Result of a Type it does not expect. Bind the reason to a Constant annotated with the Choice to say the Choice.
		///
		/// @example
		///   constant missing: Optional<Integer> = #Empty
		///
		///   expect missing::toResult(failingWith "gone")::is(#Failure("gone"))
		///
		/// @param failingWith — the reason to fail with where there is no value
		/// @returns — the value in a Result, or the reason as a failure.
		toResult<FailureType>(
			failingWith reason: lazy FailureType,
		) -> Result<ItemType, FailureType> {
			<- match @ -> Result<ItemType, FailureType> {
				case #Value(item) { <- #Value(item) }
				case #Empty       { <- #Failure(reason) }
			}
		}
	}

	// `flatten` needs a receiver that not every Optional is, so it lives in a
	// Namespace that states one, as `NestedList::flatten` does. Here `ItemType`
	// binds to the inner payload, which makes the answer an `Optional<Integer>`
	// rather than the `Optional<Optional<Integer>>` it started as. The
	// `andThen` Method needs no such Namespace: a step that answers an Optional
	// never builds a nested one. Neither does `or`, which takes what it
	// answers.
	namespace NestedOptional<ItemType> for Optional<Optional<ItemType>> {
		/// Answers the inner Optional, one level down.
		///
		/// An empty outer Optional answers empty.
		///
		/// @example
		///   constant nested: Optional<Optional<Integer>> = #Value(#Value(3))
		///   constant missing: Optional<Optional<Integer>> = #Empty
		///
		///   expect nested::flatten()::is(3)
		///   expect missing::flatten()::isEmpty()
		///
		/// @returns — the flattened Optional.
		flatten() -> Optional<ItemType> {
			<- match @ -> Optional<ItemType> {
				case #Value(inner) { <- inner }
				case #Empty        { <- #Empty }
			}
		}
	}
}

export {
	NestedOptional
	Optional
}
