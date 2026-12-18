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
const FRAME_END = "\x1b[?2026l"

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
	// Resolves once the last line is a status line that says this, after the output was
	// this long.
	settles: (words: string, since?: number) => Promise<void>
	// Resolves once the window shows a text.
	shows: (text: string) => Promise<void>
}

function watchTests<Value>(
	files: Record<string, string>,
	body: (session: Session) => Promise<Value>,
	{
		size = SIZE,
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
								screen
									.text()
									.slice(since)
									.includes(FRAME_END) &&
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

				// The bar's line became the counts, and only the status line is new.
				expect(last.slice(-12, -2)).toEqual([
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
				expect(last.at(-1)).toContain("TESTS PASSED")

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
		// The header, the six rows, the counts and the status line, and the cursor.
		let size = { rows: 13, columns: 100 }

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
