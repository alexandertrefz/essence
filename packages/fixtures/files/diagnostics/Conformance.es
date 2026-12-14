// This file does not compile — on purpose.
//
// Every declaration below triggers a different conditional-conformance
// Diagnostic, so that the Compiler's error output can be read end to end:
//
//     bun packages/cli/bin/esc check packages/fixtures/files/diagnostics/Conformance.es
//
// Keep it broken. If a change makes one of these compile, the Diagnostic it
// was showcasing no longer has a home.

implementation {
	// The shapes a conformance targets are named here, since the orphan rule
	// lets a Module conform only a Type it declares.
	type Boxed<Item> = { value: Item }
	type Tagged<Item, Tag> = { items: List<Item>, tag: Tag }

	// unknown-where-generic — the condition names 'Other', which is not one of
	// this Namespace's Type Parameters.
	namespace Unknown<Item> for Boxed<Item>
		is Comparable where Other is Comparable
	{
		compare(to other: Boxed<Item>) -> Ordering {
			<- Ordering#Equal
		}
	}

	// conflicting-where-condition — 'Item' is bound twice in one clause.
	namespace Conflicting<Item> for Boxed<Item>
		is Comparable where Item is Comparable, Item is Equatable
	{
		compare(to other: Boxed<Item>) -> Ordering {
			<- @.value::compare(to other.value)
		}
	}

	// unsatisfied-conformance-condition — a List of Lists of Records can not be
	// sorted, because a Record is not Comparable. The because-chain names each
	// level of the failure.
	constant ordered = [[{ x = 1 }], [{ x = 2 }]]::sort()

	// shadowed-type-parameter — 'Item' is already this Namespace's Parameter,
	// and a second one without a bound is one nothing could ever bind.
	namespace Shadowing<Item> for { value: Item } {
		held<Item>() -> Item {
			<- @.value
		}
	}

	// unsatisfied-bound — 'Item' is the Namespace's, unbounded, and 'sort' needs
	// 'Comparable'. The Help writes the bound onto this Method.
	namespace Unbounded<Item> for { items: List<Item> } {
		ordered() -> List<Item> {
			<- @.items::sort()
		}
	}

	// duplicate-type-parameter — one '<…>' naming 'Item' twice. Only the last
	// bound would take effect, so the first is thrown away; the Help bounds one
	// declaration by both, '<Item is Comparable, is Printable>'.
	namespace Twice<Item> for { items: List<Item> } {
		described<Item is Comparable, Item is Printable>() -> String {
			<- "{@.items::sort()}"
		}
	}

	// unsatisfied-bound again, and the OTHER answer: 'toString' fulfils
	// 'Printable', so a bound of its own would break the promise the conformance
	// makes — the edit belongs on the 'where', and nothing offers the per-Method
	// one the Help withholds.
	namespace Fulfilling<Item, Tag> for Tagged<Item, Tag>
		is Printable where Tag is Printable
	{
		toString() -> String {
			<- "{@.tag} {@.items::sort()::length()}"
		}
	}
}
