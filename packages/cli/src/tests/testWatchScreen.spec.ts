import { afterAll, describe, expect, it } from "bun:test"
import {
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { emulateTerminal, onTerminal, type Screen, withFiles } from "./harness"

// What a person sees of `essence test --watch` while the tests run, on a
// pseudo-terminal of its own. Every wait is for something that the session wrote.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-watch-screen-"))

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

const SIZE = { rows: 24, columns: 100 }
// Room for the reports of a few failures.
const TALL = { rows: 70, columns: 100 }
const FRAME_END = "\x1b[?2026l"
const CLEAR = "\x1b[2J"

// Whether a whole frame that cleared the screen came after the output was this long. A
// terminal shows nothing of a frame before its end.
const hasCleared = (text: string, since: number): boolean => {
	let clear = text.indexOf(CLEAR, since)

	return since === 0 || (clear !== -1 && text.includes(FRAME_END, clear))
}

// A busy machine makes any test slow, and a slow test shows its time.
const withoutTimes = (picture: string): string =>
	picture.replace(/\d\d:\d\d:\d\d/g, "TIME").replace(/ · [\d.]+ m?s$/gm, "")

type Session = Screen & {
	directory: string
	// What the terminal shows now, without times and the blank rows at its end.
	window: () => string
	// Every picture a person saw since the output was this long.
	pictures: (since?: number) => Array<string>
	save: (fileName: string, source: string) => void
	// Resolves once a run has ended and the window says this. With `since`, it is a run
	// that cleared the screen after the output was this long.
	settles: (words: string, since?: number) => Promise<void>
	// Resolves once the window shows a text.
	shows: (text: string) => Promise<void>
}

function watchTests<Value>(
	files: Record<string, string>,
	body: (session: Session) => Promise<Value>,
	{
		size = "Season.es" in files ? TALL : SIZE,
		command = [process.execPath, binary, "test", "--watch"],
		flags = [],
		env = {},
	}: {
		size?: typeof SIZE
		command?: Array<string>
		flags?: Array<string>
		env?: Record<string, string>
	} = {},
): Promise<Value> {
	return withFiles({ "essence.json": "{}\n", ...files }, (directory) =>
		onTerminal(
			[...command, "--color", "never", ...flags],
			{
				...size,
				cwd: directory,
				env: {
					ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
					ESSENCE_RESULTS_CACHE: "off",
					ESSENCE_UNICODE: "1",
					...env,
				},
			},
			(screen) => {
				let windowOf = (text: string): string => {
					let terminal = emulateTerminal(size)

					terminal.write(text)

					return withoutTimes(terminal.window().join("\n").trimEnd())
				}
				let window = () => windowOf(screen.text())

				return body({
					...screen,
					directory,
					window,
					pictures: (since = 0) => {
						let terminal = emulateTerminal(size)
						let seen: Array<string> = []
						let length = 0

						for (let part of screen
							.text()
							.split(
								new RegExp(`(?<=${RegExp.escape(FRAME_END)})`),
							)) {
							terminal.write(part)
							length += part.length

							let picture = withoutTimes(
								terminal.window().join("\n").trimEnd(),
							)

							if (length > since && picture !== seen.at(-1)) {
								seen.push(picture)
							}
						}

						return seen
					},
					save: (fileName, source) => {
						let target = path.join(directory, fileName)

						writeFileSync(`${target}.saving`, source)
						renameSync(`${target}.saving`, target)
					},
					settles: (words, since = 0) =>
						screen.when(
							() =>
								hasCleared(screen.text(), since) &&
								(window().split("\n").at(-1) ?? "").includes(
									"q quit",
								) &&
								window().includes(words),
						),
					shows: (text) => screen.when(() => window().includes(text)),
				})
			},
		),
	)
}

const passing = (count: number, label = "holds"): string =>
	`tests {\n${Array.from(
		{ length: count },
		(_, index) =>
			`\ttest "${label} ${index}" {\n\t\texpect 1::is(1)\n\t}\n`,
	).join("")}}\n`

// Keeps the thread busy until the file is there, as a test that computes does. It ends
// by itself, so that no session outlives its spec.
const GATE = `const { existsSync } = process.getBuiltinModule("node:fs")

export function pass(name) {
	console.log("printed before " + name)
	let until = Date.now() + 60_000
	while (!existsSync(name) && Date.now() < until) {}
	process.stdout.write("printed after " + name)
	return 1
}
`

// Two tests, each of which waits for its own file.
const gated = (first: string, second: string): string =>
	`import {
	from javascript "./gate.js" {
		pass(_ name: String) -> Integer
	}
}

tests {
	test "first" {
		expect pass("${first}")::is(1)
	}

	test "second" {
		expect pass("${second}")::is(1)
	}
}
`

const SIX = {
	"A.es": passing(4),
	"B.es": passing(4),
	"C.es": passing(2),
	"D.es": passing(4),
	"E.es": passing(4),
	"F.es": passing(4),
}

describe("the rows of `essence test --watch`", () => {
	it("stay where they are when only one file runs again", async () => {
		await watchTests(
			{ ...SIX, "gate.js": GATE },
			async ({
				directory,
				pictures,
				save,
				settles,
				shows,
				text,
				type,
				window,
				exitCode,
			}) => {
				await settles("22 passed")

				let before = text().length

				save("C.es", gated("one", "two"))
				await shows("printed before one")

				// What the file prints is above its rows and under the header, and every
				// other file has the row of its last run.
				expect(window()).toBe(
					[
						"",
						"  essence test · 6 files  TIME",
						"  ✎ C.es changed",
						"printed before one",
						"",
						"    ✓ A.es  4 passed",
						"    ✓ B.es  4 passed",
						"    ◌ C.es  ○○  0 of 2",
						"    ✓ D.es  4 passed",
						"    ✓ E.es  4 passed",
						"    ✓ F.es  4 passed",
						"",
						`  ${"█".repeat(12)}${"░".repeat(12)}  0 of 2 tests`,
					].join("\n"),
				)

				writeFileSync(path.join(directory, "one"), "")
				await shows("printed before two")
				writeFileSync(path.join(directory, "two"), "")
				await settles("22 passed", before)

				let seen = pictures(before).map((picture) =>
					picture.split("\n"),
				)
				let last = seen.at(-1)!

				// The bar's line became the counts, and only the status and the keys are new.
				expect(last.slice(-13, -3)).toEqual([
					"printed after two",
					"",
					"    ✓ A.es  4 passed",
					"    ✓ B.es  4 passed",
					"    ✓ C.es  2 passed",
					"    ✓ D.es  4 passed",
					"    ✓ E.es  4 passed",
					"    ✓ F.es  4 passed",
					"",
					"  22 passed",
				])
				expect(last.slice(-2)).toEqual([
					"   TESTS PASSED   re-ran 1 of 6: C.es changed · TIME",
					"  t test · p file · r re-run · c clear · q quit",
				])

				// From the first row on, no line moves but for what is printed above it.
				for (let picture of seen) {
					let first = picture.indexOf("    ✓ A.es  4 passed")

					if (first !== -1) {
						expect(picture[first - 1]).toBe("")
						expect(picture[first + 1]).toBe("    ✓ B.es  4 passed")
						expect(picture[first + 5]).toBe("    ✓ F.es  4 passed")
					}
				}

				type("q")
				expect(await exitCode).toBe(0)
			},
		)
	})

	it("settle without a scroll where the screen is full", async () => {
		// The header, the six rows, the counts, the status and the keys, and the cursor.
		let size = { rows: 14, columns: 100 }

		await watchTests(
			{ ...SIX, "gate.js": GATE.replace(/.*(log|write).*\n/g, "") },
			async ({ directory, pictures, save, settles, shows, text }) => {
				await settles("22 passed")

				let before = text().length

				save("C.es", gated("one", "two"))
				await shows("0 of 2 tests")
				writeFileSync(path.join(directory, "one"), "")
				writeFileSync(path.join(directory, "two"), "")
				await settles("22 passed", before)

				let tops = pictures(before)
					.map((picture) =>
						picture.split("\n").indexOf("    ✓ A.es  4 passed"),
					)
					.filter((row) => row !== -1)

				expect(tops.length).toBeGreaterThan(1)
				expect(new Set(tops.slice(1)).size).toBe(1)
			},
			{ size },
		)
	})

	it("leave the screen at the top where there are more than fit", async () => {
		let names = Array.from({ length: 30 }, (_, index) => `F${index + 10}`)
		let size = { rows: 12, columns: 80 }

		await watchTests(
			{
				...Object.fromEntries(
					names.map((name) => [`${name}.es`, passing(1)]),
				),
				"gate.js": GATE,
			},
			async ({ directory, save, settles, text, when, window }) => {
				await settles("30 passed")

				let before = text().length

				save("F20.es", gated("one", "two"))
				// It is above the rows, and so above the window.
				await when(() => text().includes("printed before one"))
				expect(window()).toContain("    ◌ F20.es  ○○  0 of 2")
				expect(window()).toMatch(/ {4}… \d+ more\n/)
				writeFileSync(path.join(directory, "one"), "")
				writeFileSync(path.join(directory, "two"), "")
				await settles("31 passed", before)

				let terminal = emulateTerminal(size)

				terminal.write(text().slice(text().lastIndexOf("\x1b[2J")))
				// Each file has one row, whenever it left the screen.
				expect(
					terminal
						.lines()
						.filter((line) => /^ {4}✓ F\d+\.es/.test(line))
						.map((line) => line.trim().split(/ +/)[1]),
				).toEqual(names.map((name) => `${name}.es`))
			},
			{ size },
		)
	})

	it("give way to a run for a save that came meanwhile", async () => {
		await watchTests(
			{ ...SIX, "gate.js": GATE },
			async ({ directory, save, settles, shows, text, window }) => {
				await settles("22 passed")

				let before = text().length

				save("C.es", gated("one", "two"))
				await shows("printed before one")
				save("A.es", passing(5, "is new"))
				writeFileSync(path.join(directory, "one"), "")
				writeFileSync(path.join(directory, "two"), "")
				await settles("23 passed", before)

				expect(window()).toContain("✎ A.es changed")
				expect(window()).toContain("    ✓ A.es  5 passed")
				expect(window()).toContain("    ✓ C.es  2 passed")
			},
		)
	})

	it("keep the row of a file that still does not compile", async () => {
		await watchTests(
			{
				...SIX,
				"B.es": passing(1).replace("1::is(1)", "missing::is(1)"),
				"gate.js": GATE,
			},
			async ({ directory, save, settles, shows, text, window }) => {
				await settles("1 file did not compile")

				let before = text().length

				save("C.es", gated("one", "two"))
				await shows("printed before one")
				expect(window()).toContain("    ✗ B.es  did not compile")
				writeFileSync(path.join(directory, "one"), "")
				writeFileSync(path.join(directory, "two"), "")
				await settles("TESTS FAILED", before)

				expect(window()).toContain("'missing' is not declared")
			},
			{
				size: { rows: 50, columns: 100 },
				flags: ["--reporter", "files"],
			},
		)
	})

	it("are not drawn into a log, nor under a filter", async () => {
		await watchTests(
			SIX,
			async ({ pictures, settles }) => {
				await settles("6 passed")
				expect(
					pictures().filter((picture) =>
						picture.includes(" of 6 files"),
					),
				).toEqual(
					pictures().filter((picture) =>
						/^ {2}[█░]+ {2}\d of 6 files/m.test(picture),
					),
				)
			},
			{ flags: ["--filter", "holds 0"] },
		)
		await withFiles({ "essence.json": "{}\n", ...SIX }, (directory) =>
			onTerminal(
				[
					"/bin/sh",
					"-c",
					'"$@" > log.txt',
					"sh",
					process.execPath,
					binary,
					"test",
					"--watch",
				],
				{
					...SIZE,
					cwd: directory,
					env: { ESSENCE_CLI_CACHE: path.join(caches, "bundles") },
				},
				async ({ exitCode, text, type, when }) => {
					await when(() => text().includes("quit"))
					type("q")
					expect(await exitCode).toBe(0)

					let log = readFileSync(
						path.join(directory, "log.txt"),
						"utf8",
					)

					expect(log).not.toContain("\x1b[?2026h")
					expect(log).toContain("22 passed")
					expect(text()).not.toContain("✓")
				},
			),
		)
	})
})

// One file with a test that fails, and one with a snapshot that differs.
const FOUR = {
	"Season.es": `tests {
	test "a draw" {
		expect 1::is(1)
	}

	test "a win" {
		expect 1::is(2)
	}
}
`,
	"lib/Table.es": `tests {
	test "renders" {
		expect "a b" matches snapshot "a c"
	}

	test "a draw too" {
		expect 1::is(1)
	}
}
`,
}

describe("the keys of `essence test --watch` that narrow the run", () => {
	// Waits for the end of the run that a key starts.
	const ended = async (
		{ settles, text, type }: Session,
		keys: string,
		words: string,
	): Promise<void> => {
		let before = text().length

		type(keys)
		await settles(words, before)
	}

	// The last lines of the window: what stands under the report.
	const below = ({ window }: Session, count: number): Array<string> =>
		window().split("\n").slice(-count)

	it("say why a run was, and which keys there are", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			expect(below(session, 3)).toEqual([
				"",
				"   TESTS FAILED   ran 2 files · TIME",
				"  f failed · u update · t test · p file · r re-run · c clear · q quit",
			])

			let before = session.text().length

			session.save(
				"Season.es",
				FOUR["Season.es"].replace("1::is(2)", "2::is(2)"),
			)
			await session.settles("1 failed", before)
			expect(below(session, 2)[0]).toBe(
				"   TESTS FAILED   re-ran 1 of 2: Season.es changed · TIME",
			)

			await ended(session, "r", "re-ran 2 files")
		})
	})

	it("run only the failures again on `f`", async () => {
		await watchTests(
			{
				"gate.js": GATE,
				"Main.es": `${gated("one", "two").slice(0, -2)}
	test "fails" {
		expect 1::is(2)
	}
}
`,
			},
			async (session) => {
				writeFileSync(path.join(session.directory, "one"), "")
				writeFileSync(path.join(session.directory, "two"), "")
				await session.settles("1 failed")

				let before = session.text().length

				session.type("f")
				await session.settles("re-ran 1 failed test", before)

				// The others keep their results and their places.
				expect(session.text().slice(before)).not.toContain("printed")
				expect(session.window()).toContain(
					"  Main.es\n    ✓ first\n    ✓ second\n    ✗ fails\n",
				)
				expect(session.window()).toContain("2 passed · 1 failed")

				before = session.text().length
				session.save("Main.es", passing(1))
				await session.settles("1 passed", before)
				session.type("f")
				await session.shows("  no test has failed")
			},
		)
	})

	it("filter by the name of a test on `t`, as `--filter` does", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			session.type("t")
			await session.shows("test name contains:")
			expect(below(session, 1)).toEqual([
				`  test name contains: ${" ".repeat(3)}enter run · esc cancel`,
			])
			session.type("a drew")
			// Backspace, then a word, then the line.
			session.type("\x7f\x7faw 漢字")
			await session.shows("contains: a draw 漢字")
			session.type("\x17")
			await session.when(() => !session.window().includes("漢字"))
			session.type("\x7f")
			await ended(session, "\r", "2 passed")

			expect(session.window()).not.toContain("a win")
			expect(below(session, 3)).toEqual([
				"   TESTS PASSED   ran 2 files: the filter changed · TIME",
				'  only tests "a draw"  esc show all',
				"  t test · p file · r re-run · c clear · q quit",
			])

			// It also holds for what a save runs.
			let before = session.text().length

			session.save("Season.es", `${FOUR["Season.es"]}\n`)
			await session.settles("Season.es changed", before)
			expect(session.window()).toContain("2 passed · 2 deselected")

			// The line opens with the filter that holds, and an empty one clears it.
			session.type("t")
			await session.shows("contains: a draw")
			await ended(session, "\x15\r", "2 failed")
			expect(session.window()).not.toContain("only")
		})
	})

	it("filter by the path of a file on `p`", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			session.type("p")
			await session.shows("file path contains:")
			session.type("lib/")
			await ended(session, "\r", "1 failed")

			expect(session.window()).toContain("essence test · 1 of 2 files")
			expect(session.window()).not.toContain("a win")
			expect(below(session, 3)).toEqual([
				"   TESTS FAILED   ran 1 file: the filter changed · TIME",
				'  only files "lib/"  esc show all',
				"  f failed · u update · t test · p file · r re-run · c clear · q quit",
			])

			await ended(session, "\x1b", "ran 2 files")
			expect(session.window()).toContain("a win")
			expect(session.window()).not.toContain("only")
		})
	})

	// The two tests reach every line only together.
	it("hold no narrowed run to the coverage minimum", async () => {
		let source = [
			"implementation {",
			"\tfunction half(_ value: Integer) -> Integer {",
			"\t\tif value::is(0) {",
			"\t\t\t<- 1",
			"\t\t}",
			"",
			"\t\t<- value",
			"\t}",
			"}",
			"",
			"tests {",
			'\ttest "of zero" {',
			"\t\texpect half(0)::is(1)",
			"\t}",
			"",
			'\ttest "of one" {',
			"\t\texpect half(1)::is(1)",
			"\t}",
			"}",
			"",
		].join("\n")

		await watchTests(
			{
				"essence.json": JSON.stringify({
					test: { coverage: { minimum: { lines: 100 } } },
				}),
				"Half.es": source,
				"Other.es": passing(1),
			},
			async (session) => {
				let partly = "only a part of the tests ran"

				await session.settles("TESTS PASSED")
				expect(session.window()).not.toContain(partly)

				session.type("t")
				await session.shows("test name contains:")
				session.type("zero")
				await ended(session, "\r", "the filter changed")
				expect(session.window()).toContain("TESTS PASSED")
				expect(session.window()).toContain(partly)

				await ended(session, "\x1b", "ran 2 files")
				expect(session.window()).not.toContain(partly)

				session.type("p")
				await session.shows("file path contains:")
				session.type("Other")
				await ended(session, "\r", "ran 1 file")
				expect(session.window()).toContain("TESTS PASSED")
			},
			{ size: TALL, flags: ["--coverage"] },
		)
	})

	it("remember the save of a file that is left out", async () => {
		await watchTests(
			{ "A.es": passing(1), "B.es": passing(1) },
			async (session) => {
				await session.settles("2 passed")
				session.type("p")
				await session.shows("file path contains:")
				session.type("B")
				await ended(session, "\r", "1 passed")

				let before = session.text().length

				// Both are read at once, so the first is known when the second has run.
				session.save("A.es", passing(3, "is new"))
				session.save("B.es", passing(2))
				await session.settles("B.es changed · TIME", before)
				expect(session.window()).not.toContain("is new")

				await ended(session, "\x1b", "5 passed")
				expect(session.window()).toContain("is new 2")
			},
		)
	})

	it("say so when nothing matches", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			session.type("t")
			await session.shows("test name contains:")
			session.type("A draw")
			await ended(session, "\r", "NO TESTS RAN")
			expect(session.window()).toContain('no test matches "A draw"')

			session.type("p")
			await session.shows("file path contains:")
			session.type("missing")
			await ended(session, "\r", "no test file has")
			expect(session.window()).toContain(
				'no test file has "missing" in its path',
			)
			expect(below(session, 3)).toEqual([
				"   NO TESTS RAN   the filter changed · TIME",
				'  only tests "A draw" · files "missing"  esc show all',
				"  t test · p file · r re-run · c clear · q quit",
			])
			await ended(session, "\x1b", "2 failed")
		})
	})

	it("keep the filter of the command line, and can clear it", async () => {
		await watchTests(
			FOUR,
			async (session) => {
				await session.settles("2 passed")
				expect(below(session, 2)[0]).toBe(
					'  only tests "a draw"  esc show all',
				)
				await ended(session, "\x1b", "2 failed")
			},
			{ flags: ["-f", "a draw"] },
		)
	})

	it("let a save wait while a line is typed", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			session.type("t")
			await session.shows("test name contains:")
			session.type("quick")

			let before = session.text().length

			session.save("Season.es", passing(3, "is new"))
			await session.shows(
				"contains: quick   enter run · esc cancel · a save waits",
			)
			expect(session.text().slice(before)).not.toContain("is new")
			session.type("\x1b")
			await session.settles("Season.es changed", before)
			expect(session.window()).toContain("is new 2")
			expect(session.window()).not.toContain("only")
		})
	})

	it("take the first line of what is pasted, and no key from it", async () => {
		await watchTests(FOUR, async (session) => {
			await session.settles("2 failed")
			// Pasted where no line is typed, with the `u` and the `q` among it.
			session.type("update q")
			session.type("\x1b[A")
			session.type("t")
			await session.shows("test name contains:")
			await ended(session, "a draw\rupdate q", "2 passed")

			expect(below(session, 2)[0]).toBe(
				'  only tests "a draw"  esc show all',
			)
			expect(
				readFileSync(
					path.join(session.directory, "lib/Table.es"),
					"utf8",
				),
			).toBe(FOUR["lib/Table.es"])
		})
	})

	it("cut a long line at its start", async () => {
		await watchTests(
			FOUR,
			async (session) => {
				await session.settles("2 failed")
				expect(below(session, 1)[0]!.length).toBeLessThanOrEqual(40)
				session.type("t")
				await session.shows("test name contains:")
				session.type(
					"漢字 and a name that is much wider than the window",
				)
				await session.shows("than the window")

				let [line] = below(session, 1)

				expect(line).toBe("  test name contains: … than the window")

				// It took one row, so nothing of it is left.
				session.type("\x1b")
				await session.shows("q quit")
				expect(session.window()).not.toContain("name contains")
				expect(session.window()).not.toContain("漢")
			},
			{ size: { rows: 50, columns: 40 } },
		)
	})

	describe("record on `u`", () => {
		// Presses the key until it acts, as a person does who has read the report. Pressed
		// too early it asks, and the next press is given more time on a slow machine.
		const record = async (session: Session): Promise<void> => {
			let before = session.text().length

			for (let patience = 1000; patience < 20_000; patience *= 2) {
				session.type("u")

				let until = Date.now() + patience

				while (Date.now() < until) {
					if (hasCleared(session.text(), before)) {
						return
					}

					await new Promise((resolve) => setTimeout(resolve, 10))
				}
			}

			throw new Error(`The key never acted:\n${session.window()}`)
		}

		// Resolves once the session has asked or acted.
		const answered = ({ when, window }: Session): Promise<void> =>
			when(() => /press u again|recorded 1 snapshot/.test(window()))

		const read = (session: Session, file: string): string =>
			readFileSync(path.join(session.directory, file), "utf8")

		it("only what differs, and say what was written", async () => {
			let named = `tests {
	test "named" {
		expect "new" matches snapshot from "a name"
	}

	test "fails" {
		expect 1::is(2)
	}
}
`

			await watchTests(
				{ ...FOUR, "Named.es": named },
				async (session) => {
					// The first run records the snapshot that has no text yet.
					await session.settles("1 snapshot written")
					expect(below(session, 1)[0]).toContain("u update")

					let season = read(session, "Season.es")

					await record(session)
					await session.settles("recorded 1 snapshot of lib/Table.es")
					// The run that the written source causes says the same.
					await session.settles("✎ lib/Table.es changed")
					await session.settles("recorded 1 snapshot of lib/Table.es")

					expect(read(session, "lib/Table.es")).toBe(
						FOUR["lib/Table.es"].replace("a c", "a b"),
					)
					expect(read(session, "Season.es")).toBe(season)
					expect(below(session, 1)[0]).toBe(
						"  f failed · t test · p file · r re-run · c clear · q quit",
					)

					session.type("u")
					await session.shows("  no snapshot differs")
				},
			)
		})

		it("nothing while a line is typed", async () => {
			await watchTests(FOUR, async (session) => {
				await session.settles("2 failed")
				session.type("p")
				await session.shows("file path contains:")
				session.type("u")
				await session.shows("contains: u")
				session.type("\x1b")
				await session.shows("q quit")
				expect(read(session, "lib/Table.es")).toBe(FOUR["lib/Table.es"])
			})
		})

		for (let [name, first] of [
			["the first report", true],
			["a later report", false],
		] as const) {
			it(`nothing for a key that was typed before ${name}`, async () => {
				let files = { ...FOUR, "gate.js": GATE }

				await watchTests(
					first
						? { ...files, "Season.es": gated("one", "two") }
						: files,
					async (session) => {
						if (!first) {
							await session.settles("2 failed")
							session.save("Season.es", gated("one", "two"))
						}

						await session.shows("printed before one")

						let before = session.text().length

						session.type("u")
						// The terminal has the key once it shows it. Bun sends what is typed only
						// when the event loop turns, so after a file that is written right away.
						await session.when(() => session.text().length > before)
						writeFileSync(path.join(session.directory, "one"), "")
						writeFileSync(path.join(session.directory, "two"), "")
						await answered(session)
						expect(session.window()).toContain("press u again")
						expect(read(session, "lib/Table.es")).toBe(
							FOUR["lib/Table.es"],
						)
					},
				)
			})
		}

		// It arrives a moment after the report, as a key does that was still on its way. The
		// session hands itself the key, so that the moment does not depend on the machine.
		it("nothing for a key that arrives right after the report", async () => {
			await watchTests(
				{
					...FOUR,
					"press.ts": `let write = process.stderr.write
let hasPressed = false
process.stderr.write = function (text: string, ...rest: Array<never>) {
	if (!hasPressed && text.includes("re-ran 1 of 2")) {
		hasPressed = true
		setTimeout(() => process.stdin.emit("data", Buffer.from("u")), 5)
	}
	return write.call(process.stderr, text, ...rest)
} as typeof write
`,
				},
				async (session) => {
					await session.settles("2 failed")
					session.save("Season.es", passing(1))
					await answered(session)
					expect(session.window()).toContain("press u again")
					expect(read(session, "lib/Table.es")).toBe(
						FOUR["lib/Table.es"],
					)

					// A key pressed later still acts.
					await record(session)
					await session.settles("recorded 1 snapshot of lib/Table.es")
				},
				{
					command: [
						process.execPath,
						"--preload",
						"./press.ts",
						binary,
						"test",
						"--watch",
					],
				},
			)
		})
	})

	it("are not there where no line can be drawn", async () => {
		await withFiles({ "essence.json": "{}\n", ...FOUR }, (directory) =>
			onTerminal(
				[
					"/bin/sh",
					"-c",
					'"$@" 2> log.txt',
					"sh",
					process.execPath,
					binary,
					"test",
					"--watch",
				],
				{
					...SIZE,
					cwd: directory,
					env: { ESSENCE_CLI_CACHE: path.join(caches, "bundles") },
				},
				async ({ exitCode, text, type, when }) => {
					await when(() => text().includes("quit"))
					expect(text()).not.toContain("p file")
					// The arrow keeps the two apart, since two letters at once are a paste.
					type("u\x1b[Aq")
					expect(await exitCode).toBe(0)
					expect(
						readFileSync(
							path.join(directory, "lib/Table.es"),
							"utf8",
						),
					).toBe(FOUR["lib/Table.es"])
				},
			),
		)
	})
})

describe("stopping `essence test --watch` while a test keeps the thread busy", () => {
	// Runs the session under a shell, which then says what it left of the terminal.
	const inShell = [
		"/bin/sh",
		"-c",
		// The shell gets the Ctrl+C too, and has to live to say it.
		'trap : INT; "$@"; echo "status $?"; stty -a',
		"sh",
		process.execPath,
		binary,
		"test",
		"--watch",
	]

	for (let [name, run] of [
		["the first run", false],
		["a later run", true],
	] as const) {
		it(`ends at once on Ctrl+C in ${name}, with the terminal as it was`, async () => {
			let files = { "Main.es": passing(1), "gate.js": GATE }

			await watchTests(
				run ? files : { ...files, "Main.es": gated("one", "two") },
				async ({ exitCode, save, settles, shows, text, type }) => {
					if (run) {
						await settles("1 passed")
						save("Main.es", gated("one", "two"))
					}

					await shows("printed before one")
					type("\x03")
					await exitCode

					expect(text()).toContain("status 130")
					expect(text()).toMatch(/\sicanon\b/)
					expect(text()).not.toMatch(/-(icanon|echo|isig)\b/)
				},
				{ command: inShell },
			)
		})
	}

	it("gives the terminal back on Ctrl+Z, and takes it again", async () => {
		await watchTests(
			{ "Main.es": passing(1) },
			async ({ exitCode, text, type, until }) => {
				await until("ready> ")
				type(`'${process.execPath}' '${binary}' test --watch "$@"\n`)
				await until("quit")
				type("\x1a")
				await until("Stopped")
				await until("ready> ")
				type("fg\n")

				// The lines come back, and the keys work without Enter.
				await until("quit")
				type("t")
				await until("test name contains")
				type("\x1b")
				await until("quit")
				type("q")
				await until("ready> ")

				let before = text().length

				type("stty -a; exit\n")
				await exitCode
				expect(text().slice(before)).toMatch(/\sicanon\b/)
				expect(text().slice(before)).not.toMatch(
					/-(icanon|echo|isig)\b/,
				)
			},
			{
				// Only an interactive shell takes the terminal back from a job that stops.
				command: [
					"/bin/bash",
					"--noprofile",
					"--norc",
					"-i",
					"-s",
					"--",
				],
				env: { HISTFILE: "/dev/null", PS1: "ready> " },
			},
		)
	})

	// The end of a run is when a person types, and each key has to arrive by itself. So
	// the keys come at every moment around the change of the mode.
	it("loses no key that comes as a run ends", async () => {
		let rounds = 400

		await withFiles(
			{
				"read.ts": `import { readKeys } from ${JSON.stringify(
					path.resolve(import.meta.dirname, "../keyInput"),
				)}
let arrive = () => {}
let input = readKeys({ capabilities: { keys: true } } as never, {
	quit() {}, suspend() {}, resume() {},
	press() { arrive() },
})
for (let round = 0; round < ${rounds}; round += 1) {
	let arrived = new Promise<void>((resolve) => { arrive = resolve })
	input.pause()
	await new Promise((resolve) => setImmediate(resolve))
	input.prepare()
	process.stdout.write("K")
	let until = performance.now() + (round % 25) / 100
	while (performance.now() < until) {}
	input.resume()
	await arrived
}
input.end()
process.stdout.write("all arrived")
process.exit(0)
`,
			},
			(directory) =>
				onTerminal(
					[process.execPath, path.join(directory, "read.ts")],
					{ cwd: directory },
					async ({ exitCode, text, type, when }) => {
						for (let round = 1; round <= rounds; round += 1) {
							await when(
								() => text().split("K").length - 1 >= round,
							)
							type("x")
						}

						expect(await exitCode).toBe(0)
						expect(text()).toEndWith("all arrived")
					},
				),
		)
	})

	// The terminal keeps its lines during a run, where Ctrl+D ends the input.
	it("still reads the keys after a Ctrl+D while a test waits", async () => {
		let waiting = `import {
	from host { timer }

	from javascript "./wait.js" {
		isThere() -> Boolean
	}
}

implementation {
	function waitFor(_ tries: Integer) -> Future<Integer> {
		if isThere()::or(tries::is(0)) {
			<- tries
		}

		constant waited = complete timer::sleep(milliseconds 5)

		<- complete waitFor(tries::subtract(1))
	}
}

tests {
	test "waits" {
		constant left = complete waitFor(10_000)

		expect left::isGreaterThan(0)
	}
}
`

		await watchTests(
			{
				"Main.es": passing(1),
				"wait.js": `const { existsSync } = process.getBuiltinModule("node:fs")
let asked = 0
export function isThere() {
	if (asked++ === 0) console.log("the test waits")
	return existsSync("go")
}
`,
			},
			async ({
				directory,
				exitCode,
				save,
				settles,
				shows,
				text,
				type,
			}) => {
				await settles("1 passed")

				let before = text().length

				save("Main.es", waiting)
				await shows("the test waits")
				type("\x04")
				// The terminal has taken it once it shows what follows.
				type("x")
				await shows("x")
				writeFileSync(path.join(directory, "go"), "")
				await settles("1 passed", before)
				type("q")

				expect(await exitCode).toBe(0)
			},
		)
	})

	it("obeys the keys that were typed meanwhile", async () => {
		await watchTests(
			{ "Main.es": passing(1), "gate.js": GATE },
			async ({ directory, exitCode, save, settles, shows, type }) => {
				await settles("1 passed")
				save("Main.es", gated("one", "two"))
				await shows("printed before one")
				type("q")
				writeFileSync(path.join(directory, "one"), "")
				writeFileSync(path.join(directory, "two"), "")

				expect(await exitCode).toBe(0)
			},
		)
	})
})
