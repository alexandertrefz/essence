import {
	from "./Boolean.es" { Boolean }
	from "./Dictionary.es" { Dictionary }
	from "./Integer.es" {
		Integer
		NonNegativeInteger
	}
	from "./List.es" { List }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./String.es" { String }
}

declarations {

	// A Set is a Dictionary whose values say nothing. Its keys are the
	// items, so finding, adding and removing one is what finding a key costs.
	// The items keep the order they were first added in, as a Dictionary's
	// keys do, and `toList` answers them in that order.
	//
	// A Set has no literal. It is built with `Set.of` or `Set.empty`.

	/// A collection of items where each item occurs at most once.
	///
	/// Equality is the items' own `is`, so the items of a Set conform to `Equatable` wherever one is built or searched. The order of the items does not matter to `is`, but `toList` answers them in the order they were first added.
	type Set<ItemType> = distinct { items: Dictionary<ItemType, {}> }

	namespace Set<ItemType> for Set<ItemType>
		is Equatable where ItemType is Equatable,
		is Printable where ItemType is Printable
	{
		/// Answers a Set of the items of a List.
		///
		/// An item the List holds more than once occurs once, at the place of its first occurrence. Equality is the items' own `is`.
		///
		/// @example
		///   constant guests = Set.of(["Ada", "Grace", "Ada"])
		///
		///   expect guests::length()::is(2)
		///   expect guests::toList()::is(["Ada", "Grace"])
		///
		/// @param _ — the items the Set holds
		/// @returns — the Set of those items.
		static of(_ items: List<ItemType>) -> Set<ItemType>
			where ItemType is Equatable {
			<- Set({ items = Dictionary.of(items, valuedBy (_) { <- {} }) })
		}

		/// Answers the Set with no items.
		///
		/// The item Type comes from where the Set is wanted, as it does for `[]`.
		///
		/// @example
		///   constant none: Set<Integer> = Set.empty()
		///
		///   expect none::isEmpty()
		///
		/// @returns — the empty Set.
		static empty() -> Set<ItemType> {
			<- Set({ items = [=] })
		}

		/// Answers whether the two Sets hold the same items.
		///
		/// The order the items were added in does not matter. Equality is the items' own `is`.
		///
		/// @example
		///   expect Set.of([1, 2])::is(Set.of([2, 1]))
		///   expect Set.of([1, 2])::is(Set.of([1]))::negate()
		///
		/// @param _ — the Set to compare with
		/// @returns — `true` when the two hold the same items.
		is(_ other: Set<ItemType>) -> Boolean where ItemType is Equatable {
			<- @::length()
				::is(other::length())
				::and(@::contains(everyItemOf other))
		}

		/// Answers the Set written as the call that builds it.
		///
		/// The items stand in the order they were first added.
		///
		/// @example
		///   expect Set.of([1, 2])::toString()::is("Set.of([1, 2])")
		///
		/// @returns — the String representation of the Set.
		toString() -> String where ItemType is Printable {
			<- "Set.of({@::toList()})"
		}

		/// Answers whether the Set has no items at all.
		///
		/// @example
		///   constant none: Set<String> = Set.empty()
		///
		///   expect none::isEmpty()
		///   expect Set.of(["Ada"])::isEmpty()::negate()
		///
		/// @returns — `true` for the empty Set.
		isEmpty() -> Boolean {
			<- @.items::isEmpty()
		}

		/// Answers whether the Set has an item, or has an item the check accepts.
		///
		/// @returns — `true` when the Set has an item, or when the check accepts an item.
		overload hasItems {
			/// Answers whether the Set has at least one item.
			///
			/// It is the opposite of `isEmpty`.
			///
			/// @example
			///   expect Set.of(["Ada"])::hasItems()
			///
			/// @returns — `true` when the Set is not empty.
			() -> Boolean {
				<- @::isEmpty()::negate()
			}

			/// Answers whether the check accepts at least one item.
			///
			/// The walk stops at the first accepted item. The empty Set has no item to accept, so it answers `false`.
			///
			/// @example
			///   expect Set.of([1, 2, 3])::hasItems(where (n) { <- n::isEven() })
			///
			/// @param where — the check each item is offered to
			/// @returns — `true` when the check accepts an item.
			(where check: (_: ItemType) -> Boolean) -> Boolean {
				<- @::toList()::hasItems(where check)
			}
		}

		/// Answers whether the check accepts every item.
		///
		/// The walk stops at the first rejected item. The empty Set has no item to reject, so it answers `true`.
		///
		/// @example
		///   expect Set.of([2, 4])::hasOnlyItems(where (n) { <- n::isEven() })
		///   expect Set.of([1, 2])::hasOnlyItems(where (n) { <- n::isEven() })::negate()
		///
		/// @param where — the check each item is offered to
		/// @returns — `true` when the check accepts every item.
		hasOnlyItems(where check: (_: ItemType) -> Boolean) -> Boolean {
			<- @::toList()::hasOnlyItems(where check)
		}

		/// Answers whether the check accepts no item.
		///
		/// It is the opposite of `hasItems(where:)`.
		///
		/// @example
		///   expect Set.of([1, 3])::hasNoItems(where (n) { <- n::isEven() })
		///
		/// @param where — the check each item is offered to
		/// @returns — `true` when the check accepts no item.
		hasNoItems(where check: (_: ItemType) -> Boolean) -> Boolean {
			<- @::hasItems(where check)::negate()
		}

		/// Answers whether the Set holds an item equal to the given one, or holds every item of another Set.
		///
		/// Equality is the items' own `is`.
		///
		/// @returns — `true` when the item occurs, or when every item of the other Set does.
		overload contains {
			/// Answers whether the Set holds an item equal to the given one.
			///
			/// Finding it costs what finding a Dictionary's key costs. Equality is the items' own `is`.
			///
			/// @example
			///   expect Set.of(["Ada", "Grace"])::contains("Grace")
			///   expect Set.of(["Ada", "Grace"])::contains("Alan")::negate()
			///
			/// @param _ — the item to look for
			/// @returns — `true` when the item occurs.
			(_ item: ItemType) -> Boolean where ItemType is Equatable {
				<- @.items::hasKey(item)
			}

			/// Answers whether every item of the given Set occurs in this one.
			///
			/// It is the subset question asked from the larger side. The empty Set has no item to look for, so every Set contains its items. Equality is the items' own `is`.
			///
			/// @example
			///   expect Set.of([1, 2, 3])::contains(everyItemOf Set.of([3, 1]))
			///   expect Set.of([1, 2])::contains(everyItemOf Set.of([2, 4]))::negate()
			///
			/// @param everyItemOf — the Set whose items to look for
			/// @returns — `true` when every item of it occurs.
			(everyItemOf other: Set<ItemType>) -> Boolean
				where ItemType is Equatable {
				constant mine = @

				<- other::hasOnlyItems(where (item) { <- mine::contains(item) })
			}
		}

		/// Answers whether the Set holds no item equal to the given one.
		///
		/// Equality is the items' own `is`.
		///
		/// @example
		///   expect Set.of(["Ada", "Grace"])::doesNotContain("Alan")
		///
		/// @param _ — the item to look for
		/// @returns — `true` when the item does not occur.
		doesNotContain(_ item: ItemType) -> Boolean
			where ItemType is Equatable {
			<- @::contains(item)::negate()
		}

		/// Answers how many items the Set holds.
		///
		/// @example
		///   expect Set.of(["a", "b", "a"])::length()::is(2)
		///
		/// @returns — the number of items.
		length() -> NonNegativeInteger {
			<- @.items::length()
		}

		/// Answers a new Set holding the given item too, or every item of another Set too.
		///
		/// An item the Set already holds keeps its place. Equality is the items' own `is`.
		///
		/// @returns — the Set with the new items.
		overload insert {
			/// Answers a new Set holding the given item too.
			///
			/// An item the Set already holds changes nothing. A new one is added at the end. Equality is the items' own `is`.
			///
			/// @example
			///   constant guests = Set.of(["Ada"])::insert("Grace")::insert("Ada")
			///
			///   expect guests::toList()::is(["Ada", "Grace"])
			///
			/// @param _ — the item to add
			/// @returns — the Set with the item.
			(_ item: ItemType) -> Set<ItemType> where ItemType is Equatable {
				<- Set({ items = @.items::set(item, to {}) })
			}

			/// Answers a new Set holding every item of both.
			///
			/// It is the union. The items only the given Set holds are added at the end, in its order. Equality is the items' own `is`.
			///
			/// @example
			///   constant both = Set.of([1, 2])::insert(contentsOf Set.of([2, 3]))
			///
			///   expect both::toList()::is([1, 2, 3])
			///
			/// @param contentsOf — the Set whose items to add
			/// @returns — the Set of the items of both.
			(contentsOf other: Set<ItemType>) -> Set<ItemType>
				where ItemType is Equatable {
				<- Set({ items = @.items::merge(with other.items) })
			}
		}

		/// Answers a new Set without the given item.
		///
		/// An item the Set does not hold changes nothing. Equality is the items' own `is`.
		///
		/// @example
		///   expect Set.of([1, 2, 3])::remove(2)::is(Set.of([1, 3]))
		///   expect Set.of([1])::remove(5)::is(Set.of([1]))
		///
		/// @param _ — the item to remove
		/// @returns — the Set without that item.
		remove(_ item: ItemType) -> Set<ItemType> where ItemType is Equatable {
			<- Set({ items = @.items::remove(at item) })
		}

		/// Answers a new Set without every item the check accepts, or without every item another Set holds.
		///
		/// The items left keep their order.
		///
		/// @returns — the Set of remaining items.
		overload removeEvery {
			/// Answers a new Set without every item the check accepts.
			///
			/// @example
			///   constant odds = Set.of([1, 2, 3, 4])::removeEvery(where (n) { <- n::isEven() })
			///
			///   expect odds::is(Set.of([1, 3]))
			///
			/// @param where — the check each item is offered to
			/// @returns — the Set of the items the check rejects.
			(where check: (_: ItemType) -> Boolean) -> Set<ItemType> {
				<- @::everyItem(where (item) { <- check(item)::negate() })
			}

			/// Answers a new Set without any item the given Set holds.
			///
			/// It is the difference. An item of the given Set that this one does not hold changes nothing. Equality is the items' own `is`.
			///
			/// @example
			///   expect Set.of([1, 2, 3])::removeEvery(contentsOf Set.of([2, 5]))::is(Set.of([1, 3]))
			///
			/// @param contentsOf — the Set whose items to remove
			/// @returns — the Set of remaining items.
			(contentsOf other: Set<ItemType>) -> Set<ItemType>
				where ItemType is Equatable {
				<- @::removeEvery(where (item) { <- other::contains(item) })
			}
		}

		/// Answers a new Set of every item the check accepts, or of every item another Set holds too.
		///
		/// The kept items keep their order.
		///
		/// @returns — the Set of kept items.
		overload everyItem {
			/// Answers a new Set of every item the check accepts.
			///
			/// @example
			///   constant evens = Set.of([1, 2, 3, 4])::everyItem(where (n) { <- n::isEven() })
			///
			///   expect evens::is(Set.of([2, 4]))
			///
			/// @param where — the check each item is offered to
			/// @returns — the Set of accepted items.
			(where check: (_: ItemType) -> Boolean) -> Set<ItemType> {
				<- Set({
					items = @.items::everyEntry(where ({ key }) {
						<- check(key)
					}),
				})
			}

			/// Answers a new Set of every item the given Set holds too.
			///
			/// It is the intersection. The kept items keep the order they had here. Equality is the items' own `is`.
			///
			/// @example
			///   expect Set.of([3, 1, 2])::everyItem(alsoIn Set.of([2, 3]))::toList()::is([3, 2])
			///
			/// @param alsoIn — the Set whose items to keep
			/// @returns — the Set of items both Sets hold.
			(alsoIn other: Set<ItemType>) -> Set<ItemType>
				where ItemType is Equatable {
				<- @::everyItem(where (item) { <- other::contains(item) })
			}
		}

		/// Answers a new Set of what the transform answers for each item.
		///
		/// Two items the transform answers equal values for occur once, at the place of the first. Equality is the answers' own `is`.
		///
		/// @example
		///   constant lengths = Set.of(["Ada", "Bob", "Grace"])::map((name) { <- name::length() })
		///
		///   expect lengths::toList()::is([3, 5])
		///
		/// @param _ — the transform each item is handed to
		/// @returns — the Set of transformed items.
		map<Other is Equatable>(
			_ transform: (_: ItemType) -> Other,
		) -> Set<Other> {
			<- Set.of(@::toList()::map(transform))
		}

		/// Answers the items as a List, in the order they were first added.
		///
		/// @example
		///   expect Set.of([3, 1, 3, 2])::toList()::is([3, 1, 2])
		///
		/// @returns — the List of the items.
		toList() -> List<ItemType> {
			<- @.items::keys()
		}
	}
}

export {
	opaque Set
}
