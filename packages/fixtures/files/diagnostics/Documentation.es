// Every Diagnostic in this file is a Warning: the Program compiles, and what
// is wrong is the description rather than the code it describes.

implementation {
	/// Greets a subject.
	///
	/// @param subject who to greet
	/// @returns the finished greeting
	function greet(subject: String) -> String {
		<- "Hello, "::append(subject)
	}

	/// Joins two Strings.
	///
	/// @param lft — the text to put first
	/// @param right — the text to put after it
	/// @returns — the two joined together
	function join(left: String, right: String) -> String {
		<- left::append(right)
	}

	/// The subject greeted when none is given.
	///
	/// @param subject — who to greet
	constant defaultSubject = "World"

	/// Shouts a String.
	///
	/// @param _ — the text to shout
	/// @param loudly — how loud to shout it
	/// @returns — the shouted text
	function shout(_ text: String) -> String {
		<- text::append("!!!")
	}

	/// Puts two Strings side by side.
	///
	/// @param _ — the text to put first
	/// @returns — the two, side by side
	function pair(_ first: String, and second: String) -> String {
		<- first::append(second)
	}

	Terminal.inspect(greet(subject defaultSubject))
	Terminal.inspect(join(left "Hello, ", right "Essence!"))
	Terminal.inspect(shout("Hello"))
	Terminal.inspect(pair("Hello, ", and "Essence!"))
}
