import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import type { common } from "@essence-lang/interfaces"
import type { entryPoints, TestEvent } from "@essence-lang/runtime/Testing"
import { registryOf } from "@essence-lang/runtime/Testing"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import {
	defaultOptimiserOptions,
	optimise,
	type OptimiserOptions,
	optimiserOptionsKey,
	optimiserPassNames,
	unoptimisedOptions,
} from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { simplify } from "../simplifier/index"
import { rewrite } from "../stdlib/rewrite"
import {
	collectCoverage,
	type CoverageSummary,
	type CoveredPointRecord,
	fileCoverageOf,
	mergeCoverage,
	neverConstructed,
	percentageOf,
	toCoverageJson,
	toLcov,
	unrunLines,
} from "../testing/index"
import {
	instrumentCoverage,
	uncountedCoverage,
} from "../testing/instrumentCoverage"
import { validate } from "../validator/index"

// What `instrument-coverage` writes into a Program, what the emitted
// JavaScript then counts, and what a report makes of the counts.

const coverageOptions: OptimiserOptions = {
	enabled: true,
	disabledPasses: new Set(),
	coverage: true,
}

function instrumented(
	source: string,
	options: OptimiserOptions = coverageOptions,
): common.typedSimple.Program {
	let parsed = parseWithDiagnostics(source)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program, { tests: true })

	expect(containsErrors(enriched.diagnostics)).toBe(false)
	expect(containsErrors(validate(enriched.program))).toBe(false)

	let simplified = simplify(enriched.program, { source })

	// As the emit pipeline orders them: the counters, then the passes.
	return optimise(
		options.coverage === true ? instrumentCoverage(simplified) : simplified,
		options,
	)
}

function pointsOf(
	program: common.typedSimple.Program,
): Array<common.typedSimple.CoveragePoint> {
	return program.coverage?.points ?? []
}

function labelsOf(
	program: common.typedSimple.Program,
	kind: common.typedSimple.CoveragePointKind,
): Array<string> {
	return pointsOf(program)
		.filter((point) => point.kind === kind)
		.map((point) =>
			point.scope === ""
				? point.label
				: `${point.scope} › ${point.label}`,
		)
}

const fixtures = `implementation {
	choice Fixture {
		Played { home: Integer, away: Integer },
		Postponed { reason: String },
		Forfeited,
	}

	function share(_ total: Integer, over played: Integer) -> Integer {
		if played::isNot(0) {
			<- total
		} else {
			<- 0
		}
	}

	namespace Standings {
		static points(of fixture: Fixture) -> Integer {
			<- match fixture -> Integer {
				case #Played { <- 3 }
				case #Postponed { <- 0 }
				case #Forfeited { <- 1 }
			}
		}
	}

	constant sample = Fixture#Played({ home = 2, away = 1 })
}

tests {
	test "counts a played fixture" {
		expect Standings.points(of sample)::is(3)
	}

	test "shares nothing over no games" {
		expect share(10, over 0)::is(0)
	}
}
`

// A `define` of its own, since the expectations on `fixtures` are read off
// line numbers. This ladder narrows nothing; `narrowingArms` does.
const defineArms = `implementation {
	function grade(_ score: Integer) -> String {
		<- define {
			as "A" if score::isGreaterThanOrEqualTo(90)
			as "B" if score::isGreaterThanOrEqualTo(80)
			as "F" otherwise
		}
	}
}

tests {
	test "grades a middling score" {
		expect grade(85)::is("B")
	}
}
`

// The two claims an arm's Condition can make, pointing opposite ways.
// `separator::isEmpty()` proves `NonEmptyString` only where it fails, and
// `n::isGreaterThan(0)` proves `PositiveInteger` only where it holds.
const narrowingArms = `implementation {
	function pieces(_ text: String, on separator: String) -> List<String> {
		<- define {
			as [text] if separator::isEmpty()
			as text::split(on separator) otherwise
		}
	}

	function shrunk(_ n: Integer) -> Integer {
		<- define {
			as n::subtract(1) if n::isGreaterThan(0)
			as 0 otherwise
		}
	}
}
`

// The same two claims as `narrowingArms`, written as an `if` and its `else`.
const narrowingBranches = `implementation {
	function pieces(_ text: String, on separator: String) -> NonEmptyList<String> {
		if separator::isEmpty() {
			<- [text]
		} else {
			<- text::split(on separator)
		}
	}

	function shrunk(_ n: Integer) -> Integer {
		if n::isGreaterThan(0) {
			<- n::subtract(1)
		} else {
			<- 0
		}
	}
}
`

describe("The coverage instrumentation pass", () => {
	it("writes nothing at all unless the caller asked for it", () => {
		let program = instrumented(fixtures, defaultOptimiserOptions)

		expect(program.coverage).toBeNull()
		expect(
			rewrite(program, defaultOptimiserOptions).includes("$cover"),
		).toBe(false)
	})

	// Instrumentation is no optimisation, so no pass name turns it off.
	it("is not among the optimiser's passes", () => {
		expect(optimiserPassNames).not.toContain("instrument-coverage")
	})

	it("counts a Statement where it was written", () => {
		let statements = pointsOf(instrumented(fixtures)).filter(
			(point) => point.kind === "statement",
		)

		expect(statements.length).toBeGreaterThan(0)
		// The `constant sample = …` at the Program's own top level.
		expect(
			statements.some(
				(point) =>
					point.scope === "" && point.position.start.line === 26,
			),
		).toBe(true)
	})

	it("counts both sides of a branch, the `else` included", () => {
		expect(labelsOf(instrumented(fixtures), "branch")).toEqual([
			"share › if",
			"share › else",
		])
	})

	it("names a provided Method's branch after its Protocol", () => {
		let program = instrumented(`implementation {
	protocol Sized {
		size() -> Integer

		describeSize() -> String {
			if @::size()::isZero() {
				<- "empty"
			} else {
				<- "full"
			}
		}
	}
}`)

		expect(labelsOf(program, "branch")).toEqual([
			"Sized::describeSize › if",
			"Sized::describeSize › else",
		])
	})

	it("gives a define in a Parameter default its branch points", () => {
		let program = instrumented(`implementation {
	function limit(_ n: Integer = define {
		as 10 if true
		as 20 otherwise
	}) -> Integer {
		<- n
	}
}`)

		expect(labelsOf(program, "branch")).toEqual([
			"limit › if",
			"limit › otherwise",
		])
	})

	it("marks a branch whose condition established something", () => {
		let branches = pointsOf(instrumented(fixtures)).filter(
			(point) => point.kind === "branch",
		)

		expect(branches.every((point) => point.refinement)).toBe(true)
	})

	// A condition makes one claim where it holds and another where it fails.
	// Each half of the branch is marked by the claim about its own path.
	it("marks each half of a branch by the claim about it", () => {
		let branches = pointsOf(instrumented(narrowingBranches)).filter(
			(point) => point.kind === "branch",
		)

		expect(
			branches.map((point) => [
				point.scope,
				point.label,
				point.refinement,
			]),
		).toEqual([
			["pieces", "if", false],
			["pieces", "else", true],
			["shrunk", "if", true],
			["shrunk", "else", false],
		])
	})

	it("leaves a branch that established nothing unmarked", () => {
		let program = instrumented(`implementation {
	function pick(_ flag: Boolean) -> Integer {
		if flag {
			<- 1
		} else {
			<- 2
		}
	}
}`)
		let branches = pointsOf(program).filter(
			(point) => point.kind === "branch",
		)

		expect(branches).toHaveLength(2)
		expect(branches.every((point) => point.refinement)).toBe(false)
	})

	it("counts every arm of a Match, named as the arm was written", () => {
		expect(labelsOf(instrumented(fixtures), "case")).toEqual([
			"Standings::points › case #Played",
			"Standings::points › case #Postponed",
			"Standings::points › case #Forfeited",
		])
	})

	// An arm is a branch, so it is counted as one, under the labels an `if`
	// writes.
	it("counts every arm of a define, and the otherwise arm below them", () => {
		expect(labelsOf(instrumented(defineArms), "branch")).toEqual([
			"grade › if",
			"grade › if",
			"grade › otherwise",
		])
	})

	it("leaves an arm that established nothing unmarked", () => {
		let branches = pointsOf(instrumented(defineArms)).filter(
			(point) => point.kind === "branch",
		)

		expect(branches).toHaveLength(3)
		expect(branches.every((point) => point.refinement)).toBe(false)
	})

	// Each counter is marked by the claim about the path it counts.
	it("marks an arm and its fallback by the claim about each", () => {
		let branches = pointsOf(instrumented(narrowingArms)).filter(
			(point) => point.kind === "branch",
		)

		expect(
			branches.map((point) => [point.scope, point.refinement]),
		).toEqual([
			["pieces", false],
			["pieces", true],
			["shrunk", true],
			["shrunk", false],
		])
	})

	// An arm has no body, so its counter goes in front of the answer inside the
	// Expression, and an arm counts when it is taken. `pool-constants` has put
	// the answers behind references by then.
	it("counts an arm before it builds the answer", () => {
		let generated = rewrite(instrumented(defineArms), coverageOptions)

		expect(generated).toMatch(
			/\? \(\$cover\(0\), \$pool_\d+\) : .* \? \(\$cover\(1\), \$pool_\d+\) : \(\$cover\(2\), \$pool_\d+\)/,
		)
		expect(generated).not.toContain("(function")
	})

	// A construction counts after the value, since its point claims the Case
	// was built. A payload that throws halfway builds none.
	it("counts a construction only once it is built", () => {
		let generated = rewrite(instrumented(fixtures), coverageOptions)

		expect(generated).toMatch(/const sample = \$cover\(\d+, \{/)
	})

	it("counts a Case construction, and names the tag it builds", () => {
		let constructions = pointsOf(instrumented(fixtures)).filter(
			(point) => point.kind === "construction",
		)

		expect(constructions).toHaveLength(1)
		expect(constructions[0]!.tag).toBe("Fixture#Played")
		expect(constructions[0]!.label).toBe("#Played")
	})

	it("records every Choice the Module declares, with its Cases", () => {
		expect(instrumented(fixtures).coverage?.choices).toEqual([
			{
				name: "Fixture",
				cases: [
					"Fixture#Played",
					"Fixture#Postponed",
					"Fixture#Forfeited",
				],
				position: expect.anything() as unknown as common.Position,
			},
		])
	})

	it("does not read a Type Alias over a Choice as a declaration of one", () => {
		let program = instrumented(`implementation {
	type Answer = Optional<Integer>

	constant found: Answer = #Value(1)
}`)

		expect(program.coverage?.choices).toEqual([])
	})

	it("counts the Cases a test builds, and none of its Statements", () => {
		let program = instrumented(`implementation {
	choice Colour { Red, Blue }
}

tests {
	test "builds one" {
		constant chosen = Colour#Red

		expect chosen::is(Colour#Red)
	}
}`)
		let kinds = new Set(pointsOf(program).map((point) => point.kind))

		expect(kinds).toEqual(new Set(["construction"]))
		expect(pointsOf(program).map((point) => point.tag)).toEqual([
			"Colour#Red",
			"Colour#Red",
		])
	})

	it("skips a declaration, which is there whether anything ran or not", () => {
		let program = instrumented(`implementation {
	type Named = { name: String }

	function greet() -> String {
		<- "hello"
	}
}`)

		// The Function's own `<- "hello"` alone. Neither the Type Alias nor the
		// Function declaration runs.
		expect(pointsOf(program)).toHaveLength(1)
	})

	it("instruments with the whole phase off, because the caller asked", () => {
		let program = instrumented(fixtures, {
			...unoptimisedOptions,
			coverage: true,
		})

		expect(pointsOf(program).length).toBeGreaterThan(0)
	})

	it("keeps an instrumented compile out of a plain compile's cache entry", () => {
		expect(optimiserOptionsKey(coverageOptions)).not.toBe(
			optimiserOptionsKey(defaultOptimiserOptions),
		)
		expect(
			optimiserOptionsKey({ ...unoptimisedOptions, coverage: true }),
		).not.toBe(optimiserOptionsKey(unoptimisedOptions))
	})

	it("names a literal arm by its value rather than by its Type", () => {
		// `case 0` and `case Integer` are two arms of one `match`, so a literal
		// arm is named by its value.
		let program = instrumented(`implementation {
	function readCount(_ count: Integer) -> String {
		<- match count -> String {
			case 0 { <- "none" }
			case 1 { <- "one" }
			case Integer { <- "many" }
		}
	}
}`)

		expect(labelsOf(program, "case")).toEqual([
			"readCount › case 0",
			"readCount › case 1",
			"readCount › case Integer",
		])
	})

	// An item step is no member to name, so the arm is spelled as a List
	// Pattern. Each item nothing checks by value is a `_`.
	it("names a List Pattern arm by its items", () => {
		let program = instrumented(`implementation {
	function readItems(_ items: List<Integer>) -> String {
		<- match items -> String {
			case [] { <- "none" }
			case [0, _] { <- "zero pair" }
			case [first, ..., 9] { <- "ends in nine" }
			case _ { <- "other" }
		}
	}
}`)

		expect(labelsOf(program, "case")).toEqual([
			"readItems › case []",
			"readItems › case [0, _]",
			"readItems › case [_, ..., 9]",
			"readItems › case List<Integer>",
		])
	})

	it("never instruments the standard library", () => {
		// The test reaches into the library, so the emitted file holds the
		// library's own bodies. The counter calls match the Module's points
		// exactly.
		let program = instrumented(`implementation {
	constant items = [1, 2]
}

tests {
	test "reaches the library" {
		expect items::hasItems()
	}
}`)
		let javaScript = rewrite(program, coverageOptions)

		expect(javaScript.includes("const $cover = $testing.counters(")).toBe(
			true,
		)
		expect(javaScript.includes("const $es_List_hasItems")).toBe(true)
		expect(javaScript.split("$cover(").length - 1).toBe(
			pointsOf(program).length,
		)
	})

	it("writes no table for a Module with nothing to count", () => {
		// The tests build no Case, so there is nothing to count or declare and a
		// report has no row for the Module.
		let program = instrumented(`implementation {}

tests {
	test "says nothing about coverage" {
		expect true
	}
}`)

		expect(program.coverage).toBeNull()
		expect(rewrite(program, coverageOptions).includes("$cover")).toBe(false)
	})

	it("writes a table for a Module that only DECLARES a Choice", () => {
		let program = instrumented(`implementation {
	choice Colour { Red, Blue }
}`)

		expect(pointsOf(program)).toEqual([])
		expect(program.coverage?.choices.map((choice) => choice.name)).toEqual([
			"Colour",
		])
	})
})

// WARNING: every program loaded in this process counts into one table, shared
// with the runtime this file imports. The program just loaded is the last
// record in it.
async function runWithCoverage(source: string): Promise<{
	events: Array<TestEvent>
	coverage: Extract<TestEvent, { kind: "coverage" }>
	summary: CoverageSummary
}> {
	let javaScript = rewrite(instrumented(source), coverageOptions)
	let directory = mkdtempSync(join(tmpdir(), "essence-coverage-"))
	let file = join(directory, "program.ts")

	writeFileSync(file, javaScript)

	let loaded = (await import(file)) as { $tests: typeof entryPoints }
	let modules = loaded.$tests.registry().modules
	let events: Array<TestEvent> = []

	try {
		await loaded.$tests.run(registryOf(modules.slice(modules.length - 1)), {
			sink: (event) => events.push(event),
			now: () => 0,
			coverage: true,
		})

		let reports = events.filter((event) => event.kind === "coverage")
		let coverage = reports[reports.length - 1] as Extract<
			TestEvent,
			{ kind: "coverage" }
		>

		// Folded over this program's report alone, since the events carry
		// one for every program this file has loaded.
		return { events, coverage, summary: collectCoverage([coverage]) }
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}

describe("A run that asked for coverage", () => {
	it("writes what every point counted, before the run ends", async () => {
		let { events, coverage } = await runWithCoverage(fixtures)
		let kinds = events.map((event) => event.kind)

		expect(kinds.indexOf("coverage")).toBeLessThan(kinds.indexOf("run-end"))
		expect(coverage.points.length).toBeGreaterThan(0)
	})

	// So that the first test of a file changes what ran and never the total.
	it("counts the same lines and branches for a file that never runs", async () => {
		for (let source of [fixtures, defineArms]) {
			let { coverage } = await runWithCoverage(source)
			let { program } = enrich(parseWithDiagnostics(source).program, {
				tests: true,
			})

			expect(uncountedCoverage(simplify(program, { source }))).toEqual({
				points: coverage.points.map((each) => ({ ...each, count: 0 })),
				choices: coverage.choices,
			})
		}
	})

	it("counts the arm a test took and not the ones it did not", async () => {
		let { coverage } = await runWithCoverage(fixtures)
		let arms = coverage.points.filter((point) => point.kind === "case")

		expect(arms.map((point) => [point.label, point.count > 0])).toEqual([
			["case #Played", true],
			["case #Postponed", false],
			["case #Forfeited", false],
		])
	})

	it("counts the side of a branch a test entered", async () => {
		let { coverage } = await runWithCoverage(fixtures)
		let branches = coverage.points.filter(
			(point) => point.kind === "branch",
		)

		expect(branches.map((point) => [point.label, point.count > 0])).toEqual(
			[
				["if", false],
				["else", true],
			],
		)
	})

	it("counts the arm of a define a test took", async () => {
		let { coverage } = await runWithCoverage(defineArms)
		let branches = coverage.points.filter(
			(point) => point.kind === "branch",
		)

		// 85 declines the first arm and is answered by the second, so the
		// `otherwise` arm is never reached.
		expect(branches.map((point) => [point.label, point.count])).toEqual([
			["if", 0],
			["if", 1],
			["otherwise", 0],
		])
	})

	it("says which Cases of a Choice nothing built", async () => {
		let { summary } = await runWithCoverage(fixtures)

		expect(neverConstructed(summary)).toEqual([
			{ choice: "Fixture", tag: "#Postponed" },
			{ choice: "Fixture", tag: "#Forfeited" },
		])
	})

	it("counts a Case a test builds as constructed", async () => {
		let { summary } = await runWithCoverage(`implementation {
	choice Colour { Red, Blue }
}

tests {
	test "builds one" {
		expect Colour#Red::is(Colour#Red)
	}
}`)

		expect(neverConstructed(summary)).toEqual([
			{ choice: "Colour", tag: "#Blue" },
		])
	})

	it("counts a Parameter default on every call that leaves it out", async () => {
		let { coverage, summary } = await runWithCoverage(`implementation {
	choice Mode { Fast, Slow }

	function speed(_ mode: Mode = #Fast) -> Integer {
		<- match mode -> Integer {
			case #Fast { <- 2 }
			case #Slow { <- 1 }
		}
	}
}

tests {
	test "leaves the Mode out twice" {
		expect speed()::is(2)
		expect speed()::is(2)
		expect speed(#Slow)::is(1)
	}
}`)
		let onDefault = coverage.points.filter(
			(point) =>
				point.position.start.line === 4 &&
				point.position.start.column === 32,
		)

		expect(onDefault.map((point) => [point.kind, point.count])).toEqual([
			["construction", 2],
			["statement", 2],
		])
		expect(neverConstructed(summary)).toEqual([])
	})

	it("starts a second run where loading the Module left it", async () => {
		let javaScript = rewrite(instrumented(fixtures), coverageOptions)
		let directory = mkdtempSync(join(tmpdir(), "essence-coverage-"))
		let file = join(directory, "program.ts")

		writeFileSync(file, javaScript)

		let loaded = (await import(file)) as { $tests: typeof entryPoints }
		let modules = loaded.$tests.registry().modules
		let registry = registryOf(modules.slice(modules.length - 1))

		let counts = async (): Promise<Array<number>> => {
			let events: Array<TestEvent> = []

			await loaded.$tests.run(registry, {
				sink: (event) => events.push(event),
				now: () => 0,
				coverage: true,
			})

			let reports = events.filter((event) => event.kind === "coverage")
			let last = reports[reports.length - 1] as Extract<
				TestEvent,
				{ kind: "coverage" }
			>

			return last.points.map((point) => point.count)
		}

		try {
			expect(await counts()).toEqual(await counts())
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	})
})

// The repository's tests fixture, counted. It writes a Choice, a Match over
// it, an `else if` chain, a Namespace and a private free Function.
describe("The Tests.es fixture, counted", () => {
	const fixture = readFileSync(fixturePath("Tests.es"), "utf8")

	it("counts the whole of what loading it and running it reached", async () => {
		let { summary } = await runWithCoverage(fixture)
		let [file] = summary.files

		expect(file).toBeDefined()
		expect(file!.lines).toEqual({ covered: 15, total: 17 })
		expect(file!.branches).toEqual({ covered: 4, total: 4 })
		expect(file!.cases).toEqual({ covered: 2, total: 3 })
	})

	it("names the one arm nothing took", async () => {
		let { summary } = await runWithCoverage(fixture)
		let [file] = summary.files

		expect(
			file!.missed.map((missed) => `${missed.scope} › ${missed.label}`),
		).toEqual(["pointsFor › case #Loss"])
	})

	it("finds every Case of its Choice built by something", async () => {
		let { summary } = await runWithCoverage(fixture)

		expect(neverConstructed(summary)).toEqual([])
	})

	// The fixture focuses one test, which changes which tests run but barely
	// the coverage. A run resets the counts to what loading left, not to zero,
	// so a top-level Statement is never reported as never executed.
	it("counts what loading the Module did, whatever the run selects", async () => {
		let focused = await runWithCoverage(fixture)
		let all = await runWithCoverage(fixture.replace(" focused {", " {"))

		expect(focused.summary.files[0]!.lines.total).toBe(
			all.summary.files[0]!.lines.total,
		)
		// Not equal: the unfocused tests reach two lines loading does not,
		// `pointsFor`'s `case #Loss` and `Supported.generate`.
		expect(focused.summary.files[0]!.lines.covered).toBeGreaterThanOrEqual(
			all.summary.files[0]!.lines.covered - 2,
		)
		expect(focused.summary.files[0]!.cases.total).toBe(
			all.summary.files[0]!.cases.total,
		)
		expect(focused.summary.files[0]!.cases.covered).toBeGreaterThanOrEqual(
			all.summary.files[0]!.cases.covered - 1,
		)
	})
})

function point(
	overrides: Partial<CoveredPointRecord> & {
		kind: CoveredPointRecord["kind"]
		line: number
		count: number
	},
): CoveredPointRecord {
	return {
		kind: overrides.kind,
		label: overrides.label ?? "",
		scope: overrides.scope ?? "",
		position: {
			start: { line: overrides.line, column: 1 },
			end: { line: overrides.line, column: 9 },
		},
		refinement: overrides.refinement ?? false,
		tag: overrides.tag ?? null,
		count: overrides.count,
	}
}

const sampleFile = fileCoverageOf("/project/Standings.es", [
	point({ kind: "statement", line: 1, count: 3 }),
	point({ kind: "statement", line: 1, count: 0 }),
	point({ kind: "statement", line: 2, count: 0 }),
	point({
		kind: "branch",
		line: 4,
		count: 0,
		label: "else",
		scope: "Standings::compute",
		refinement: true,
	}),
	point({ kind: "branch", line: 4, count: 2, label: "if" }),
	point({
		kind: "case",
		line: 7,
		count: 0,
		label: "case #Postponed",
		scope: "Standings::compute",
	}),
	point({
		kind: "construction",
		line: 9,
		count: 1,
		label: "#Played",
		tag: "Fixture#Played",
	}),
])

describe("Folding a coverage run", () => {
	it("counts a line once, however many points stand on it", () => {
		// Lines 1, 2, 4 and 7 hold points, and lines 1 and 4 ran. The
		// construction on line 9 is no line of its own.
		expect(sampleFile.lines).toEqual({ covered: 2, total: 4 })
	})

	it("counts branches and Cases apart", () => {
		expect(sampleFile.branches).toEqual({ covered: 1, total: 2 })
		expect(sampleFile.cases).toEqual({ covered: 0, total: 1 })
	})

	it("names what was not taken, in the order it was written", () => {
		expect(
			sampleFile.missed.map(
				(missed) => `${missed.scope} › ${missed.label}`,
			),
		).toEqual([
			"Standings::compute › else",
			"Standings::compute › case #Postponed",
		])
	})

	it("keeps a doorway's mark on what was missed", () => {
		expect(sampleFile.missed[0]!.refinement).toBe(true)
	})

	it("joins lines that never ran until one ran or the scope changes", () => {
		let line = (line: number, count: number, scope = "Standing::rank") =>
			point({ kind: "statement", line, count, scope })
		let file = fileCoverageOf("/project/Standings.es", [
			// Not in order, as points are not.
			line(9, 1),
			line(3, 0),
			line(4, 0),
			// The blank line 5 ends no range.
			line(6, 0),
			line(10, 0),
			line(11, 0, "Standing::toString"),
			// A line of which any part ran is a line that ran.
			line(12, 0, "Standing::toString"),
			line(12, 1, "Standing::toString"),
			line(13, 0, "Standing::toString"),
			point({ kind: "construction", line: 14, count: 0 }),
		])

		expect(
			unrunLines(file).map(({ start, end, lines, scope }) => [
				start.line,
				end,
				lines,
				scope,
			]),
		).toEqual([
			[3, 6, 3, "Standing::rank"],
			[10, 10, 1, "Standing::rank"],
			[11, 11, 1, "Standing::toString"],
			[13, 13, 1, "Standing::toString"],
		])
		expect(
			unrunLines(file).reduce((sum, { lines }) => sum + lines, 0),
		).toBe(file.lines.total - file.lines.covered)
	})

	it("answers a ratio with nothing in it with no percentage", () => {
		expect(percentageOf({ covered: 0, total: 0 })).toBeNull()
		expect(percentageOf({ covered: 1, total: 2 })).toBe(50)
	})

	it("rounds a percentage down, so that 100 means all of them", () => {
		expect(percentageOf({ covered: 199, total: 200 })).toBe(99)
		expect(percentageOf({ covered: 200, total: 200 })).toBe(100)
	})

	it("adds the counts of a Module two bundles both reported", () => {
		let points = [point({ kind: "statement", line: 1, count: 2 })]
		let summary = collectCoverage([
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points,
				choices: [],
			},
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points,
				choices: [],
			},
		])

		expect(summary.files[0]!.points[0]!.count).toBe(4)
	})

	it("replaces a report whose points moved under it", () => {
		// Points at different Positions are a different compile, such as a
		// stale table beside a fresh one mid-edit, so their counts are not added.
		let summary = collectCoverage([
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points: [point({ kind: "statement", line: 1, count: 2 })],
				choices: [],
			},
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points: [point({ kind: "statement", line: 9, count: 1 })],
				choices: [],
			},
		])

		expect(summary.files[0]!.points[0]!.position.start.line).toBe(9)
		expect(summary.files[0]!.points[0]!.count).toBe(1)
	})

	it("replaces a report whose table no longer agrees", () => {
		let summary = collectCoverage([
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points: [
					point({ kind: "statement", line: 1, count: 2 }),
					point({ kind: "statement", line: 2, count: 2 }),
				],
				choices: [],
			},
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points: [point({ kind: "statement", line: 1, count: 1 })],
				choices: [],
			},
		])

		expect(summary.files[0]!.points).toHaveLength(1)
		expect(summary.files[0]!.points[0]!.count).toBe(1)
	})

	it("lays one cycle's answer over the last one, file by file", () => {
		let previous = collectCoverage([
			{
				schema: 1,
				kind: "coverage",
				module: "/project/A.es",
				points: [point({ kind: "statement", line: 1, count: 1 })],
				choices: [
					{
						name: "Colour",
						cases: ["Colour#Red", "Colour#Blue"],
						position: sampleFile.points[0]!.position,
					},
				],
			},
			{
				schema: 1,
				kind: "coverage",
				module: "/project/B.es",
				points: [
					point({
						kind: "construction",
						line: 1,
						count: 1,
						tag: "Colour#Red",
					}),
				],
				choices: [],
			},
		])
		let next = collectCoverage([
			{
				schema: 1,
				kind: "coverage",
				module: "/project/B.es",
				points: [
					point({
						kind: "construction",
						line: 1,
						count: 0,
						tag: "Colour#Red",
					}),
				],
				choices: [],
			},
		])
		let merged = mergeCoverage(previous, next)

		expect(merged.files.map((file) => file.module)).toEqual([
			"/project/A.es",
			"/project/B.es",
		])
		// The re-run built no `#Red`, and the file not re-run never built one.
		expect(neverConstructed(merged)).toEqual([
			{ choice: "Colour", tag: "#Red" },
			{ choice: "Colour", tag: "#Blue" },
		])
	})
})

const writtenSummary: CoverageSummary = {
	files: [
		sampleFile,
		// A tests-only file counts the Cases its tests build but has no
		// coverage of its own, so neither written form mentions it.
		fileCoverageOf("/project/Season.tests.es", []),
	],
	choices: [
		{
			name: "Fixture",
			module: "/project/Standings.es",
			position: sampleFile.points[0]!.position,
			cases: [
				{ tag: "Fixture#Played", constructed: true },
				{ tag: "Fixture#Forfeited", constructed: false },
			],
		},
	],
}

describe("A file that no test reaches", () => {
	let untested: TestEvent = {
		schema: 1,
		kind: "coverage",
		module: "/project/Untested.es",
		points: [point({ kind: "statement", line: 2, count: 0 })],
		choices: [],
		untested: true,
	}

	it("counts in full, and says what it is", () => {
		let summary = collectCoverage([untested])

		expect(summary.files).toMatchObject([
			{ untested: true, lines: { covered: 0, total: 1 } },
		])
		expect(toLcov(summary)).toContain("DA:2,0\nLF:1\nLH:0")
		expect(JSON.parse(toCoverageJson(summary)).files).toMatchObject([
			{ module: "/project/Untested.es", untested: true },
		])
	})

	it("is one no longer once a test has run it", () => {
		let { untested: _, ...reached } = untested

		expect(
			collectCoverage([
				untested,
				{
					...reached,
					points: [point({ kind: "statement", line: 2, count: 3 })],
				},
			]).files,
		).toMatchObject([{ untested: false, lines: { covered: 1, total: 1 } }])
	})
})

describe("Writing a coverage run out", () => {
	it("writes lcov", () => {
		expect(toLcov(writtenSummary)).toMatchSnapshot()
	})

	it("writes json", () => {
		expect(toCoverageJson(writtenSummary)).toMatchSnapshot()
	})

	it("writes nothing for a run that counted nothing", () => {
		expect(toLcov({ files: [], choices: [] })).toBe("")
	})

	it("keeps a comma out of an lcov branch name", () => {
		// A `BRDA` record is four comma-separated fields, and a Record
		// Matcher's label holds commas of its own.
		let written = toLcov({
			files: [
				fileCoverageOf("/project/Match.es", [
					point({
						kind: "case",
						line: 3,
						count: 0,
						label: "case { x: Integer, y: Integer }",
					}),
				]),
			],
			choices: [],
		})

		expect(written).toContain("BRDA:3,0,case { x: Integer; y: Integer },0")
	})
})
