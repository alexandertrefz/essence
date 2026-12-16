import {
	from "./Boolean.es" { Boolean }
	from "./Dictionary.es" { Dictionary }
	from "./Integer.es" { Integer }
	from "./List.es" {
		List
		NonEmptyList
	}
	from "./Number.es" { Number }
	from "./Optional.es" { Optional }
	from "./Protocols.es" {
		Equatable
		Printable
	}
	from "./Rational.es" { Rational }
	from "./Result.es" { Result }
	from "./String.es" { String }
}

declarations {

	// JSON is read in two steps. `Json.parse` reads the text into a tree,
	// and a Decoder reads a value of the Program's own out of the tree. A
	// Decoder is a value, so it is built once, from small ones, and run on
	// many texts.
	//
	// The scanner is exact: an integer text reads as an Integer of any size,
	// and a decimal text as the exact Rational. Nothing passes through a
	// double, so `0.1` stays one tenth.

	/// A JSON value, read as a tree.
	///
	/// The Case `#Number` holds an Integer for a whole number and a Rational otherwise, so `2.50` and `5e-1` read exactly. The members of `#Object` keep the order the text wrote them in.
	choice Json {
		Null,
		Boolean { value: Boolean },
		Number { value: Number },
		Text { value: String },
		Array { items: List<Json> },
		Object { members: Dictionary<String, Json> },
	}

	// The scanner keeps no recursion, so a deeply nested text can not
	// overflow the stack. `toString` walks the tree the same way.
	namespace Json for Json is Equatable, is Printable {
		/// Reads a JSON text into a tree.
		///
		/// The text holds exactly one value, with whitespace around it allowed. A member written twice in one object keeps the later value, at the place of the first. A text that is not JSON fails with `#Malformed`, which says where the reading stopped.
		///
		/// @example
		///   constant parsed = Json.parse("\{\"tea\": [1, 2.5, null]}")
		///   constant items: List<Json> = [
		///   	#Number({ value = 1 }),
		///   	#Number({ value = 5/2 }),
		///   	#Null,
		///   ]
		///
		///   expect parsed::is(#Value(#Object({ members = ["tea" = #Array({ items })] })))
		///   expect Json.parse("[1,")::hasFailed()
		///
		/// @param _ — the JSON text to read
		/// @returns — the tree the text writes, or why it is not JSON.
		static parse(_ text: String) -> Result<Json, JsonFailure>

		/// Answers the value as compact JSON text.
		///
		/// A Rational with a finite decimal expansion is written exactly. Any other is rounded after 80 fractional digits, since JSON has no fractions.
		///
		/// @example
		///   constant tree = Json.parse("\{ \"tea\": [1, 2.5, true] }")
		///
		///   expect tree::map((json) { <- json::toString() })::is("\{\"tea\":[1,2.5,true]}")
		///
		/// @returns — the JSON text of the value.
		toString() -> String
	}

	/// Why a JSON text could not be read, or why a Decoder refused what it read.
	///
	/// The Case `#Malformed` is a text that is not JSON, at the line and column where the reading stopped. The other Cases come from a Decoder and name the `path` where it refused: member names joined by `.`, with `[2]` for an item. The path of the whole value is empty.
	///
	/// The Case `#Mismatch` read a value of another shape than it expected. The Case `#Refused` read the right shape, but a `keep` or an `attempt` turned it down. The Case `#NoneMatched` holds what each candidate of a `Decoder.oneOf` refused.
	choice JsonFailure {
		Malformed { line: Integer, column: Integer, message: String },
		Mismatch { path: String, expected: String, found: String },
		Refused { path: String, expected: String },
		NoneMatched { path: String, failures: List<JsonFailure> },
	}

	// Printing is written, for the reason `FileFailure`'s is: a derived
	// rendering prints the Case name alone.
	namespace JsonFailure for JsonFailure is Equatable, is Printable {
		/// Answers the failure as a String, written as the Case name and its payload.
		///
		/// Each String in the payload is quoted, as a String payload is quoted inside any structure. The `#` sigil is left out, as `Result` prints `Failure`.
		///
		/// @example
		///   constant failure = Decoder.Text::member(at "name")::decode("\{\"name\": 3}")
		///
		///   expect failure::reason()::map((reason) { <- reason::toString() })::is(
		///   	"Mismatch(\{ path = \"name\", expected = \"a string\", found = \"3\" })",
		///   )
		///
		/// @returns — the rendering of the Case and what it carries.
		toString() -> String
	}

	// A Decoder holds one Function, from a tree and the path to it to a
	// Result. The `absent` of a refusal says nothing was there to read: a
	// missing member or item, or `null`. `optional` and `or` turn only
	// that refusal into a value. Every entry is native, so the helpers the
	// entries share stay out of the surface.

	/// A way to read a value of Type `Value` out of JSON.
	///
	/// A Decoder is built from the leaves, such as `Decoder.Text`, and the entries that place and reshape them. Building one reads nothing. `decode` runs it on a text.
	type Decoder<Value> = distinct {
		run: (
			_: Json,
			_: String,
		) -> Result<Value, { failure: JsonFailure, absent: Boolean }>,
	}

	namespace Decoder<Value> for Decoder<Value> {
		/// The Decoder of a JSON string.
		///
		/// @example
		///   expect Decoder.Text::decode("\"Ada\"")::is("Ada")
		///   expect Decoder.Text::decode("3")::hasFailed()
		static Text: Decoder<String>

		/// The Decoder of a whole JSON number.
		///
		/// A number with a fraction is refused, and `2.0` is whole. The Integer is exact at any size.
		///
		/// @example
		///   expect Decoder.Integer::decode("12345678901234567890")::is(12345678901234567890)
		///   expect Decoder.Integer::decode("2.5")::hasFailed()
		static Integer: Decoder<Integer>

		/// The Decoder of any JSON number, as a Rational.
		///
		/// The number is read exactly, so `0.1` is one tenth.
		///
		/// @example
		///   expect Decoder.Rational::decode("0.1")::is(1/10)
		///   expect Decoder.Rational::decode("3")::is(3/1)
		static Rational: Decoder<Rational>

		/// The Decoder of any JSON number, as an Integer where it is whole and a Rational otherwise.
		///
		/// @example
		///   expect Decoder.Number::decode("3")::is(3)
		///   expect Decoder.Number::decode("2.5")::is(5/2)
		static Number: Decoder<Number>

		/// The Decoder of a JSON `true` or `false`.
		///
		/// @example
		///   expect Decoder.Boolean::decode("true")::is(true)
		///   expect Decoder.Boolean::decode("\"yes\"")::hasFailed()
		static Boolean: Decoder<Boolean>

		/// The Decoder of a JSON `null`, which it answers as `{}`.
		///
		/// @example
		///   expect Decoder.Null::decode("null")::is({})
		///   expect Decoder.Null::decode("0")::hasFailed()
		static Null: Decoder<{}>

		/// The Decoder that answers the value as it was read, as a tree.
		///
		/// It never fails. It keeps a part of a document whose shape no Type of the Program's own describes.
		///
		/// @example
		///   expect Decoder.Raw::decode("[null]")::is(#Array({ items = [#Null] }))
		static Raw: Decoder<Json>

		/// Answers a Decoder of a JSON array whose every item the given Decoder reads.
		///
		/// The first item the Decoder refuses is the failure, at that item's path.
		///
		/// @example
		///   constant numbers = Decoder.list(of Decoder.Integer)
		///
		///   expect numbers::decode("[1, 2, 3]")::is([1, 2, 3])
		///   expect numbers::decode("[1, \"two\"]")::hasFailed()
		///
		/// @param of — the Decoder of each item
		/// @returns — a Decoder of the List of the items.
		static list(of item: Decoder<Value>) -> Decoder<List<Value>>

		/// Answers a Decoder of a JSON object whose every member the given Decoder reads.
		///
		/// The keys keep the order the text wrote them in. The first member the Decoder refuses is the failure, at that member's path.
		///
		/// @example
		///   constant stock = Decoder.dictionary(of Decoder.Integer)
		///
		///   expect stock::decode("\{\"tea\": 2, \"jam\": 1}")::is(["tea" = 2, "jam" = 1])
		///
		/// @param of — the Decoder of each member's value
		/// @returns — a Decoder of the Dictionary from each member's name to its value.
		static dictionary(
			of value: Decoder<Value>,
		) -> Decoder<Dictionary<String, Value>>

		/// Answers a Decoder that tries each Decoder in turn and answers with the first that reads the value.
		///
		/// Where every candidate refuses, the failure is `#NoneMatched` with each refusal in order.
		///
		/// @example
		///   constant count = Decoder.oneOf([
		///   	Decoder.Integer,
		///   	Decoder.Text::attempt((text) { <- Integer.parse(text) }, expecting "a count"),
		///   ])
		///
		///   expect count::decode("3")::is(3)
		///   expect count::decode("\"4\"")::is(4)
		///   expect count::decode("true")::hasFailed()
		///
		/// @param _ — the Decoders to try, in order
		/// @returns — a Decoder of the first value one of them reads.
		static oneOf(
			_ candidates: NonEmptyList<Decoder<Value>>,
		) -> Decoder<Value>

		/// Answers a Decoder that reads nothing and answers the given value.
		///
		/// It starts an `andThen` that picks a value without reading one.
		///
		/// @example
		///   expect Decoder.of(7)::decode("\"anything\"")::is(7)
		///
		/// @param _ — the value to answer
		/// @returns — a Decoder that always answers the value.
		static of(_ value: Value) -> Decoder<Value>

		/// Answers a Decoder that runs several Decoders on the same value and builds one value from their answers.
		///
		/// Two through eight Decoders can be combined. The Decoders run in the order they are written, and the first that fails is the failure.
		///
		/// @returns — a Decoder of the value it builds.
		overload static combine {
			/// Answers a Decoder that runs two Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	into (a, b) { <- a::add(b) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2}")::is(3)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				into build: (_: First, _: Second) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs three Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	into (a, b, c) { <- a::add(b)::add(c) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3}")::is(6)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				into build: (_: First, _: Second, _: Third) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs four Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	Decoder.Integer::member(at "d"),
			///   	into (a, b, c, d) { <- a::add(b)::add(c)::add(d) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3, \"d\": 4}")::is(10)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param _ — the fourth Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third, Fourth>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				_ fourth: Decoder<Fourth>,
				into build: (_: First, _: Second, _: Third, _: Fourth) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs five Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	Decoder.Integer::member(at "d"),
			///   	Decoder.Integer::member(at "e"),
			///   	into (a, b, c, d, e) { <- a::add(b)::add(c)::add(d)::add(e) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3, \"d\": 4, \"e\": 5}")::is(15)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param _ — the fourth Decoder
			/// @param _ — the fifth Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third, Fourth, Fifth>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				_ fourth: Decoder<Fourth>,
				_ fifth: Decoder<Fifth>,
				into build: (
					_: First,
					_: Second,
					_: Third,
					_: Fourth,
					_: Fifth,
				) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs six Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	Decoder.Integer::member(at "d"),
			///   	Decoder.Integer::member(at "e"),
			///   	Decoder.Integer::member(at "f"),
			///   	into (a, b, c, d, e, f) { <- a::add(b)::add(c)::add(d)::add(e)::add(f) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3, \"d\": 4, \"e\": 5, \"f\": 6}")::is(21)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param _ — the fourth Decoder
			/// @param _ — the fifth Decoder
			/// @param _ — the sixth Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third, Fourth, Fifth, Sixth>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				_ fourth: Decoder<Fourth>,
				_ fifth: Decoder<Fifth>,
				_ sixth: Decoder<Sixth>,
				into build: (
					_: First,
					_: Second,
					_: Third,
					_: Fourth,
					_: Fifth,
					_: Sixth,
				) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs seven Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	Decoder.Integer::member(at "d"),
			///   	Decoder.Integer::member(at "e"),
			///   	Decoder.Integer::member(at "f"),
			///   	Decoder.Integer::member(at "g"),
			///   	into (a, b, c, d, e, f, g) { <- a::add(b)::add(c)::add(d)::add(e)::add(f)::add(g) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3, \"d\": 4, \"e\": 5, \"f\": 6, \"g\": 7}")::is(28)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param _ — the fourth Decoder
			/// @param _ — the fifth Decoder
			/// @param _ — the sixth Decoder
			/// @param _ — the seventh Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third, Fourth, Fifth, Sixth, Seventh>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				_ fourth: Decoder<Fourth>,
				_ fifth: Decoder<Fifth>,
				_ sixth: Decoder<Sixth>,
				_ seventh: Decoder<Seventh>,
				into build: (
					_: First,
					_: Second,
					_: Third,
					_: Fourth,
					_: Fifth,
					_: Sixth,
					_: Seventh,
				) -> Value,
			) -> Decoder<Value>

			/// Answers a Decoder that runs eight Decoders on the same value and builds one value from their answers.
			///
			/// The Decoders run in the order they are written, and the first that fails is the failure.
			///
			/// @example
			///   constant sum = Decoder.combine(
			///   	Decoder.Integer::member(at "a"),
			///   	Decoder.Integer::member(at "b"),
			///   	Decoder.Integer::member(at "c"),
			///   	Decoder.Integer::member(at "d"),
			///   	Decoder.Integer::member(at "e"),
			///   	Decoder.Integer::member(at "f"),
			///   	Decoder.Integer::member(at "g"),
			///   	Decoder.Integer::member(at "h"),
			///   	into (a, b, c, d, e, f, g, h) { <- a::add(b)::add(c)::add(d)::add(e)::add(f)::add(g)::add(h) },
			///   )
			///
			///   expect sum::decode("\{\"a\": 1, \"b\": 2, \"c\": 3, \"d\": 4, \"e\": 5, \"f\": 6, \"g\": 7, \"h\": 8}")::is(36)
			///
			/// @param _ — the first Decoder
			/// @param _ — the second Decoder
			/// @param _ — the third Decoder
			/// @param _ — the fourth Decoder
			/// @param _ — the fifth Decoder
			/// @param _ — the sixth Decoder
			/// @param _ — the seventh Decoder
			/// @param _ — the eighth Decoder
			/// @param into — the Function that builds the value from the answers
			/// @returns — a Decoder of the value it builds.
			<First, Second, Third, Fourth, Fifth, Sixth, Seventh, Eighth>(
				_ first: Decoder<First>,
				_ second: Decoder<Second>,
				_ third: Decoder<Third>,
				_ fourth: Decoder<Fourth>,
				_ fifth: Decoder<Fifth>,
				_ sixth: Decoder<Sixth>,
				_ seventh: Decoder<Seventh>,
				_ eighth: Decoder<Eighth>,
				into build: (
					_: First,
					_: Second,
					_: Third,
					_: Fourth,
					_: Fifth,
					_: Sixth,
					_: Seventh,
					_: Eighth,
				) -> Value,
			) -> Decoder<Value>
		}

		/// Answers a Decoder that reads the item at the given index of a JSON array.
		///
		/// The first item is at index 0. An index past the end, or below 0, counts as absent, which `optional` and `or` turn into a value.
		///
		/// @example
		///   constant second = Decoder.Integer::item(at 1)
		///
		///   expect second::decode("[10, 20, 30]")::is(20)
		///   expect second::decode("[10]")::hasFailed()
		///
		/// @param at — the index of the item
		/// @returns — a Decoder of the item at that index.
		item(at index: Integer) -> Decoder<Value>

		/// Answers a Decoder that reads the value at a member of a JSON object, or at a path of members.
		///
		/// A missing member counts as absent, which `optional` and `or` turn into a value.
		///
		/// @returns — a Decoder of the value at that member.
		overload member {
			/// Answers a Decoder that reads the value of the named member of a JSON object.
			///
			/// A missing member counts as absent, which `optional` and `or` turn into a value. A chained `member` reads the outer member last: `Decoder.Text::member(at "a")::member(at "b")` reads `{"b": {"a": …}}`.
			///
			/// @example
			///   constant name = Decoder.Text::member(at "name")
			///
			///   expect name::decode("\{\"name\": \"Ada\", \"age\": 36}")::is("Ada")
			///   expect name::decode("\{}")::hasFailed()
			///
			/// @param at — the name of the member
			/// @returns — a Decoder of the value at that member.
			(at key: String) -> Decoder<Value>

			/// Answers a Decoder that reads the value at a path of members, the outermost first.
			///
			/// The empty path reads the value itself.
			///
			/// @example
			///   constant login = Decoder.Text::member(at ["owner", "login"])
			///
			///   expect login::decode("\{\"owner\": \{\"login\": \"ada\"}}")::is("ada")
			///
			/// @param at — the names of the members, the outermost first
			/// @returns — a Decoder of the value at the end of the path.
			(at path: List<String>) -> Decoder<Value>
		}

		/// Answers a Decoder that transforms each value this one reads.
		///
		/// @example
		///   constant shouted = Decoder.Text::map((text) { <- text::uppercase() })
		///
		///   expect shouted::decode("\"tea\"")::is("TEA")
		///
		/// @param _ — the transform to run on the value
		/// @returns — a Decoder of the transformed value.
		map<Other>(_ transform: (_: Value) -> Other) -> Decoder<Other>

		/// Answers a Decoder that runs a transform which can turn the value down.
		///
		/// It lifts a parse that answers an Optional, such as `Integer.parse`, into a Decoder. An empty answer refuses with `#Refused`, at the path, with the given description.
		///
		/// @example
		///   constant count = Decoder.Text::attempt((text) { <- Integer.parse(text) }, expecting "a count")
		///
		///   expect count::decode("\"12\"")::is(12)
		///   expect count::decode("\"twelve\"")::hasFailed()
		///
		/// @param _ — the transform to run on the value
		/// @param expecting — what the value was expected to be, for the failure
		/// @returns — a Decoder of the transformed value.
		attempt<Other>(
			_ transform: (_: Value) -> Optional<Other>,
			expecting description: String,
		) -> Decoder<Other>

		/// Answers a Decoder that refuses a value the check turns down.
		///
		/// A refusal is `#Refused`, at the path, with the given description.
		///
		/// @example
		///   constant port = Decoder.Integer::keep(
		///   	where (number) { <- number::isBetween(1, and 65535) },
		///   	expecting "a port",
		///   )
		///
		///   expect port::decode("8080")::is(8080)
		///   expect port::decode("99999")::hasFailed()
		///
		/// @param where — the check each value is offered to
		/// @param expecting — what the value was expected to be, for the failure
		/// @returns — a Decoder of the values the check accepts.
		keep(
			where check: (_: Value) -> Boolean,
			expecting description: String,
		) -> Decoder<Value>

		/// Answers a Decoder that reads a value, then runs the Decoder the Function picks for it on the same JSON.
		///
		/// It reads a version or a kind first and picks the Decoder of the rest from it.
		///
		/// @example
		///   constant shape = Decoder.Text::member(at "kind")::andThen((kind) {
		///   	if kind::is("square") {
		///   		<- Decoder.Integer::member(at "side")::map((side) { <- side::multiply(with side) })
		///   	} else {
		///   		<- Decoder.Integer::member(at "area")
		///   	}
		///   })
		///
		///   expect shape::decode("\{\"kind\": \"square\", \"side\": 3}")::is(9)
		///   expect shape::decode("\{\"kind\": \"blob\", \"area\": 5}")::is(5)
		///
		/// @param _ — the Function that picks the next Decoder
		/// @returns — a Decoder of what the picked Decoder reads.
		andThen<Other>(_ decide: (_: Value) -> Decoder<Other>) -> Decoder<Other>

		/// Answers a Decoder that reads an absent value as the empty Optional.
		///
		/// Absent is a missing member or item, or `null`. A value of the wrong shape still fails.
		///
		/// @example
		///   constant email = Decoder.Text::member(at "email")::optional()
		///
		///   expect email::decode("\{}")::is(#Empty)
		///   expect email::decode("\{\"email\": null}")::is(#Empty)
		///   expect email::decode("\{\"email\": \"a@b.c\"}")::is(#Value("a@b.c"))
		///   expect email::decode("\{\"email\": 3}")::hasFailed()
		///
		/// @returns — a Decoder of the value in an Optional.
		optional() -> Decoder<Optional<Value>>

		/// Answers a Decoder that reads an absent value as the given one.
		///
		/// Absent is a missing member or item, or `null`. A value of the wrong shape still fails, so a default never hides a mistake.
		///
		/// @example
		///   constant port = Decoder.Integer::member(at "port")::or(defaultingTo 3000)
		///
		///   expect port::decode("\{}")::is(3000)
		///   expect port::decode("\{\"port\": 8080}")::is(8080)
		///   expect port::decode("\{\"port\": \"high\"}")::hasFailed()
		///
		/// @param defaultingTo — the value to answer where nothing was there
		/// @returns — a Decoder of the value, or the fallback in its place.
		or(defaultingTo fallback: Value) -> Decoder<Value>

		/// Answers the value the Decoder reads out of a JSON text or a tree.
		///
		/// @returns — the value, or why it could not be read.
		overload decode {
			/// Answers the value the Decoder reads out of a JSON text.
			///
			/// A text that is not JSON fails with `#Malformed`. A refusal fails with the Case that names its path.
			///
			/// @example
			///   expect Decoder.Integer::decode("42")::is(42)
			///   expect Decoder.Integer::decode("forty")::hasFailed()
			///
			/// @param _ — the JSON text to read
			/// @returns — the value, or why it could not be read.
			(_ text: String) -> Result<Value, JsonFailure>

			/// Answers the value the Decoder reads out of a tree `Json.parse` answered.
			///
			/// @example
			///   constant tree: Json = #Array({ items = [#Boolean({ value = true })] })
			///
			///   expect Decoder.Boolean::item(at 0)::decode(tree)::is(true)
			///
			/// @param _ — the tree to read
			/// @returns — the value, or why it could not be read.
			(_ json: Json) -> Result<Value, JsonFailure>
		}
	}
}

export {
	opaque Decoder
	Json
	JsonFailure
}
