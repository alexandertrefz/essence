// This file does not compile — on purpose.
//
// Every statement below triggers a different Diagnostic, so that the
// Compiler's error output can be read end to end in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/Dispatch.es
//
// Keep it broken. If a change makes one of these compile, the Diagnostic it
// was showcasing no longer has a home.

implementation {
	// unknown-method — with a near miss offered from the same Namespaces. A
	// written value proves what it can about itself, so the receiver is named
	// as the refinement it proved and the Note names the Namespace that
	// answers for it.
	constant length = "essence"::lenght()

	// unknown-method again, on a receiver several Namespaces answer for — the
	// Note names every one that was searched, not just the first. A written `1`
	// is neither zero nor negative, so the refined Namespaces are searched too.
	constant magnitude = 1::lenght()

	// no-matching-overload — the Argument refused, and every candidate listed.
	constant piece = "essence"::prepend(1)

	// unknown-method, on a Record: the library's `Record` Namespace is searched.
	constant nowhere = { x = 1 }::describe()

	// unknown-name — the closest name in Scope is offered.
	constant name  = "essence"
	constant shout = nmae

	// unknown-member — the members the Record does have are listed.
	constant point = { x = 1, y = 2 }
	constant depth = point.z

	// no-matching-overload again, for a Union-typed Argument that dispatches
	// by member. The pair of members no overload takes is named, with what the
	// receiver's member does take.
	constant left: Integer | String  = 1
	constant right: Integer | String = "one"
	constant ordered = left::isLessThan(right)

	// too-many-dispatch-cases — no overload takes the Union whole, and four of
	// them would be tried in 81 combinations of its members.
	namespace Spread for Boolean {
		spread(
			_ a: Integer,
			_ b: Integer,
			_ c: Integer,
			_ d: Integer,
		) -> Integer {
			<- a
		}
	}

	constant n: Integer | Rational | String = 1
	constant spread = true::spread(n, n, n, n)
}
