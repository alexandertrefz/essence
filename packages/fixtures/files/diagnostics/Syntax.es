// This file does not compile — on purpose.
//
// It ends in the middle of a block, so that the Parser's report can be read
// end to end in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/Syntax.es
//
// Keep it broken. If a change makes this compile, the Diagnostic it was
// showcasing no longer has a home.

implementation {
	// syntax-error — the arrow says what was expected, the message what was
	// found instead.
	constant answer 42

	// redundant-pattern-binder — inside an arm '@' is the scrutinee narrowed to
	// what the Matcher established, which is what this would name a second
	// time. Reported and then dropped, so the arm still parses.
	constant point: { x: Integer, y: Integer } | { key: String } = { x = 1, y = 2 }

	constant read = match point -> Integer {
		case { x, y } as whole { <- x }
		case _                 { <- 0 }
	}

	// pattern-without-body — a Protocol requirement says what a call looks like
	// and nothing about how it is carried out, so a Pattern there would name
	// parts for nobody to read.
	protocol Measurable {
		area(of { width, height }: { width: Integer, height: Integer }) -> Integer
	}

	// comment-in-hole — a Comment runs to the end of its line, which inside a
	// hole would swallow the '}' that closes the hole and the '"' that closes
	// the String. It is read as ending at the '}' instead, so the String and
	// everything after it still lex.
	constant labelled = "answer: { 42 // the answer }"

	// mixed-rational-literal — a fraction and a decimal are two spellings of one
	// Rational, so a Literal written both ways says the same thing twice and
	// leaves it to the reader which digits belong to which.
	constant mixed = 1.5/2

	// partial-decimal-literal — a decimal joins an Integer, a '.' and the digits
	// behind it, all three written flush, and neither half of that stands for a
	// Rational on its own.
	constant half = .5

	// nesting-too-deep — the Parser reads nesting by recursion, so past 1024
	// levels it refuses with a report where the bare recursion would overflow
	// the call stack. The line below nests 1100 Lists deep.
	constant deep = [[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]

	// reserved-parameter-label — both asynchrony Keywords open an Expression
	// exactly where a label stands, so 'compute(start 1)' is a 'start' of '1' and
	// no call could pass this Parameter by name. The label is dropped and the
	// Parameter keeps its name, so the Declaration still parses.
	function compute(start value: Integer) -> Integer {
		<- value
	}

	// unclosed-block — the end of the input is where it is noticed, the '{'
	// is where the mistake is.
	function greet(_ name: String) -> String {
		<- name
