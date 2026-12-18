import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import type { entryPoints, TestEvent } from "@essence-lang/runtime/Testing"
import { registry, registryOf } from "@essence-lang/runtime/Testing"

import { containsErrors } from "../diagnostics/index"
import { compileToMemory } from "../embed/index"
import { enrich } from "../enricher/index"
import { optimise } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import { validate } from "../validator/index"
import { analysedDiagnosticsFor, compiles } from "./followedHelps"

// What a `tests { … }` block emits, and what it does when it runs.

// The stages the CLI runs, with the tests asked for. `simplify` is handed the
// source because the span table carries the text of every instrumented point.
function generate(source: string): string {
	let parsed = parseWithDiagnostics(source)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program, { tests: true, source })

	expect(containsErrors(enriched.diagnostics)).toBe(false)
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(optimise(simplify(enriched.program, { source })))
}

// The same, with the tests left alone, as `essence build` emits.
function build(source: string): string {
	let parsed = parseWithDiagnostics(source)
	let enriched = enrich(parsed.program)

	return rewrite(optimise(simplify(enriched.program)))
}

// Everything from `$testing.register(` on, which is what a tests section
// emits. The whole file would snapshot the standard library prelude too.
function registration(javaScript: string): string {
	let start = javaScript.indexOf("$testing.register(")

	expect(start).toBeGreaterThan(-1)

	return javaScript.slice(start)
}

type Loaded = { $tests: typeof entryPoints }

// Writes the emitted Program to a throwaway module and imports it. The
// emitted imports are absolute paths into this repository's runtime.
async function load(
	javaScript: string,
	extension = ".ts",
): Promise<{ loaded: Loaded; dispose: () => void }> {
	let directory = mkdtempSync(join(tmpdir(), "essence-tests-"))
	let file = join(directory, `program${extension}`)

	writeFileSync(file, javaScript)

	return {
		loaded: (await import(file)) as Loaded,
		dispose: () => rmSync(directory, { recursive: true, force: true }),
	}
}

type Run = {
	events: Array<TestEvent>
	summary: Awaited<ReturnType<typeof entryPoints.run>>
}

// Essence source in, the events its tests emitted out.
//
// WARNING: every program loaded in this process registers into one array,
// shared with other spec files. The count is read just before the load, and
// the run is given only the Modules its own program added.
async function run(
	source: string,
	filters?: Parameters<typeof entryPoints.run>[1]["filters"],
	options: {
		snapshots?: Parameters<typeof entryPoints.run>[1]["snapshots"]
		update?: boolean
	} = {},
): Promise<Run> {
	let before = registry().modules.length
	let { loaded, dispose } = await load(generate(source))
	let modules = loaded.$tests.registry().modules
	// `registryOf` reads no Essence value, so this copy may index the Modules.
	// The run goes through the program's own `$tests`, since every value
	// carries a Type key of the runtime instance that built it.
	let scoped = registryOf(modules.slice(before))
	let events: Array<TestEvent> = []

	try {
		let summary = await loaded.$tests.run(scoped, {
			sink: (event) => events.push(event),
			now: () => 0,
			filters,
			snapshots: options.snapshots,
			update: options.update,
		})

		return { events, summary }
	} finally {
		dispose()
	}
}

function eventsOf(events: Array<TestEvent>, kind: string): Array<TestEvent> {
	return events.filter((event) => event.kind === kind)
}

const twoTests = `implementation {
	constant shipped = 2
}

tests {
	constant doubled = shipped::multiply(with 2)

	suite "arithmetic" {
		test "doubles" {
			expect doubled::is(4)
		}
	}

	test "carries the constant" tagged slow {
		expect shipped::is(2)
	}
}`

const tableTest = `implementation {
	function twice(_ n: Integer) -> Integer {
		<- n::multiply(with 2)
	}
}

tests {
	test "{n} doubled" across [1, 2, 3] (n: Integer) {
		expect twice(n)::isLessThan(6)
	}
}`

const snapshotTest = `implementation {
	function greeting(_ name: String) -> String {
		<- "Hello, {name}"
	}
}

tests {
	test "renders" {
		expect greeting("Lions") matches snapshot
		expect greeting("Tigers") matches snapshot "Hello, Tigers"
		expect greeting("Bears") matches snapshot from "bears"
		expect greeting("Wolves") matches snapshot "Hello, Foxes"
	}
}`

describe("Test codegen — the emitted shape", () => {
	it("registers one manifest for the Module and publishes the way in", () => {
		let javaScript = generate(twoTests)

		expect(javaScript).toContain("$testing.register({")
		expect(javaScript).toContain(
			"export const $tests = $testing.entryPoints;",
		)
		expect(javaScript).toContain('import * as $testing from "')
	})

	it("emits nothing at all for a build", () => {
		let javaScript = build(twoTests)

		expect(javaScript).not.toContain("$testing")
		expect(javaScript).not.toContain("$tests")
	})

	it("writes the section as one Function of the per-test context", () => {
		expect(generate(twoTests)).toContain("run: $context => {")
	})

	it("numbers each test and registers it where it was written", () => {
		let emitted = registration(generate(twoTests))

		expect(emitted).toContain("$testing.entry($context, 0, null, () => {")
		expect(emitted).toContain("$testing.entry($context, 1, null, () => {")
	})

	it("keeps the golden shape of a whole registration", () => {
		expect(registration(generate(twoTests))).toMatchSnapshot()
	})

	it("hands an interpolated name over where the test stands", () => {
		let javaScript = generate(`implementation {
			constant scored = 2
		}

		tests {
			test "{scored} is a win" {
				expect scored::is(2)
			}
		}`)

		expect(javaScript).toContain(
			'$testing.entry($context, 0, String.createString("" + Integer.toString__overload$1(scored).value + " is a win"), () => {',
		)
	})

	it("traces a call and a member read, and leaves a name alone", () => {
		let javaScript = generate(`implementation {
			type Standing = { team: String, points: Integer }

			function leader() -> Standing {
				<- { team = "Lions", points = 19 }
			}
		}

		tests {
			test "one" {
				expect leader().points::isGreaterThan(10)
			}
		}`)

		expect(javaScript).toContain("$testing.trace($context, 1, leader())")
		expect(javaScript).toMatch(
			/\$testing\.trace\(\$context, 2, \$testing\.trace\(\$context, 1, leader\(\)\)\.points\)/,
		)
	})

	it("ends the test at a failed constant and binds after it", () => {
		let javaScript = generate(`implementation {
			constant rows = [1, 2]
		}

		tests {
			test "one" {
				constant #Value(first) = rows::firstItem()

				expect first::is(1)
			}
		}`)

		// One call rather than a guarded early return. The runtime unwinds a
		// failed `constant`, so the Constants the Matcher binds after it are
		// never reached.
		expect(javaScript).toMatch(
			/\$testing\.taken\(\$context, \d+, [\s\S]*?\);\n\s*const first =/,
		)
		expect(javaScript).not.toContain("!$testing.taken")
	})

	// An assertion's Matcher is a Match Handler standing on its own, so
	// `compile-type-tests` compiles it to the same tag test.
	it("compiles an assertion's Matcher to the tag test a Handler gets", () => {
		let javaScript = generate(`implementation {
			constant rows = [1, 2]
		}

		tests {
			test "one" {
				constant #Value(first) = rows::firstItem()

				expect first::is(1)
			}
		}`)

		expect(javaScript).toContain(
			'(_self => _self[$type.typeKeySymbol] === "Optional#Value")' +
				"($assertion_7_30)",
		)
		expect(javaScript).not.toContain("$type.isValueOfType($assertion")
	})

	it("says which two values a comparison compared", () => {
		let javaScript = generate(`implementation {}

		tests {
			test "one" {
				expect 3::is(3)
			}
		}`)

		expect(javaScript).toMatch(
			/\{\n\s*kind: "is",\n\s*left: 1,\n\s*right: 2\n\s*\}/,
		)
	})

	it("says nothing about a comparison an assertion is not", () => {
		let javaScript = generate(`implementation {}

		tests {
			test "one" {
				expect true
			}
		}`)

		expect(javaScript).toContain(
			"$testing.expected($context, 0, Boolean.createBoolean(true).value, null)",
		)
	})

	it("emits a suite as a Scope of its own, so its Constants can shadow", () => {
		let javaScript = generate(`implementation {}

		tests {
			constant rows = 1

			suite "inner" {
				constant rows = 2

				test "one" {
					expect rows::is(2)
				}
			}
		}`)

		expect(javaScript).toMatch(
			/const rows = \$pool_\d+;\n\s*\$testing\.scope\(\$context, 0, 1, \(\) => \{\n\s*const rows = \$pool_\d+;/,
		)
	})

	// The indices are the half-open run of the manifest the suite holds, and a
	// nested run lies inside its parent's. A run can skip a whole branch at its
	// head.
	it("carries the run of tests every suite holds, nested ones included", () => {
		let javaScript = generate(`implementation {}

		tests {
			suite "outer" {
				test "one" {
					expect true
				}

				suite "inner" {
					test "two" {
						expect true
					}
				}
			}

			suite "beside" {
				test "three" {
					expect true
				}
			}
		}`)

		expect(
			[
				...javaScript.matchAll(
					/\$testing\.scope\(\$context, (\d+), (\d+)/g,
				),
			].map((match) => [Number(match[1]), Number(match[2])]),
		).toEqual([
			[0, 2],
			[1, 2],
			[2, 3],
		])
	})

	// A benchmark is the same call with its baseline key before the body. The
	// key tells the runtime to time the body rather than run it once.
	it("emits a benchmark as the sibling of the entry call", () => {
		let emitted = registration(
			generate(`implementation {}

			tests {
				test "one" {
					expect true
				}

				benchmark "doubling" {
					expect true
				}
			}`),
		)

		expect(emitted).toContain("$testing.entry($context, 0, null, () => {")
		expect(emitted).toContain(
			"$testing.benchmark($context, 1, null, () => {",
		)
		expect(emitted).toContain('key: "doubling"')
	})

	it("emits the rows of a benchmark keyed entry by entry", () => {
		let emitted = registration(
			generate(`implementation {}

			tests {
				benchmark "sorts {size} rows" across [10, 100] (size: Integer) {
					expect size::isGreaterThan(0)
				}
			}`),
		)

		expect(emitted).toContain("$testing.benchmarkRows($context, 0, [")
		expect(emitted).toContain('key: "sorts {size} rows/0"')
		expect(emitted).toContain('key: "sorts {size} rows/1"')
	})
})

describe("Test codegen — the span table", () => {
	it("carries the source of every instrumented point", () => {
		let javaScript = generate(`implementation {
			constant shipped = 2
		}

		tests {
			test "one" {
				expect shipped::is(2)
			}
		}`)
		let emitted = registration(javaScript)

		expect(emitted).toContain('source: "shipped::is(2)"')
		expect(emitted).toContain('source: "shipped"')
		expect(emitted).toContain('source: "2"')
	})

	it("spans the Matcher and the value of an assertion that takes one apart", () => {
		let javaScript = generate(`implementation {
			constant shipped = Integer.parse("2")
		}

		tests {
			test "one" {
				constant #Value(count) = shipped
			}
		}`)

		expect(registration(javaScript)).toContain(
			'source: "#Value(count) = shipped"',
		)
	})

	// The Type stands behind the value, so the span starts at the value.
	it("spans the value and the Type of a Type assertion", () => {
		let javaScript = generate(`implementation {
			constant shipped: Integer | String = 2
		}

		tests {
			test "one" {
				require shipped: Integer
			}
		}`)

		expect(registration(javaScript)).toContain('source: "shipped: Integer"')
	})

	it("has no source to carry where the Module's text was not handed over", () => {
		let source = `implementation {
			constant shipped = 2
		}

		tests {
			test "one" {
				expect shipped::is(2)
			}
		}`
		let parsed = parseWithDiagnostics(source)
		let enriched = enrich(parsed.program, { tests: true, source })
		let javaScript = rewrite(optimise(simplify(enriched.program)))

		expect(registration(javaScript)).toContain('source: ""')
	})
})

describe("Test codegen — running what was emitted", () => {
	it("runs each test and reports what it did", async () => {
		let { events, summary } = await run(twoTests)

		expect(summary).toMatchObject({ passed: 2, failed: 0, skipped: 0 })
		expect(
			eventsOf(events, "test-start").map((event) =>
				event.kind === "test-start" ? event.name : "",
			),
		).toEqual(["doubles", "carries the constant"])
	})

	it("folds a suite into the identity and the reported path", async () => {
		let { events } = await run(twoTests)
		let started = eventsOf(events, "test-start")[0]

		expect(started).toMatchObject({
			id: "/arithmetic/doubles",
			suitePath: ["arithmetic"],
		})
	})

	it("carries a test's effective tags into selection", async () => {
		let { summary } = await run(twoTests, { skipTags: ["slow"] })

		expect(summary).toMatchObject({ passed: 1, deselected: 1 })
	})

	it("runs a provided Method of a Protocol the tests block declares", async () => {
		let { summary } = await run(`implementation {
			constant shipped = 1
		}

		tests {
			protocol Tagged {
				tag() -> String

				shout() -> String {
					<- @::tag()::append("!")
				}
			}

			type Box = { n: Integer }

			namespace Boxes for Box is Tagged {
				tag() -> String {
					<- "b{@.n}"
				}
			}

			test "shouts" {
				constant box: Box = { n = shipped }
				expect box::shout()::is("b1!")
			}
		}`)

		expect(summary).toMatchObject({ passed: 1, failed: 0 })
	})

	it("fills in a native's default in a static call an assertion traces", async () => {
		let { summary } = await run(`implementation {
			constant shipped = 1
		}

		tests {
			test "defaults" {
				expect Number.pi()::is(Number.pi(toPlaces 20))
			}
		}`)

		expect(summary).toMatchObject({ passed: 1, failed: 0 })
	})

	it("explains a failure out of the values it was built from", async () => {
		let { events } = await run(`implementation {
			type Standing = { team: String, points: Integer }

			function leader() -> Standing {
				<- { team = "Lions", points = 19 }
			}

			function second() -> Standing {
				<- { team = "Tigers", points = 16 }
			}
		}

		tests {
			test "the leader is two points clear" {
				expect leader().points::subtract(second().points)::is(2)
			}
		}`)
		let failure = eventsOf(events, "test-fail")[0]

		expect(failure).toMatchObject({
			failures: [
				{
					form: "expect",
					span: {
						source: "leader().points::subtract(second().points)::is(2)",
					},
					values: [
						{ span: { source: "leader()" } },
						{ span: { source: "leader().points" }, value: "19" },
						{ span: { source: "second()" } },
						{ span: { source: "second().points" }, value: "16" },
						{
							span: {
								source: "leader().points::subtract(second().points)",
							},
							value: "3",
						},
						{ span: { source: "2" }, value: "2" },
					],
					comparison: { kind: "is", left: "3", right: "2" },
				},
			],
		})
	})

	// A Function prints as `Function` whichever it is, so a failure names only what
	// it was called with and what it answered.
	it("leaves a Function out of the values of a failure", async () => {
		let { events } = await run(`implementation {
			type Rule = { name: String, allows: (_: Integer) -> Boolean }

			constant even: Rule = {
				name = "even",
				allows = (_ n: Integer) -> Boolean { <- n::isEven() },
			}

			function above(_ limit: Integer) -> (_: Integer) -> Boolean {
				<- (_ n: Integer) -> Boolean { <- n::isGreaterThan(limit) }
			}
		}

		tests {
			test "read from a Record" {
				expect even.allows(3)
			}

			test "answered by a call" {
				expect above(2::add(1))(3)
			}

			test "handed on" {
				expect [1, 3]::everyItem(where even.allows)::hasItems()
			}
		}`)

		expect(
			eventsOf(events, "test-fail").map((event) =>
				event.kind === "test-fail"
					? event.failures[0]?.values.map((value) => [
							value.span?.source,
							value.value,
						])
					: null,
			),
		).toEqual([
			[],
			[["2::add(1)", "3"]],
			[["[1, 3]::everyItem(where even.allows)", "[]"]],
		])
	})

	// A `define` in an assertion reports what each Condition answered and what
	// the arm that held answered with. An arm nobody took traces nothing.
	it("explains a failure through the arms of a define", async () => {
		let { events } = await run(`implementation {
			function grade(_ score: Integer) -> String {
				<- define {
					as "A" if score::isGreaterThanOrEqualTo(90)
					as "B" otherwise
				}
			}
		}

		tests {
			test "one" {
				expect define {
					as grade(85) if grade(95)::is("A")
					as "nope" otherwise
				}::is("A")
			}
		}`)
		let failure = eventsOf(events, "test-fail")[0]

		expect(
			failure?.kind === "test-fail"
				? failure.failures[0]?.values.map((value) => [
						value.span?.source,
						value.value,
					])
				: null,
		).toEqual([
			["grade(95)", '"A"'],
			['grade(95)::is("A")', "true"],
			["grade(85)", '"B"'],
			// The ladder's own value, spelled across the lines it was written
			// on.
			[
				'define {\n\t\t\t\t\tas grade(85) if grade(95)::is("A")\n\t\t\t\t\tas "nope" otherwise\n\t\t\t\t}',
				'"B"',
			],
			['"A"', '"A"'],
		])
	})

	// Each alternative is its own test, and the assertion holds when one does.
	it("passes a 'require' when any of its alternatives matches", async () => {
		let { events, summary } = await run(`implementation {
			choice Reason { Cycle { at: Integer }, Missing { at: Integer }, Other }
		}

		tests {
			test "a cycle" {
				constant reason: Reason = #Cycle({ at = 3 })

				constant #Cycle({ at }) | #Missing({ at }) = reason

				expect at::is(3)
			}

			test "a missing one" {
				constant reason: Reason = #Missing({ at = 4 })

				constant #Cycle({ at }) | #Missing({ at }) = reason

				expect at::is(4)
			}

			test "another" {
				constant reason: Reason = #Other

				constant #Cycle | #Missing = reason
			}
		}`)

		expect(summary).toMatchObject({ passed: 2, failed: 1 })
		expect(
			eventsOf(events, "test-fail").map((event) =>
				event.kind === "test-fail" ? event.name : "",
			),
		).toEqual(["another"])
	})

	// The count is asked before any item is read, and each binding reads its
	// item or the rest.
	it("passes a 'require' whose List Pattern finds its items", async () => {
		let { events, summary } = await run(`implementation {}

		tests {
			test "long enough" {
				constant items = [1, 2, 3]

				constant [first, ...middle, last] = items

				expect first::is(1)
				expect middle::is([2])
				expect last::is(3)
			}

			test "too short" {
				constant items: List<Integer> = [1]

				constant [first, _, ...] = items
			}
		}`)

		expect(summary).toMatchObject({ passed: 1, failed: 1 })
		expect(
			eventsOf(events, "test-fail").map((event) =>
				event.kind === "test-fail" ? event.name : "",
			),
		).toEqual(["too short"])
	})

	// `constant MATCHER = EXPR` has no expression tree at the assertion to take
	// apart, so the subject Expression is instrumented instead.
	it("explains a failed Matcher out of what its subject held", async () => {
		let { events } = await run(`implementation {
			function rows() -> List<Integer> {
				<- []
			}
		}

		tests {
			test "the first row" {
				constant #Value(first) = rows()::firstItem()
			}
		}`)
		let failure = eventsOf(events, "test-fail")[0]

		expect(failure).toMatchObject({
			failures: [
				{
					form: "constant",
					values: [
						{ span: { source: "rows()" }, value: "[]" },
						{
							span: { source: "rows()::firstItem()" },
							value: "Optional#Empty",
						},
					],
				},
			],
		})
	})

	it("diffs the two Records an `is` compared", async () => {
		let { events } = await run(`implementation {
			type Standing = { team: String, points: Integer }

			function leader() -> Standing {
				<- { team = "Lions", points = 19 }
			}
		}

		tests {
			test "one" {
				expect leader()::is({ team = "Lions", points = 20 })
			}
		}`)
		let failure = eventsOf(events, "test-fail")[0]

		expect(
			failure?.kind === "test-fail"
				? failure.failures[0]?.comparison?.diff
				: null,
		).toEqual([
			{ kind: "same", text: "{" },
			{ kind: "same", text: '    team = "Lions",' },
			{ kind: "left", text: "    points = 19," },
			{ kind: "right", text: "    points = 20," },
			{ kind: "same", text: "}" },
		])
	})

	it("records every failed expect and carries on", async () => {
		let { events, summary } = await run(`implementation {}

		tests {
			test "one" {
				expect false
				expect true
				expect false
			}
		}`)

		expect(summary.failed).toBe(1)
		expect(eventsOf(events, "expect").length).toBe(3)
		expect(
			events.find((event) => event.kind === "test-fail"),
		).toMatchObject({ expectations: 3 })
	})

	it("stops the test at a failed require", async () => {
		let { events, summary } = await run(`implementation {
			constant rows: List<Integer> = []
		}

		tests {
			test "one" {
				constant #Value(first) = rows::firstItem()

				expect first::is(1)
			}
		}`)

		expect(summary.failed).toBe(1)
		expect(eventsOf(events, "expect").length).toBe(1)
	})

	it("binds through a Matcher when the require holds", async () => {
		let { summary } = await run(`implementation {
			constant rows = [1, 2]
		}

		tests {
			test "one" {
				constant #Value(first) = rows::firstItem()

				expect first::is(1)
			}
		}`)

		expect(summary).toMatchObject({ passed: 1, failed: 0 })
	})

	it("registers a skipped test with its reason and never runs it", async () => {
		let { events, summary } = await run(`implementation {}

		tests {
			test "one" skipped "waiting on the redesign" {
				expect false
			}
		}`)

		expect(summary).toMatchObject({ passed: 0, failed: 0, skipped: 1 })
		expect(
			events.find((event) => event.kind === "test-skip"),
		).toMatchObject({ reason: "waiting on the redesign" })
	})

	it("runs only the focused tests, and says the run had one", async () => {
		let { events, summary } = await run(`implementation {}

		tests {
			test "one" {
				expect true
			}

			test "two" focused {
				expect true
			}
		}`)

		expect(summary).toMatchObject({
			passed: 1,
			deselected: 1,
			focused: true,
		})
		expect(
			events.find((event) => event.kind === "test-deselected"),
		).toMatchObject({ reason: "not-focused" })
	})

	it("renders an interpolated name for the report", async () => {
		let { events } = await run(`implementation {}

		tests {
			constant scored = 2
			constant conceded = 0

			test "{scored}-{conceded} is a win" {
				expect true
			}
		}`)

		expect(
			events.find((event) => event.kind === "test-start"),
		).toMatchObject({
			id: "/{scored}-{conceded} is a win",
			name: "2-0 is a win",
		})
	})

	it("evaluates the setup afresh for every test", async () => {
		let { events } = await run(`import {
	from host { terminal }
}

implementation {}

		tests {
			// Printing is the one thing in the setup that can SEE how often the
			// setup ran — the values are immutable, so nothing else could tell.
			constant greeting = terminal::print("setup")

			test "one" {
				expect true
			}

			test "two" {
				expect true
			}
		}`)

		expect(
			eventsOf(events, "output").map((event) =>
				event.kind === "output" ? event.id : "",
			),
		).toEqual(["/one", "/two"])
	})

	// A test evaluates afresh only the bindings it can see, so a suite's setup
	// does not run for a test beside the suite. Printing shows which ran.
	it("evaluates the setup of the suites a test is in, and no others", async () => {
		let { events } = await run(`import {
	from host { terminal }
}

implementation {}

		tests {
			constant section = terminal::print("section")

			suite "inner" {
				constant inner = terminal::print("inner")

				test "one" {
					expect true
				}
			}

			test "two" {
				expect true
			}
		}`)

		expect(
			eventsOf(events, "output").map((event) =>
				event.kind === "output" ? [event.id, event.text.trim()] : [],
			),
		).toEqual([
			["/inner/one", "section"],
			["/inner/one", "inner"],
			["/two", "section"],
		])
	})

	it("keeps a Constant nothing but a test reads", async () => {
		// Only the tests section reads `shipped`, so `eliminate-dead-code` must
		// walk the section to keep the Constant.
		let { summary } = await run(twoTests)

		expect(summary).toMatchObject({ passed: 2, failed: 0 })
	})

	it("asserts from inside a Match Handler of a test body", async () => {
		let { summary } = await run(`implementation {
			choice Outcome { Win, Draw, Loss }
		}

		tests {
			function pointsFor(_ outcome: Outcome) -> Integer {
				<- match outcome -> Integer {
					case #Win  { <- 3 }
					case #Draw { <- 1 }
					case #Loss { <- 0 }
				}
			}

			namespace Helper for Integer {
				static three() -> Integer {
					<- 3
				}
			}

			constant outcome: Outcome = #Win

			test "one" {
				match outcome -> {} {
					case #Win {
						expect pointsFor(outcome)::is(Helper.three())

						<- {}
					}
					case _ {
						expect false

						<- {}
					}
				}
			}
		}`)

		expect(summary).toMatchObject({ passed: 1, failed: 0 })
	})

	it("keeps what a test wrote to itself", async () => {
		let { events } = await run(`import {
	from host { terminal }
}

implementation {}

		tests {
			test "one" {
				terminal::print("from the test")

				expect true
			}

			test "two" {
				expect true
			}
		}`)

		expect(eventsOf(events, "output")).toEqual([
			{
				schema: 1,
				kind: "output",
				id: "/one",
				stream: "output",
				text: "from the test\n",
			},
		])
	})
})

// A test body may `complete` whatever it likes, and the runner waits for it.
// Output after a wait belongs to the test that wrote it, and tests run in the
// order they were written.
describe("Test codegen — a test that completes", () => {
	it("waits for what a test body completes", async () => {
		let { events, summary } = await run(`import {
	from "essence:async" { Async }
}

implementation {
			function doubled(_ value: Integer) -> Future<Integer> {
				constant half = complete Async.deferred(() { <- value })

				<- half::multiply(with 2)
			}
		}

		tests {
			test "one" {
				constant answered = complete doubled(21)

				expect answered::is(42)
			}
		}`)

		expect(summary.passed).toBe(1)
		expect(summary.failed).toBe(0)
		expect(eventsOf(events, "expect").length).toBe(1)
	})

	// The operand's own answer is a Future, so the parts it is built from and
	// the completed value are what a failure shows.
	it("explains a failure out of what a completed call was built from", async () => {
		let { events } = await run(`import {
	from "essence:async" { Async }
}

implementation {
			function later(_ value: Integer) -> Future<Integer> {
				<- complete Async.deferred(() { <- value })
			}
		}

		tests {
			test "one" {
				constant x = 2

				expect [complete later(x::negate())]::is([4])
			}
		}`)
		let failure = eventsOf(events, "test-fail")[0]

		expect(
			failure?.kind === "test-fail"
				? failure.failures[0]?.values.map((value) => [
						value.span?.source,
						value.value,
					])
				: null,
		).toEqual([
			["x::negate()", "-2"],
			["complete later(x::negate())", "-2"],
			["[complete later(x::negate())]", "[ -2 ]"],
			["[4]", "[ 4 ]"],
		])
	})

	it("keeps the output a test writes after a wait", async () => {
		let { events } = await run(`import {
	from host { terminal }
	from "essence:async" { Async }
}

implementation {}

		tests {
			test "first" {
				terminal::print("before")

				constant waited = complete Async.deferred(() { <- 1 })

				terminal::print("after")
				expect waited::is(1)
			}

			test "second" {
				terminal::print("beside")
				expect true
			}
		}`)

		expect(
			eventsOf(events, "output").map((event) =>
				event.kind === "output" ? [event.id, event.text] : null,
			),
		).toEqual([
			["/first", "before\n"],
			["/first", "after\n"],
			["/second", "beside\n"],
		])
	})

	it("reports a failure a test reaches after a wait", async () => {
		let { summary, events } = await run(`import {
	from "essence:async" { Async }
}

implementation {}

		tests {
			test "one" {
				constant waited = complete Async.deferred(() { <- 1 })

				expect false
			}
		}`)

		expect(summary.failed).toBe(1)
		expect(eventsOf(events, "expect").length).toBe(1)
	})

	it("waits for a setup Constant every test of the section reads", async () => {
		let { summary } = await run(`import {
	from "essence:async" { Async }
}

implementation {}

		tests {
			constant shared = complete Async.deferred(() { <- 7 })

			test "one" {
				expect shared::is(7)
			}

			test "two" {
				expect shared::is(7)
			}
		}`)

		expect(summary.passed).toBe(2)
		expect(summary.failed).toBe(0)
	})

	it("waits for a row of a table test", async () => {
		let { summary } = await run(`import {
	from "essence:async" { Async }
}

implementation {}

		tests {
			test "row {value}" across [
				{ value = 1 },
				{ value = 2 },
			] ({ value }: { value: Integer }) {
				constant doubled = complete Async.deferred(() { <- value::multiply(with 2) })

				expect doubled::is(value::multiply(with 2))
			}
		}`)

		expect(summary.passed).toBe(2)
		expect(summary.failed).toBe(0)
	})

	// Work a test leaves running is stopped when the test ends, so it can not
	// print into the next test or keep the runner open.
	it("stops work a test left running when the test ends", async () => {
		let { events, summary } = await run(`import {
	from host {
		terminal
		timer
	}
}

implementation {
			function late(_ name: String, after milliseconds: Integer) -> Future<{}> {
				complete timer::sleep(milliseconds milliseconds)

				terminal::print("{name}: printed late")

				<- {}
			}
		}

		tests {
			test "one" {
				terminal::print("one: printed now")

				start late("one", after 10)

				expect true
			}

			test "two" {
				terminal::print("two: printed now")

				constant waited = complete timer::sleep(milliseconds 60)

				expect true
			}
		}`)

		expect(summary.passed).toBe(2)
		expect(
			eventsOf(events, "output").map((event) =>
				event.kind === "output" ? [event.id, event.text] : null,
			),
		).toEqual([
			["/one", "one: printed now\n"],
			["/two", "two: printed now\n"],
		])
	})

	it("gives a test body that starts work a context of its own", async () => {
		let code = generate(`import {
	from host { timer }
}

implementation {}

		tests {
			test "one" {
				start timer::sleep(milliseconds 3000)

				expect true
			}
		}`)

		expect(code).toContain("let $ctx = $future.root()")
		expect(code).toContain("$ctx.controller.abort()")
	})

	it("leaves a test that reaches for no context without one", async () => {
		let code = generate(`implementation {}

		tests {
			test "one" {
				expect true
			}
		}`)

		expect(code).not.toContain("$future.root()")
		expect(code).not.toContain("$ctx")
	})

	it("leaves a test that completes nothing synchronous", async () => {
		let code = generate(`implementation {}

		tests {
			test "one" {
				expect true
			}
		}`)

		expect(code).toContain("run: $context => {")
		expect(code).not.toContain("await ")
	})
})

// A `with` hands the host a capability for one test, or for a suite's setup
// and every test inside it. The innermost one wins.
const hostedTests = `import {
	from host { http }
	from "essence:http" { Http }
}

implementation {
	function statusOf(_ url: String) -> Future<Integer> {
		constant answered = complete http::get(url)

		<- answered
			::map((response) { <- response.status })
			::value(defaultingTo 0)
	}
}

tests {
	constant teapot = Http.answering((request) {
		<- #Value({ status = 418, headers = [=], body = request.url })
	})

	test "reaches no host by default" {
		constant status = complete statusOf("https://example.test/")

		expect status::is(0)
	}

	test "hands in its own" with { http = teapot } {
		constant status = complete statusOf("https://example.test/")

		expect status::is(418)
	}

	suite "covers its setup" with {
		http = Http.answering((request) {
			<- #Value({ status = 201, headers = [=], body = "" })
		}),
	} {
		constant early = complete statusOf("x")

		test "setup saw it" {
			expect early::is(201)
		}

		test "an inner one wins" with { http = teapot } {
			constant status = complete statusOf("y")

			expect status::is(418)
		}
	}

	test "rows {n}" with { http = teapot } across [1, 2] (n: Integer) {
		constant status = complete statusOf("{n}")

		expect status::is(418)
	}
}`

describe("Test codegen — a test that hands in capabilities", () => {
	it("wraps what it runs in 'withHost', reading the value at each call", () => {
		let code = generate(hostedTests)

		expect(code).toContain("$host.withHost({")
		expect(code).toContain("http: teapot")
	})

	it("runs each test and setup under the capability it was handed", async () => {
		let { summary } = await run(hostedTests)

		expect(summary).toMatchObject({ passed: 6, failed: 0 })
	})
})

// `printed` is what the running test's body has printed so far. See "What a
// test printed" in packages/compiler/src/enricher/DEVELOPMENT.md.
describe("Test codegen — what a test printed", () => {
	const printing = `import {
	from host { terminal }
}

implementation {
	function greet(_ name: String, on terminal: Terminal) -> {} {
		<- terminal::print("Hello, {name}!")
	}
}

tests {
	constant opening = terminal::print("from the setup")

	test "reads what it printed so far" {
		greet("Ada", on terminal)
		expect printed::is("Hello, Ada!\\n")
		greet("Bob", on terminal)
		expect printed::is("Hello, Ada!\\nHello, Bob!\\n")
	}

	test "starts with nothing" {
		expect printed::is("")
	}

	test "leaves the error stream out" {
		terminal::print("seen")
		terminal::print("unseen", to #Error)
		expect printed::is("seen\\n")
	}

	test "reads each row's own" across ["A", "B"] (name: String) {
		greet(name, on terminal)
		expect printed::is("Hello, {name}!\\n")
	}

	test "reads each case's own" for any (word: String) {
		greet(word, on terminal)
		expect printed::is("Hello, {word}!\\n")
	}
}`

	it("reads the body's output, without the setup's or the error stream", async () => {
		let { summary } = await run(printing)

		expect(summary).toMatchObject({ passed: 6, failed: 0 })
	})

	it("fails an expectation the output does not meet", async () => {
		let { summary } = await run(`import {
	from host { terminal }
}

implementation {}

tests {
	test "expects another line" {
		terminal::print("x")
		expect printed::is("y\\n")
	}
}`)

		expect(summary).toMatchObject({ passed: 0, failed: 1 })
	})

	it("asks the running test where it is read", () => {
		expect(generate(printing)).toContain("$testing.printed($context)")
	})
})

describe("Test codegen — a graph of Modules", () => {
	it("publishes one way in for every Module of the bundle", async () => {
		let directory = mkdtempSync(join(tmpdir(), "essence-graph-"))
		let implementation = join(directory, "Standings.es")
		let tests = join(directory, "Standings.tests.es")

		writeFileSync(
			implementation,
			`implementation {
				type Standing = { team: String, points: Integer }

				function leader() -> Standing {
					<- { team = "Lions", points = 19 }
				}
			}

			export {
				Standing
				leader
			}`,
		)
		writeFileSync(
			tests,
			`import {
				from "./Standings.es" { leader }
			}

			tests {
				test "the leader is the Lions" {
					expect leader().team::is("Lions")
				}
			}`,
		)

		let compiled = await compileToMemory(tests, { tests: true })

		expect(compiled.diagnostics).toEqual([])

		let { loaded, dispose } = await load(compiled.code, ".mjs")
		let events: Array<TestEvent> = []

		try {
			let summary = await loaded.$tests.run(loaded.$tests.registry(), {
				sink: (event) => events.push(event),
				now: () => 0,
			})

			expect(summary).toMatchObject({ passed: 1, failed: 0 })
			expect(
				events.find((event) => event.kind === "test-start"),
			).toMatchObject({
				module: expect.stringContaining("Standings.tests.es"),
			})
		} finally {
			dispose()
			rmSync(directory, { recursive: true, force: true })
		}
	})

	// Both Modules' tests blocks declare a `Tagged`, so the two provided
	// consts are told apart as any two Protocols of one name are.
	it("runs a provided Method each Module's tests block declares", async () => {
		let directory = mkdtempSync(join(tmpdir(), "essence-graph-"))
		let tagged = (suffix: string) => `protocol Tagged {
					tag() -> String

					shout() -> String {
						<- @::tag()::append("${suffix}")
					}
				}`

		writeFileSync(
			join(directory, "Doubling.es"),
			`implementation {
				function double(_ n: Integer) -> Integer {
					<- n::multiply(with 2)
				}
			}

			export {
				double
			}

			tests {
				${tagged("!")}

				type Box = { n: Integer }

				namespace Boxes for Box is Tagged {
					tag() -> String {
						<- "b{@.n}"
					}
				}

				test "shouts" {
					constant box: Box = { n = double(1) }
					expect box::shout()::is("b2!")
				}
			}`,
		)
		writeFileSync(
			join(directory, "Main.es"),
			`import {
				from "./Doubling.es" { double }
			}

			implementation {
				constant doubled = double(2)
			}

			tests {
				${tagged("?")}

				namespace Integers for Integer is Tagged {
					tag() -> String {
						<- "i{@}"
					}
				}

				test "asks" {
					expect doubled::shout()::is("i4?")
				}
			}`,
		)

		try {
			let compiled = await compileToMemory(join(directory, "Main.es"), {
				tests: true,
			})

			expect(compiled.diagnostics).toEqual([])

			let { loaded, dispose } = await load(compiled.code, ".mjs")

			try {
				let summary = await loaded.$tests.run(
					loaded.$tests.registry(),
					{
						sink: () => {},
						now: () => 0,
					},
				)

				expect(summary).toMatchObject({ passed: 2, failed: 0 })
			} finally {
				dispose()
			}
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})

	it("names a test compile's bundle differently from a build's", async () => {
		let directory = mkdtempSync(join(tmpdir(), "essence-graph-"))
		let entry = join(directory, "Only.es")

		writeFileSync(
			entry,
			`implementation {
				constant shipped = 1
			}

			tests {
				test "one" {
					expect shipped::is(1)
				}
			}`,
		)

		try {
			let tested = await compileToMemory(entry, { tests: true })
			let built = await compileToMemory(entry)

			expect(tested.bundleHash).not.toBe(built.bundleHash)
			expect(built.code).not.toContain("$testing")
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
})

describe("Test codegen — the Tests.es fixture", () => {
	it("runs end to end, focused test and all", async () => {
		let source = readFileSync(fixturePath("Tests.es"), "utf8")
		let { events, summary } = await run(source)

		// The fixture writes one `focused` test, so a plain run runs that one
		// and deselects the rest.
		expect(summary).toMatchObject({
			passed: 1,
			failed: 0,
			skipped: 1,
			deselected: 23,
			focused: true,
		})
		expect(
			events.find((event) => event.kind === "test-start"),
		).toMatchObject({
			id: "/Standing/outcomeOf/calls a lower score a loss",
			suitePath: ["Standing", "outcomeOf"],
		})
		expect(
			events.find((event) => event.kind === "test-skip"),
		).toMatchObject({ reason: "waiting on the Table redesign" })
	})

	it("runs every test in it once nothing is focused", async () => {
		let source = readFileSync(fixturePath("Tests.es"), "utf8")
		let { summary } = await run(source.replace(" focused {", " {"))

		expect(summary).toMatchObject({
			passed: 24,
			failed: 0,
			skipped: 1,
			deselected: 0,
			focused: false,
		})
	})
})

describe("Test codegen — value comments", () => {
	const probed = `implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}
}

tests {
	constant setup = double(1) //? the setup

	test "answers a line" {
		constant doubled = double(21) //? what came out

		expect doubled::is(42)
	}
}`

	it("records a probed line into the buffer no assertion drains", () => {
		let emitted = registration(generate(probed))

		expect(emitted).toContain("$testing.probe($context,")
		expect(emitted).toContain("$testing.trace($context,")
	})

	it("emits nothing for a build", () => {
		expect(build(probed)).not.toContain("$testing.probe")
	})

	it("reports the value of the line, with the span of the Expression", async () => {
		let { events } = await run(probed)
		let probes = eventsOf(events, "probe")

		expect(probes).toHaveLength(2)
		expect(probes[0]).toMatchObject({
			kind: "probe",
			span: {
				start: { line: 8, column: 19 },
				end: { line: 8, column: 28 },
				source: "double(1)",
			},
			value: "2",
		})
		expect(probes[1]).toMatchObject({
			kind: "probe",
			span: { source: "double(21)" },
			value: "42",
		})
	})

	it("leaves the assertion's own values to the assertion", async () => {
		let { events } = await run(probed)
		let expectations = eventsOf(events, "expect")

		expect(expectations).toHaveLength(1)
		expect(expectations[0]).toMatchObject({ passed: true, values: [] })
	})

	it("answers a bare Expression Statement as well as a Declaration", async () => {
		let { events } = await run(`implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}
}

tests {
	test "answers an Expression" {
		double(3) //?

		expect true
	}
}`)

		expect(eventsOf(events, "probe")[0]).toMatchObject({
			value: "6",
			span: { source: "double(3)" },
		})
	})

	it("answers a line inside a conditional with the turn that ran", async () => {
		let { events } = await run(`implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}
}

tests {
	test "answers a nested line" {
		if true {
			constant nested = double(5) //?

			expect nested::is(10)
		} else {
			constant other = double(6) //?

			expect other::is(12)
		}
	}
}`)
		let probes = eventsOf(events, "probe")

		expect(probes).toHaveLength(1)
		expect(probes[0]).toMatchObject({ value: "10" })
	})

	it("hands one point out per line, however the line was desugared", async () => {
		let { events } = await run(`implementation {
	constant lions = { team = "Lions", points = 19 }
}

tests {
	test "answers a matched line" {
		constant { points = 19 } = lions //?

		expect true
	}
}`)

		expect(eventsOf(events, "probe")).toHaveLength(1)
	})

	it("says nothing about a `//?` written inside a String", async () => {
		let { events } = await run(`tests {
	constant text = "//? not a comment"

	test "writes a value comment" {
		expect text::is("//? not a comment")
	}
}`)

		expect(eventsOf(events, "probe")).toHaveLength(0)
	})

	// A value comment records only inside the tests section, so one outside it
	// is reported.
	it("refuses one written outside the tests section", () => {
		let source = `implementation {
	constant outside = 1 //?
}

tests {
	test "asks nothing" {
		expect true
	}
}`
		let parsed = parseWithDiagnostics(source)
		let enriched = enrich(parsed.program, { tests: true, source })

		expect(
			enriched.diagnostics.map((diagnostic) => [
				diagnostic.code,
				diagnostic.severity,
			]),
		).toEqual([["value-comment-outside-tests", "warning"]])
	})

	// Either half of the Help: the question moves into a test, or the Comment
	// asks nothing. A Warning does not stop a compile, so each is also asked to
	// report nothing.
	it("reports nothing once the Help is followed either way", () => {
		let asked = (implementation: string, test: string) => `implementation {
	${implementation}
}

tests {
	test "rate" {
		${test}
	}
}`
		let followed = [
			asked(
				"constant rate = 3",
				"constant doubled = rate::multiply(with 2) //?\n\t\texpect doubled::is(6)",
			),
			asked(
				"constant rate = 3::multiply(with 2) //",
				"expect rate::is(6)",
			),
		]

		expect(
			analysedDiagnosticsFor(
				asked(
					"constant rate = 3::multiply(with 2) //?",
					"expect rate::is(6)",
				),
				{ tests: true },
			).map((diagnostic) => diagnostic.helps),
		).toEqual([
			[
				"Ask it of a Statement inside the 'tests { … }' block, or write '//' for a Comment that asks nothing.",
			],
		])

		for (let source of followed) {
			expect(compiles(source, { tests: true })).toBe(true)
			expect(analysedDiagnosticsFor(source, { tests: true })).toEqual([])
		}
	})

	it("says nothing about one in a build, where it is an ordinary Comment", () => {
		let source = `implementation {
	constant outside = 1 //?
}

tests {
	test "asks nothing" {
		expect true
	}
}`

		expect(
			enrich(parseWithDiagnostics(source).program).diagnostics,
		).toEqual([])
	})

	it("answers every Constant a test body wrote, asked or not", async () => {
		let { events } = await run(`implementation {
	function double(_ value: Integer) -> Integer {
		<- value::multiply(with 2)
	}
}

tests {
	constant setup = double(1)

	test "answers its own Constants" {
		constant first = double(2)
		constant second = double(first)

		expect second::is(8)
	}
}`)

		expect(
			eventsOf(events, "probe").map((event) =>
				event.kind === "probe" ? [event.span?.source, event.value] : [],
			),
		).toEqual([
			["double(2)", "4"],
			["double(first)", "8"],
		])
	})

	it("emits one call for a whole table and one entry per row", async () => {
		let emitted = registration(generate(tableTest))

		expect(emitted).toContain("$testing.rows($context, 0, [")
		expect(emitted.match(/\$testing\.rows\(/g)).toHaveLength(1)
		expect(emitted).toContain('id: "/{n} doubled/0"')
		expect(emitted).toContain('id: "/{n} doubled/2"')
		expect(emitted).not.toContain('id: "/{n} doubled/3"')
	})

	it("runs the body once per row, under the name that row renders", async () => {
		let { events, summary } = await run(tableTest)

		expect(summary.passed).toBe(2)
		expect(summary.failed).toBe(1)
		expect(
			eventsOf(events, "test-start").map((event) =>
				event.kind === "test-start"
					? [event.name, event.suitePath]
					: [],
			),
		).toEqual([
			["1 doubled", ["{n} doubled"]],
			["2 doubled", ["{n} doubled"]],
			["3 doubled", ["{n} doubled"]],
		])
	})

	// The body is one closure, so a row that is not running costs only its own
	// value.
	it("evaluates one row's body per test", async () => {
		let { events } = await run(`import {
	from host { terminal }
}

implementation {
	function twice(_ n: Integer) -> Integer {
		<- n::multiply(with 2)
	}
}

tests {
	test "{n} doubled" across [1, 2, 3] (n: Integer) {
		terminal::print("ran {n}")

		expect twice(n)::isGreaterThan(0)
	}
}`)

		expect(
			eventsOf(events, "output").map((event) =>
				event.kind === "output" ? event.text : "",
			),
		).toEqual(["ran 1\n", "ran 2\n", "ran 3\n"])
	})

	it("selects a row by its own id", async () => {
		let { events } = await run(tableTest, { ids: ["/{n} doubled/1"] })

		expect(
			eventsOf(events, "test-start").map((event) =>
				event.kind === "test-start" ? event.name : "",
			),
		).toEqual(["2 doubled"])
	})

	it("hands a snapshot the rendered value and the slot to write into", () => {
		let emitted = registration(generate(snapshotTest))

		expect(emitted).toContain("$testing.snapshotted($context, ")
		expect(emitted).toContain('name: "bears"')
		expect(emitted).toContain('recorded: "Hello, Tigers"')
	})

	it("records a new snapshot, matches a recorded one and reports a difference", async () => {
		let { events, summary } = await run(snapshotTest)

		expect(
			eventsOf(events, "snapshot").map((event) =>
				event.kind === "snapshot"
					? [event.name, event.status, event.text]
					: [],
			),
		).toEqual([
			[null, "written", "Hello, Lions"],
			[null, "matched", "Hello, Tigers"],
			["bears", "written", "Hello, Bears"],
			[null, "mismatched", "Hello, Wolves"],
		])
		expect(summary.failed).toBe(1)
	})

	it("compares a stored snapshot with what the run was handed", async () => {
		let { events } = await run(snapshotTest, undefined, {
			snapshots: { "": { bears: "Hello, Bears" } },
		})

		expect(
			eventsOf(events, "snapshot").flatMap((event) =>
				event.kind === "snapshot" && event.name === "bears"
					? [event.status]
					: [],
			),
		).toEqual(["matched"])
	})

	it("records a difference instead of reporting it when asked to", async () => {
		let { events, summary } = await run(snapshotTest, undefined, {
			update: true,
		})

		expect(
			eventsOf(events, "snapshot").flatMap((event) =>
				event.kind === "snapshot" && event.status === "mismatched"
					? [event.text]
					: [],
			),
		).toEqual([])
		expect(summary.failed).toBe(0)
	})

	it("says where a recorded value would be written", async () => {
		let { events } = await run(snapshotTest)
		let first = eventsOf(events, "snapshot")[0]

		expect(first?.kind === "snapshot" ? first.span?.source : "").toBe(
			"snapshot",
		)
	})

	// One entry per row. The rows share a body, so one entry would be
	// overwritten in turn and every later run would report a difference.
	it("keeps a table's stored snapshot per row", async () => {
		let source = `implementation {
	function twice(_ n: Integer) -> Integer {
		<- n::multiply(with 2)
	}
}

tests {
	test "{n} doubled" across [1, 2] (n: Integer) {
		expect twice(n)::toString() matches snapshot from "doubled"
	}
}`
		let { events } = await run(source)

		expect(
			eventsOf(events, "snapshot").map((event) =>
				event.kind === "snapshot"
					? [event.name, event.status, event.text]
					: [],
			),
		).toEqual([
			["doubled [0]", "written", "2"],
			["doubled [1]", "written", "4"],
		])

		let { events: again } = await run(source, undefined, {
			snapshots: { "": { "doubled [0]": "2", "doubled [1]": "4" } },
		})

		expect(
			eventsOf(again, "snapshot").map((event) =>
				event.kind === "snapshot" ? event.status : "",
			),
		).toEqual(["matched", "matched"])
	})

	it("leaves the Constant a Matcher's assertion synthesized alone", async () => {
		let { events } = await run(`implementation {
	constant lions = { team = "Lions", points = 19 }
}

tests {
	test "matches" {
		constant { points = 19 } = lions
	}
}`)

		expect(eventsOf(events, "probe")).toHaveLength(0)
	})
})
