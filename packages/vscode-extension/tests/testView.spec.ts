import { beforeEach, describe, expect, it, mock } from "bun:test"

import type {
	CoveragePoint,
	CoverageSummary,
	TestEvent,
	TestRunNotification,
	TestSite,
} from "../testModel.js"
import { suiteKey, TEST_RUN_VERSION } from "../testModel.js"
import {
	createStub,
	type StubTestItem,
	type StubTestRun,
} from "./vscodeStub.js"

// The half of the Test Explorer that calls VS Code, driven against the stub.
// These specs cover the API bookkeeping: which item was created, which run
// ended, what was drawn on which editor.

const stub = createStub()

mock.module("vscode", () => stub.module)

// Imported after the mock, which a static import would evaluate before.
const { createTestView } = await import("../testView.js")

const FILE = "/repo/Season.tests.es"

function site(overrides: Partial<TestSite> = {}): TestSite {
	let name = overrides.name ?? "adds up"
	let suitePath = overrides.suitePath ?? []
	let file = overrides.file ?? FILE

	return {
		id: suiteKey(file, [...suitePath, name]),
		name,
		suitePath,
		file,
		range: { start: { line: 2, column: 2 }, end: { line: 6, column: 3 } },
		keywordRange: {
			start: { line: 2, column: 2 },
			end: { line: 2, column: 6 },
		},
		tags: [],
		focused: false,
		skipped: null,
		...overrides,
	}
}

function batch(
	overrides: Partial<TestRunNotification> = {},
): TestRunNotification {
	return {
		version: TEST_RUN_VERSION,
		run: 1,
		kind: "end",
		reason: "change",
		files: [FILE],
		ids: [],
		events: [],
		sites: [],
		counts: { passed: 0, failed: 0, skipped: 0, deselected: 0 },
		duration: 12,
		compiled: true,
		...overrides,
	}
}

function started(one: TestSite): TestEvent {
	return {
		schema: 1,
		kind: "test-start",
		row: null,
		id: one.id,
		name: one.name,
		suitePath: one.suitePath,
		module: one.file,
	}
}

function passed(one: TestSite): TestEvent {
	return {
		schema: 1,
		kind: "test-pass",
		id: one.id,
		name: one.name,
		duration: 4,
		expectations: 1,
	}
}

function failed(one: TestSite): TestEvent {
	return {
		schema: 1,
		kind: "test-fail",
		id: one.id,
		name: one.name,
		duration: 7,
		expectations: 1,
		failures: [
			{
				form: "expect",
				span: {
					start: { line: 4, column: 3 },
					end: { line: 4, column: 15 },
					source: "total::is(5)",
				},
				values: [],
				comparison: { kind: "is", left: "4", right: "5", diff: [] },
			},
		],
		error: null,
	}
}

type Answer = { run: number | null } | null

type View = {
	handle: (notification: TestRunNotification) => void
	runIds: (ids: Array<string>, files: Array<string>) => Promise<void>
	acceptSnapshots: (ids: Array<string>, files: Array<string>) => Promise<void>
	rerunWithSeed: (item: unknown, message: unknown) => Promise<void>
	runFailed: () => Promise<void>
	reset: () => void
	dispose: () => void
	drawEditor: (editor: unknown) => void
	show: () => void
	live: () => boolean | null
}

type Live = {
	view: View
	asked: Array<{
		ids: Array<string>
		files: Array<string>
		update?: boolean
	}>
	answer: (selection: {
		ids: Array<string>
		files: Array<string>
	}) => Answer | Promise<Answer>
}

// The Server sends the `start` notification from inside the request handler,
// before answering with the cycle, and so does a spec's answer.
function live(
	answer: (selection: {
		ids: Array<string>
		files: Array<string>
	}) => Answer | Promise<Answer> = () => null,
): Live {
	let asked: Array<{
		ids: Array<string>
		files: Array<string>
		update?: boolean
	}> = []
	let session: Live = {
		asked,
		answer,
		view: createTestView({
			runTests: (selection: {
				ids: Array<string>
				files: Array<string>
			}) => {
				asked.push(selection)

				return Promise.resolve(session.answer(selection))
			},
		}) as View,
	}

	return session
}

function fileItem(): StubTestItem {
	let item = stub.controller.items.get(suiteKey(FILE, []))

	expect(item).toBeDefined()

	return item!
}

function children(item: StubTestItem): Array<StubTestItem> {
	let all: Array<StubTestItem> = []

	item.children.forEach((child) => all.push(child))

	return all
}

function profileNamed(label: string) {
	return stub.controller.profiles.find((profile) => profile.label === label)
}

// A gutter icon is an SVG in a data URI, and only its fill tells one square
// from another.
function colourOf(decoration: { options: Record<string, unknown> }): string {
	let icon = decoration.options.gutterIconPath as
		| { fsPath: string }
		| undefined

	if (icon === undefined) {
		return ""
	}

	let svg = Buffer.from(icon.fsPath.split(",")[1] ?? "", "base64").toString()

	return /fill="(#[0-9a-f]{6})"/.exec(svg)?.[1] ?? ""
}

// The lines drawn on one editor, by the colour they were drawn in; VS
// Code's lines, so 0-based.
function drawnByColour(editor: {
	drawn: Map<unknown, Array<unknown>>
}): Map<string, Array<number>> {
	let byColour = new Map<string, Array<number>>()

	for (let [type, ranges] of editor.drawn) {
		if (ranges.length === 0) {
			continue
		}

		let colour = colourOf(type as { options: Record<string, unknown> })

		byColour.set(
			colour,
			ranges.map((range) => (range as { startLine: number }).startLine),
		)
	}

	return byColour
}

beforeEach(() => {
	stub.reset()
})

describe("the tree it builds", () => {
	it("puts a file, its suites and its tests where they were written", () => {
		let session = live()
		let quick = site({ name: "is quick", tags: ["fast"] })
		let slow = site({ name: "waits", suitePath: ["slow"] })

		session.view.handle(
			batch({
				sites: [quick, slow],
				events: [started(quick), passed(quick)],
			}),
		)

		let file = fileItem()

		expect(file.label).toBe("Season.tests.es")
		expect(file.uri?.fsPath).toBe(FILE)

		let [first, suite] = children(file)

		// Source order, which the Explorer keeps only through `sortText`.
		expect(first!.label).toBe("is quick")
		expect(first!.sortText! < suite!.sortText!).toBe(true)
		// One-based Compiler Positions, zero-based VS Code ones.
		expect(first!.range).toMatchObject({ startLine: 1, endLine: 5 })
		expect(first!.tags.map((tag) => tag.id)).toEqual(["fast"])

		expect(suite!.label).toBe("slow")
		expect(suite!.range).toBeUndefined()
		expect(children(suite!).map((each) => each.label)).toEqual(["waits"])
	})

	// A moved test keeps its id, so it keeps its item, with its state,
	// selection and expansion.
	it("keeps the item a test already had when the file is read again", () => {
		let session = live()
		let one = site()

		session.view.handle(batch({ sites: [one] }))

		let before = children(fileItem())[0]!

		session.view.handle(
			batch({
				run: 2,
				sites: [
					site({
						range: { ...one.range, start: { line: 9, column: 2 } },
					}),
				],
			}),
		)

		let after = children(fileItem())[0]!

		expect(after).toBe(before)
		expect(after.range).toMatchObject({ startLine: 8 })
	})

	it("says why a test that will not run is there", () => {
		let session = live()

		session.view.handle(
			batch({
				sites: [site({ skipped: "the network is not here" })],
			}),
		)

		expect(children(fileItem())[0]!.description).toBe(
			"skipped — the network is not here",
		)
	})

	it("drops a file the file system says is gone", () => {
		let session = live()

		session.view.handle(batch({ sites: [site()] }))

		expect(stub.controller.items.size).toBe(1)

		for (let listener of stub.deletions) {
			listener({
				fsPath: FILE,
				scheme: "file",
				toString: () => FILE,
			})
		}

		expect(stub.controller.items.size).toBe(0)
	})

	it("ignores a payload version it was not built for, and says so", () => {
		let session = live()

		session.view.handle(batch({ version: 99, sites: [site()] }))

		expect(stub.controller.items.size).toBe(0)
		expect(stub.channel.lines.join("\n")).toContain("payload version 99")
	})
})

describe("what it tells VS Code a run found", () => {
	it("reports a state and a duration per test", () => {
		let session = live()
		let ok = site({ name: "adds up" })
		let bad = site({ name: "subtracts" })
		let out = site({ name: "waits" })

		session.view.handle(
			batch({
				sites: [ok, bad, out],
				events: [
					started(ok),
					passed(ok),
					started(bad),
					failed(bad),
					{
						schema: 1,
						kind: "test-skip",
						row: null,
						id: out.id,
						name: out.name,
						suitePath: [],
						module: FILE,
						reason: "no network here",
					},
				],
			}),
		)

		let [run] = stub.runs as Array<StubTestRun>

		expect(run!.passedTests).toEqual([{ id: ok.id, duration: 4 }])
		expect(run!.skippedTests).toEqual([out.id])
		expect(run!.failedTests[0]!.id).toBe(bad.id)
		expect(run!.failedTests[0]!.duration).toBe(7)
		expect(run!.ends).toBe(1)
	})

	// VS Code draws `expected` and `actual` as a diff; only `is` has them.
	it("hands over the two sides of an is, and where to say it", () => {
		let session = live()
		let bad = site()

		session.view.handle(
			batch({ sites: [bad], events: [started(bad), failed(bad)] }),
		)

		let [message] = stub.runs[0]!.failedTests[0]!.messages

		expect(message!.expected).toBe("5")
		expect(message!.actual).toBe("4")
		expect(message!.location?.uri.fsPath).toBe(FILE)
		expect(message!.location?.range).toMatchObject({ startLine: 3 })
	})

	// The Test Results panel is a terminal, where bare newlines staircase.
	// The failure view's button asks for this value in its `when`.
	it("marks the failure that recording a snapshot settles, and no other", () => {
		let session = live()
		let one = site()
		let other = site({ name: "renders" })
		let differs = failed(other)

		differs.failures![0]!.comparison!.kind = "snapshot"

		session.view.handle(
			batch({
				sites: [one, other],
				events: [started(one), failed(one), started(other), differs],
			}),
		)

		expect(
			stub.runs[0]!.failedTests.map(
				({ messages }) => messages[0]!.contextValue,
			),
		).toEqual([undefined, "essence.snapshot"])
	})

	// The seed is the message's own, since a live session has drawn others since.
	it("repeats the draws a property test failed on", async () => {
		let session = live(() => ({ run: 2 }))
		let one = site()

		session.view.handle(
			batch({
				sites: [one],
				events: [
					started(one),
					failed(one),
					{
						schema: 1,
						kind: "property",
						id: one.id,
						cases: 7,
						requested: 100,
						seed: "00c0ffee",
						shrinks: 2,
						counterexample: [{ name: "number", value: "50" }],
					},
				],
			}),
		)

		let [message] = stub.runs[0]!.failedTests[0]!.messages

		session.view.handle(
			batch({ sites: [one], events: [started(one), passed(one)] }),
		)
		await session.view.rerunWithSeed(children(fileItem())[0], message)

		expect(session.asked).toMatchObject([
			{
				ids: [one.id],
				files: [FILE],
				replay: { seed: "00c0ffee", cases: 100 },
			},
		])

		await session.view.rerunWithSeed(undefined, message)

		expect(session.asked).toHaveLength(1)
	})

	it("hands over where a test that threw was, in place of the engine's frames", () => {
		let session = live()
		let one = site()

		session.view.handle(
			batch({
				sites: [one],
				events: [
					started(one),
					{
						...failed(one),
						failures: [],
						error: "RangeError: too deep\n    at spin (/tmp/x/tests.mjs:9:9)",
					},
				],
				stacks: [
					{
						id: one.id,
						frames: [
							{
								label: "spin",
								file: SOURCE,
								line: 3,
								column: 13,
							},
							{
								label: one.name,
								file: FILE,
								line: 2,
								column: 2,
							},
						],
					},
				],
			}),
		)

		let [message] = stub.runs[0]!.failedTests[0]!.messages

		expect(message!.text).toBe("RangeError: too deep")
		expect(
			message!.stackTrace!.map(({ label, uri, position }) => [
				label,
				uri.fsPath,
				position.line,
				position.character,
			]),
		).toEqual([
			["spin", SOURCE, 2, 12],
			[one.name, FILE, 1, 1],
		])
	})

	it("puts what a test printed under that test, for a terminal", () => {
		let session = live()
		let one = site()

		session.view.handle(
			batch({
				sites: [one],
				events: [
					started(one),
					{
						schema: 1,
						kind: "output",
						id: one.id,
						stream: "output",
						text: "one\ntwo\n",
					},
					passed(one),
				],
			}),
		)

		expect(stub.runs[0]!.outputChunks).toEqual([
			{ id: one.id, text: "one\r\ntwo\r\n" },
		])
	})

	it("writes one line per cycle to the output channel", () => {
		let session = live()

		session.view.handle(batch({ run: 3, sites: [site()] }))

		expect(stub.channel.lines.at(-1)).toContain("run 3 (change)")
	})
})

describe("the marks it draws", () => {
	it("draws on an Essence editor and leaves every other one alone", () => {
		let session = live()
		let essence = stub.editor(FILE)
		let other = stub.editor("/repo/notes.md", "markdown")
		let bad = site()

		session.view.handle(
			batch({ sites: [bad], events: [started(bad), failed(bad)] }),
		)

		let drawn = [...essence.drawn.values()].filter(
			(ranges) => ranges.length > 0,
		)

		// The test's own lines, and the line of the `expect` that failed.
		expect(drawn).toHaveLength(2)
		expect(other.drawn.size).toBe(0)
	})

	it("draws an editor that has only just become visible", () => {
		let session = live()
		let one = site()

		session.view.handle(
			batch({ sites: [one], events: [started(one), passed(one)] }),
		)

		let late = stub.editor(FILE)

		expect(late.drawn.size).toBe(0)

		session.view.drawEditor(late)

		expect(
			[...late.drawn.values()].filter((ranges) => ranges.length > 0),
		).toHaveLength(1)
	})
})

// A counted source file. One line ran and one did not. A branch had one side
// taken, and an arm and a Case were never reached.
const SOURCE = "/repo/Season.es"

function point(overrides: Partial<CoveragePoint>): CoveragePoint {
	return {
		kind: "statement",
		label: "",
		scope: "",
		position: {
			start: { line: 1, column: 1 },
			end: { line: 1, column: 9 },
		},
		refinement: false,
		tag: null,
		count: 0,
		...overrides,
	}
}

function atLine(line: number, overrides: Partial<CoveragePoint>) {
	return point({
		...overrides,
		position: {
			start: { line, column: 1 },
			end: { line, column: 9 },
		},
	})
}

function coverage(): CoverageSummary {
	return {
		files: [
			{
				module: SOURCE,
				lines: { covered: 1, total: 2 },
				branches: { covered: 1, total: 2 },
				cases: { covered: 0, total: 1 },
				missed: [
					{
						kind: "branch",
						scope: "share",
						label: "else",
						refinement: true,
						position: {
							start: { line: 5, column: 1 },
							end: { line: 5, column: 9 },
						},
					},
				],
				points: [
					atLine(3, { count: 2 }),
					atLine(4, { count: 0 }),
					atLine(5, { kind: "branch", label: "if", count: 2 }),
					atLine(5, {
						kind: "branch",
						label: "else",
						count: 0,
						refinement: true,
					}),
					atLine(9, {
						kind: "case",
						label: "case #Postponed",
						scope: "Standings::points",
						count: 0,
					}),
				],
			},
		],
		choices: [
			{
				name: "Fixture",
				module: SOURCE,
				position: {
					start: { line: 2, column: 1 },
					end: { line: 6, column: 2 },
				},
				cases: [
					{ tag: "Fixture#Played", constructed: true },
					{ tag: "Fixture#Forfeited", constructed: false },
				],
			},
		],
	}
}

describe("the coverage it draws", () => {
	it("attaches what each file counted to the run", () => {
		let session = live()

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		let [attached] = stub.runs[0]!.coverages

		expect(attached?.uri.fsPath).toBe(SOURCE)
		expect(attached?.statementCoverage).toEqual({ covered: 1, total: 2 })
		expect(attached?.branchCoverage).toEqual({ covered: 1, total: 2 })
		// One Match arm and two Cases of a Choice, of which the arm was
		// never taken and one Case never built.
		expect(attached?.declarationCoverage).toEqual({ covered: 1, total: 3 })
	})

	it("attributes a counted run to the coverage profile", () => {
		let session = live()

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		let request = stub.runs[0]!.request as { profile?: { label: string } }

		expect(request.profile?.label).toBe("Run with Coverage")
	})

	it("attaches nothing to a run that counted nothing", () => {
		let session = live()

		session.view.handle(batch({ sites: [site()] }))

		expect(stub.runs[0]!.coverages).toEqual([])
		expect(
			(stub.runs[0]!.request as { profile?: unknown }).profile,
		).toBeUndefined()
	})

	it("answers the detail with a statement per line and its branches", async () => {
		let session = live()

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		let profile = profileNamed("Run with Coverage")!
		let details = (await (
			profile as unknown as {
				loadDetailedCoverage: (
					run: unknown,
					file: unknown,
				) => Promise<Array<Record<string, unknown>>>
			}
		).loadDetailedCoverage(null, { uri: { fsPath: SOURCE } })) as Array<{
			kind: string
			executed: number
			name?: string
			location: { line: number }
			branches?: Array<{ label: string; executed: number }>
		}>
		let statements = details.filter((each) => each.kind === "statement")

		expect(
			statements.map((each) => [each.location.line, each.executed]),
		).toEqual([
			[2, 2],
			[3, 0],
			[4, 2],
			[8, 0],
		])
		expect(
			statements[2]!.branches?.map((branch) => [
				branch.label,
				branch.executed,
			]),
		).toEqual([
			["if", 2],
			["else", 0],
		])
	})

	it("answers a Match arm and a Choice Case as declarations", async () => {
		let session = live()

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		let profile = profileNamed("Run with Coverage")!
		let details = (await (
			profile as unknown as {
				loadDetailedCoverage: (
					run: unknown,
					file: unknown,
				) => Promise<Array<Record<string, unknown>>>
			}
		).loadDetailedCoverage(null, { uri: { fsPath: SOURCE } })) as Array<{
			kind: string
			name?: string
			executed: number
		}>

		expect(
			details
				.filter((each) => each.kind === "declaration")
				.map((each) => [each.name, each.executed]),
		).toEqual([
			["Standings::points › case #Postponed", 0],
			["Fixture#Played", 1],
			["Fixture#Forfeited", 0],
		])
	})

	// VS Code asks for one test only where the file names the tests it offers.
	it("offers the tests that reached a file, and shows what one of them did", async () => {
		let one = site()
		let asked: Array<unknown> = []
		let view = createTestView({
			testCoverage: (params: unknown) => {
				asked.push(params)

				return Promise.resolve({
					points: [
						atLine(3, { count: 2 }),
						atLine(5, { kind: "branch", label: "if", count: 2 }),
					],
					constructed: ["Fixture#Played"],
				})
			},
		}) as View

		view.handle(
			batch({
				sites: [one],
				events: [started(one), passed(one)],
				coverage: coverage(),
				coveredBy: [{ module: SOURCE, ids: [one.id, "gone"] }],
			}),
		)

		let [attached] = stub.runs[0]!.coverages

		expect(attached!.includesTests.map((item) => item.id)).toEqual([one.id])

		let details = await (
			profileNamed("Run with Coverage") as unknown as {
				loadDetailedCoverageForTest: (
					run: unknown,
					file: unknown,
					item: unknown,
				) => Promise<
					Array<{
						kind: string
						name?: string
						executed: boolean
						location: { line: number }
						branches?: Array<{ label: string }>
					}>
				>
			}
		).loadDetailedCoverageForTest(
			null,
			attached,
			attached!.includesTests[0],
		)

		expect(asked).toEqual([{ id: one.id, module: SOURCE }])
		// How often the test ran a line is not known, only that it did.
		expect(details.every((each) => each.executed === true)).toBe(true)
		expect(
			details
				.filter((each) => each.kind === "statement")
				.map((each) => [
					each.location.line,
					each.branches?.map((branch) => branch.label),
				]),
		).toEqual([
			[2, []],
			[4, ["if"]],
		])
		expect(
			details
				.filter((each) => each.kind === "declaration")
				.map((each) => each.name),
		).toEqual(["Fixture#Played"])
	})

	// One square per counted line: green where it ran, grey where nothing
	// did, amber where it ran but not whole. VS Code's lines are 0-based.
	it("marks every counted line in the gutter by what ran on it", () => {
		let session = live()
		let editor = stub.editor(SOURCE)

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		let drawn = drawnByColour(editor)

		expect(drawn.get("#3fb950")).toEqual([2])
		expect(drawn.get("#8b949e")).toEqual([3, 8])
		expect(drawn.get("#d29922")).toEqual([4])
	})

	it("takes the marks down when the counting is turned off", () => {
		let session = live()
		let editor = stub.editor(SOURCE)

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))
		session.view.handle(
			batch({
				run: 2,
				reason: "settings",
				sites: [site()],
				coverage: { files: [], choices: [] },
			}),
		)

		expect(drawnByColour(editor).size).toBe(0)
	})

	it("says what it counted in the output channel", () => {
		let session = live()

		session.view.handle(batch({ sites: [site()], coverage: coverage() }))

		expect(stub.channel.lines.join("\n")).toContain("50% lines")
		expect(stub.channel.lines.join("\n")).toContain("0/1 cases")
		expect(stub.channel.lines.join("\n")).toContain("1 never constructed")
	})

	it("turns the setting on when a reader runs with coverage", async () => {
		let session = live(() => ({ run: 4 }))
		let profile = profileNamed("Run with Coverage")!

		await profile.run({ include: undefined }, undefined)

		expect(stub.settings["essence.tests.coverage"]).toBe(true)
		expect(stub.updates.map((update) => update.key)).toEqual(["coverage"])
		expect(session.asked).toHaveLength(1)
	})

	it("leaves a setting that is already on alone", async () => {
		let session = live(() => ({ run: 4 }))

		stub.settings["essence.tests.coverage"] = true

		await profileNamed("Run with Coverage")!.run(
			{ include: undefined },
			undefined,
		)

		expect(stub.updates).toEqual([])
		expect(session.asked).toHaveLength(1)
	})
})

describe("the profiles it offers", () => {
	it("offers Run, Debug, coverage and one profile per tag anything carries", () => {
		let session = live()

		expect(
			stub.controller.profiles.map((profile) => profile.label),
		).toEqual(["Run", "Debug", "Run with Coverage"])

		session.view.handle(
			batch({ sites: [site({ tags: ["slow", "network"] })] }),
		)

		expect(
			stub.controller.profiles
				.map((profile) => profile.label)
				.filter(
					(label) =>
						label.startsWith("Run ") &&
						label !== "Run with Coverage",
				),
		).toEqual(["Run network", "Run slow"])

		// A tag nothing carries any more loses its profile.
		session.view.handle(batch({ run: 2, sites: [site()] }))

		expect(profileNamed("Run slow")!.disposals).toBe(1)
	})

	it("asks for the whole workspace when nothing in particular is selected", async () => {
		let session = live()

		await stub.controller.refreshHandler!()
		await profileNamed("Run")!.run({ include: undefined }, undefined)

		expect(session.asked).toEqual([
			{ ids: [], files: [] },
			{ ids: [], files: [] },
		])
	})

	it("asks for a file as a file and a test as an id", async () => {
		let session = live()
		let one = site()

		session.view.handle(batch({ sites: [one] }))

		let file = fileItem()

		await profileNamed("Run")!.run({ include: [file] }, undefined)
		await profileNamed("Run")!.run({ include: children(file) }, undefined)

		expect(session.asked).toEqual([
			{ ids: [], files: [FILE] },
			{ ids: [one.id], files: [] },
		])
	})

	// Debugging launches the `essence` debug type over a bundle compiled with
	// the tests, and asks the Server for nothing.
	it("debugs a test by launching a session over the file it is in", async () => {
		let session = live()
		let one = site()

		session.view.handle(batch({ sites: [one] }))

		await profileNamed("Debug")!.run(
			{ include: children(fileItem()) },
			undefined,
		)

		expect(
			stub.debugSessions.map((started) => started.configuration),
		).toEqual([
			{
				type: "essence",
				request: "launch",
				name: "adds up",
				program: FILE,
				tests: [one.id],
			},
		])
		expect(session.asked).toEqual([])
	})

	// A session that would not start ends the walk, since whatever stopped
	// it would stop the next one. The channel says why.
	it("stops where a session would not start, and says so", async () => {
		let session = live()
		let one = site()

		stub.refuseDebugStart()
		session.view.handle(batch({ sites: [one] }))

		await profileNamed("Debug")!.run(
			{ include: children(fileItem()) },
			undefined,
		)

		expect(stub.debugSessions).toHaveLength(1)
		expect(stub.channel.lines.join("\n")).toContain(
			"the debug session did not start",
		)
	})
})

describe("the runs it keeps", () => {
	it("shows a run it asked for as the run the results arrive in", async () => {
		let session = live()
		let one = site()

		session.view.handle(batch({ sites: [one] }))

		let asked = stub.runs.length

		session.answer = () => {
			// The Server sends the `start` from inside the request
			// handler, so it routinely arrives before the answer naming the
			// cycle it belongs to.
			session.view.handle(
				batch({ kind: "start", run: 7, reason: "request" }),
			)

			return { run: 7 }
		}

		await session.view.runIds([one.id], [FILE])

		// One run for the gesture, and the notification adopted it rather
		// than opening a second.
		expect(stub.runs).toHaveLength(asked + 1)

		let run = stub.runs.at(-1)!

		// Once where the gesture was made, and again when the cycle said
		// what it covers.
		expect(run.enqueuedTests).toEqual([one.id, one.id])

		session.view.handle(
			batch({
				run: 7,
				reason: "request",
				ids: [one.id],
				sites: [one],
				events: [started(one), passed(one)],
			}),
		)

		expect(run.passedTests).toEqual([{ id: one.id, duration: 4 }])
		expect(run.ends).toBe(1)
	})

	// "Accept snapshot" is an ordinary run that records what it finds. The
	// Server does the writing, so the request only says `update`.
	it("asks for a run that records what it finds", async () => {
		let session = live()
		let one = site({ name: "renders" })

		session.view.handle(batch({ sites: [one] }))
		session.answer = () => ({ run: 9 })

		await session.view.acceptSnapshots([one.id], [FILE])

		expect(session.asked.at(-1)).toEqual({
			ids: [one.id],
			files: [FILE],
			update: true,
		})
	})

	// The Server finds an id's file only from a run it has done, so a lens
	// sends its file too. See "Runs and cycles" in DEVELOPMENT.md.
	it("names the file as well as the tests a lens asks for", async () => {
		let session = live(() => ({ run: 4 }))
		let one = site({ name: "renders" })

		session.view.handle(batch({ sites: [one] }))

		await session.view.runIds([one.id], [FILE])

		expect(session.asked.at(-1)).toEqual({ ids: [one.id], files: [FILE] })
	})

	it("accepts a whole file where it knows no id", async () => {
		let session = live(() => ({ run: 3 }))

		await session.view.acceptSnapshots([], [FILE])

		expect(session.asked.at(-1)).toEqual({
			ids: [],
			files: [FILE],
			update: true,
		})
	})

	// Two gestures deferred into one cycle share its number, and the earlier
	// run is ended rather than left spinning.
	it("ends the run it displaces when a request joins a cycle", async () => {
		let session = live(() => ({ run: 4 }))

		await session.view.runIds([], [FILE])

		let joined = stub.runs.at(-1)!

		await session.view.runIds([], [FILE])

		expect(joined.ends).toBe(1)
		expect(stub.runs.at(-1)).not.toBe(joined)
		expect(stub.runs.at(-1)!.ends).toBe(0)
	})

	// A promised cycle is still owed. A higher cycle may start and end first,
	// and must not end the run waiting for the promised one.
	it("keeps a run whose promised cycle has not started yet", async () => {
		let session = live(() => ({ run: 5 }))

		await session.view.runIds([], [FILE])

		let promised = stub.runs.at(-1)!

		session.view.handle(batch({ kind: "start", run: 6, reason: "change" }))
		session.view.handle(batch({ run: 6, reason: "change" }))

		expect(promised.ends).toBe(0)

		session.view.handle(batch({ kind: "start", run: 5, reason: "request" }))
		session.view.handle(batch({ run: 5, reason: "request" }))

		expect(promised.ends).toBe(1)
	})

	// A cycle that never ended, because a Worker died or the session was
	// switched off, must not spin forever.
	it("ends an older cycle when a newer one starts", () => {
		let session = live()

		session.view.handle(batch({ kind: "start", run: 1 }))

		let stale = stub.runs.at(-1)!

		session.view.handle(batch({ kind: "start", run: 2 }))

		expect(stale.ends).toBe(1)
	})

	it("answers nothing when nothing ran", async () => {
		let session = live()

		await session.view.runIds([], [FILE])

		expect(stub.runs.at(-1)!.ends).toBe(1)
		expect(stub.channel.lines.join("\n")).toContain("nothing ran")
	})
})

describe("the continuous-run button", () => {
	// A request as the button sends it, with the cancel that turns it off.
	function pressed(): { off: () => void } {
		let cancel: (() => void) | undefined

		profileNamed("Run")!.run(
			{ include: undefined, continuous: true },
			{
				onCancellationRequested: (listener: () => void) => {
					cancel = listener
				},
			},
		)

		return { off: () => cancel!() }
	}

	function switched(): { view: View; told: Array<boolean | null> } {
		let told: Array<boolean | null> = []
		let view = createTestView({
			onLive: (live: boolean | null) => told.push(live),
		}) as View

		return { view, told }
	}

	// One profile that offers it, since a second one makes VS Code ask which.
	it("is offered by the Run profile alone", () => {
		live()

		expect(
			stub.controller.profiles
				.filter((profile) => profile.supportsContinuousRun)
				.map((profile) => profile.label),
		).toEqual(["Run"])
	})

	it("switches the live session on and off rather than asking for a run", () => {
		let { view, told } = switched()

		expect(view.live()).toBeNull()

		let button = pressed()

		expect(view.live()).toBe(true)

		button.off()

		expect(view.live()).toBe(false)
		expect(told).toEqual([true, false])
		expect(stub.runs).toEqual([])
	})

	it("keeps the session on until the last test it was turned on for", () => {
		let { told } = switched()
		let one = pressed()
		let other = pressed()

		one.off()

		expect(told).toEqual([true])

		other.off()

		expect(told).toEqual([true, false])
	})

	it("hands the session back to the setting once a reader changes it", () => {
		let { view, told } = switched()

		pressed().off()
		stub.changeSetting("essence.tests.debounce", 100)

		expect(view.live()).toBe(false)

		stub.changeSetting("essence.tests.enabled", true)

		expect(view.live()).toBeNull()
		expect(told).toEqual([true, false, null])
	})

	it("outranks a setting changed while it is on", () => {
		let { view } = switched()

		pressed()
		stub.changeSetting("essence.tests.enabled", false)

		expect(view.live()).toBe(true)
	})

	it("tells VS Code which runs nobody asked for", () => {
		let { view } = switched()

		view.handle(batch({ reason: "change" }))
		view.handle(batch({ reason: "request", run: 2 }))

		expect(
			stub.runs.map(
				(run) => (run.request as { continuous: boolean }).continuous,
			),
		).toEqual([true, false])
	})
})

describe("re-running what failed", () => {
	it("runs the failures by id rather than the files they are in", async () => {
		let session = live()
		let ok = site({ name: "adds up" })
		let bad = site({ name: "subtracts" })

		session.answer = () => ({ run: 2 })
		session.view.handle(
			batch({
				sites: [ok, bad],
				events: [started(ok), passed(ok), started(bad), failed(bad)],
			}),
		)

		await session.view.runFailed()

		expect(session.asked).toEqual([{ ids: [bad.id], files: [] }])
	})

	it("says so when nothing has failed", async () => {
		let session = live()

		session.view.handle(batch({ sites: [site()] }))

		await session.view.runFailed()

		expect(session.asked).toEqual([])
		expect(stub.messages.at(-1)!.text).toContain("no test has failed")
	})
})

describe("starting over", () => {
	it("empties the tree, ends what is open and stops offering tags", () => {
		let session = live()

		session.view.handle(batch({ kind: "start", run: 1 }))
		session.view.handle(batch({ sites: [site({ tags: ["slow"] })] }))

		let open = stub.runs[0]!

		session.view.reset()

		expect(stub.controller.items.size).toBe(0)
		expect(profileNamed("Run slow")!.disposals).toBe(1)
		expect(open.ends).toBeGreaterThan(0)
	})

	// The status entry counts what the view holds, so it hears of every change.
	it("tells how the tests stand, and that none are left", () => {
		let tallies: Array<unknown> = []
		let view = createTestView({
			onTally: (tally: unknown) => tallies.push(tally),
		})
		let one = site()

		view.handle(
			batch({ sites: [one], events: [started(one), passed(one)] }),
		)
		view.reset()

		expect(tallies).toEqual([
			{ passed: 1, failed: 0, skipped: 0 },
			{ passed: 0, failed: 0, skipped: 0 },
		])
	})

	it("gives back everything it took", () => {
		let session = live()

		session.view.dispose()

		expect(stub.controller.disposals).toBe(1)
		expect(stub.channel.disposals).toBe(1)
		expect(
			stub.decorations.every((decoration) => decoration.disposals === 1),
		).toBe(true)
		expect(
			stub.controller.profiles.every(
				(profile) => profile.disposals === 1,
			),
		).toBe(true)
	})
})
