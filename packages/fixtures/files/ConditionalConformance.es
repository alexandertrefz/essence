implementation {

	// A conformance travels with its Type, so only the Module that declares
	// the Type, or the Protocol, may declare it. A Record shape written in
	// place belongs to no Module, so the alias names it here.
	type Box<Item> = { value: Item }

	// A conditional conformance — Boxes are only Comparable when their Item
	// is. The `where` clause supplies the bound, and the Method body leans on
	// it: `compare` on the Items is exactly what the condition proves.
	namespace Boxes<Item> for Box<Item> is Comparable where Item is Comparable {
		compare(to other: Box<Item>) -> Ordering {
			<- @.value::compare(to other.value)
		}
	}

	constant boxes = [{ value = 3 }, { value = 1 }, { value = 2 }]

	// A member path is the transform that reads one member, so the map names
	// the member it wants and nothing else. It is the Function literal the
	// Compiler writes: `(_ box: { value: Integer }) { <- box.value }`.
	Terminal.inspect(boxes::sort()::map(.value)) // [ 1, 2, 3 ]

	// List conforms the same way — `is Comparable where ItemType is
	// Comparable` — so Lists of Lists sort, the witnesses composing all the
	// way down.
	Terminal.inspect([[3], [1, 2]]::sort()) // [ [ 1, 2 ], [ 3 ] ]
	Terminal.inspect([[[2]], [[1]]]::sort()) // [ [ [ 1 ] ], [ [ 2 ] ] ]

	// Two Lists compare lexicographically; on an equal prefix, shorter first.
	Terminal.inspect([1, 2]::compare(to [1, 2, 3])::toString()) // "Less"

	// Where a condition can not be proven, the compiler explains the chain:
	// sorting a List of Booleans reports that List<Boolean> is Comparable
	// only where Boolean is Comparable — and Boolean is not.
}
