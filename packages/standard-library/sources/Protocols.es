import {
	from "./Boolean.es" { Boolean }
}

declarations {

	// The core Protocols every conforming builtin Namespace fulfills. `Self`
	// stands for the conforming Namespace's target Type.

	/// Anything that can be compared for equality.
	protocol Equatable {
		/// Answers whether both values are equal.
		///
		/// @example
		///   expect "Ada"::is("Ada")
		///   expect [1, 2]::is([2, 1])::negate()
		///
		/// @param _ — the value to compare with
		/// @returns — `true` when the values are equal.
		is(_ other: Self) -> Boolean

		// Provided, so a conformer writes `is` alone and answers both. The
		// body is read as well as run. Written as `is` negated, `isNot` is
		// that leaf, so the `else` of `if n::isNot(0)` proves `@::is(0)`.
		// The conformer that answered gives the leaf its Namespace. Reaching `Boolean::negate` imports `Boolean.es`,
		// which imports this file back; see DEVELOPMENT.md, The shape of the
		// graph is frozen.

		/// Answers whether the values differ.
		///
		/// @example
		///   expect "Ada"::isNot("Grace")
		///   expect 3::isNot(3)::negate()
		///
		/// @param _ — the value to compare with
		/// @returns — `true` when the values differ.
		isNot(_ other: Self) -> Boolean {
			<- @::is(other)::negate()
		}
	}

	/// Anything that can represent itself as a String.
	protocol Printable {
		/// Answers the value as a String.
		///
		/// @example
		///   expect 42::toString()::is("42")
		///   expect [1, 2]::toString()::is("[1, 2]")
		///
		/// @returns — the String representation of the value.
		toString() -> String
	}
}

export {
	Equatable
	Printable
}
