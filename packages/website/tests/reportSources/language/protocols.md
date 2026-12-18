# Programs behind the reports on `language/protocols.mdx`

## announce.es:24:18 `unsatisfied-bound`

```essence
import {
	from host { terminal }
}

implementation {
	protocol Describable {
		describe() -> String
	}

	type Book = { title: String, pages: Integer }

	namespace Books for Book {
		describe() -> String {
			<- "{@.title}, {@.pages} pages"
		}
	}

	function announce<Item is Describable>(_ item: Item) -> String {
		<- "Now: {item::describe()}"
	}

	constant ficciones: Book = { title = "Ficciones", pages = 224 }

	terminal::print(announce(ficciones))
}
```

## boxes.es:30:18 `unsatisfied-conformance-condition`

```essence
import {
	from host { terminal }
}

implementation {
	type Boxed<Item> = { value: Item }

	namespace Boxes<Item> for Boxed<Item>
		is Printable where Item is Printable,
		is Comparable where Item is Comparable
	{
		toString() -> String {
			<- "Boxed({@.value})"
		}

		compare(to other: Boxed<Item>) -> Ordering {
			<- @.value::compare(to other.value)
		}
	}

	constant boxes: List<Boxed<Integer>> = [
		{ value = 3 },
		{ value = 1 },
		{ value = 2 },
	]
	constant weights = [{ value = { grams = 2 } }, { value = { grams = 1 } }]
	constant nested = [{ value = { value = 2 } }, { value = { value = 1 } }]

	terminal::print(boxes::sort()) // [Boxed(1), Boxed(2), Boxed(3)]
	terminal::print(weights::sort())
	terminal::print({ value = "pear" }::isLessThan({ value = "plum" })) // true
}
```
