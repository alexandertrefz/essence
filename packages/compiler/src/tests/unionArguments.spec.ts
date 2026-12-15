import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import type { common } from "@essence-lang/interfaces"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import {
	defaultOptimiserOptions,
	optimise,
	type OptimiserOptions,
	unoptimisedOptions,
} from "../optimiser/index"
import { parse } from "../parser/index"
import { printType } from "../printType"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"
import { compiles } from "./followedHelps"

// A Union-typed Argument that no Overload takes whole dispatches by member, as
// a Union-typed receiver does. See "Union Arguments" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// What the enricher and the validator report, in that order.
function diagnosticsFor(source: string): Array<common.Diagnostic> {
	let { program, diagnostics } = enrich(parse(source))

	return [...diagnostics, ...validate(program)]
}

// The call the Program's last Constant is declared from. The Program must
// compile clean.
function lastInvocation(source: string): common.typed.MethodInvocationNode {
	let { program, diagnostics } = enrich(parse(source))

	expect(diagnostics).toEqual([])
	expect(validate(program)).toEqual([])

	let value = program.implementation.nodes
		.filter((node) => node.nodeType === "ConstantDeclarationStatement")
		.at(-1)?.value

	if (value?.nodeType !== "MethodInvocation") {
		throw new Error("The last Constant is not a Method Invocation.")
	}

	return value
}

// Each branch as the members it tests and the Overload it calls, such as
// `Rational with 0: Integer -> Rational#1`. A receiver that is no Union is `-`.
function branchesOf(invocation: common.typed.MethodInvocationNode) {
	return (invocation.dispatch ?? []).map(
		(branch) =>
			`${branch.memberType === null ? "-" : printType(branch.memberType)}${branch.argumentMembers
				.map(
					(member) =>
						` with ${member.index}: ${printType(member.memberType)}`,
				)
				.join(
					"",
				)} -> ${branch.namespaceName}#${branch.overloadedMethodIndex}`,
	)
}

// The text a single-line Label covers.
function underlinedText(source: string, label: common.DiagnosticLabel): string {
	let position = label.position

	return source
		.split("\n")
		[position.start.line - 1]!.slice(
			position.start.column - 1,
			position.end.column - 1,
		)
}

// What the emitted Program writes. `Terminal.inspect` goes through
// `console.log`, and `terminal::print` through the stream, so both are caught
// into one buffer, as `fixtureSweep.spec.ts` catches them.
async function outputOf(
	source: string,
	options: OptimiserOptions,
): Promise<Array<string>> {
	let { program, diagnostics } = enrich(parse(source))

	expect(containsErrors(diagnostics)).toBe(false)
	expect(containsErrors(validate(program))).toBe(false)

	let directory = mkdtempSync(join(tmpdir(), "essence-union-arguments-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, rewrite(optimise(simplify(program), options), options))

	let written = ""
	let originalLog = console.log
	let originalOut = process.stdout.write

	console.log = (...args: Array<unknown>) => {
		written += `${args.map((argument) => String(argument)).join(" ")}\n`
	}

	process.stdout.write = ((chunk: unknown) => {
		written += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(file)
	} finally {
		console.log = originalLog
		process.stdout.write = originalOut
		rmSync(directory, { recursive: true, force: true })
	}

	return written.replace(/\n$/, "").split("\n")
}

// Each member of `Amount` has a `plus` for each member of an Argument, and
// none for the Argument whole.
const amounts = `type Amount = Integer | Rational

	namespace IntegerPlus for Integer {
		overload plus {
			(_ other: Integer) -> String {
				<- "integer plus integer"
			}

			(_ other: Rational) -> String {
				<- "integer plus rational"
			}
		}
	}

	namespace RationalPlus for Rational {
		overload plus {
			(_ other: Integer) -> Boolean {
				<- true
			}

			(_ other: Rational) -> Boolean {
				<- false
			}
		}
	}`

// The irrational Types and their Namespaces live in a library Module, which
// each Program that uses them imports.
const irrationalImports = `import {
	from "essence:irrational" { Algebraic Exact Irrational Real Transcendental }
}

`

// The same, for a Program that also writes to the terminal.
const irrationalAndTerminalImports = `import {
	from host { terminal }
	from "essence:irrational" { Algebraic Exact Irrational Real Transcendental }
}

`

describe("Union Arguments", () => {
	describe("which calls dispatch", () => {
		it("keeps the standard library's Number Namespace for a Number receiver and Argument", () => {
			let invocation = lastInvocation(`implementation {
				constant price: Number = 3
				constant tip: Number = 1/2
				constant total = price::add(tip)
			}`)

			expect(invocation.namespace.name).toBe("Number")
			expect(invocation.dispatch).toBeNull()
		})

		// The Number Namespace takes a Rational receiver too, so the call
		// answers a Number rather than the Rational each split branch would.
		it("keeps the Number Namespace and its answer for a Rational receiver", () => {
			let invocation = lastInvocation(`implementation {
				constant rate: Rational = 1/3
				constant step: Number = 2
				constant total = rate::add(step)
			}`)

			expect(invocation.namespace.name).toBe("Number")
			expect(invocation.dispatch).toBeNull()
			expect(printType(invocation.type)).toBe("Number")
		})

		// The Integer and Rational branches reach the Number Namespace whole,
		// and only the irrational members split the Argument.
		it("splits a Number Argument only for the members no Namespace takes it for", () => {
			let invocation =
				lastInvocation(`${irrationalImports}implementation {
				constant root: Real = 2::exactSquareRoot(defaultingTo 0)
				constant tip: Number = 1/2
				constant grown = root::add(tip)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"Integer -> Number#null",
				"Rational -> Number#null",
				"Algebraic with 0: Integer -> Algebraic#0",
				"Algebraic with 0: Rational -> Algebraic#1",
				"Transcendental with 0: Integer -> Transcendental#0",
				"Transcendental with 0: Rational -> Transcendental#1",
			])
		})

		it("keeps a Namespace covering the whole Union ahead of either dispatch", () => {
			let invocation = lastInvocation(`implementation {
				${amounts}

				namespace AmountPlus for Amount {
					plus(_ other: Amount) -> String {
						<- "covering"
					}
				}

				constant left: Amount = 1
				constant right: Amount = 1/2
				constant sum = left::plus(right)
			}`)

			expect(invocation.namespace.name).toBe("AmountPlus")
			expect(invocation.dispatch).toBeNull()
		})

		it("splits an Argument for a receiver that is no Union", () => {
			let invocation = lastInvocation(`implementation {
				constant whole = 5
				constant half: Number = 1/2
				constant difference = whole::subtract(half)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"- with 0: Integer -> Integer#0",
				"- with 0: Rational -> Integer#1",
			])
			expect(printType(invocation.type)).toBe("Integer | Rational")
		})

		it("splits it once for each member of a Union receiver", () => {
			let invocation =
				lastInvocation(`${irrationalImports}implementation {
				constant root: Real = 2::exactSquareRoot(defaultingTo 0)
				constant half: Number = 1/2
				constant difference = root::subtract(half)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"Integer with 0: Integer -> Integer#0",
				"Integer with 0: Rational -> Integer#1",
				"Rational with 0: Integer -> Rational#1",
				"Rational with 0: Rational -> Rational#0",
				"Algebraic with 0: Integer -> Algebraic#0",
				"Algebraic with 0: Rational -> Algebraic#1",
				"Transcendental with 0: Integer -> Transcendental#0",
				"Transcendental with 0: Rational -> Transcendental#1",
			])
			expect(printType(invocation.type)).toBe(
				"Integer | Rational | Algebraic | Transcendental",
			)
		})

		// The Integer branch takes the Argument whole, so only the Rational
		// branch splits it.
		it("splits only for the receiver members that need it", () => {
			let invocation = lastInvocation(`implementation {
				type Amount = Integer | Rational

				namespace IntegerPlus for Integer {
					plus(_ other: Amount) -> String {
						<- "whole"
					}
				}

				namespace RationalPlus for Rational {
					overload plus {
						(_ other: Integer) -> Boolean {
							<- true
						}

						(_ other: Rational) -> Boolean {
							<- false
						}
					}
				}

				constant left: Amount = 1
				constant right: Amount = 1/2
				constant sum = left::plus(right)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"Integer -> IntegerPlus#null",
				"Rational with 0: Integer -> RationalPlus#0",
				"Rational with 0: Rational -> RationalPlus#1",
			])
			expect(printType(invocation.type)).toBe("String | Boolean")
		})

		it("splits a Choice Argument into its Cases", () => {
			let invocation = lastInvocation(`implementation {
				choice Shape {
					Circle { radius: Integer },
					Square { side: Integer },
				}

				choice Colour {
					Red,
					Green,
				}

				namespace Describe for String {
					overload describe {
						(_ shape: Shape) -> String {
							<- "shape"
						}

						(_ colour: Colour) -> Integer {
							<- 0
						}
					}
				}

				constant thing: Shape | Colour = Colour#Green
				constant described = "a "::describe(thing)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"- with 0: Shape#Circle -> Describe#0",
				"- with 0: Shape#Square -> Describe#0",
				"- with 0: Colour#Red -> Describe#1",
				"- with 0: Colour#Green -> Describe#1",
			])
			expect(printType(invocation.type)).toBe("String | Integer")
		})

		it("splits two Arguments into every pair of their members", () => {
			let invocation = lastInvocation(`implementation {
				namespace Combine for String {
					overload combine {
						(_ count: Integer, _ flag: String) -> String {
							<- "integer and string"
						}

						(_ count: Integer, _ flag: Boolean) -> String {
							<- "integer and boolean"
						}

						(_ count: Rational, _ flag: String) -> String {
							<- "rational and string"
						}

						(_ count: Rational, _ flag: Boolean) -> String {
							<- "rational and boolean"
						}
					}
				}

				constant count: Number = 1
				constant flag: String | Boolean = true
				constant combined = "x"::combine(count, flag)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"- with 0: Integer with 1: String -> Combine#0",
				"- with 0: Integer with 1: Boolean -> Combine#1",
				"- with 0: Rational with 1: String -> Combine#2",
				"- with 0: Rational with 1: Boolean -> Combine#3",
			])
		})

		// Records match openly at runtime, so the Record with more members is
		// tested first, whichever order the Union names them in.
		it("tests an Argument's more specific member first", () => {
			let invocation = lastInvocation(`implementation {
				type Mixed<Extra> = { width: Integer } | Boolean | Extra

				namespace Shapes for String {
					overload measure {
						(_ shape: { width: Integer, height: Integer }) -> String {
							<- "rectangle"
						}

						(_ shape: { width: Integer }) -> String {
							<- "square"
						}

						(_ shape: Boolean) -> String {
							<- "flag"
						}
					}
				}

				constant shape: Mixed<{ width: Integer, height: Integer }> = { width = 1, height = 2 }
				constant measured = "x"::measure(shape)
			}`)

			expect(branchesOf(invocation)).toEqual([
				"- with 0: { width: Integer, height: Integer } -> Shapes#0",
				"- with 0: { width: Integer } -> Shapes#1",
				"- with 0: Boolean -> Shapes#2",
			])
		})
	})

	describe("a refused combination", () => {
		let source = `${irrationalAndTerminalImports}implementation {
			constant root: Real = 2::exactSquareRoot(defaultingTo 0)
			constant pi: Real = Irrational.Pi

			terminal::print(root::add(pi))
		}`

		// `Algebraic::add` has no entry for a Transcendental, and
		// `Transcendental::add` none for an Algebraic.
		it("names the pair no overload takes", () => {
			let diagnostics = diagnosticsFor(source)

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"no-matching-overload",
			])
			expect(diagnostics[0]!.message).toBe(
				"No overload of 'add' accepts a Transcendental for Algebraic",
			)
		})

		it("points at the Argument's member and at the receiver's", () => {
			let [diagnostic] = diagnosticsFor(source)

			expect(
				diagnostic!.labels.map((label) => [
					label.kind,
					underlinedText(source, label),
					label.message,
				]),
			).toEqual([
				[
					"primary",
					"pi",
					"this is a Real; no 'add' takes its Transcendental member here",
				],
				["secondary", "root", "when this Real is an Algebraic"],
			])
		})

		it("says what the receiver's member takes and counts the other refusals", () => {
			let [diagnostic] = diagnosticsFor(source)

			expect(diagnostic!.notes).toEqual([
				"'add' on an Algebraic takes an Integer, a Rational or an Algebraic.",
				"1 other combination of members has no overload either: a Transcendental with an Algebraic.",
			])
			expect(diagnostic!.helps).toEqual([
				"Match on 'pi' with a Case for each member Type, and call 'add' only in the Cases an overload takes.",
			])
		})

		it("names the member alone for a receiver that is no Union", () => {
			let refused = `implementation {
				${amounts}

				constant amount: Integer | Rational | String = "none"

				Terminal.inspect(1::plus(amount))
			}`
			let [diagnostic] = diagnosticsFor(refused)

			expect(diagnostic!.message).toBe(
				"No overload of 'plus' accepts a String",
			)
			expect(diagnostic!.labels.map((label) => label.message)).toEqual([
				"this is an Integer | Rational | String; no 'plus' takes its String member here",
			])
			expect(diagnostic!.notes).toEqual([
				"'plus' takes an Integer or a Rational.",
			])
		})

		// Two split Arguments, `first` written before `second`.
		let pairs = (overloads: string) => `implementation {
			namespace Pairs for Boolean {
				overload pair {
					${overloads}
				}
			}

			constant first: Integer | String = 1
			constant second: Integer | Boolean = 1

			Terminal.inspect(true::pair(first, second))
		}`

		// `(Integer, Boolean)` is refused first. `first`'s Integer is taken
		// beside an Integer, but no entry takes `second`'s Boolean at all.
		it("blames the Argument whose member no overload takes", () => {
			let source = pairs(`(_ a: Integer, _ b: Integer) -> String {
				<- "ii"
			}

			(_ a: String, _ b: Integer) -> String {
				<- "si"
			}`)
			let [diagnostic, ...rest] = diagnosticsFor(source)

			expect(rest).toEqual([])
			expect(
				diagnostic!.labels.map((label) => [
					label.kind,
					underlinedText(source, label),
					label.message,
				]),
			).toEqual([
				[
					"primary",
					"second",
					"this is an Integer | Boolean; no 'pair' takes its Boolean member here",
				],
				[
					"secondary",
					"first",
					"when this Integer | String is an Integer",
				],
			])
			expect(diagnostic!.helps).toEqual([
				"Match on 'second' with a Case for each member Type, and call 'pair' only in the Cases an overload takes.",
			])
		})

		// Each member is taken beside another, so only the pair is refused.
		it("blames the combination where each member is taken alone", () => {
			let source = pairs(`(_ a: Integer, _ b: Integer) -> String {
				<- "ii"
			}

			(_ a: String, _ b: Boolean) -> String {
				<- "sb"
			}`)
			let [diagnostic] = diagnosticsFor(source)

			expect(diagnostic!.message).toBe(
				"No overload of 'pair' accepts (Integer, Boolean)",
			)
			expect(
				diagnostic!.labels.map((label) => [
					label.kind,
					underlinedText(source, label),
					label.message,
				]),
			).toEqual([
				[
					"primary",
					"pair",
					"no 'pair' takes this combination of members",
				],
				[
					"secondary",
					"first",
					"when this Integer | String is an Integer",
				],
				[
					"secondary",
					"second",
					"when this Integer | Boolean is a Boolean",
				],
			])
			expect(diagnostic!.helps).toEqual([
				"Match on 'first' and 'second' in turn, with a Case for each member Type, and call 'pair' only in the Cases an overload takes.",
			])
		})

		// `Optional` covers the whole receiver and declares both Methods, so
		// its refusal is reported against the receiver as written. Splitting
		// the Argument for `#Value` would name a Case the author never wrote.
		it("keeps the covering Namespace's refusal of a Choice receiver", () => {
			let source = `implementation {
				constant half: Number = 1/2
				constant held: Optional<Integer> = #Value(3)

				Terminal.inspect(held::value(defaultingTo half))
				Terminal.inspect(held::is(half))
			}`
			let diagnostics = diagnosticsFor(source)

			expect(
				diagnostics.map((diagnostic) => [
					diagnostic.message,
					diagnostic.labels.map((label) => [
						underlinedText(source, label),
						label.message,
					]),
				]),
			).toEqual([
				[
					"No overload of 'value' accepts these Arguments",
					[
						["half", "this is a Number"],
						[
							"value",
							"'Optional::value' takes an Integer as Parameter 'defaultingTo'",
						],
					],
				],
				[
					"No overload of 'is' accepts these Arguments",
					[
						["half", "this is a Number"],
						[
							"is",
							"'Optional::is' takes an Optional<Integer> as Parameter 1",
						],
					],
				],
			])
			expect(diagnostics[1]!.notes.at(-1)).toBe(
				"Optional<Integer> derives 'is', and a Namespace declaring the name replaces it.",
			)
		})

		// Splitting answers nothing, so what the call said about the whole
		// Union stands.
		it("keeps the call's own refusal where no member is taken", () => {
			let [diagnostic, ...rest] = diagnosticsFor(`implementation {
				constant flag: String | Boolean = true

				Terminal.inspect(1::subtract(flag))
			}`)

			expect(rest).toEqual([])
			expect(diagnostic!.message).toBe(
				"No overload of 'subtract' accepts these Arguments",
			)
			expect(diagnostic!.labels[0]!.message).toBe(
				"this is a String | Boolean",
			)
		})
	})

	describe("a combination several Namespaces answer", () => {
		// `A` takes the Integer member, and both `B` and `C` the String one.
		let namespaces = `namespace A for Integer {
				f(_ x: Integer) -> String {
					<- "a"
				}
			}

			namespace B for Integer {
				f(_ x: String) -> String {
					<- "b"
				}
			}

			namespace C for Integer {
				f(_ x: String) -> String {
					<- "c"
				}
			}

			constant either: Integer | String = 1`
		let source = `implementation {
			${namespaces}

			Terminal.inspect(1::f(either))
		}`

		it("names the member that is ambiguous", () => {
			let [diagnostic, ...rest] = diagnosticsFor(source)

			expect(rest).toEqual([])
			expect(diagnostic!.message).toBe(
				"'f' is provided by more than one Namespace accepting a String",
			)
			expect(
				diagnostic!.labels.map((label) => [
					underlinedText(source, label),
					label.message,
				]),
			).toEqual([
				["f", "these Arguments match all of them"],
				["either", "when this Integer | String is a String"],
			])
		})

		// `1::<B>f(either)` would leave the Integer member without an
		// `f`, so the Help matches first and offers no Quick Fix.
		it("offers a match rather than a specifier another member refuses", () => {
			let [diagnostic] = diagnosticsFor(source)

			expect(diagnostic!.helps).toEqual([
				"Match on 'either', and name the Namespace at the call where it is a String, e.g. '1::<B>f(…)'.",
			])
			expect(diagnostic!.data).toEqual({
				kind: "namespace-candidates",
				names: [],
			})
			expect(
				compiles(`implementation {
					${namespaces}

					Terminal.inspect(match either -> String {
						case Integer { <- 1::f(@) }
						case String { <- 1::<B>f(@) }
					})
				}`),
			).toBe(true)
		})

		// The Integer branch of the receiver splits the Argument, and its
		// String combination is the ambiguous one.
		it("names the receiver's member too on a Union receiver", () => {
			let receiver = `implementation {
				${namespaces}

				namespace Halves for Rational {
					overload f {
						(_ x: Integer) -> String {
							<- "r"
						}

						(_ x: String) -> String {
							<- "r"
						}
					}
				}

				constant amount: Integer | Rational = 1

				Terminal.inspect(amount::f(either))
			}`
			let [diagnostic] = diagnosticsFor(receiver)

			expect(diagnostic!.message).toBe(
				"'f' is provided by more than one Namespace accepting a String for Integer",
			)
			expect(
				diagnostic!.labels.map((label) => [
					underlinedText(receiver, label),
					label.message,
				]),
			).toEqual([
				["f", "these Arguments match all of them"],
				["amount", "when this Integer | Rational is an Integer"],
				["either", "when this Integer | String is a String"],
			])
			expect(diagnostic!.helps).toEqual([
				"Match on 'amount' and 'either', and name the Namespace at the call where they are an Integer and a String, e.g. 'amount::<B>f(…)'.",
			])
		})

		// `B` takes both members, so naming it holds for the whole call.
		it("offers a specifier that every member takes", () => {
			let both = `namespace A for Integer {
					f(_ x: Integer) -> String {
						<- "a"
					}
				}

				namespace B for Integer {
					overload f {
						(_ x: Integer) -> String {
							<- "b"
						}

						(_ x: String) -> String {
							<- "b"
						}
					}
				}

				constant either: Integer | String = 1`
			let [diagnostic] = diagnosticsFor(`implementation {
				${both}

				Terminal.inspect(1::f(either))
			}`)

			expect(diagnostic!.helps).toEqual([
				"Name it at the call, e.g. '1::<B>f(…)'.",
			])
			expect(diagnostic!.data).toEqual({
				kind: "namespace-candidates",
				names: ["B"],
			})
			expect(
				compiles(`implementation {
					${both}

					Terminal.inspect(1::<B>f(either))
				}`),
			).toBe(true)
		})
	})

	describe("calls that can not be dispatched", () => {
		// Four Reals would be 4 × 4 × 4 × 4 combinations.
		it("refuses more combinations than one call is dispatched over", () => {
			let source = `${irrationalImports}implementation {
				namespace Spread for Integer {
					spread(_ a: Integer, _ b: Integer, _ c: Integer, _ d: Integer) -> Integer {
						<- a
					}
				}

				constant n: Real = 1

				Terminal.inspect(1::spread(n, n, n, n))
			}`
			let diagnostics = diagnosticsFor(source)

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"too-many-dispatch-cases",
			])
			expect(diagnostics[0]!.message).toBe(
				"'spread' would be dispatched over 256 combinations of member Types",
			)
			expect(
				diagnostics[0]!.labels.map((label) => label.message),
			).toEqual([
				"a call is dispatched over at most 64 combinations",
				"this is a Real, with 4 members",
				"this is a Real, with 4 members",
				"this is a Real, with 4 members",
				"this is a Real, with 4 members",
			])
		})

		// Four Arguments of three members are 81 combinations, but no member
		// of them is an Integer, so splitting could resolve none.
		it("keeps the call's own refusal over the limit where no member fits", () => {
			let source = `implementation {
				namespace Spread for Integer {
					spread(_ a: Integer, _ b: Integer, _ c: Integer, _ d: Integer) -> Integer {
						<- a
					}
				}

				constant v: String | Boolean | Rational = true

				Terminal.inspect(1::spread(v, v, v, v))
			}`
			let diagnostics = diagnosticsFor(source)

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"no-matching-overload",
			])
			expect(diagnostics[0]!.message).toBe(
				"No overload of 'spread' accepts these Arguments",
			)
		})

		// Two Arguments of eight members each are 8 × 8 combinations, the
		// most one call is dispatched over.
		it("dispatches as many combinations as the limit allows", () => {
			let invocation = lastInvocation(`implementation {
				choice Suit {
					Hearts,
					Spades,
					Clubs,
					Diamonds,
				}

				choice Rank {
					Ace,
					King,
					Queen,
					Jack,
				}

				namespace Deal for String {
					overload deal {
						(_ first: Suit, _ second: Suit) -> String {
							<- "two suits"
						}

						(_ first: Suit, _ second: Rank) -> String {
							<- "a suit and a rank"
						}

						(_ first: Rank, _ second: Suit) -> String {
							<- "a rank and a suit"
						}

						(_ first: Rank, _ second: Rank) -> String {
							<- "two ranks"
						}
					}
				}

				constant first: Suit | Rank = Suit#Hearts
				constant second: Suit | Rank = Rank#Ace
				constant dealt = "x"::deal(first, second)
			}`)

			expect(invocation.dispatch?.length).toBe(64)
		})

		it("refuses two members of an Argument that nothing tells apart at runtime", () => {
			let source = `implementation {
				type Pair<Left, Right> = { left: Left, right: Right }

				namespace Pairs<Left, Right> for Pair<Left, Right> {
					overload put {
						(_ left: Left) -> String {
							<- "left"
						}

						(_ right: Right) -> Integer {
							<- 1
						}
					}
				}

				function either<First, Second>(_ pair: Pair<First, Second>, _ value: First | Second) -> String | Integer {
					<- pair::put(value)
				}
			}`
			let diagnostics = diagnosticsFor(source)

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"undispatchable-method",
			])
			expect(diagnostics[0]!.message).toBe(
				"'put' can not be dispatched on this Argument",
			)
			expect(underlinedText(source, diagnostics[0]!.labels[0]!)).toBe(
				"value",
			)
			expect(diagnostics[0]!.notes).toEqual([
				"2 member Types of the Union are indistinguishable at runtime: First, Second.",
			])
		})

		it("warns where an empty List fits two members of an Argument", () => {
			let source = `implementation {
				namespace Opener for String {
					overload open {
						(_ items: List<Integer>) -> String {
							<- "integers"
						}

						(_ items: List<String>) -> String {
							<- "strings"
						}
					}
				}

				constant items: List<Integer> | List<String> = ["a"]

				Terminal.inspect("x"::open(items))
			}`
			let diagnostics = diagnosticsFor(source)

			expect(diagnostics.map(({ code }) => code)).toEqual([
				"empty-list-overlap",
			])
			expect(
				diagnostics[0]!.labels.map((label) => [
					underlinedText(source, label),
					label.message,
				]),
			).toEqual([
				[
					"open",
					"an empty List fits List<Integer> too, and that branch is tried first",
				],
				["items", "this is a List<Integer> | List<String>"],
			])
		})

		// Only the `List` member's Overload is generic, and an empty List
		// binds its `T` to nothing, wherever the member stands in the Union.
		it("reports a Type Parameter one member's Overload leaves unbound", () => {
			for (let arms of [
				"as 1 if flag as [] otherwise",
				"as [] if flag as 1 otherwise",
			]) {
				let diagnostics = diagnosticsFor(`implementation {
					namespace Count for String {
						overload count {
							<T>(_ items: List<T>) -> List<T> {
								<- items
							}

							(_ number: Integer) -> Integer {
								<- 99
							}
						}
					}

					constant flag = true
					constant counted = "s"::count(define { ${arms} })
				}`)

				expect(diagnostics.map(({ message }) => message)).toEqual([
					"Type Parameter 'T' could not be inferred",
				])
			}
		})
	})

	describe("the emitted Program", () => {
		let fixture = readFileSync(fixturePath("UnionArguments.es"), "utf8")

		it("answers each member's own Overload", async () => {
			expect(await outputOf(fixture, defaultOptimiserOptions)).toEqual([
				"9/2",
				"2",
				"0/1",
				"3/1",
				'[ "this is a shape", "this is a colour" ]',
				"receiver",
				"first",
				"second",
				"1/1",
			])
		})

		// `compile-union-dispatch` writes the tests out, and without it the
		// runtime's `dispatchMethod` searches the same cases.
		it("answers the same with the Optimiser off", async () => {
			expect(await outputOf(fixture, unoptimisedOptions)).toEqual(
				await outputOf(fixture, defaultOptimiserOptions),
			)
		})

		// The literal reads its Parameter's Type off each branch's Overload, so
		// each branch is given a copy typed for its own member.
		it("types a Function literal beside a split Argument once per branch", async () => {
			let source = `implementation {
				namespace Apply for String {
					overload apply {
						(_ count: Integer, _ shown: (_ n: Integer) -> String) -> String {
							<- shown(count::add(1))
						}

						(_ count: Rational, _ shown: (_ n: Rational) -> String) -> String {
							<- shown(count::multiply(with 2))
						}
					}
				}

				function applied(_ count: Number) -> String {
					<- "x"::apply(count, (n) { <- n::toString() })
				}

				Terminal.inspect(applied(3))
				Terminal.inspect(applied(2/5))
			}`
			let expected = ['"4"', '"4/5"']

			expect(await outputOf(source, defaultOptimiserOptions)).toEqual(
				expected,
			)
			expect(await outputOf(source, unoptimisedOptions)).toEqual(expected)
		})

		// The Argument's effect happens once, before the test that picks the
		// branch reads it, and after the receiver's.
		it("evaluates every Argument once and in order", async () => {
			let source = `${irrationalAndTerminalImports}implementation {
				function said(_ text: String) -> Number {
					terminal::print(text)

					<- 1/2
				}

				function chosen(_ text: String) -> String | Boolean {
					terminal::print(text)

					<- false
				}

				function root(_ text: String) -> Real {
					terminal::print(text)

					<- 2::exactSquareRoot(defaultingTo 0)
				}

				namespace Combine for Integer {
					overload combine {
						(_ count: Integer, _ flag: String) -> String {
							<- "integer and string"
						}

						(_ count: Integer, _ flag: Boolean) -> String {
							<- "integer and boolean"
						}

						(_ count: Rational, _ flag: String) -> String {
							<- "rational and string"
						}

						(_ count: Rational, _ flag: Boolean) -> String {
							<- "rational and boolean"
						}
					}
				}

				Terminal.inspect(root("receiver")::subtract(said("argument")))
				Terminal.inspect(1::combine(said("first"), chosen("second")))
			}`
			let expected = [
				"receiver",
				"argument",
				"-1/2 + √2",
				"first",
				"second",
				'"rational and boolean"',
			]

			expect(await outputOf(source, defaultOptimiserOptions)).toEqual(
				expected,
			)
			expect(await outputOf(source, unoptimisedOptions)).toEqual(expected)
		})
	})
})
