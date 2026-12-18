import { describe, expect, it } from "bun:test"

import { parseArguments, UsageError } from "../args"
import {
	type Capabilities,
	type ColorChoice,
	colorLevelFor,
	detectCapabilities,
	explainCapabilities,
	explainedCapabilities,
	isInteractive,
	needsPager,
	supportsUnicode,
} from "../capabilities"

const tty = { isTTY: true } as NodeJS.WriteStream
const pipe = { isTTY: false } as NodeJS.WriteStream

type Detection = {
	stdin?: object
	stdout?: object
	stderr?: object
	color?: ColorChoice
	pager?: boolean
	platform?: string
}

// Every stream is a terminal unless the case says otherwise.
function detect(
	env: NodeJS.ProcessEnv = {},
	{ stdin, stdout, stderr, color, pager, platform }: Detection = {},
): Capabilities {
	return detectCapabilities(
		{ color, pager },
		{
			stdin: (stdin ?? tty) as NodeJS.ReadStream,
			stdout: (stdout ?? tty) as NodeJS.WriteStream,
			stderr: (stderr ?? tty) as NodeJS.WriteStream,
		},
		env,
		platform ?? "darwin",
	)
}

describe("terminal capabilities", () => {
	describe("colour level", () => {
		it("follows the terminal by default", () => {
			expect(colorLevelFor("auto", tty, {})).toBe(1)
			expect(colorLevelFor("auto", pipe, {})).toBe(0)
			expect(colorLevelFor("auto", tty, { TERM: "dumb" })).toBe(0)
		})

		it("reads the level from COLORTERM, then TERM", () => {
			let level = (env: NodeJS.ProcessEnv) =>
				colorLevelFor("auto", tty, env)

			expect(level({ TERM: "xterm" })).toBe(1)
			expect(level({ TERM: "xterm-256color" })).toBe(2)
			expect(level({ TERM: "xterm", COLORTERM: "truecolor" })).toBe(3)
			expect(level({ COLORTERM: "24bit" })).toBe(3)
			expect(level({ TERM: "screen-256color", COLORTERM: "yes" })).toBe(2)
		})

		it("takes a level from FORCE_COLOR, on a pipe too", () => {
			for (let [value, level] of [
				["0", 0],
				["1", 1],
				["2", 2],
				["3", 3],
				["4", 3],
				["false", 0],
				["true", 1],
				["", 1],
			] as const) {
				expect({
					value,
					level: colorLevelFor("auto", pipe, { FORCE_COLOR: value }),
				}).toEqual({ value, level })
			}

			expect(colorLevelFor("auto", tty, { FORCE_COLOR: "0" })).toBe(0)
			expect(
				colorLevelFor("auto", pipe, {
					FORCE_COLOR: "true",
					TERM: "xterm-256color",
				}),
			).toBe(2)
		})

		it("is on in the log of GitHub Actions, until it is turned off", () => {
			let level = (
				env: NodeJS.ProcessEnv,
				choice: ColorChoice = "auto",
			) => colorLevelFor(choice, pipe, { GITHUB_ACTIONS: "true", ...env })

			expect(level({})).toBe(1)
			expect(level({ TERM: "dumb" })).toBe(1)
			expect(level({ NO_COLOR: "1" })).toBe(0)
			expect(level({ FORCE_COLOR: "0" })).toBe(0)
			expect(level({}, "never")).toBe(0)
		})

		it("lets NO_COLOR beat FORCE_COLOR, unless it is empty", () => {
			expect(
				colorLevelFor("auto", tty, { NO_COLOR: "1", FORCE_COLOR: "3" }),
			).toBe(0)
			expect(colorLevelFor("auto", tty, { NO_COLOR: "" })).toBe(1)
		})

		it("lets --color beat the environment and the stream", () => {
			expect(colorLevelFor("never", tty, { FORCE_COLOR: "3" })).toBe(0)
			expect(colorLevelFor("always", pipe, { NO_COLOR: "1" })).toBe(1)
			expect(colorLevelFor("always", pipe, { FORCE_COLOR: "0" })).toBe(1)
			expect(colorLevelFor("always", pipe, { TERM: "dumb" })).toBe(1)
		})

		it("keeps the environment's level under --color always", () => {
			expect(
				colorLevelFor("always", pipe, { COLORTERM: "truecolor" }),
			).toBe(3)
			expect(
				colorLevelFor("always", pipe, {
					COLORTERM: "truecolor",
					FORCE_COLOR: "1",
				}),
			).toBe(1)
		})

		it("follows stderr, not stdout", () => {
			expect(detect({}, { stdout: pipe }).colorLevel).toBe(1)
			expect(detect({}, { stderr: pipe }).colorLevel).toBe(0)
		})
	})

	describe("inverse video", () => {
		it("outlives colour on a terminal", () => {
			expect(detect({}).inverse).toBe(true)
			expect(detect({ NO_COLOR: "1" }).inverse).toBe(true)
			expect(detect({ FORCE_COLOR: "0" }).inverse).toBe(true)
			expect(detect({}, { color: "never" }).inverse).toBe(true)
		})

		it("is off without colour in a pipe, in CI and on a dumb terminal", () => {
			let env = { NO_COLOR: "1" }

			expect(detect(env, { stderr: pipe }).inverse).toBe(false)
			expect(detect(env, { stdout: pipe }).inverse).toBe(false)
			expect(detect({ ...env, CI: "true" }).inverse).toBe(false)
			expect(detect({ TERM: "dumb" }).inverse).toBe(false)
		})

		it("comes with colour wherever colour is forced", () => {
			let streams = { stdout: pipe, stderr: pipe }

			expect(detect({}, { ...streams, color: "always" }).inverse).toBe(
				true,
			)
			expect(detect({ FORCE_COLOR: "1" }, streams).inverse).toBe(true)
			expect(
				detect({ TERM: "dumb" }, { ...streams, color: "always" })
					.inverse,
			).toBe(true)
		})
	})

	describe("--color", () => {
		it("reads each choice, and auto without the flag", () => {
			let read = (...flags: Array<string>) =>
				parseArguments(["check", "a.es", ...flags]).options.color

			expect(read()).toBe("auto")
			expect(read("--color", "auto")).toBe("auto")
			expect(read("--color", "always")).toBe("always")
			expect(read("--color=never")).toBe("never")
		})

		it("refuses another value, a missing one, and --no-color", () => {
			for (let flags of [
				["--color", "a.es"],
				["a.es", "--color"],
				["a.es", "--no-color"],
			]) {
				expect(() => parseArguments(["check", ...flags])).toThrow(
					UsageError,
				)
			}
		})
	})

	describe("Unicode", () => {
		it("reads the locale", () => {
			expect(supportsUnicode({ LANG: "en_US.UTF-8" }, "darwin")).toBe(
				true,
			)
			expect(supportsUnicode({ LANG: "C" }, "darwin")).toBe(false)
		})

		it("knows the Windows terminals that draw it", () => {
			expect(supportsUnicode({}, "win32")).toBe(false)
			expect(supportsUnicode({ WT_SESSION: "x" }, "win32")).toBe(true)
		})

		it("lets ESSENCE_UNICODE override both", () => {
			expect(
				supportsUnicode({ ESSENCE_UNICODE: "1", LANG: "C" }, "darwin"),
			).toBe(true)
			expect(supportsUnicode({ ESSENCE_UNICODE: "off" }, "darwin")).toBe(
				false,
			)
		})
	})

	describe("hyperlinks", () => {
		it("are on only in a terminal known to draw them", () => {
			for (let env of [
				{ TERM_PROGRAM: "iTerm.app" },
				{ TERM_PROGRAM: "WezTerm" },
				{ TERM_PROGRAM: "vscode" },
				{ TERM_PROGRAM: "ghostty" },
				{ WT_SESSION: "x" },
				{ VTE_VERSION: "5000" },
				{ TERM: "xterm-kitty" },
				{ KITTY_WINDOW_ID: "1" },
				{ KONSOLE_VERSION: "230800" },
			]) {
				expect({ env, on: detect(env).hyperlinks }).toEqual({
					env,
					on: true,
				})
			}

			expect(detect({}).hyperlinks).toBe(false)
			expect(detect({ VTE_VERSION: "4999" }).hyperlinks).toBe(false)
			expect(detect({ TERM_PROGRAM: "Apple_Terminal" }).hyperlinks).toBe(
				false,
			)
		})

		it("stay off in a pipe and in CI", () => {
			let env = { TERM_PROGRAM: "WezTerm" }

			expect(detect(env, { stderr: pipe }).hyperlinks).toBe(false)
			expect(detect({ ...env, CI: "true" }).hyperlinks).toBe(false)
		})

		it("follow FORCE_HYPERLINK either way", () => {
			expect(
				detect({ FORCE_HYPERLINK: "1" }, { stderr: pipe }).hyperlinks,
			).toBe(true)
			expect(
				detect({ FORCE_HYPERLINK: "0", TERM_PROGRAM: "WezTerm" })
					.hyperlinks,
			).toBe(false)
		})
	})

	describe("tab title and progress", () => {
		it("set a title on any terminal that reads sequences", () => {
			expect(detect({}).tabTitle).toBe(true)
			expect(detect({ TERM: "dumb" }).tabTitle).toBe(false)
			expect(detect({ CI: "true" }).tabTitle).toBe(false)
			expect(detect({}, { stderr: pipe }).tabTitle).toBe(false)
			expect(detect({ ESSENCE_TAB_TITLE: "0" }).tabTitle).toBe(false)
			expect(
				detect({ ESSENCE_TAB_TITLE: "1", TERM: "dumb" }).tabTitle,
			).toBe(true)
			expect(
				detect({ ESSENCE_TAB_TITLE: "1" }, { stderr: pipe }).tabTitle,
			).toBe(false)
		})

		it("send progress only to a terminal known to draw it", () => {
			for (let [env, on] of [
				[{ WT_SESSION: "x" }, true],
				[{ ConEmuANSI: "ON" }, true],
				[{ TERM_PROGRAM: "ghostty" }, true],
				[{ TERM_PROGRAM: "iTerm.app", TERM_FEATURES: "T3CwPSx" }, true],
				[{ TERM_PROGRAM: "iTerm.app", TERM_FEATURES: "T3CwP" }, true],
				[{ TERM_PROGRAM: "iTerm.app", TERM_FEATURES: "T3PqSx" }, false],
				[{ TERM_PROGRAM: "iTerm.app" }, false],
				// An editor opened from Windows Terminal inherits its session.
				[{ TERM_PROGRAM: "vscode", WT_SESSION: "x" }, false],
				[{}, false],
			] as Array<[NodeJS.ProcessEnv, boolean]>) {
				expect({ env, on: detect(env).tabProgress }).toEqual({
					env,
					on,
				})
			}

			expect(detect({ ESSENCE_TAB_PROGRESS: "1" }).tabProgress).toBe(true)
			expect(
				detect({ ESSENCE_TAB_PROGRESS: "0", WT_SESSION: "x" })
					.tabProgress,
			).toBe(false)
		})
	})

	describe("notifications", () => {
		it("take the protocol the terminal is known to show", () => {
			for (let [env, protocol] of [
				[{ TERM_PROGRAM: "iTerm.app" }, "osc9"],
				[{ TERM_PROGRAM: "WezTerm" }, "osc9"],
				[{ TERM_PROGRAM: "ghostty" }, "osc777"],
				[{ TERM: "rxvt-unicode-256color" }, "osc777"],
				[{ TERM: "foot" }, "osc777"],
				// OSC 9 is the progress bar in these two.
				[{ WT_SESSION: "x" }, "bell"],
				[{ ConEmuANSI: "ON" }, "bell"],
				[{ TERM_PROGRAM: "vscode" }, "bell"],
				[{ TERM_PROGRAM: "iTerm.app", TERM: "screen" }, "bell"],
				[{}, "bell"],
				[{ TERM: "dumb" }, null],
				[{ CI: "true" }, null],
			] as Array<[NodeJS.ProcessEnv, string | null]>) {
				expect({
					env,
					protocol: detect(env).notifications as string | null,
				}).toEqual({ env, protocol })
			}
		})

		it("follow the switch, but never into a pipe", () => {
			let switched = (value: string, env: NodeJS.ProcessEnv = {}) =>
				detect({ ...env, ESSENCE_NOTIFICATIONS: value }).notifications

			expect(switched("osc777")).toBe("osc777")
			expect(switched("bell", { TERM_PROGRAM: "WezTerm" })).toBe("bell")
			expect(switched("off")).toBe(null)
			expect(switched("1", { TERM_PROGRAM: "WezTerm" })).toBe("osc9")
			expect(switched("")).toBe("bell")
			expect(
				detect({ ESSENCE_NOTIFICATIONS: "osc9" }, { stderr: pipe })
					.notifications,
			).toBe(null)
		})
	})

	describe("pager", () => {
		let short = { isTTY: true, rows: 3 }

		it("is needed only for text taller than the screen", () => {
			let capabilities = detect({}, { stdout: short })

			expect(needsPager(capabilities, "1\n2\n3")).toBe(false)
			expect(needsPager(capabilities, "1\n2\n3\n4")).toBe(true)
		})

		it("counts the rows a wide line wraps to, and no escapes", () => {
			let capabilities = detect({}, { stdout: { ...short, columns: 20 } })

			expect(needsPager(capabilities, "x".repeat(60))).toBe(false)
			expect(needsPager(capabilities, "x".repeat(61))).toBe(true)
			expect(
				needsPager(capabilities, "\x1b[36mx\x1b[39m".repeat(60)),
			).toBe(false)
		})

		it("needs a terminal on stdout", () => {
			expect(detect({}, { stdout: pipe }).pager).toBe(false)
			expect(detect({}, { stderr: pipe }).pager).toBe(true)
			expect(detect({ CI: "true" }).pager).toBe(false)
			expect(detect({ TERM: "dumb" }).pager).toBe(false)
		})

		it("is turned off by --no-pager or an empty ESSENCE_PAGER", () => {
			expect(detect({}, { pager: false }).pager).toBe(false)
			expect(detect({ ESSENCE_PAGER: "" }).pager).toBe(false)
			expect(detect({ ESSENCE_PAGER: "less" }).pager).toBe(true)
			expect(detect({ PAGER: "" }).pager).toBe(false)
			expect(detect({ PAGER: "", ESSENCE_PAGER: "less" }).pager).toBe(
				true,
			)
			expect(detect({ PAGER: "less", ESSENCE_PAGER: "" }).pager).toBe(
				false,
			)
			expect(parseArguments(["help", "--no-pager"]).options.noPager).toBe(
				true,
			)
		})
	})

	describe("keys", () => {
		it("need a terminal on stdin, and no CI", () => {
			expect(detect({}).keys).toBe(true)
			expect(detect({}, { stdin: pipe }).keys).toBe(false)
			expect(detect({ CI: "true" }).keys).toBe(false)
		})

		it("follow ESSENCE_KEYS, but never on a pipe", () => {
			expect(detect({ ESSENCE_KEYS: "0" }).keys).toBe(false)
			expect(detect({ ESSENCE_KEYS: "1", CI: "true" }).keys).toBe(true)
			expect(detect({ ESSENCE_KEYS: "1" }, { stdin: pipe }).keys).toBe(
				false,
			)
		})
	})

	it("knows where Ctrl+C reaches the program too", () => {
		expect(detect().sharedInterrupt).toBe(true)
		expect(detect({ CI: "1" }).sharedInterrupt).toBe(true)
		expect(detect({}, { stdin: pipe }).sharedInterrupt).toBe(false)
	})

	describe("CI", () => {
		it("turns the live region off", () => {
			expect(isInteractive(tty, {})).toBe(true)
			expect(isInteractive(tty, { CI: "true" })).toBe(false)
			expect(isInteractive(tty, { CI: "false" })).toBe(true)
			expect(detect({ CI: "1" })).toMatchObject({
				ci: true,
				liveRegion: false,
			})
		})

		// It would print every redraw, escapes included.
		it("is no different from a dumb terminal there", () => {
			expect(isInteractive(tty, { TERM: "dumb" })).toBe(false)
			expect(detect({ TERM: "dumb" }).liveRegion).toBe(false)
		})

		it("turns the frame of a program's output off, as a pipe does", () => {
			expect(detect().programFrame).toBe(true)
			expect(detect({ TERM: "dumb" }).programFrame).toBe(true)
			expect(detect({ CI: "1" }).programFrame).toBe(false)
			expect(detect({}, { stderr: pipe }).programFrame).toBe(false)
			expect(detect({}, { stdout: pipe }).programFrame).toBe(true)
		})

		it("knows GitHub Actions", () => {
			expect(detect({ GITHUB_ACTIONS: "true" }).githubActions).toBe(true)
			expect(detect({ CI: "true" }).githubActions).toBe(false)
		})

		it("names the file of the job summary only there", () => {
			let file = { GITHUB_STEP_SUMMARY: "/tmp/summary.md" }

			expect(detect({ ...file, GITHUB_ACTIONS: "true" }).jobSummary).toBe(
				"/tmp/summary.md",
			)
			expect(detect(file).jobSummary).toBeNull()
			expect(
				detect({ GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: "" })
					.jobSummary,
			).toBeNull()
		})
	})

	describe("size", () => {
		it("follows the window as it changes", () => {
			let stdout = { isTTY: true, columns: 120, rows: 40 }
			let capabilities = detect({ COLUMNS: "60" }, { stdout })

			expect(capabilities.width).toBe(120)
			expect(capabilities.height).toBe(40)

			stdout.columns = 90
			stdout.rows = 20

			expect(capabilities.width).toBe(90)
			expect(capabilities.height).toBe(20)
		})

		it("falls back to stderr, then LINES, then 24", () => {
			let tall = { isTTY: true, rows: 50 }
			let height = (stderr: object, env: NodeJS.ProcessEnv = {}) =>
				detect(env, { stdout: pipe, stderr }).height

			expect(height(tall, { LINES: "30" })).toBe(50)
			expect(height(pipe, { LINES: "30" })).toBe(30)
			expect(height(pipe)).toBe(24)
		})

		it("falls back to stderr, then COLUMNS, then 80", () => {
			let wide = { isTTY: true, columns: 100 }

			expect(
				detect({ COLUMNS: "60" }, { stdout: pipe, stderr: wide }).width,
			).toBe(100)
			expect(
				detect({ COLUMNS: "60" }, { stdout: pipe, stderr: pipe }).width,
			).toBe(60)
			expect(
				detect({ COLUMNS: "wide" }, { stdout: pipe, stderr: pipe })
					.width,
			).toBe(80)
		})

		// Some terminals report zero columns when they do not know.
		it("reads zero as unknown, and keeps a minimum", () => {
			expect(
				detect({}, { stdout: { isTTY: true, columns: 0 } }).width,
			).toBe(80)
			expect(
				detect({}, { stdout: { isTTY: true, columns: 5 } }).width,
			).toBe(20)
		})
	})

	// `essence doctor` prints these. They are worked out beside the answers, so every
	// mix of the variables and streams is tried.
	describe("the reason why something is off", () => {
		let variables = {
			CI: ["true"],
			TERM: ["dumb", "xterm-256color"],
			TERM_PROGRAM: ["ghostty"],
			NO_COLOR: ["1"],
			FORCE_COLOR: ["0", "3"],
			FORCE_HYPERLINK: ["0", "1"],
			LANG: ["C"],
			...Object.fromEntries(
				[
					"ESSENCE_UNICODE",
					"ESSENCE_TAB_TITLE",
					"ESSENCE_TAB_PROGRESS",
					"ESSENCE_NOTIFICATIONS",
					"ESSENCE_KEYS",
				].map((name) => [name, ["off", "1"]]),
			),
			ESSENCE_PAGER: [""],
		}
		// Each pair of settings, since no answer depends on more than two.
		let settings = Object.entries(variables).flatMap(([name, values]) =>
			values.map((value): [string, string] => [name, value]),
		)
		let environments = [
			{},
			...settings.flatMap((first) =>
				settings.map((second) => Object.fromEntries([first, second])),
			),
		]

		it("is there exactly where it is off", () => {
			let wrong: Array<unknown> = []

			for (let env of environments) {
				for (let streams of [
					{ stdin: tty, stdout: tty, stderr: tty },
					{ stdin: tty, stdout: pipe, stderr: tty },
					{ stdin: pipe, stdout: tty, stderr: pipe },
					{ stdin: pipe, stdout: pipe, stderr: pipe },
				]) {
					for (let choices of [
						{},
						{ color: "never", pager: false },
						{ color: "always" },
					] as const) {
						let found = detect(env, { ...streams, ...choices })
						let reasons = explainCapabilities(
							found,
							choices,
							streams as unknown as Parameters<
								typeof explainCapabilities
							>[2],
							env,
						)

						for (let name of explainedCapabilities) {
							let isOn =
								name === "color"
									? found.colorLevel > 0
									: name === "notifications"
										? found.notifications !== null
										: found[name]

							if (isOn !== (reasons[name] === null)) {
								wrong.push({ env, name, reason: reasons[name] })
							}
						}
					}
				}
			}

			expect(wrong).toEqual([])
		})

		it("names the variable or the stream behind it", () => {
			let reasons = (env: NodeJS.ProcessEnv, streams = {}) =>
				explainCapabilities(
					detect(env, streams),
					{},
					{ stdin: tty, stdout: tty, stderr: tty, ...streams } as any,
					env,
				)

			expect(reasons({ NO_COLOR: "1" }).color).toBe("NO_COLOR is set")
			expect(reasons({ FORCE_COLOR: "0" }).color).toBe(
				"FORCE_COLOR turns it off",
			)
			expect(reasons({ TERM: "dumb" }).color).toContain("dumb")
			expect(reasons({}, { stderr: pipe }).color).toBe(
				"stderr is not a terminal",
			)
			expect(reasons({ LANG: "C" }).unicode).toContain("not UTF-8")
			expect(reasons({}).hyperlinks).toContain("not known to draw")
			expect(reasons({ CI: "true" }).liveRegion).toBe("CI is set")
			expect(reasons({ CI: "true" }).keys).toBe("CI is set")
			expect(reasons({ PAGER: "" }).pager).toBe("PAGER is empty")
			expect(reasons({}, { stdout: pipe }).pager).toBe(
				"stdout is not a terminal",
			)
		})
	})
})
