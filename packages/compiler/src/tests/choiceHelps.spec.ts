import { describe, expect, it } from "bun:test"

import { analysedDiagnosticsFor, compiles, firstOf } from "./followedHelps"

// Helps about Choices and asynchrony name a spelling the language has, agree
// with their message, and come once per mistake. Codes that know the fix say it.

describe("A hole holding a Type Parameter", () => {
	// The Union Help does not fit a Type Parameter: `Item` is no Union to
	// match apart and no Optional to unwrap. It wants a bound, and whose
	// Parameter it is decides where the bound goes.
	let source = `import {
	from host { terminal }
}

implementation {
		type Box<Item> = { item: Item }

		namespace Boxes<Item> for Box<Item> is Printable {
			toString() -> String {
				<- "a box of {@.item}"
			}
		}

		terminal::print("{{ item = 1 }}")
	}`

	// `toString` fulfils this Namespace's `Printable`, so a bound of its own is
	// refused. The condition belongs on the conformance.
	it("should ask for the bound rather than for a Match", () => {
		expect(firstOf(source, "interpolation-not-printable").helps).toEqual([
			"Add 'where Item is Printable' to 'is Printable' on this Namespace.",
		])
	})

	// A Method that answers a requirement can not want more of its receiver
	// than the conformance promised.
	it("should not offer a per-Method bound to a fulfilling Method", () => {
		expect(
			compiles(
				source.replace("toString()", "toString<Item is Printable>()"),
			),
		).toBe(false)
	})

	it("should compile with the condition the Help names", () => {
		expect(
			compiles(`import {
	from host { terminal }
}

implementation {
				type Box<Item> = { item: Item }

				namespace Boxes<Item> for Box<Item> is Printable where Item is Printable {
					toString() -> String {
						<- "a box of {@.item}"
					}
				}

				terminal::print("{{ item = 1 }}")
			}`),
		).toBe(true)
	})

	// A hole that holds neither work nor a Type Parameter keeps the Union Help.
	it("should leave an unprintable Union alone", () => {
		let union = `import {
	from host { terminal }
}

implementation {
			constant value: Integer | String = 1

			terminal::print("{value}")
		}`

		expect(firstOf(union, "interpolation-not-printable").helps).toEqual([
			"Interpolate only Printable values; match an Optional or a Union apart first and interpolate each Case.",
		])
	})
})

describe("A Match written on a Future", () => {
	let source = `import {
	from host { terminal }
	from "essence:async" { Async }
}

implementation {
		choice Colour {
			Red,
			Green,
			Blue,
		}

		function pick() -> Future<Colour> {
			<- complete Async.deferred(() { <- Colour#Red })
		}

		function name() -> String {
			<- match pick() -> String {
				case #Red { <- "red" }
				case #Green { <- "green" }
				case #Blue { <- "blue" }
			}
		}

		terminal::print(name())
	}`

	// The subject is one mistake, so it is reported once rather than once per
	// arm.
	it("should report the subject once, not once per arm", () => {
		expect(
			analysedDiagnosticsFor(source).filter(
				(diagnostic) => diagnostic.code === "unknown-case",
			).length,
		).toBe(1)
	})

	// `complete` is refused in a body that answers anything but a Future, so
	// the edit takes two steps and the declaration is the first.
	it("should name the declaration where the body can not wait", () => {
		expect(firstOf(source, "unknown-case").helps).toEqual([
			"Declare the enclosing Function '-> Future<…>', which is what lets its body wait, then wait for it first — 'constant answered = complete …' — and match 'answered'.",
		])
	})

	// A Program's top level waits outright, so there `complete` is the whole
	// edit.
	it("should name one step where the position waits outright", () => {
		let waits = `import {
	from host { terminal }
	from "essence:async" { Async }
}

implementation {
			choice Colour {
				Red,
				Green,
			}

			function pick() -> Future<Colour> {
				<- complete Async.deferred(() { <- Colour#Red })
			}

			constant named = match pick() -> String {
				case #Red { <- "red" }
				case #Green { <- "green" }
			}

			terminal::print(named)
		}`

		expect(firstOf(waits, "unknown-case").helps).toEqual([
			"Wait for it first — 'constant answered = complete …' — and match 'answered'.",
		])
	})

	it("should compile once both steps are taken", () => {
		expect(
			compiles(`import {
	from host { terminal }
	from "essence:async" { Async }
}

implementation {
				choice Colour {
					Red,
					Green,
				}

				function pick() -> Future<Colour> {
					<- complete Async.deferred(() { <- Colour#Red })
				}

				function name() -> Future<String> {
					constant answered = complete pick()

					<- match answered -> String {
						case #Red { <- "red" }
						case #Green { <- "green" }
					}
				}

				terminal::print(complete name())
			}`),
		).toBe(true)
	})
})

describe("A 'start' on work already in flight", () => {
	// A Started is work, so its Note must not say the value describes no work.
	it("should say what a Started is", () => {
		let source = `import {
	from host { terminal }
	from "essence:async" { Async }
}

implementation {
			function fetched() -> Future<String> {
				<- complete Async.deferred(() { <- "a" })
			}

			constant running = start fetched()
			constant again = start running

			terminal::print(complete again)
		}`

		expect(firstOf(source, "needless-start").notes).toEqual([
			"A Started is one run of a Future, and it belongs to whoever started it — there is no second run to ask for.",
		])
	})

	it("should keep the other wording for a value that is no Future", () => {
		let source = `import {
	from host { terminal }
}

implementation {
			constant started = start 1

			terminal::print("{started}")
		}`

		expect(firstOf(source, "needless-start").notes).toEqual([
			"'start' puts a Future in flight and answers the one run of it — a value that is not a Future describes no work to run.",
		])
	})
})

describe("A payload default a generic Choice can not take", () => {
	// What admits the default is a Choice that abstracts over nothing, not a
	// Choice of the member's Type.
	let source = `import {
	from host { terminal }
}

implementation {
		choice Holder<Item> {
			Full { item: Item, count: Integer } = { count = 1 },
			Bare,
		}

		constant held: Holder<Integer> = Holder<Integer>#Full({ item = 2, count = 4 })

		terminal::print("ok")
	}`

	it("should name a Choice that takes no Type Parameters", () => {
		expect(firstOf(source, "case-default-on-generic-choice").helps).toEqual(
			[
				"Write the member at each construction, or declare a Choice that takes no Type Parameters — one whose payload Types are written out, where a default has something to be checked against.",
			],
		)
	})

	it("should compile as a Choice with its payload Types written out", () => {
		expect(
			compiles(`import {
	from host { terminal }
}

implementation {
				choice Holder {
					Full { item: Integer, count: Integer } = { count = 1 },
					Bare,
				}

				constant held: Holder = Holder#Full({ item = 2 })

				terminal::print("ok")
			}`),
		).toBe(true)
	})
})

describe("A payload default that names a value", () => {
	// The Help spells the member names, which the report site knows. The
	// values it does not know stay `…`.
	let source = `import {
	from host { terminal }
}

implementation {
		constant defaults = { retries = 3 }

		choice Attempt {
			Get { url: String, retries: Integer } = defaults,
			Post { url: String },
		}

		constant attempt: Attempt = #Get({ url = "https://example.com", retries = 1 })

		terminal::print("ok")
	}`

	it("should spell the members it is about", () => {
		expect(firstOf(source, "case-default-not-a-literal").helps).toEqual([
			"Write the members out — '= { url = …, retries = … }' names every member of '#Get', and a default may fill in any of them.",
		])
	})

	it("should compile with the members written out", () => {
		expect(
			compiles(`import {
	from host { terminal }
}

implementation {
				choice Attempt {
					Get { url: String, retries: Integer } = { retries = 3 },
					Post { url: String },
				}

				constant attempt: Attempt = #Get({ url = "https://example.com" })

				terminal::print("ok")
			}`),
		).toBe(true)
	})
})

describe("The codes that knew the fix and said nothing", () => {
	it("should answer an empty Choice", () => {
		let source = `import {
	from host { terminal }
}

implementation {
			choice Blank {
			}

			terminal::print("ok")
		}`

		expect(firstOf(source, "empty-choice").helps).toEqual([
			"Write a Case — 'choice Blank { First }' — or drop the declaration.",
		])

		expect(
			compiles(`import {
	from host { terminal }
}

implementation {
				choice Blank {
					First,
				}

				terminal::print("ok")
			}`),
		).toBe(true)
	})

	it("should answer a conformance with no target Type", () => {
		let source = `import {
	from host { terminal }
}

implementation {
			namespace Tools is Printable {
				static greet() -> String {
					<- "hello"
				}
			}

			terminal::print(Tools.greet())
		}`

		expect(firstOf(source, "conformance-needs-target-type").helps).toEqual([
			"Give this Namespace a target Type: 'namespace Tools for … is Printable'.",
		])
	})

	it("should answer a Protocol written where a Type goes", () => {
		let source = `import {
	from host { terminal }
}

implementation {
			function largest(of items: List<Comparable>) -> Integer {
				<- 1
			}

			terminal::print("{largest(of [1])}")
		}`

		expect(firstOf(source, "protocol-as-type").helps).toEqual([
			"Write a Type Parameter bounded by it — '<T is Comparable>' — and name 'T' here.",
		])

		expect(
			compiles(`import {
	from host { terminal }
}

implementation {
				function largest<T is Comparable>(of items: List<T>) -> Integer {
					<- 1
				}

				terminal::print("{largest(of [1])}")
			}`),
		).toBe(true)
	})
})
