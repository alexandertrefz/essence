// This file does not compile — on purpose.
//
// A recursive Type is refused only where it has no finite reading, and every
// such shape is below, so that the Compiler's error output for them can be read
// end to end in one run:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/RecursiveTypes.es
//
// What is being showcased as much as the Diagnostics is what is NOT reported:
// `Tree` is the recursion the language accepts, and a refused name stays
// declared, so `Alongside` below — which names one of them without being part
// of any cycle — says nothing, and neither does the Constant under it.
//
// Keep it broken. If a change makes one of these compile, the Diagnostic it was
// showcasing no longer has a home.

implementation {
	// Silent: a Choice that names itself in a payload, with a Case that ends
	// the recursion.
	choice Tree {
		Leaf,
		Node { left: Tree, right: Tree },
	}

	// uninhabited-recursive-type — every value would hold another one, so none
	// can be built.
	type Node = { value: Integer, next: Node }

	// uninhabited-recursive-type — a mutually recursive pair with no Case that
	// ends it. Both halves report.
	choice Signal {
		Wrapped { command: Command },
	}

	choice Command {
		Wrapping { signal: Signal },
	}

	// unguarded-recursive-type — an Alias that is one of its own Union arms.
	type Json = Integer | Json

	// unguarded-recursive-type — a longer way round, through Aliases and a Union
	// arm alone; the note spells the whole path.
	type First = Second

	type Second = Third | String

	type Third = First

	// nonuniform-recursive-type — each level would build on the Type Arguments
	// of the level holding it.
	type Deeper<Item> = { item: Item, next: Optional<Deeper<List<Item>>> }

	// recursive-type-declaration — a Generic's default Type is resolved before
	// its declaration, so this is a cycle of one.
	type Boxed<Item = Boxed<Integer>> = { value: Item }

	// recursive-type-declaration — a refinement is no member of a recursive Type.
	type Nested = List<Nested> where @::hasItems()

	// recursive-type-declaration — two predicates, each checking a value against
	// the other's refinement, so neither can be read first. Both report.
	type Low = Integer where @::isBelow(5)

	type High = Integer where @::isAbove(5)

	namespace Bounds for Integer {
		isBelow(_ limit: High) -> Boolean {
			<- @::isLessThan(limit)
		}

		isAbove(_ limit: Low) -> Boolean {
			<- @::isGreaterThan(limit)
		}
	}

	// Silent: `Node` is refused, and declared as the Type nothing can be checked
	// against, so naming it is not an error of its own.
	type Alongside = { node: Node }

	constant alongside: Alongside = { node = { value = 1, next = 2 } }
}
