import {
	from host { terminal }
}

implementation {

	// A Choice declares the shapes a value can take — here, everything the keys
	// of a pocket calculator can ask for. Each Case carries a Record of its own
	// fields, and a Case with nothing to carry, like `ClearAll`, carries none.

	choice Operation {
		Add { left: Integer, right: Integer },
		Subtract { left: Integer, right: Integer },
		Multiply { left: Integer, right: Integer },
		Divide { left: Integer, right: Integer },
		SquareRoot { number: Integer },
		ClearAll,
	}

	// A Case Matcher's binder may be a Pattern, which takes the payload apart
	// into the fields the arm actually uses — so an arm reads its Case's own
	// names rather than reaching through `@` for each of them.
	//
	// `divide` and `squareRoot` are already fallible, so their arms hand their
	// Optional straight on; the total ones wrap what they computed.
	function evaluated(_ operation: Operation) -> Optional<Number> {
		<- match operation -> Optional<Number> {
			case #Add({ left, right })      { <- #Value(left::add(right)) }
			case #Subtract({ left, right }) { <- #Value(left::subtract(right)) }
			case #Multiply({ left, right }) {
				<- #Value(left::multiply(with right))
			}
			case #Divide({ left, right }) { <- left::divide(by right) }
			case #SquareRoot({ number })  { <- number::squareRoot() }
			case #ClearAll                { <- #Empty }
		}
	}

	// Each key, as a person would write it down.
	function spelled(_ operation: Operation) -> String {
		<- match operation -> String {
			case #Add({ left, right })      { <- "{left} + {right}" }
			case #Subtract({ left, right }) { <- "{left} - {right}" }
			case #Multiply({ left, right }) { <- "{left} × {right}" }
			case #Divide({ left, right })   { <- "{left} ÷ {right}" }
			case #SquareRoot({ number })    { <- "√{number}" }
			case #ClearAll                  { <- "AC" }
		}
	}

	// A tape of key presses. The annotation types the List, so every bare
	// `#Case` resolves against `Operation` without a prefix.
	constant tape: List<Operation> = [
		#Add({ left = 7, right = 5 }),
		#Multiply({ left = 6, right = 7 }),
		#Divide({ left = 1, right = 3 }),
		#Divide({ left = 1, right = 0 }),
		#SquareRoot({ number = 9 }),
		#SquareRoot({ number = 2 }),
		#ClearAll,
	]

	// One line per press. A payload-less Case compares with `is`, so clearing
	// is told apart without a Match — and a failed computation is not an error,
	// just an `#Empty` the tape prints as such.
	tape::map((operation) {
		if operation::is(#ClearAll) {
			<- terminal::print("AC — cleared")
		}

		<- terminal::print(
			"{spelled(operation)} = {match evaluated(operation) -> String {
				case #Value(result) { <- result::toString() }
				case #Empty         { <- "nothing" }
			}}",
		)
	})

	// Another Choice may declare a Case of the same name — context picks the
	// Choice, so even the shared names never need a prefix.
	choice EditorCommand {
		Undo,
		Redo,
		ClearAll,
	}

	constant command: EditorCommand = #Undo

	Terminal.inspect(command::isNot(#ClearAll)) // true — EditorCommand's own ClearAll

	// A payload shape may carry a `= { … }` the construction is filled out of,
	// so a Case with a near-constant member is written without it. What may be
	// written there is a literal and nothing else — a payload default is spliced
	// into every construction of its Case, and one of those may stand in a
	// Module that never named the Choice.
	choice Entry {
		Typed { text: String, repeats: Integer } = { repeats = 1 },
		Held { key: String, seconds: Integer, silent: Boolean } = {
			seconds = 1,
			silent = false,
		},
	}

	// The members the default fills in may be left out of the payload; every
	// other one is written as it always was. A Case that fills every member in
	// is still constructed with a payload — a bare `#Case` is a unit Case's
	// spelling and stays one.
	constant entries: List<Entry> = [
		#Typed({ text = "a" }),
		#Typed({ text = "b", repeats = 3 }),
		#Held({ key = "shift" }),
		#Held({ key = "escape", seconds = 2, silent = true }),
	]

	entries::map((entry) { <- terminal::print(Terminal.describe(entry)) })
}
