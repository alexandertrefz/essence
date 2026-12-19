import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { analyseSource } from "../analysis"
import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"

// A declaration that names itself is a recursive Type. See "Recursive Types"
// in packages/compiler/src/types/DEVELOPMENT.md.

function program(body: string): string {
	return `implementation {\n${body}\n}\n`
}

function diagnosticsOf(body: string) {
	return analyseSource(program(body)).diagnostics.filter(
		(diagnostic) => diagnostic.severity === "error",
	)
}

function codesOf(body: string): Array<string> {
	return diagnosticsOf(body).map((diagnostic) => diagnostic.code)
}

function messagesOf(body: string): Array<string> {
	return diagnosticsOf(body).map((diagnostic) => diagnostic.message)
}

function generate(body: string): string {
	let parsed = parseWithDiagnostics(program(body))

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(
		enriched.diagnostics.map((diagnostic) => diagnostic.message),
	).toEqual([])
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(optimise(simplify(enriched.program)))
}

async function run(body: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-recursive-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, generate(body))

	let written: Array<string> = []
	let originalLog = console.log

	console.log = (...args: Array<unknown>) => {
		written.push(args.map((argument) => String(argument)).join(" "))
	}

	try {
		await import(file)
	} finally {
		console.log = originalLog
		rmSync(directory, { recursive: true, force: true })
	}

	return written
}

const chain = `
	choice Chain {
		Link { value: Integer, next: Chain },
		End,
	}

	function total(of chain: Chain) -> Integer {
		<- match chain -> Integer {
			case #Link({ value, next }) { <- value::add(total(of next)) }
			case #End { <- 0 }
		}
	}
`

const json = `
	type Json = String | Integer | List<Json> | Dictionary<String, Json>

	function count(_ json: Json) -> Integer {
		<- match json -> Integer {
			case List<Json> {
				<- @::map((item) { <- count(item) })::sum()::add(1)
			}
			case Dictionary<String, Json> {
				<- @::values()::map((item) { <- count(item) })::sum()::add(1)
			}
			case _ { <- 1 }
		}
	}
`

describe("Recursive Types", () => {
	describe("values", () => {
		it("matches, compares and prints a recursive Choice", async () => {
			expect(
				await run(`${chain}
					constant chain: Chain = #Link({ value = 1, next = #Link({ value = 2, next = #End }) })
					Terminal.inspect(total(of chain))
					Terminal.inspect(chain::is(chain))
					Terminal.inspect(chain::is(#End))
					Terminal.inspect(chain)
				`),
			).toEqual([
				"3",
				"true",
				"false",
				[
					"Chain#Link {",
					"    value = 1,",
					"    next = Chain#Link { value = 2, next = Chain#End }",
					"}",
				].join("\n"),
			])
		})

		it("counts a structural recursive Union through its Matchers", async () => {
			expect(
				await run(`${json}
					constant document: Json = ["a", 1, ["b" = [2, 3]]]
					Terminal.inspect(count(document))
					Terminal.inspect(document)
				`),
			).toEqual(["7", `[ "a", 1, [ "b" = [ 2, 3 ] ] ]`])
		})

		it("reads, updates and destructures a recursive Record", async () => {
			expect(
				await run(`
					type Node = { value: Integer, children: List<Node> }

					constant root: Node = { value = 1, children = [{ value = 2, children = [] }] }
					constant child = root.children::item(at 0)::value(defaultingTo root)
					constant moved = { child with value = 5 }
					constant { value } = moved
					Terminal.inspect(child.value)
					Terminal.inspect(value)
					Terminal.inspect(root::is(root))
					Terminal.inspect(root::is(moved))
				`),
			).toEqual(["2", "5", "true", "false"])
		})

		it("decides a bare Case inside a payload whose Type is a back edge", async () => {
			expect(
				await run(`
					type Countdown = { at: Integer, rest: Optional<Countdown> }

					constant countdown: Countdown = { at = 2, rest = #Value({ at = 1, rest = #Empty }) }
					Terminal.inspect(countdown)
				`),
			).toEqual([
				[
					"{",
					"    at = 2,",
					"    rest = Optional#Value({ at = 1, rest = Optional#Empty })",
					"}",
				].join("\n"),
			])
		})

		it("applies a generic Choice that names itself", async () => {
			expect(
				await run(`
					choice Tree<Item> {
						Node { item: Item, children: List<Tree<Item>> },
					}

					function size<Item>(of tree: Tree<Item>) -> Integer {
						<- match tree -> Integer {
							case #Node({ children }) {
								<- children::map((child) { <- size(of child) })::sum()::add(1)
							}
						}
					}

					constant tree: Tree<String> = #Node({ item = "a", children = [#Node({ item = "b", children = [] })] })
					Terminal.inspect(size(of tree))
				`),
			).toEqual(["2"])
		})

		it("resolves a cycle through an Alias of a Choice", async () => {
			expect(
				await run(`
					type Expr = Term

					choice Term {
						Paren { inner: Expr },
						Literal { value: Integer },
					}

					constant expr: Expr = #Paren({ inner = #Literal({ value = 1 }) })
					Terminal.inspect(expr)
				`),
			).toEqual(["Term#Paren(Term#Literal(1))"])
		})

		it("keeps a Union arm beside a back edge", async () => {
			expect(
				await run(`
					type Pair = { left: Integer, right: Pair | Integer }

					constant pair: Pair = { left = 1, right = { left = 2, right = 3 } }
					Terminal.inspect(pair)
				`),
			).toEqual(["{ left = 1, right = { left = 2, right = 3 } }"])
		})

		// A member, a payload or an item read out of a recursive Type has a back
		// edge as its Type. It reads as the value it unfolds to.
		it("reads, matches and updates a value whose Type is a back edge", async () => {
			expect(
				await run(`
					choice Expr {
						Number { value: Integer },
						Let { binding: Binding, body: Expr },
					}

					type Binding = { name: String, value: Expr }

					constant expr: Expr = #Let({
						binding = { name = "x", value = #Number({ value = 1 }) },
						body = #Number({ value = 2 }),
					})

					match expr -> {} {
						case #Let({ binding }) {
							Terminal.inspect(binding.name)
							Terminal.inspect({ binding with name = "y" }.name)
							match binding.value -> {} {
								case #Number({ value }) { Terminal.inspect(value) }
								case #Let { Terminal.inspect("let") }
							}
							constant { name } = binding
							Terminal.inspect(name)
						}
						case #Number { Terminal.inspect("number") }
					}
				`),
			).toEqual([`"x"`, `"y"`, "1", `"x"`])
		})
	})

	// A derived `is` compares a back edge to its own Choice by the whole
	// descriptor again, so a witness deep inside still answers.
	describe("derived equality", () => {
		const folded = `
			choice Folded {
				Upper { text: String },
			}

			namespace FoldedEquality for Folded is Equatable {
				is(_ other: Folded) -> Boolean {
					<- true
				}
			}
		`

		it("derives equality for a generic Choice that names itself", async () => {
			expect(
				await run(`
					choice Chain<Item> {
						End,
						Link { value: Item, next: Chain<Item> },
					}

					constant one: Chain<Integer> = #Link({ value = 1, next = #End })
					constant two: Chain<Integer> = #Link({ value = 1, next = #Link({ value = 2, next = #End }) })
					Terminal.inspect(one::is(#Link({ value = 1, next = #End })))
					Terminal.inspect(one::is(two))
				`),
			).toEqual(["true", "false"])
		})

		it("compares a member with a written is at every depth through its witness", async () => {
			expect(
				await run(`
					${folded}

					choice Chain {
						End,
						Link { tag: Folded, next: Chain },
					}

					constant a: Chain = #Link({ tag = #Upper({ text = "a" }), next = #Link({ tag = #Upper({ text = "a" }), next = #End }) })
					constant b: Chain = #Link({ tag = #Upper({ text = "b" }), next = #Link({ tag = #Upper({ text = "b" }), next = #End }) })
					constant c: Chain = #Link({ tag = #Upper({ text = "b" }), next = #End })
					Terminal.inspect(a::is(b))
					Terminal.inspect(a::is(c))
				`),
			).toEqual(["true", "false"])
		})

		it("unfolds another recursive Type once and names it again inside", async () => {
			let source = `
				${folded}

				type Rose<Item> = { value: Item, kids: List<Rose<Item>> }

				choice Holder<Item> {
					Has { tree: Rose<Item> },
				}

				constant leafA: Rose<Folded> = { value = #Upper({ text = "a" }), kids = [] }
				constant leafB: Rose<Folded> = { value = #Upper({ text = "b" }), kids = [] }
				constant x: Holder<Folded> = #Has({ tree = { value = #Upper({ text = "a" }), kids = [leafA] } })
				constant y: Holder<Folded> = #Has({ tree = { value = #Upper({ text = "b" }), kids = [leafB] } })
				constant z: Holder<Folded> = #Has({ tree = { value = #Upper({ text = "b" }), kids = [] } })
				Terminal.inspect(x::is(y))
				Terminal.inspect(x::is(z))
			`

			expect(generate(source)).toContain('"k": "again"')
			expect(await run(source)).toEqual(["true", "false"])
		})

		it("compares a recursive Record whose member writes its own is", async () => {
			expect(
				await run(`
					${folded}

					type Node = { tag: Folded, kids: List<Node> }

					constant a: Node = { tag = #Upper({ text = "a" }), kids = [{ tag = #Upper({ text = "a" }), kids = [] }] }
					constant b: Node = { tag = #Upper({ text = "b" }), kids = [{ tag = #Upper({ text = "b" }), kids = [] }] }
					constant c: Node = { tag = #Upper({ text = "b" }), kids = [] }
					Terminal.inspect(a::is(b))
					Terminal.inspect(a::is(c))
					Terminal.inspect([a]::is([b]))
				`),
			).toEqual(["true", "false", "true"])
		})

		// The inner Tree is reached through Forest, and still compares its tag
		// through the witness.
		it("walks a Choice that reaches itself through another", async () => {
			expect(
				await run(`
					${folded}

					choice Tree {
						Node { tag: Folded, kids: Forest },
					}

					choice Forest {
						Cons { head: Tree, tail: Forest },
						Nil,
					}

					constant a: Tree = #Node({ tag = #Upper({ text = "a" }), kids = #Cons({ head = #Node({ tag = #Upper({ text = "a" }), kids = #Nil }), tail = #Nil }) })
					constant b: Tree = #Node({ tag = #Upper({ text = "b" }), kids = #Cons({ head = #Node({ tag = #Upper({ text = "b" }), kids = #Nil }), tail = #Nil }) })
					Terminal.inspect(a::is(b))
				`),
			).toEqual(["true"])
		})

		it("compares a deep generic value through a witness without the engine stack", async () => {
			expect(
				await run(`
					${folded}

					choice Chain<Item> {
						End,
						Link { value: Item, next: Chain<Item> },
					}

					function build(_ depth: Integer, _ text: String) -> Chain<Folded> {
						constant empty: Chain<Folded> = #End

						<- loop(from 1, through depth, startingWith empty, (index, chain) {
							<- #Link({ value = #Upper({ text }), next = chain })
						})
					}

					Terminal.inspect(build(100000, "a")::is(build(100000, "b")))
					Terminal.inspect(build(100000, "a")::is(build(99999, "b")))
				`),
			).toEqual(["true", "false"])
		})

		// The keys of a Dictionary have to be searched for, so nesting through
		// them nests the searches.
		it("compares values nested through Dictionary keys without the engine stack", async () => {
			expect(
				await run(`
					type Nest = { inner: Dictionary<Nest, Integer> }

					function nested(_ levels: Integer, around start: Nest) -> Nest {
						<- loop(from 1, through levels, startingWith start, (index, nest) {
							<- { inner = [nest = 1] }
						})
					}

					constant nest: Nest = nested(20000, around { inner = [=] })
					Terminal.inspect(nest::is(nested(20000, around { inner = [=] })))
					Terminal.inspect(nest::is(nested(19999, around { inner = [=] })))
				`),
			).toEqual(["true", "false"])
		})

		// Each level holds the next one twice. A walk that takes that for a tree
		// doubles its work at every level, and never ends here.
		it("compares, finds and matches values that hold the same part twice", async () => {
			expect(
				await run(`
					type Pair = { parts: List<Pair> }
					choice Tree<Item> {
						Leaf { item: Item },
						Node { left: Tree<Item>, right: Tree<Item> },
					}
					type Two = { left: Two, right: Two } | { last: Integer }

					function nested(_ levels: Integer, around start: Pair) -> Pair {
						<- List.of(integersFrom 1, through levels)::reduce(
							startingWith start,
							(pair, level) -> Pair { <- { parts = [pair, pair] } },
						)
					}

					function tree(_ levels: Integer, _ item: String) -> Tree<String> {
						constant leaf: Tree<String> = #Leaf(item)

						<- loop(from 1, through levels, startingWith leaf, (index, inner) {
							<- #Node({ left = inner, right = inner })
						})
					}

					function two(_ levels: Integer) -> Two {
						constant start: Two = { last = 1 }

						<- loop(from 1, through levels, startingWith start, (index, inner) -> Two {
							<- { left = inner, right = inner }
						})
					}

					constant empty: Pair = { parts = [] }
					constant filled: Pair = { parts = [empty] }
					constant pair = nested(1000, around empty)
					Terminal.inspect(pair::is(nested(1000, around empty)))
					Terminal.inspect(pair::is(nested(999, around empty)))
					Terminal.inspect(pair::is(nested(1000, around filled)))

					constant held: Dictionary<Pair, Integer> = [pair = 1, nested(999, around empty) = 2]
					Terminal.inspect(held::value(at nested(1000, around empty)))
					Terminal.inspect(held::value(at nested(1000, around filled)))

					Terminal.inspect(tree(1000, "a")::is(tree(1000, "a")))
					Terminal.inspect(tree(1000, "a")::is(tree(1000, "b")))

					constant either: Two | String = two(1000)
					Terminal.inspect(match either -> String {
						case Two { <- "a Two" }
						case String { <- "a String" }
					})
				`),
			).toEqual([
				"true",
				"false",
				"false",
				"Optional#Value(1)",
				"Optional#Empty",
				"true",
				"false",
				'"a Two"',
			])
		})

		it("compares Dictionary keys of a generic Choice through a witness without the engine stack", async () => {
			expect(
				await run(`
					${folded}

					choice Tree<Item> {
						Leaf { item: Item },
						Node { children: Dictionary<Tree<Item>, Integer> },
					}

					function nested(_ levels: Integer, _ text: String) -> Tree<Folded> {
						constant leaf: Tree<Folded> = #Leaf(#Upper({ text }))

						<- loop(from 1, through levels, startingWith leaf, (index, tree) {
							<- #Node([tree = 1])
						})
					}

					Terminal.inspect(nested(20000, "a")::is(nested(20000, "b")))
					Terminal.inspect(nested(20000, "a")::is(nested(19999, "b")))
				`),
			).toEqual(["true", "false"])
		})
	})

	describe("emission", () => {
		it("tests a recursive Choice's Case by its tag alone", () => {
			let emitted = generate(`${chain}
				Terminal.inspect(total(of #End))
			`)

			expect(emitted).toContain(`typeKeySymbol] === "Chain#Link"`)
			expect(emitted).not.toContain("isValueOfType(_self")
		})

		it("writes a back edge in a descriptor in its finite form", () => {
			let emitted = generate(`
				type Json = String | List<Json>

				function first(_ held: List<Json> | List<Integer>) -> Integer {
					<- match held -> Integer {
						case List<Json> { <- 1 }
						case _ { <- 0 }
					}
				}

				Terminal.inspect(first(["a"]))
			`)

			expect(emitted).toContain(`"Recursion"`)
			expect(emitted).toContain(`"BackEdge"`)
		})
	})

	describe("refusals", () => {
		it("refuses an Alias that is one of its own Union arms", () => {
			expect(messagesOf("type Json = Integer | Json")).toEqual([
				"Type 'Json' stands for itself",
			])
		})

		it("refuses every Alias on a cycle of Union arms", () => {
			expect(
				codesOf(`
					type First = Second
					type Second = Third | String
					type Third = First
				`),
			).toEqual([
				"unguarded-recursive-type",
				"unguarded-recursive-type",
				"unguarded-recursive-type",
			])
		})

		it("refuses a recursion whose Type Arguments grow", () => {
			expect(
				messagesOf(`
					type Deeper<Item> = { item: Item, next: Optional<Deeper<List<Item>>> }
				`),
			).toEqual([
				"Type 'Deeper' names itself with growing Type Arguments",
			])
		})

		it("accepts a recursion whose Type Argument mentions no Type Parameter", () => {
			expect(
				codesOf(`
					type Labelled<Item> = { item: Item, labels: Optional<Labelled<String>> }
				`),
			).toEqual([])
		})

		it("refuses a Choice with no Case that ends the recursion", () => {
			expect(
				messagesOf(`
					choice Loop {
						More { next: Loop },
					}
				`),
			).toEqual(["Choice 'Loop' has no values"])
		})

		it("binds a refused member as an Error before anything names it", () => {
			expect(
				codesOf(`
					type Node = { next: Node }
					type Holder = { node: Node }

					function unwrap(_ holder: Holder) -> Node {
						<- holder.node
					}
				`),
			).toEqual(["uninhabited-recursive-type"])
		})

		it("refuses a refinement that names itself", () => {
			expect(
				codesOf("type Nested = List<Nested> where @::hasItems()"),
			).toEqual(["recursive-type-declaration"])
		})

		it("refuses a distinct Type that names itself", () => {
			expect(
				codesOf("type Node = distinct { children: List<Node> }"),
			).toEqual(["recursive-type-declaration"])
		})

		it("prints a back edge as the declaration it names", () => {
			expect(
				messagesOf(`
					type Node = { value: Integer, children: List<Node> }

					constant root: Node = { value = 1, children = [] }
					constant wrong: Integer = root.children::item(at 0)
				`),
			).toEqual([
				"This value does not fit the declared Type of Constant 'wrong'",
			])
			expect(
				diagnosticsOf(`
					type Node = { value: Integer, children: List<Node> }

					constant root: Node = { value = 1, children = [] }
					constant wrong: Integer = root.children
				`)[0]?.labels?.[0]?.message,
			).toBe("this is a List<Node>")
		})
	})
})
