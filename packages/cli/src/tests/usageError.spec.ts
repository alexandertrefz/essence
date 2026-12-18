import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { actsOnTerminal } from "@essence-lang/compiler/helpers"
import { fixturePath } from "@essence-lang/fixtures"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { EXIT_USAGE } from "../actions"
import { emptyOptions, parseArguments, UsageError } from "../args"
import { commands, optionsFor } from "../commands"
import { createContext } from "../context"
import { run } from "../index"
import { drawnCharacters } from "../layout"
import { createPalette, createTheme, stripAnsi } from "../theme"
import { printUsageError } from "../usageError"
import { capture, onTerminal, withFiles } from "./harness"

const ESSENCE = fileURLToPath(import.meta.resolve("../../bin/essence"))
const DOCS = path.resolve(
	import.meta.dirname,
	"../../../website/src/content/docs",
)

const SOURCE = readFileSync(fixturePath("HelloWorld.es"), "utf8")

type Look = {
	color?: boolean
	unicode?: boolean
	width?: number
	json?: boolean
	programName?: string
}

// What the parser's refusal prints, with nothing about it taken from the terminal of
// whoever runs the suite.
function report(
	argv: Array<string>,
	{
		color = false,
		unicode = true,
		width = 80,
		json = false,
		programName = "essence",
	}: Look = {},
): string {
	let refusal: unknown = null

	try {
		parseArguments(argv, programName)
	} catch (error) {
		refusal = error
	}

	expect(refusal).toBeInstanceOf(UsageError)

	let context = createContext({ ...emptyOptions, json }, programName)
	let theme = createTheme(color, unicode)
	let palette = createPalette(theme)
	let lines: Array<string> = []
	let print = (text: string): void => {
		lines.push(text)
	}

	printUsageError(
		{
			...context,
			theme,
			palette,
			help: { ...context.help, palette },
			terminal: {
				...context.terminal,
				width,
				isInteractive: false,
				out: print,
				err: print,
			},
		},
		refusal as UsageError,
		argv,
	)

	return lines.join("\n")
}

// What the whole command writes to a pipe of 80 columns, in a process of its own.
async function printedBy(
	argv: Array<string>,
	directory: string,
): Promise<{ code: number | null; err: string }> {
	let { code, stderr } = await spawnAndWait(
		[process.execPath, ESSENCE, ...argv],
		{
			cwd: directory,
			env: {
				...process.env,
				COLUMNS: "80",
				ESSENCE_UNICODE: "1",
				NO_COLOR: "1",
				FORCE_COLOR: undefined,
			},
		},
	)

	return { code, err: stderr }
}

function correctedBy(argv: Array<string>): string | null {
	return JSON.parse(report(argv, { json: true })).corrected
}

// The words that stand over the mark, as they are drawn.
function underlined(text: string): Array<string> {
	let lines = text.split("\n")
	let at = lines.findIndex((line) => /^ +[─┬^]+(?: +[─┬^]+)*$/.test(line))
	let marks = lines[at]!
	let found: Array<string> = []

	for (let { 0: mark, index } of marks.matchAll(/[─┬^]+/g)) {
		let column = 0
		let word = ""

		for (let { character, cells } of drawnCharacters(lines[at - 1]!)) {
			if (column >= index && column < index + mark.length) {
				word += character
			}

			column += cells
		}

		found.push(word)
	}

	return found
}

// Words that a shell reads as something else unless they are quoted.
const AWKWARD = [
	"a b",
	`it's "quoted"`,
	"$HOME and `id` and $(id)",
	"back\\slash \\n",
	"wow!",
	"*",
	"~",
	"#x",
	"=x",
	"{a,b}",
	"a;b|c&d>e",
	"",
	"-5",
	"- leads",
	"tab\tand\nline",
	"\u001B[2Jgone",
	"\u202Ebackwards",
	"漢字",
	"👩‍👩‍👧 e\u0301",
]

// What a shell makes of each command: the arguments after the program's name.
async function readByShell(
	shell: string,
	printed: Array<string>,
): Promise<Array<Array<string>>> {
	let { stdout, stderr } = await spawnAndWait([
		shell,
		"-c",
		[`essence() { printf '%s\\0' "$#" "$@"; }`, ...printed].join("\n"),
	])

	expect(stderr).toBe("")

	let fields = stdout.split("\0")
	let found: Array<Array<string>> = []

	for (let at = 0; at < fields.length - 1;) {
		let count = Number(fields[at])

		found.push(fields.slice(at + 1, at + 1 + count))
		at += count + 1
	}

	return found
}

const SHELLS = ["bash", "zsh"].filter((name) => Bun.which(name) !== null)

describe("the wrong word of a usage error", () => {
	it("stands over the mark, with the command that was meant", () => {
		expect(report(["build", "--minfy", "Main.es"])).toBe(
			[
				"",
				'  ✖ Unknown option "--minfy" for essence build.',
				"",
				"    essence build --minfy Main.es",
				"                  ───┬───",
				'                     ╰── Did you mean "--minify"?',
				"",
				"  Run:   essence build --minify Main.es",
				"  Help:  essence build -h",
				"",
			].join("\n"),
		)
	})

	it("is marked without Unicode and without colour", () => {
		expect(report(["biuld", "Main.es"], { unicode: false })).toContain(
			[
				"    essence biuld Main.es",
				"            ^^^^^",
				'              `-- Did you mean "build"?',
			].join("\n"),
		)
	})

	it("is red and bold, and only the meant command is cyan", () => {
		let text = report(["biuld", "Main.es"], { color: true })

		expect(text).toContain("essence \x1b[31m\x1b[1mbiuld\x1b[22m\x1b[39m ")
		expect(text).toContain("\x1b[36messence build Main.es\x1b[39m")
		expect(text.split("\x1b[36m")).toHaveLength(3)
	})

	for (let [argv, words] of [
		[["biuld", "a.es"], ["biuld"]],
		[["build", "a.es", "--minfy"], ["--minfy"]],
		[["build", "a.es", "--minfy=3"], ["--minfy"]],
		[["build", "-minify", "a.es"], ["-minify"]],
		[["build", "-wz", "a.es"], ["-wz"]],
		[["build", "a.es", "-o"], ["-o"]],
		[["build", "-o", "--minify", "a.es"], ["-o"]],
		[["build", "a.es", "--color"], ["--color"]],
		[["build", "a.es", "--color", "pink"], ["pink"]],
		[["build", "a.es", "--color=pink"], ["pink"]],
		[["build", "a.es", "-jtwo"], ["two"]],
		[["build", "a.es", "-j", "0"], ["0"]],
		[["build", "a.es", "--minify=yes"], ["yes"]],
		[["build", "a.es", "--without-optimisation", "x"], ["x"]],
		[["build", "a.es", "--", "x"], ["--"]],
		[["check", "a.es", "--watch"], ["--watch"]],
		[["dump", "a.es", "--stage", "type"], ["type"]],
		[["test", "--notify"], ["--notify"]],
		[["test", "--exact"], ["--exact"]],
		[["test", "--cases", "few"], ["few"]],
		[["test", "--mutation-limit", "few"], ["few"]],
		[["test", "--reporter", "list"], ["list"]],
		[["test", "--coverage-report", "html"], ["html"]],
		[["test", "--tag", "ok", "--tag", "Slow"], ["Slow"]],
		[["test", "--skip-tag", ""], ['""']],
		[
			["check", "--json", "--diagnostics", "full"],
			["--json", "--diagnostics"],
		],
		[
			["test", "--json", "--reporter", "dots"],
			["--json", "--reporter"],
		],
		[
			["test", "--mutate", "-w"],
			["--mutate", "-w"],
		],
		[
			["test", "--mutate", "--coverage-report=lcov"],
			["--mutate", "--coverage-report"],
		],
		[
			["test", "--contracts", "--no-contracts"],
			["--contracts", "--no-contracts"],
		],
	] as Array<[Array<string>, Array<string>]>) {
		it(`is ${words.join(" and ")} in \`${argv.join(" ")}\``, () => {
			expect(underlined(report(argv))).toEqual(words)
			expect(underlined(report(argv, { unicode: false }))).toEqual(words)
		})
	}

	// The terminal's width of a text is measured by Bun here, not by the code under test.
	it("stays over the mark beside wide, invisible and quoted characters", () => {
		for (let word of AWKWARD) {
			let lines = report(["test", `--filter=${word}`, "--cases", "few"], {
				width: 200,
			}).split("\n")
			let marks = lines.findIndex((line) => /^ +─┬─$/.test(line))
			let typed = lines[marks - 1]!
			let before = typed.slice(0, typed.lastIndexOf("few"))

			expect(lines[marks]!.indexOf("─")).toBe(Bun.stringWidth(before))
		}
	})

	it("stays on the screen in a long command, with its command", () => {
		let files = Array.from({ length: 60 }, (_, at) => `src/File${at}.es`)

		for (let width of [40, 60, 80, 200]) {
			for (let at of [0, 30, 60]) {
				let argv = ["build", ...files.toSpliced(at, 0, "--minfy")]
				let text = report(argv, { width })
				let typed = text
					.split("\n")
					.find((line) => line.startsWith("    essence build "))!

				expect(typed).toContain("…")
				expect(underlined(text)).toEqual(["--minfy"])

				for (let line of text.split("\n")) {
					if (!/^ {2}(?:✖|Run:)/.test(line)) {
						expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width)
					}
				}

				// The command to copy is whole.
				expect(text).toContain(files.join(" ").slice(-40))
			}
		}
	})

	it("shows two words that are far apart, and cuts one that is too long", () => {
		let files = Array.from({ length: 30 }, (_, at) => `src/File${at}.es`)
		let apart = report(
			["test", "--contracts", ...files, "--no-contracts"],
			{ width: 60 },
		)
		let long = report(["build", "a.es", "--color", "漢".repeat(200)], {
			width: 60,
		})

		expect(underlined(apart)).toEqual(["--contracts", "--no-contracts"])
		expect(underlined(long)[0]).toMatch(/^"漢{10,}…$/)
		expect(Bun.stringWidth(long.split("\n")[3]!)).toBeLessThanOrEqual(60)
	})

	// As a shell hands over `src/*.es`.
	it("stays on the screen where every file but one is wrong", async () => {
		let files = Object.fromEntries(
			Array.from({ length: 60 }, (_, at) => [`File${at}.es`, SOURCE]),
		)

		await withFiles(files, async (directory) => {
			let { err } = await printedBy(
				["run", ...Object.keys(files)],
				directory,
			)
			let words = underlined(err)

			expect(words.slice(0, 2)).toEqual(["File1.es", "File2.es"])
			expect(words.length).toBeLessThan(60)

			for (let line of err.split("\n")) {
				expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80)
			}
		})
	})

	it("fits a terminal of 60 columns", async () => {
		await onTerminal(
			[process.execPath, ESSENCE, "test", "--mutate", "--coverage"],
			{ columns: 60 },
			async (screen) => {
				expect(await screen.exitCode).toBe(EXIT_USAGE)

				let lines = stripAnsi(screen.text()).split(/\r?\n/)

				expect(lines.join("\n")).toContain("contradict each other")
				expect(
					lines.filter((line) => Bun.stringWidth(line) > 60),
				).toEqual([])
			},
		)
	})
})

describe("the command that was meant", () => {
	for (let [argv, meant] of [
		[["biuld", "Main.es"], "essence build Main.es"],
		[["b", "--minfy", "Main.es"], "essence b --minify Main.es"],
		[["build", "-minify", "Main.es"], "essence build --minify Main.es"],
		[
			["build", "Main.es", "--ot", "dist"],
			"essence build Main.es --out dist",
		],
		[
			["build", "Main.es", "--colr=always"],
			"essence build Main.es --color=always",
		],
		[
			["build", "Main.es", "--color=alway"],
			"essence build Main.es --color=always",
		],
		[
			["build", "Main.es", "--minify=true"],
			"essence build Main.es --minify",
		],
		[
			["build", "Main.es", "--minify=false"],
			"essence build Main.es --no-minify",
		],
		[["run", "Main.es", "--fast"], "essence run Main.es -- --fast"],
		[["test", "--notify"], "essence test --watch --notify"],
		[["test", "--tag", "Slow"], "essence test --tag slow"],
		[["test", "-f", "- adds"], 'essence test --filter="- adds"'],
		[
			["dump", "Main.es", "--stage", "type"],
			"essence dump Main.es --stage typed",
		],
		[
			["build", `${homedir()}/my app.es`, "--minfy"],
			'essence build ~/"my app.es" --minify',
		],
	] as Array<[Array<string>, string]>) {
		it(`is \`${meant}\``, () => {
			expect(correctedBy(argv)).toBe(meant)
			expect(report(argv)).toContain(`  Run:   ${meant}\n`)
		})
	}

	for (let [why, argv] of [
		["would have no file", ["biuld"]],
		[
			"would take a source for the value of --out",
			["build", "--ot", "a.es", "b.es"],
		],
		["has a second mistake", ["biuld", "--minfy", "a.es"]],
		["would run two files", ["build", "a.es", "b.es", "--exeute"]],
		["would record snapshots", ["test", "--mutate", "--update"]],
		["could be either of two", ["test", "--contracts", "--no-contracts"]],
		["is the opposite of what was typed", ["test", "--no-notify"]],
		["is as close as another", ["lap"]],
		["has a value left out", ["build", "a.es", "-o"]],
		[
			"would write another file",
			["build", "a.es", "--json", "--diagnostics", "full"],
		],
		["belongs to another command", ["check", "a.es", "--watch"]],
	] as Array<[string, Array<string>]>) {
		it(`is not printed where it ${why}`, () => {
			expect(correctedBy(argv)).toBeNull()
			expect(report(argv)).not.toContain("Run:")
		})
	}

	it("names the program as it was typed", () => {
		expect(report(["biuld", "a.es"], { programName: "esc" })).toContain(
			"  Run:   esc build a.es\n",
		)
	})

	// Each option of each command, with a letter too few.
	it("is read by the parser, whatever was misspelt", () => {
		let corrected = 0

		for (let command of commands) {
			if (command.passthrough === true) {
				continue
			}

			for (let option of optionsFor(command)) {
				for (let at of option.name.slice(1).split("").keys()) {
					let name = option.name
					let typed = name.slice(0, at + 1) + name.slice(at + 2)
					let value = option.type === "string" ? ["1"] : []
					let argv = [command.name, "a.es", `--${typed}`, ...value]
					let meant: string | null

					try {
						parseArguments(argv)

						continue
					} catch (error) {
						meant = (error as UsageError).suggestion
					}

					let printed = correctedBy(argv)

					if (printed === null) {
						continue
					}

					corrected += 1
					expect(meant).toContain(printed.split(" ")[3]!)
					expect(() =>
						parseArguments(printed.split(" ").slice(1)),
					).not.toThrow()
				}
			}
		}

		expect(corrected).toBeGreaterThan(200)
	})

	for (let shell of SHELLS) {
		it(`reaches the parser unchanged through ${shell}`, async () => {
			let typed = AWKWARD.flatMap((word) => [
				["test", `--filter=${word}`, "--minfy", "--watc"],
				["test", `--filter=${word}`, "--watc"],
				["test", "--tag", "Slow", `--filter=${word}`],
				...(word.startsWith("-") ? [] : [["test", "--fliter", word]]),
				["test", "--watc", `${homedir()}/${word}.es`],
				["test", "--watc", `${word} .es`],
			]).filter((argv) => correctedBy(argv) !== null)
			let meant = typed.map((argv) =>
				argv.map(
					(word) =>
						({
							"--watc": "--watch",
							"--fliter": "--filter",
							Slow: "slow",
						})[word] ?? word,
				),
			)
			let read = await readByShell(
				shell,
				typed.map((argv) => correctedBy(argv)!),
			)

			expect(typed.length).toBeGreaterThan(70)
			expect(read).toEqual(meant)

			for (let argv of read) {
				expect(() => parseArguments(argv)).not.toThrow()
			}
		})
	}
})

describe("what a usage error keeps to itself", () => {
	for (let argv of [
		["run", "a.es", "--token", "hunter2"],
		["run", "a.es", "--token=hunter2"],
		["run", "a.es", "-phunter2"],
		["run", "a.es", "hunter2", "--nonsense"],
		["run", "a.es", "--nonsense", "--token=hunter2"],
		["run", "a.es", "--fast", "--token", "hunter2"],
		["run", "--minfy", "a.es", "--", "--token", "hunter2"],
		["run", "a.es", "-o", "--token=hunter2"],
		["check", "a.es", "--", "hunter2"],
		["biuld", "a.es", "--token=hunter2"],
	]) {
		it(`is the value in \`${argv.join(" ")}\``, () => {
			for (let json of [false, true]) {
				expect(report(argv, { json })).not.toContain("hunter2")
			}
		})
	}

	it("is every character that acts on the terminal", () => {
		for (let word of AWKWARD) {
			for (let argv of [
				[word || "x", "--minfy"],
				["build", `--${word}`],
				["build", `-${word}`],
				["build", "--color", word],
				["build", "--without-optimisation", word],
				["test", "--tag", `${word}X`],
				["test", `--filter=${word}`, "--watc"],
			]) {
				let refused = false

				try {
					parseArguments(argv)
				} catch {
					refused = true
				}

				for (let json of refused ? [false, true] : []) {
					let text = report(argv, { json })

					expect(
						[...text].filter(
							(character) =>
								character !== "\n" &&
								actsOnTerminal(character.codePointAt(0)!),
						),
					).toEqual([])
				}
			}
		}
	})
})

describe("a usage error under `--json`", () => {
	it("is the same error as data", async () => {
		let { code, out, err } = await capture(() =>
			run(["build", "a.es", "--json", "--colr=always"], "essence"),
		)

		expect(code).toBe(EXIT_USAGE)
		expect(err).toBe("")
		expect(JSON.parse(out)).toMatchObject({
			command: "build",
			ok: false,
			errors: 1,
			error: 'Unknown option "--colr" for essence build.',
			suggestion: 'Did you mean "--color"?',
			wrong: [{ argument: 3, text: "--colr" }],
			corrected: "essence build a.es --json --color=always",
		})
	})

	it("keeps a word that acts on the terminal readable", () => {
		let { wrong } = JSON.parse(
			report(["build", "--color", "\u202E\u009B"], { json: true }),
		)

		expect(wrong).toEqual([{ argument: 2, text: "\u202E\u009B" }])
	})
})

// These errors are found by a command, after its arguments were read.
describe("a usage error outside the parser", () => {
	let files = {
		"a.es": SOURCE,
		"b.es": SOURCE,
		"nested/a.es": SOURCE,
	}

	for (let [argv, words] of [
		[
			["build", "a.es", "--embed", "--no-embed"],
			["--embed", "--no-embed"],
		],
		[["test", "--coverage-out", "out"], ["--coverage-out"]],
		[["build", "none/*.es"], ['"none/*.es"']],
		[["test", "none/*"], ['"none/*"']],
		[["build", "a.es", "b.es", "-o", "one.js"], ["one.js"]],
		[
			["build", "a.es", "./nested/a.es", "-o", "out/"],
			["a.es", "./nested/a.es"],
		],
		[["build", "a.es", "b.es", "-e"], ["-e"]],
		[
			["run", "a.es", "b.es", "rest"],
			["b.es", "…"],
		],
		[["dump", "a.es", "b.es"], ["b.es"]],
		[["explain", "missing-return", "x"], ["x"]],
		[["explain", "mising-return"], ["mising-return"]],
		[["help", "biuld"], ["biuld"]],
	] as Array<[Array<string>, Array<string>]>) {
		it(`marks ${words.join(" and ")} in \`${argv.join(" ")}\``, async () => {
			await withFiles(files, async (directory) => {
				let { code, err } = await printedBy(argv, directory)

				expect(code).toBe(EXIT_USAGE)
				expect(underlined(err)).toEqual(words)
			})
		})
	}

	it("corrects the name that `help` and `explain` are asked for", async () => {
		for (let [argv, meant] of [
			[["help", "biuld"], "essence help build"],
			[["explain", "[mising-return]"], "essence explain missing-return"],
		] as Array<[Array<string>, string]>) {
			let { out } = await capture(() =>
				run([...argv, "--json"], "essence"),
			)

			expect(JSON.parse(out).corrected).toBe(`${meant} --json`)
		}
	})
})

// Every report on the website that shows a typed command, held to what that prints.
describe("the usage errors on the website", () => {
	let frames = [
		"reference/cli.mdx",
		"reference/optimisations.mdx",
		"reference/project-file.mdx",
		"guides/using-the-compiler.mdx",
	].flatMap((page) =>
		[
			...readFileSync(path.join(DOCS, page), "utf8").matchAll(
				/^```\n( {2}✖ [\s\S]*?)^```$/gm,
			),
		].flatMap(({ 1: frame }) => {
			let typed = /^ {4}essence (.*)\n +[─┬]/m.exec(frame!)?.[1]

			return typed === undefined ? [] : [{ page, typed, frame: frame! }]
		}),
	)

	it("are found", () => {
		expect(frames.length).toBeGreaterThan(8)
	})

	for (let { page, typed, frame } of frames) {
		it(`print the same for \`${typed}\` in ${page}`, async () => {
			let sources = typed.match(/\S+\.es\b/g) ?? []

			await withFiles(
				Object.fromEntries(sources.map((name) => [name, SOURCE])),
				async (directory) => {
					// A frame leaves out what could be a secret.
					let { err } = await printedBy(
						typed.replace("…", "--port").split(" "),
						directory,
					)

					expect(err.slice(err.indexOf("  ✖"))).toBe(`${frame}\n`)
				},
			)
		})
	}
})

describe("a usage error of `format`", () => {
	const refusal = async (
		...argv: Array<string>
	): Promise<{
		wrong: Array<{ text: string | null }>
		corrected: string
	}> => {
		let { code, out } = await capture(() =>
			run(["format", ...argv, "--json"], "essence"),
		)

		expect(code).toBe(EXIT_USAGE)

		return JSON.parse(out)
	}
	const wrongWords = async (
		...argv: Array<string>
	): Promise<Array<string | null>> =>
		(await refusal(...argv)).wrong.map(({ text }) => text)

	it("marks the words that do not go together", async () => {
		expect(await wrongWords("--stdin", "App.es")).toEqual(["--stdin"])
		expect(await wrongWords("--stdin")).toEqual(["--stdin", "--json"])
		expect(
			await wrongWords("--stdin-filepath", "App.es", "--check"),
		).toEqual(["--stdin-filepath"])
	})

	it("corrects a command that reads standard input, without a file", async () => {
		expect((await refusal("--stdin", "--chek")).corrected).toBe(
			"essence format --stdin --check --json",
		)
	})
})
