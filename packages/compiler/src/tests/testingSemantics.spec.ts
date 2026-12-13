import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"

import { fixturePath } from "@essence-lang/fixtures"
import type { common } from "@essence-lang/interfaces"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { relativeIdentityKey, testIdentityKey } from "../testing/identity"
import { expectNotBooleanHelps } from "../validator/booleanAssertions"
import { validate } from "../validator/index"
import { compiles } from "./followedHelps"

// What a tests section means: its Scopes, its Modifiers, what an assertion
// demands, and the identity every test carries. The grammar is
// `testing.spec.ts`.
//
// Everything enriches with `tests: true`, without which a `tests { … }` block
// is only parsed text.

function analyse(
	source: string,
	options: { tests?: boolean } = {},
): {
	program: common.typed.Program
	diagnostics: Array<common.Diagnostic>
} {
	let parsed = parseWithDiagnostics(source)

	expect(parsed.diagnostics).toEqual([])

	let enriched = enrich(parsed.program, { tests: options.tests ?? true })
	let diagnostics = [...enriched.diagnostics]

	if (!containsErrors(diagnostics)) {
		diagnostics.push(...validate(enriched.program))
	}

	return { program: enriched.program, diagnostics }
}

function helpsOf(source: string): Array<string> {
	return analyse(source).diagnostics.flatMap((diagnostic) => diagnostic.helps)
}

function codesOf(source: string): Array<string> {
	return analyse(source).diagnostics.map((diagnostic) => diagnostic.code)
}

function diagnosticsOf(source: string): Array<common.Diagnostic> {
	return analyse(source).diagnostics
}

function sectionOf(source: string): common.typed.TestsSectionNode {
	let { program, diagnostics } = analyse(source)

	expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([])
	expect(program.tests).not.toBeNull()

	return program.tests as common.typed.TestsSectionNode
}

// Every test of a section, nested suites included, in source order.
function testsOf(
	nodes: Array<common.typed.TestsNode>,
): Array<common.typed.TestNode> {
	return nodes.flatMap((node) =>
		node.nodeType === "Test"
			? [node]
			: node.nodeType === "Suite"
				? testsOf(node.nodes)
				: [],
	)
}

function suitesOf(
	nodes: Array<common.typed.TestsNode>,
): Array<common.typed.SuiteNode> {
	return nodes.flatMap((node) =>
		node.nodeType === "Suite" ? [node, ...suitesOf(node.nodes)] : [],
	)
}

describe("Tests Section Semantics", () => {
	describe("Scope", () => {
		it("should see what the implementation declares", () => {
			expect(
				codesOf(
					`implementation {
						function double(_ value: Integer) -> Integer {
							<- value::multiply(with 2)
						}
					}

					tests {
						test "doubles" {
							expect double(2)::is(4)
						}
					}`,
				),
			).toEqual([])
		})

		it("should let a tests section shadow an implementation name", () => {
			expect(
				codesOf(
					`implementation {
						constant table = [1]

						Terminal.inspect(table)
					}

					tests {
						constant table = [1, 2]

						test "counts" {
							expect table::length()::is(2)
						}
					}`,
				),
			).toEqual([])
		})

		it("should keep what a test declares out of the next test", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "declares" {
							constant local = 1

							expect local::is(1)
						}

						test "can not see it" {
							expect local::is(1)
						}
					}`,
				),
			).toEqual(["unknown-name"])
		})

		it("should keep what a suite declares out of its siblings", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						suite "one" {
							constant shared = 1

							test "sees it" {
								expect shared::is(1)
							}
						}

						suite "two" {
							test "does not" {
								expect shared::is(1)
							}
						}
					}`,
				),
			).toEqual(["unknown-name"])
		})

		it("should keep a tests section helper out of the implementation", () => {
			expect(
				codesOf(
					`implementation {
						constant unused = helper()
					}

					tests {
						function helper() -> Integer {
							<- 1
						}

						test "uses it" {
							expect helper()::is(1)
						}
					}`,
				),
			).toEqual(["unknown-name"])
		})

		it("should refuse a value returned out of a test body", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "answers" {
							expect true
							<- 1
						}
					}`,
				),
			).toEqual(["top-level-return"])
		})
	})

	describe("Identity", () => {
		it("should build a path out of the suites around a test", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					suite "Standing" {
						suite "record" {
							test "counts a win" {
								expect true
							}
						}
					}
				}`,
			)

			expect(testsOf(section.nodes)[0]?.identity).toEqual({
				modulePath: null,
				suitePath: ["Standing", "record"],
				name: "counts a win",
			})
		})

		it("should key an identity on the name as written", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					constant scored = 2

					test "{scored} is a win" {
						expect scored::is(2)
					}
				}`,
			)

			expect(testsOf(section.nodes)[0]?.identity.name).toBe(
				"{scored} is a win",
			)
		})

		it("should spell an identity as one escaped key", () => {
			expect(
				testIdentityKey({
					modulePath: null,
					suitePath: ["a/b"],
					name: "c",
				}),
			).toBe("/a\\/b/c")
		})

		it("should refuse two tests of one scope with one name", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "ranks the table" { expect true }
						test "ranks the table" { expect true }
					}`,
				),
			).toEqual(["duplicate-test-name"])
		})

		it("should refuse two suites of one scope with one name", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						suite "Standing" {}
						suite "Standing" {}
					}`,
				),
			).toEqual(["duplicate-test-name"])
		})

		it("should allow one name in two different suites", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						suite "one" {
							test "works" { expect true }
						}

						suite "two" {
							test "works" { expect true }
						}
					}`,
				),
			).toEqual([])
		})

		it("should allow a test and a suite of one name", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "Standing" { expect true }
						suite "Standing" {}
					}`,
				),
			).toEqual([])
		})
	})

	describe("Modifiers", () => {
		it("should read focused, skipped and tagged", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					test "focused" focused { expect true }
					test "skipped" skipped "waiting" { expect true }
					test "tagged" tagged slow, network { expect true }
				}`,
			)
			let tests = testsOf(section.nodes)

			expect(tests[0]?.focused).not.toBeNull()
			expect(tests[0]?.skipped).toBeNull()
			expect(tests[1]?.skipped?.reason).toBe("waiting")
			expect(tests[2]?.tags).toEqual(["slow", "network"])
		})

		it("should give a test its enclosing suites' tags", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					suite "outer" tagged slow {
						suite "inner" tagged network {
							test "one" tagged flaky { expect true }
						}
					}
				}`,
			)

			expect(testsOf(section.nodes)[0]?.tags).toEqual([
				"slow",
				"network",
				"flaky",
			])
		})

		it("should not repeat a tag a suite and its test both carry", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					suite "outer" tagged slow {
						test "one" tagged slow { expect true }
					}
				}`,
			)

			expect(testsOf(section.nodes)[0]?.tags).toEqual(["slow"])
		})

		it("should skip every test of a skipped suite", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					suite "outer" skipped "the redesign" {
						test "one" { expect true }
					}
				}`,
			)

			expect(suitesOf(section.nodes)[0]?.skipped?.reason).toBe(
				"the redesign",
			)
			expect(testsOf(section.nodes)[0]?.skipped?.reason).toBe(
				"the redesign",
			)
		})

		it("should focus every test of a focused suite", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					suite "outer" focused {
						test "one" { expect true }
					}
				}`,
			)

			expect(testsOf(section.nodes)[0]?.focused).not.toBeNull()
		})

		it("should refuse a skip with no reason", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" skipped { expect true }
					}`,
				),
			).toEqual(["skipped-without-reason"])
		})

		it("should refuse a skip whose reason is no String", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" skipped 3 { expect true }
					}`,
				),
			).toEqual(["malformed-modifier"])
		})

		it("should refuse arguments on focused", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" focused "why" { expect true }
					}`,
				),
			).toEqual(["malformed-modifier"])
		})

		// The report stands on the second reason, so only a deletion answers
		// it.
		it("should ask for the extra reason to go", () => {
			expect(
				diagnosticsOf(
					`implementation {}

					tests {
						test "one" skipped "a", "b" { expect true }
					}`,
				)[0]?.helps,
			).toEqual(["Remove the extra reason — 'skipped' carries one."])
		})

		it("should refuse a tagged that names nothing", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" tagged { expect true }
					}`,
				),
			).toEqual(["malformed-modifier"])
		})

		it("should refuse a tag that is no bare name", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" tagged "slow" { expect true }
					}`,
				),
			).toEqual(["malformed-modifier"])
		})

		it("should refuse a tag that is not lower case", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" tagged Slow { expect true }
					}`,
				),
			).toEqual(["malformed-modifier"])
		})

		it("should refuse a Modifier written twice", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" focused focused { expect true }
					}`,
				),
			).toEqual(["duplicate-modifier"])
		})

		// The Parser reads `tagged slow focused` as three Modifiers, and
		// `regrouped` puts them back together. A swallowed `focused` would be
		// silent.
		it("should adopt a bare name a tagged was written without", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					test "one" tagged slow focused { expect true }
				}`,
			)
			let one = testsOf(section.nodes)[0]

			expect(one?.tags).toEqual(["slow"])
			expect(one?.focused).not.toBeNull()
		})

		it("should not adopt a name that misspells a Modifier", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" tagged slow focussed { expect true }
					}`,
				),
			).toEqual(["unknown-modifier"])
		})

		// Many ordinary tags sit within a typo of a Modifier, so only a name
		// that is one is read as a misplaced Modifier.
		it("should take a tag that merely looks like a Modifier", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					test "one" tagged focus { expect true }
				}`,
			)

			expect(testsOf(section.nodes)[0]?.tags).toEqual(["focus"])
		})

		it("should refuse a Modifier nobody declared", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" slowly { expect true }
					}`,
				),
			).toEqual(["unknown-modifier"])
		})

		it("should suggest the Modifier a misspelling meant", () => {
			expect(
				diagnosticsOf(
					`implementation {}

					tests {
						test "one" focussed { expect true }
					}`,
				)[0]?.data,
			).toEqual({ kind: "suggestion", suggestion: "focused" })
		})

		it("should refuse a focused skip", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" focused skipped "why" { expect true }
					}`,
				),
			).toEqual(["contradictory-modifiers"])
		})

		it("should read the same vocabulary on a suite", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						suite "one" skipped {}
					}`,
				),
			).toEqual(["skipped-without-reason"])
		})
	})

	// A `skipped "…"` table may have no rows, as the Help says.
	describe("a table with no rows", () => {
		let table = (modifiers: string) =>
			`implementation {}

			tests {
				test "one"${modifiers} across [] (n: Integer) {
					expect n::is(n)
				}
			}`

		it("should be refused where the test is not skipped", () => {
			expect(codesOf(table(""))).toEqual(["table-without-rows"])
		})

		it("should be allowed where the test says why", () => {
			expect(codesOf(table(` skipped "no rows yet"`))).toEqual([])
		})
	})

	describe("expect and require", () => {
		it("should demand a Boolean", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" {
							expect 1
						}
					}`,
				),
			).toEqual(["expect-not-boolean"])
		})

		// Taking a value apart is offered only where the value has Cases.
		it("should offer taking apart only what has Cases", () => {
			expect(
				diagnosticsOf(
					`implementation {}

					tests {
						test "one" {
							expect 1
						}
					}`,
				)[0]?.helps,
			).toEqual([
				"Ask a question of it: '::is(…)', '::isGreaterThan(…)'.",
			])
		})

		// The Help spells a Case the value really holds, over the name the
		// assertion was written over.
		it("should spell a Case the asserted value has", () => {
			let helps = (source: string) =>
				diagnosticsOf(
					`implementation {
						choice Outcome {
							Won,
							Lost { by: Integer },
						}

						function play() -> Outcome {
							<- #Won
						}
					}

					tests {
						test "one" {
							${source}
						}
					}`,
				)[0]?.helps

			expect(
				helps("constant result = play()\n\t\t\t\t\t\t\texpect result"),
			).toEqual([
				"Ask a question of it: '::is(…)'.",
				"Or ask for the Case instead: 'require result::is(#Won)'.",
			])

			// No name was written, so the value is a schematic `…`.
			expect(helps("expect play()")).toEqual([
				"Ask a question of it: '::is(…)'.",
				"Or ask for the Case instead: 'require …::is(#Won)'.",
			])
		})

		it("should compile with a question asked or the value taken apart", () => {
			let played = (assertion: string) => `implementation {
						choice Outcome {
							Won,
							Lost { by: Integer },
						}

						function play() -> Outcome {
							<- #Won
						}
					}

					tests {
						test "one" {
							constant result = play()

							${assertion}
						}
					}`

			expect(
				compiles(played("expect result::is(#Won)"), { tests: true }),
			).toBe(true)
			expect(
				compiles(played("constant #Won = result"), { tests: true }),
			).toBe(true)
			expect(
				compiles(
					`implementation {}

					tests {
						test "one" {
							expect 1::is(1)
						}
					}`,
					{ tests: true },
				),
			).toBe(true)
		})

		// The Help offers only the questions the value's own Type answers, so
		// each one it names compiles where it is asked.
		describe("the questions offered of a value", () => {
			let asserting = (
				declared: string,
				asked: string,
			) => `implementation {
						type Point = { x: Integer, y: Integer }

						constant value${declared}
					}

					tests {
						test "one" {
							expect value${asked}
						}
					}`
			let questionsFor = (declared: string) =>
				helpsOf(asserting(declared, ""))[0]

			for (let { declared, questions, followed } of [
				{
					declared: " = 1",
					questions: "'::is(…)', '::isGreaterThan(…)'",
					followed: ["::is(1)", "::isGreaterThan(0)"],
				},
				{
					declared: " = [1, 2]",
					questions:
						"'::is(…)', '::isGreaterThan(…)', '::hasItems()'",
					followed: [
						"::is([1, 2])",
						"::isGreaterThan([1])",
						"::hasItems()",
					],
				},
				{
					declared: ": List<Point> = [{ x = 1, y = 2 }]",
					questions: "'::is(…)', '::hasItems()'",
					followed: ["::is([{ x = 1, y = 2 }])", "::hasItems()"],
				},
				{
					declared: ": Point = { x = 1, y = 2 }",
					questions: "'::is(…)'",
					followed: ["::is({ x = 1, y = 2 })"],
				},
			]) {
				it(`should ask what a value declared '${declared.trim()}' answers`, () => {
					expect(questionsFor(declared)).toBe(
						`Ask a question of it: ${questions}.`,
					)

					for (let asked of followed) {
						expect(
							compiles(asserting(declared, asked), {
								tests: true,
							}),
						).toBe(true)
					}
				})
			}

			// A value no enricher asked, as a Program built by hand holds, is
			// offered every question rather than told it answers none.
			it("should offer every question of a value nobody asked", () => {
				expect(
					expectNotBooleanHelps(
						{
							nodeType: "IntegerValue",
							value: "1",
							position: {
								start: { line: 1, column: 1 },
								end: { line: 1, column: 2 },
							},
							type: { type: "Integer" },
						},
						undefined,
					),
				).toEqual([
					"Ask a question of it: '::is(…)', '::isGreaterThan(…)', '::hasItems()'.",
				])
			})

			// A Function answers none of them, so none is offered.
			it("should offer no question a Function does not answer", () => {
				expect(
					questionsFor(
						": (_: Integer) -> Integer = (_ number: Integer) -> Integer { <- number }",
					),
				).toBe(
					"Write a Boolean Expression in its place — what it holds answers none of '::is(…)', '::isGreaterThan(…)' and '::hasItems()'.",
				)
			})
		})

		it("should demand a Boolean of a require as well", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" {
							require "no"
						}
					}`,
				),
			).toEqual(["expect-not-boolean"])
		})

		it("should demand nothing of the form that takes a value apart", () => {
			expect(
				codesOf(
					`implementation {
						constant rows = [1, 2]
					}

					tests {
						test "one" {
							constant #Value(first) = rows::firstItem()
						}
					}`,
				),
			).toEqual([])
		})

		it("should assert inside the blocks nested in a test", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" {
							if true {
								expect 1
							}
						}
					}`,
				),
			).toEqual(["expect-not-boolean"])
		})

		it("should let a require's bindings flow into the rest of the block", () => {
			expect(
				codesOf(
					`implementation {
						constant rows = [1, 2]
					}

					tests {
						test "one" {
							constant #Value(first) = rows::firstItem()

							expect first::is(1)
						}
					}`,
				),
			).toEqual([])
		})

		// What a `require` binds is typed at the Matcher, since after the
		// assertion the value is the Case the Matcher named.
		it("should type what it binds at the Matcher", () => {
			let section = sectionOf(
				`implementation {
					constant rows = [1, 2]
				}

				tests {
					test "one" {
						constant #Value(first) = rows::firstItem()
					}
				}`,
			)
			let body = testsOf(section.nodes)[0]?.body ?? []

			expect(body.map((node) => node.nodeType)).toEqual([
				"ConstantDeclarationStatement",
				"RequireStatement",
				"ConstantDeclarationStatement",
			])

			let binding =
				body[2] as common.typed.ConstantDeclarationStatementNode

			expect(binding.synthesized).toBe("binding")
			expect(binding.name.content).toBe("first")
			expect(binding.type).toEqual({ type: "Integer" })
		})

		// A Matcher that binds nothing still asks a question about the value.
		it("should take a value apart with a Matcher that binds nothing", () => {
			expect(
				codesOf(
					`implementation {
						constant rows = [1, 2]
					}

					tests {
						test "one" {
							constant #Empty = rows::item(at 9)
						}
					}`,
				),
			).toEqual([])
		})

		it("should read a Matcher the way a Handler reads one", () => {
			expect(
				codesOf(
					`implementation {
						constant rows = [1, 2]
					}

					tests {
						test "one" {
							constant #Nope(first) = rows::firstItem()
						}
					}`,
				),
			).toEqual(["unknown-case"])
		})

		it("should take a Record apart with a Pattern", () => {
			expect(
				codesOf(
					`implementation {
						constant standing = { team = "Lions", points = 3 }
					}

					tests {
						test "one" {
							constant { team, points } = standing

							expect team::is("Lions")
							expect points::is(3)
						}
					}`,
				),
			).toEqual([])
		})

		// A member bound under its own name, one bound at a Type, and one
		// constrained by a written value, which binds nothing.
		it("should read every kind of Pattern member", () => {
			expect(
				codesOf(
					`implementation {
						constant standing = { team = "Lions", points = 3 }
					}

					tests {
						test "one" {
							constant { team, points: Integer } = standing
							constant { points = 3 } = standing

							expect team::is("Lions")
							expect points::is(3)
						}
					}`,
				),
			).toEqual([])
		})

		it("should name the whole of what it takes apart", () => {
			expect(
				codesOf(
					`implementation {
						constant standing = { team = "Lions", points = 3 }
					}

					tests {
						test "one" {
							constant { team, points } as whole = standing

							expect team::is("Lions")
							expect points::is(whole.points)
						}
					}`,
				),
			).toEqual([])
		})

		// An assertion is no Match, so nothing refuses it whole: a member the
		// value's Type leaves out is the mistake, whatever the value carries.
		it("should report a member the value's Type leaves out", () => {
			expect(
				codesOf(
					`implementation {
						constant point = { x = 1, y = 2 }
						constant full = { x = 1, z = 5 }
						constant narrowed: { x: Integer } = full
					}

					tests {
						test "one" {
							constant { z } = point
							constant { z as kept } = narrowed

							expect z::is(1)
							expect kept::is(5)
						}
					}`,
				),
			).toEqual(["unknown-member", "unknown-member"])
		})

		it("should hold what it asserted under one name", () => {
			let section = sectionOf(
				`implementation {
					function rows() -> List<Integer> {
						<- [1]
					}
				}

				tests {
					test "one" {
						require rows(): List<Integer>
					}
				}`,
			)
			let body = testsOf(section.nodes)[0]?.body ?? []

			expect(body[0]?.nodeType).toBe("ConstantDeclarationStatement")
			expect(body[1]?.nodeType).toBe("RequireStatement")

			let assertion = body[1] as common.typed.RequireStatementNode

			expect(assertion.value.nodeType).toBe("Identifier")
			expect(assertion.matcher).not.toBeNull()
		})

		// A failed `expect` lets the test carry on, so only `require` narrows.
		it("should narrow a Constant after a Type 'require', and not after an 'expect'", () => {
			let source = (keyword: string) => `implementation {
				constant entry: Integer | String = 5
			}

			tests {
				test "one" {
					${keyword} entry: Integer

					expect entry::add(1)::is(6)
				}
			}`

			expect(codesOf(source("require"))).toEqual([])
			expect(codesOf(source("expect"))).toEqual(["unknown-method"])
		})

		it("should read a Boolean assertion as itself", () => {
			let section = sectionOf(
				`implementation {}

				tests {
					test "one" {
						expect true
					}
				}`,
			)
			let body = testsOf(section.nodes)[0]?.body ?? []

			expect(body.length).toBe(1)
			expect(body[0]?.nodeType).toBe("ExpectStatement")
			expect(
				(body[0] as common.typed.ExpectStatementNode).matcher,
			).toBeNull()
		})
	})

	describe("Table tests", () => {
		let source = `implementation {
			choice Outcome {
				Win,
				Draw,
				Loss,
			}
		}

		tests {
			type Scoreline = { scored: Integer, conceded: Integer, expected: Outcome }

			test "{scored}–{conceded}" across [
				{ scored = 2, conceded = 1, expected = #Win },
				{ scored = 1, conceded = 1, expected = #Draw },
			] ({ scored, conceded, expected }: Scoreline) {
				expect scored::isGreaterThanOrEqualTo(conceded)
			}
		}`

		it("should read one row per written item", () => {
			let table = testsOf(sectionOf(source).nodes)[0]
				?.table as common.typed.TestTableNode

			expect(table.rows).toHaveLength(2)
			expect(table.type.type).toBe("Record")
		})

		// The rows are read against the Parameter's annotation, so a bare Case
		// resolves as under any other annotation.
		it("should resolve a bare Case in a row against the annotation", () => {
			let table = testsOf(sectionOf(source).nodes)[0]
				?.table as common.typed.TestTableNode
			let row = table.rows[0] as common.typed.RecordValueNode

			expect(row.members["expected"]?.type).toEqual({
				type: "Case",
				choice: "Outcome",
				name: "Win",
				members: {},
				unitChoice: true,
			})
		})

		it("should bind a Pattern Parameter off the row", () => {
			let table = testsOf(sectionOf(source).nodes)[0]
				?.table as common.typed.TestTableNode

			expect(
				table.bindings.map((binding) =>
					binding.nodeType === "ConstantDeclarationStatement"
						? binding.name.content
						: binding.nodeType,
				),
			).toEqual(["scored", "conceded", "expected"])
		})

		it("should number a row's identity", () => {
			let section = simplifiedSectionOf(source)

			expect(section.tests.map((entry) => [entry.id, entry.row])).toEqual(
				[
					["/{scored}–{conceded}/0", 0],
					["/{scored}–{conceded}/1", 1],
				],
			)
		})

		it("should keep the template on every row", () => {
			let section = simplifiedSectionOf(source)

			expect(
				section.tests.map((entry) => [entry.name, entry.interpolated]),
			).toEqual([
				["{scored}–{conceded}", true],
				["{scored}–{conceded}", true],
			])
		})

		it("should emit one node for the whole table", () => {
			let section = simplifiedSectionOf(source)
			let rows = section.nodes.find(
				(node) => node.nodeType === "TestRows",
			) as common.typedSimple.TestRowsNode

			expect(rows.first).toBe(0)
			expect(rows.rows).toHaveLength(2)
			expect(rows.bindings).toHaveLength(3)
			expect(rows.name).not.toBeNull()
		})

		it("should let a named Parameter bind the row itself", () => {
			let table = testsOf(
				sectionOf(
					`implementation {}

					tests {
						test "rows" across [1, 2] (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
				).nodes,
			)[0]?.table as common.typed.TestTableNode

			expect(table.binding).toBe("n")
			expect(table.bindings).toEqual([])
			expect(table.type).toEqual({ type: "Integer" })
		})

		// A row is a value like any other, so a `require` takes it apart for
		// the rest of that row's run.
		it("should take a row apart with a Matcher", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [
							[1],
							[2],
						] (row: List<Integer>) {
							constant #Value(first) = row::firstItem()

							expect first::isGreaterThan(0)
						}
					}`,
				),
			).toEqual([])
		})

		it("should infer the row Type where nothing was annotated", () => {
			let table = testsOf(
				sectionOf(
					`implementation {}

					tests {
						test "rows" across [1, 2] (n) {
							expect n::isGreaterThan(0)
						}
					}`,
				).nodes,
			)[0]?.table as common.typed.TestTableNode

			expect(table.type).toEqual({ type: "Integer" })
		})

		it("should refuse rows that are not written here", () => {
			expect(
				codesOf(
					`implementation {
						constant scorelines: List<Integer> = [1, 2]
					}

					tests {
						test "rows" across scorelines (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
				),
			).toEqual(["table-not-written"])
		})

		// No rows is no tests, and no report would say so.
		it("should refuse a table test with no rows in it", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "one" across [] (row: Integer) { expect true }
					}`,
				),
			).toEqual(["table-without-rows"])
		})

		// The Help spells the row Type out of the rows the reader wrote.
		it("should spell the row Type the written rows have", () => {
			let source = `implementation {}

					tests {
						test "adds" across [{ a = 1, b = 2 }] (a: Integer, b: Integer) {
							expect a::isGreaterThan(b)
						}
					}`

			expect(helpsOf(source)).toEqual([
				"Write one Parameter: '(row: { a: Integer, b: Integer })', or take the row apart where it is bound: '({ a, b }: { a: Integer, b: Integer })'.",
			])
			expect(
				compiles(
					`implementation {}

					tests {
						test "adds" across [{ a = 1, b = 2 }] (row: { a: Integer, b: Integer }) {
							expect row.a::isLessThan(row.b)
						}
					}`,
					{ tests: true },
				),
			).toBe(true)
			expect(
				compiles(
					`implementation {}

					tests {
						test "adds" across [{ a = 1, b = 2 }] ({ a, b }: { a: Integer, b: Integer }) {
							expect a::isLessThan(b)
						}
					}`,
					{ tests: true },
				),
			).toBe(true)
		})

		// A row that is no Record has nothing to take apart, so the Help offers
		// no destructuring.
		it("should offer no destructuring where a row is one value", () => {
			expect(
				helpsOf(`implementation {}

					tests {
						test "rows" across [1, 2] (a: Integer, b: Integer) {
							expect a::isLessThan(b)
						}
					}`),
			).toEqual(["Write one Parameter: '(row: Integer)'."])
			expect(
				compiles(
					`implementation {}

					tests {
						test "rows" across [1, 2] (row: Integer) {
							expect row::isGreaterThan(0)
						}
					}`,
					{ tests: true },
				),
			).toBe(true)
		})

		// The Help can not read the rows, so it hands back the reader's own
		// Parameter list with the rows as a hole.
		it("should spell the reader's own Parameter where the rows are not written", () => {
			let source = `implementation {
						constant scorelines: List<Integer> = [1, 2]
					}

					tests {
						test "rows" across scorelines (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`

			expect(helpsOf(source)).toEqual([
				"Write the rows as a List: 'across [ … ] (n: Integer)'. A row itself can be any Expression.",
			])
			expect(
				compiles(
					`implementation {
						constant scorelines: List<Integer> = [1, 2]
					}

					tests {
						test "rows" across [1, 2] (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
					{ tests: true },
				),
			).toBe(true)
		})

		it("should refuse a row taken by several Parameters", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [1] (a: Integer, b: Integer) {
							expect a::isGreaterThan(b)
						}
					}`,
				),
			).toEqual(["table-parameters"])
		})

		// Every row is written whole, so nothing is left for a default to fill.
		it("should refuse a default on the row Parameter", () => {
			let source = `implementation {
				type Row = { a: Integer, b: Integer }
			}

			tests {
				test "numbers" across [1, 2] (n: Integer = 5) {
					expect n::isGreaterThan(0)
				}

				test "records" across [{ a = 1, b = 2 }] (row: Row = { b = 9 }) {
					expect row.a::is(1)
				}
			}`

			expect(codesOf(source)).toEqual([
				"table-parameters",
				"table-parameters",
			])
			expect(helpsOf(source)).toEqual([
				"Remove the default, and write every value a row needs in the row itself.",
				"Remove the default, and write every value a row needs in the row itself.",
			])
			expect(
				compiles(
					source.replace(" = 5)", ")").replace(" = { b = 9 })", ")"),
					{ tests: true },
				),
			).toBe(true)
		})

		// A table naming two Parameters has no row Type, so the rows are not
		// measured and the bindings carry Error.
		it("should say nothing about the rows a refused list can not type", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across ["one"] (a: Integer, b: Integer) {
							expect a::isGreaterThan(b)
						}
					}`,
				),
			).toEqual(["table-parameters"])
		})

		// A row is neither an Argument nor a Declaration, so this is the only
		// check that holds it to the Parameter's declared Type.
		it("should refuse a row that does not fit what the Parameter declares", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across ["x"] (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
				),
			).toEqual(["table-row-type-mismatch"])
		})

		// A Pattern Parameter declares its Type where a named one does, so a
		// row that does not fit is told the same way.
		it("should refuse a row a Pattern Parameter takes apart", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [
							{ value = "not a number" },
						] ({ value }: { value: Rational }) {
							expect value::isNot(0/1)
						}
					}`,
				),
			).toEqual(["table-row-type-mismatch"])
		})

		// The name interpolates the row, so an Integer row under a declared
		// Rational would reach `Rational::toString` before the body runs.
		it("should refuse a String row where a Rational was declared", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "row {value}" across [
							{ value = "3" },
						] ({ value }: { value: Rational }) {
							expect value::isNot(0/1)
						}
					}`,
				),
			).toEqual(["table-row-type-mismatch"])
		})

		// An Integer fits where a Rational is declared, a row's member too.
		it("should take an Integer row where a Rational was declared", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "row {value}" across [
							{ value = 3 },
						] ({ value }: { value: Rational }) {
							expect value::is(3/1)
						}
					}`,
				),
			).toEqual([])
		})

		it("should say nothing about rows that fit", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "row {value}" across [
							{ value = 1/2 },
							{ value = 3/4 },
						] ({ value }: { value: Rational }) {
							expect value::isNot(0/1)
						}
					}`,
				),
			).toEqual([])
		})

		// A row is held to assignability, as an Argument is.
		it("should admit a row of a Type the declared one contains", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [
							{ value = 3 },
							{ value = 1/2 },
						] ({ value }: { value: Number }) {
							expect true
						}
					}`,
				),
			).toEqual([])
		})

		// A written row carries its own evidence, so a refinement's predicate
		// is decided while compiling, as for an Argument.
		it("should admit a written row that answers a refinement", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "numbers" across [1, 2, 3] (n: NonZeroInteger) {
							expect n::isNot(0)
						}

						test "lists" across [[1, 2]] (items: NonEmptyList<Integer>) {
							expect items::hasItems()
						}

						test "items" across [[1, 2]] (xs: List<NonZeroInteger>) {
							expect xs::hasItems()
						}
					}`,
				),
			).toEqual([])
		})

		// The row that answers the predicate is admitted and the other refused.
		it("should refuse a written row that fails a refinement", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "numbers" across [1, 0] (n: NonZeroInteger) {
							expect n::isNot(0)
						}
					}`,
				),
			).toEqual(["table-row-type-mismatch"])
		})

		// Without a declared Type the row Type is worked out from the rows, so
		// every row fits. Disagreeing rows make a Union.
		it("should say nothing where the Parameter declares no Type", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [1, "two"] (row) {
							expect true
						}
					}`,
				),
			).toEqual([])
		})

		// One Diagnostic per row, since every row is a test of its own.
		it("should report every row that does not fit, on its own", () => {
			let diagnostics = diagnosticsOf(
				`implementation {}

				tests {
					test "rows" across [
						"x",
						"y",
					] (n: Integer) {
						expect n::isGreaterThan(0)
					}
				}`,
			)

			expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
				"table-row-type-mismatch",
				"table-row-type-mismatch",
			])
			expect(
				diagnostics.map(
					(diagnostic) => diagnostic.position?.start.line,
				),
			).toEqual([5, 6])
		})

		// A benchmark's rows are read by the same enrichment.
		it("should refuse a mistyped row of a benchmark", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						benchmark "counts" across ["x"] (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
				),
			).toEqual(["table-row-type-mismatch"])
		})

		// The Validator walks the rows and the Constants bound off them like
		// any other Statements of the test.
		it("should hold a row to what the Validator asks of every Expression", () => {
			expect(
				codesOf(
					`implementation {
						choice Colour {
							Red,
							Blue,
						}
					}

					tests {
						constant colour: Colour = #Red

						test "reads {n}" across [
							match colour -> Integer {
								case #Red { <- 1 }
							},
						] (n: Integer) {
							expect n::isGreaterThan(0)
						}
					}`,
				),
			).toEqual(["missing-case"])
		})

		// Every row runs the same body, so an inline snapshot would hold a
		// value per row in one slot.
		it("should refuse an inline snapshot in a table test", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "reads {n}" across [1, 2] (n: Integer) {
							expect n::toString() matches snapshot
						}
					}`,
				),
			).toEqual(["inline-snapshot-in-table"])
		})

		it("should refuse an inline snapshot nested in a table test's body", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "reads {n}" across [1, 2] (n: Integer) {
							if n::isGreaterThan(0) {
								expect n::toString() matches snapshot
							}
						}
					}`,
				),
			).toEqual(["inline-snapshot-in-table"])
		})

		it("should take a named snapshot in a table test", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "reads {n}" across [1, 2] (n: Integer) {
							expect n::toString() matches snapshot from "read"
						}
					}`,
				),
			).toEqual([])
		})

		it("should refuse a table that names no row", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "rows" across [1] () {
							expect true
						}
					}`,
				),
			).toEqual(["table-parameters"])
		})
	})

	describe("Snapshots", () => {
		let source = `implementation {
			function greeting(_ name: String) -> String {
				<- "Hello, {name}"
			}
		}

		tests {
			test "renders" {
				expect greeting("Lions") matches snapshot
				expect greeting("Tigers") matches snapshot "Hello, Tigers"
				expect greeting("Bears") matches snapshot from "bears"
			}
		}`

		function snapshotsOf(): Array<common.typed.SnapshotNode> {
			let body = testsOf(sectionOf(source).nodes)[0]?.body ?? []

			return body.map(
				(node) =>
					(node as common.typed.ExpectStatementNode)
						.snapshot as common.typed.SnapshotNode,
			)
		}

		it("reads the three shapes apart", () => {
			expect(
				snapshotsOf().map((snapshot) => [
					snapshot.name,
					snapshot.recorded,
				]),
			).toEqual([
				[null, null],
				[null, "Hello, Tigers"],
				["bears", null],
			])
		})

		// A snapshot records the value rendered through `Printable`, built as
		// the interpolation an author could have written.
		it("records the value through Printable", () => {
			let body = testsOf(sectionOf(source).nodes)[0]?.body ?? []
			let asserted = (body[0] as common.typed.ExpectStatementNode).value

			expect(asserted.nodeType).toBe("InterpolatedStringValue")
			expect(asserted.type).toEqual({ type: "String" })
		})

		it("asks nothing about Booleans", () => {
			expect(codesOf(source)).toEqual([])
		})

		it("refuses a value with nothing to render", () => {
			expect(
				codesOf(
					`implementation {
						choice Colour {
							Red,
							Blue,
						}
					}

					tests {
						test "renders" {
							expect Colour#Red matches snapshot
						}
					}`,
				),
			).toEqual(["snapshot-not-printable"])
		})

		// A value of the Choice is asked for the conformance alone. A bare Case
		// is also annotated at its Choice, which is what the Namespace targets.
		it("records a Choice once the conformance is declared", () => {
			let colours = (declared: string, value: string) => `implementation {
						choice Colour {
							Red,
							Blue,
						}

						${declared}

						constant favourite${value}
					}

					tests {
						test "renders" {
							expect favourite matches snapshot
						}
					}`
			let printable = "namespace Colours for Colour is Printable {}"

			expect(helpsOf(colours("", ": Colour = #Red"))).toEqual([
				"Declare a 'Printable' conformance for it — 'namespace … for Colour is Printable { … }'.",
				"Or snapshot a String you build yourself.",
			])
			expect(helpsOf(colours("", " = Colour#Red"))).toEqual([
				"Declare a 'Printable' conformance for 'Colour' and annotate the value at it — a bare Case binds the Case, not the Choice.",
				"Or snapshot a String you build yourself.",
			])
			expect(
				compiles(colours(printable, ": Colour = #Red"), {
					tests: true,
				}),
			).toBe(true)
			expect(
				compiles(colours(printable, ": Colour = Colour#Red"), {
					tests: true,
				}),
			).toBe(true)
		})

		// A Function Type belongs to no Module, so the orphan rule wants it
		// named by an alias of this one before the alias conforms.
		it("offers a Function value the conformance that records it", () => {
			let double = `function double(_ n: Integer) -> Integer {
				<- n
			}`
			let snapshot = `tests {
				test "renders" {
					expect double matches snapshot
				}
			}`

			expect(
				helpsOf(`implementation {
					${double}
				}

				${snapshot}`),
			).toEqual([
				"Write 'type … = (_: Integer) -> Integer' in this Module, and make the alias conform.",
				"Or snapshot a String you build yourself.",
			])
			expect(
				codesOf(`implementation {
					${double}

					type Doubling = (_: Integer) -> Integer

					namespace Shown for Doubling is Printable {
						toString() -> String {
							<- "a doubler"
						}
					}
				}

				${snapshot}`),
			).toEqual([])
		})

		// The alias declares the Type Parameter it can not see, and the Namespace
		// infers it.
		it("offers a generic Function value a Namespace that infers its Types", () => {
			let generic = `function generic<T>(_ x: T) -> T {
				<- x
			}`
			let snapshot = `tests {
				test "renders" {
					expect generic matches snapshot
				}
			}`

			expect(
				helpsOf(`implementation {
					${generic}
				}

				${snapshot}`),
			).toEqual([
				"Write 'type …<T> = (_: T) -> T' in this Module, and make the alias conform.",
				"Or snapshot a String you build yourself.",
			])
			expect(
				codesOf(`implementation {
					${generic}

					type Same<T> = (_: T) -> T

					namespace Shown<T> for Same<T> is Printable {
						toString() -> String {
							<- "generic"
						}
					}
				}

				${snapshot}`),
			).toEqual([])
		})
	})

	// A benchmark differs from a test only in what running it means. The form
	// reaches the lowering, its baseline key is spelled for the run, and
	// `for any` is refused.
	describe("Benchmarks", () => {
		let source = `implementation {
			function double(_ value: Integer) -> Integer {
				<- value::add(value)
			}
		}

		tests {
			test "doubles" {
				expect double(2)::is(4)
			}

			benchmark "doubling" {
				expect double(500)::is(1000)
			}
		}`

		it("should carry the Keyword that opened the item onto the node", () => {
			expect(
				testsOf(sectionOf(source).nodes).map((node) => node.form),
			).toEqual(["test", "benchmark"])
		})

		it("should say in the manifest which entries are benchmarks", () => {
			expect(
				simplifiedSectionOf(source).tests.map((entry) => [
					entry.name,
					entry.benchmark,
				]),
			).toEqual([
				["doubles", false],
				["doubling", true],
			])
		})

		it("should put the stored key on every manifest entry", () => {
			expect(
				simplifiedSectionOf(source).tests.map((entry) => entry.key),
			).toEqual(["doubles", "doubling"])
		})

		// Baselines are stored beside their file, so the key leaves out the
		// Module path and survives a move.
		it("should spell a stored key without the Module path", () => {
			expect(
				relativeIdentityKey({
					modulePath: "/Season.es",
					suitePath: ["a/b"],
					name: "c",
				}),
			).toBe("a\\/b/c")
		})

		it("should key a benchmark on the suites around it", () => {
			let section = simplifiedSectionOf(
				`implementation {}

				tests {
					suite "Standing" {
						benchmark "ranks the table" {
							expect true
						}
					}
				}`,
			)

			expect(section.tests.map((entry) => entry.key)).toEqual([
				"Standing/ranks the table",
			])
		})

		// Each row is a benchmark with a baseline of its own, keyed with the
		// row as the identity's last step.
		it("should take rows, each keyed by its own entry", () => {
			let section = simplifiedSectionOf(
				`implementation {}

				tests {
					benchmark "sorts {size} rows" across [10, 100] (size: Integer) {
						expect size::isGreaterThan(0)
					}
				}`,
			)
			let rows = section.nodes.find(
				(node) => node.nodeType === "TestRows",
			) as common.typedSimple.TestRowsNode

			expect(
				section.tests.map((entry) => [entry.key, entry.benchmark]),
			).toEqual([
				["sorts {size} rows/0", true],
				["sorts {size} rows/1", true],
			])
			expect(rows.benchmark).toBe(true)
		})

		it("should take the Modifiers a test takes", () => {
			let node = testsOf(
				sectionOf(
					`implementation {}

					tests {
						benchmark "doubling" tagged slow {
							expect true
						}
					}`,
				).nodes,
			)[0]

			expect(node?.form).toBe("benchmark")
			expect(node?.tags).toEqual(["slow"])
		})

		it("should refuse a benchmark over values the runner makes up", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						benchmark "sorting" for any (n: Integer) {
							expect n::isGreaterThanOrEqualTo(n)
						}
					}`,
				),
			).toEqual(["benchmark-for-any"])
		})

		// The refusal stops the run, but an Editor still draws off the enriched
		// Parameters.
		it("should keep enriching a refused benchmark's Parameters", () => {
			let node = testsOf(
				analyse(
					`implementation {}

					tests {
						benchmark "sorting" for any (n: Integer) {
							expect n::isGreaterThanOrEqualTo(n)
						}
					}`,
				).program.tests?.nodes ?? [],
			)[0]

			expect(
				node?.properties?.parameters.map((each) => each.name),
			).toEqual(["n"])
		})

		it("should say nothing about an ordinary property test", () => {
			expect(
				codesOf(
					`implementation {}

					tests {
						test "sorting" for any (n: Integer) {
							expect n::isGreaterThanOrEqualTo(n)
						}
					}`,
				),
			).toEqual([])
		})
	})

	describe("The compile mode", () => {
		let source = `implementation {
			constant shipped = 1
		}

		tests {
			test "one" {
				expect shipped::is(1)
			}
		}`

		it("should enrich the section only where a compile asked for it", () => {
			expect(analyse(source).program.tests).not.toBeNull()
			expect(analyse(source, { tests: false }).program.tests).toBeNull()
		})

		it("should not report about a section it did not ask for", () => {
			let broken = `implementation {}

				tests {
					test "one" nonsense {
						expect nothing
					}
				}`

			expect(codesOf(broken)).toEqual([
				"unknown-modifier",
				"unknown-name",
			])
			expect(analyse(broken, { tests: false }).diagnostics).toEqual([])
		})

		it("should leave nothing of the section in the implementation", () => {
			let simplified = simplify(analyse(source).program)

			// The section is carried beside the implementation, not folded into
			// it.
			expect(simplified.implementation.nodes.length).toBe(1)
			expect(simplified.tests).not.toBeNull()
			expect(
				simplify(analyse(source, { tests: false }).program).tests,
			).toBeNull()
		})

		// A build of the fixture is byte for byte the build of the same file
		// with the tests block deleted.
		it("should build the fixture into what the same file without tests builds into", () => {
			let text = readFileSync(fixturePath("Tests.es"), "utf8")

			expect(build(text)).toBe(build(withoutTestsSection(text)))
		})
	})
})

function build(source: string): string {
	let parsed = parseWithDiagnostics(source)

	expect(parsed.diagnostics).toEqual([])

	let enriched = enrich(parsed.program)

	expect(enriched.diagnostics).toEqual([])
	expect(enriched.program.tests).toBeNull()
	expect(validate(enriched.program)).toEqual([])

	return rewrite(optimise(simplify(enriched.program)))
}

// The section as the lowering leaves it: the manifest and the Nodes a runner
// is registered with.
function simplifiedSectionOf(
	source: string,
): common.typedSimple.TestsSectionNode {
	let { program, diagnostics } = analyse(source)

	expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([])

	let simplified = simplify(program, { source })

	expect(simplified.tests).not.toBeNull()

	return simplified.tests as common.typedSimple.TestsSectionNode
}

// The block cut out by its own Position, since the Parser knows where it ends.
function withoutTestsSection(source: string): string {
	let { program } = parseWithDiagnostics(source)
	let section = program.tests

	expect(section).not.toBeNull()

	let lines = source.split("\n")

	lines.splice(
		section!.position.start.line - 1,
		section!.position.end.line - section!.position.start.line + 1,
	)

	return lines.join("\n")
}
