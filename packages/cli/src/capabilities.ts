import { visibleLength } from "./layout"

// What the terminal can do, answered in one place. Each answer is detected once
// per run, except the window's size. Each has a switch that overrides what is
// detected, listed in the command-line reference.

export const colorChoices = ["auto", "always", "never"] as const

export type ColorChoice = (typeof colorChoices)[number]

// The levels `FORCE_COLOR` names: none, the 16 named colours, 256 and 24-bit.
export type ColorLevel = 0 | 1 | 2 | 3

// How a terminal is asked for a desktop notification. Every terminal has a bell.
export const notificationProtocols = ["osc9", "osc777", "bell"] as const

export type NotificationProtocol = (typeof notificationProtocols)[number]

type Streams = {
	stdin: NodeJS.ReadStream
	stdout: NodeJS.WriteStream
	stderr: NodeJS.WriteStream
}

// Synchronized output has no entry, since a terminal ignores a mode it does not
// know and nothing depends on the answer.
export type Capabilities = {
	colorLevel: ColorLevel
	// Text and background swapped. It is not a colour, so `NO_COLOR` leaves it on.
	inverse: boolean
	unicode: boolean
	// OSC 8, a link behind a piece of text.
	hyperlinks: boolean
	// OSC 2, the title of the window or tab.
	tabTitle: boolean
	// OSC 9;4, a progress bar in the tab or the taskbar.
	tabProgress: boolean
	// What `watch --notify` sends, or `null` for nothing.
	notifications: NotificationProtocol | null
	pager: boolean
	// Single keypresses. Without them only Ctrl+C works, so no key hint is shown.
	keys: boolean
	// Whether Ctrl+C reaches every process the CLI starts, as a terminal sends it.
	sharedInterrupt: boolean
	// Frames redrawn in place, the spinner among them.
	liveRegion: boolean
	// The two rules that set a program's output apart from what `run` says. A log
	// keeps no screen to set it apart on.
	programFrame: boolean
	ci: boolean
	// Whether a workflow command such as `::error` reaches GitHub.
	githubActions: boolean
	// The file whose Markdown GitHub shows on the page of the run, or `null`.
	jobSummary: string | null
	// Read from the window on every use, so a resize is seen.
	readonly width: number
	readonly height: number
}

const MINIMUM_WIDTH = 20
const DEFAULT_WIDTH = 80
const DEFAULT_HEIGHT = 24

const OFF_WORDS = new Set(["0", "off", "false", "no"])

// What a switch variable asks for, or `null` when it is unset or empty. The off
// words are those the cache variables take.
function switchFor(value: string | undefined): boolean | null {
	if (value === undefined || value === "") {
		return null
	}

	return !OFF_WORDS.has(value.toLowerCase())
}

function positiveInteger(value: string | undefined): number | null {
	let number = Number(value)

	return Number.isSafeInteger(number) && number > 0 ? number : null
}

function detectedColorLevel(env: NodeJS.ProcessEnv): ColorLevel {
	if (env.TERM === "dumb") {
		return 1
	}

	if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "")) {
		return 3
	}

	return /-256color$/i.test(env.TERM ?? "") ? 2 : 1
}

// `null` when `FORCE_COLOR` is unset. A value that names no level, such as
// `true`, turns colour on at the level the terminal has.
function forcedColorLevel(env: NodeJS.ProcessEnv): ColorLevel | null {
	let value = env.FORCE_COLOR

	if (value === undefined) {
		return null
	}

	if (switchFor(value) === false) {
		return 0
	}

	let level = positiveInteger(value)

	return level === null
		? detectedColorLevel(env)
		: (Math.min(level, 3) as ColorLevel)
}

// `--color` beats `NO_COLOR`, which beats `FORCE_COLOR`, which beats the stream.
// `always` still takes its level from the environment.
export function colorLevelFor(
	choice: ColorChoice,
	stream: NodeJS.WriteStream,
	env: NodeJS.ProcessEnv = process.env,
): ColorLevel {
	let forced = forcedColorLevel(env)

	if (choice === "never") {
		return 0
	}

	if (choice === "always") {
		return forced || detectedColorLevel(env)
	}

	if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
		return 0
	}

	if (forced !== null) {
		return forced
	}

	// Its log draws colours, though the runner reads it from a pipe.
	if (runsInGitHubActions(env)) {
		return detectedColorLevel(env)
	}

	if (env.TERM === "dumb" || stream.isTTY !== true) {
		return 0
	}

	return detectedColorLevel(env)
}

// Older Windows consoles and terminals with a non-UTF-8 locale draw Braille and
// box characters as boxes, so they get ASCII.
export function supportsUnicode(
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
): boolean {
	let forced = switchFor(env.ESSENCE_UNICODE)

	if (forced !== null) {
		return forced
	}

	if (platform !== "win32") {
		let locale = env.LC_ALL ?? env.LC_CTYPE ?? env.LANG ?? ""

		return locale === "" || /UTF-?8$/i.test(locale)
	}

	return (
		env.WT_SESSION !== undefined ||
		env.TERMINAL_EMULATOR === "JetBrains-JediTerm" ||
		env.TERM_PROGRAM === "vscode"
	)
}

export function runsInCI(env: NodeJS.ProcessEnv = process.env): boolean {
	return switchFor(env.CI) === true
}

export function runsInGitHubActions(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	return env.GITHUB_ACTIONS === "true"
}

// Whether a stream is a screen whose lines can be redrawn. CI often looks like a
// TTY, but its logs keep every redraw as a line. A dumb terminal prints an escape
// sequence as text.
export function isInteractive(
	stream: NodeJS.WriteStream,
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	return stream.isTTY === true && !runsInCI(env) && env.TERM !== "dumb"
}

const HYPERLINK_PROGRAMS = new Set([
	"iTerm.app",
	"WezTerm",
	"vscode",
	"ghostty",
])

function knowsHyperlinks(env: NodeJS.ProcessEnv): boolean {
	return (
		HYPERLINK_PROGRAMS.has(env.TERM_PROGRAM ?? "") ||
		env.WT_SESSION !== undefined ||
		Number(env.VTE_VERSION) >= 5000 ||
		env.TERM === "xterm-kitty" ||
		env.KITTY_WINDOW_ID !== undefined ||
		env.KONSOLE_VERSION !== undefined
	)
}

// Older iTerm2 shows OSC 9 as a notification, so a terminal that is not known to
// draw progress is never sent any.
function knowsTabProgress(env: NodeJS.ProcessEnv): boolean {
	switch (env.TERM_PROGRAM) {
		case "ghostty":
			return true
		case "iTerm.app":
			// The features are codes run together, such as `T3CwP`. A capital followed by
			// a small letter is another code.
			return /P(?![a-z])/.test(env.TERM_FEATURES ?? "")
		// Windows Terminal and ConEmu do not name themselves here. An editor's terminal
		// does, and may have inherited their variables.
		case undefined:
			return env.WT_SESSION !== undefined || env.ConEmuANSI === "ON"
		default:
			return false
	}
}

// tmux and screen keep an OSC they do not know to themselves, and may pass on the
// variables of the terminal around them.
function knownNotifications(env: NodeJS.ProcessEnv): NotificationProtocol {
	let term = env.TERM ?? ""

	if (/^(screen|tmux)/.test(term)) {
		return "bell"
	}

	if (env.TERM_PROGRAM === "iTerm.app" || env.TERM_PROGRAM === "WezTerm") {
		return "osc9"
	}

	return env.TERM_PROGRAM === "ghostty" || /^(rxvt|foot)/.test(term)
		? "osc777"
		: "bell"
}

// `ESSENCE_NOTIFICATIONS` names a protocol or turns them off. Any other value asks
// for the one the terminal is known to take.
function notificationsFor(
	env: NodeJS.ProcessEnv,
	readsSequences: boolean,
): NotificationProtocol | null {
	let value = env.ESSENCE_NOTIFICATIONS
	let named = notificationProtocols.find((name) => name === value)

	return (
		named ??
		((switchFor(value) ?? readsSequences) ? knownNotifications(env) : null)
	)
}

// The variable that names the pager, or `null` when neither is set. An empty
// value turns paging off, as it does for Git.
export function pagerVariable(
	env: NodeJS.ProcessEnv = process.env,
): "ESSENCE_PAGER" | "PAGER" | null {
	if (env.ESSENCE_PAGER !== undefined) {
		return "ESSENCE_PAGER"
	}

	return env.PAGER === undefined ? null : "PAGER"
}

// A terminal without a window size reports zero columns, so zero means unknown
// rather than a width. `COLUMNS` comes after both streams, since a frame wider
// than the window wraps and can not be erased.
export function terminalWidth(
	{ stdout, stderr }: Pick<Streams, "stdout" | "stderr">,
	env: NodeJS.ProcessEnv = process.env,
): number {
	return Math.max(
		MINIMUM_WIDTH,
		stdout.columns ||
			stderr.columns ||
			positiveInteger(env.COLUMNS) ||
			DEFAULT_WIDTH,
	)
}

export function terminalHeight(
	{ stdout, stderr }: Pick<Streams, "stdout" | "stderr">,
	env: NodeJS.ProcessEnv = process.env,
): number {
	return (
		stdout.rows ||
		stderr.rows ||
		positiveInteger(env.LINES) ||
		DEFAULT_HEIGHT
	)
}

export function detectCapabilities(
	choices: { color?: ColorChoice; pager?: boolean } = {},
	streams: Streams = process,
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
): Capabilities {
	let { stdin, stdout, stderr } = streams
	let ci = runsInCI(env)
	let readsSequences = isInteractive(stderr, env)
	let colorLevel = colorLevelFor(choices.color ?? "auto", stderr, env)
	let pager = pagerVariable(env)

	return {
		// Colour and every sequence follow stderr, where human-facing output goes when
		// stdout is a pipe.
		colorLevel,
		// With colour off, a pipe on either stream keeps its output free of escapes.
		inverse: colorLevel > 0 || (readsSequences && stdout.isTTY === true),
		unicode: supportsUnicode(env, platform),
		hyperlinks:
			switchFor(env.FORCE_HYPERLINK) ??
			(readsSequences && knowsHyperlinks(env)),
		// No switch can give a pipe a tab.
		tabTitle:
			stderr.isTTY === true &&
			(switchFor(env.ESSENCE_TAB_TITLE) ?? readsSequences),
		tabProgress:
			switchFor(env.ESSENCE_TAB_PROGRESS) ??
			(readsSequences && knowsTabProgress(env)),
		notifications:
			stderr.isTTY === true
				? notificationsFor(env, readsSequences)
				: null,
		// Either variable names a pager, so no word such as `off` is read as a switch.
		pager:
			choices.pager !== false &&
			(pager === null || env[pager]?.trim() !== "") &&
			isInteractive(stdout, env),
		// No switch can give a pipe raw mode.
		keys: stdin.isTTY === true && (switchFor(env.ESSENCE_KEYS) ?? !ci),
		sharedInterrupt: stdin.isTTY === true,
		liveRegion: readsSequences,
		// Plain text, so a dumb terminal gets it too.
		programFrame: stderr.isTTY === true && !ci,
		ci,
		githubActions: runsInGitHubActions(env),
		jobSummary:
			(runsInGitHubActions(env) && env.GITHUB_STEP_SUMMARY) || null,
		get width() {
			return terminalWidth(streams, env)
		},
		get height() {
			return terminalHeight(streams, env)
		},
	}
}

// #region Why something is off

// What is said of a terminal, in the order a reader is told.
export const explainedCapabilities = [
	"color",
	"unicode",
	"hyperlinks",
	"tabTitle",
	"tabProgress",
	"notifications",
	"pager",
	"keys",
	"liveRegion",
] as const

export type ExplainedCapability = (typeof explainedCapabilities)[number]

// Why each thing is off, or null where it is on. A reason names a variable and never its
// value, since `essence doctor --json` writes it for a public report.
export function explainCapabilities(
	capabilities: Capabilities,
	choices: { color?: ColorChoice; pager?: boolean } = {},
	{ stdin, stdout, stderr }: Streams = process,
	env: NodeJS.ProcessEnv = process.env,
): Record<ExplainedCapability, string | null> {
	let quietStream = (
		name: string,
		stream: NodeJS.WriteStream,
	): string | null =>
		stream.isTTY !== true
			? `${name} is not a terminal`
			: runsInCI(env)
				? "CI is set"
				: env.TERM === "dumb"
					? "TERM says that the terminal is dumb"
					: null
	let sequences = quietStream("stderr", stderr)
	let unless = (isOn: boolean, reason: () => string): string | null =>
		isOn ? null : reason()
	let turnedOff = (variable: string): string | null =>
		switchFor(env[variable]) === false ? `${variable} turns it off` : null
	let unknown = "this terminal is not known to draw it"
	// No switch gives these to a pipe.
	let pipe = stderr.isTTY === true ? null : "stderr is not a terminal"
	let pager = pagerVariable(env)

	return {
		color: unless(capabilities.colorLevel > 0, () =>
			choices.color === "never"
				? "--color never turns it off"
				: env.NO_COLOR !== undefined && env.NO_COLOR !== ""
					? "NO_COLOR is set"
					: env.FORCE_COLOR !== undefined
						? "FORCE_COLOR turns it off"
						: (pipe ?? "TERM says that the terminal is dumb"),
		),
		unicode: unless(
			capabilities.unicode,
			() =>
				turnedOff("ESSENCE_UNICODE") ??
				"the locale is not UTF-8, or this console is not known to draw it",
		),
		hyperlinks: unless(
			capabilities.hyperlinks,
			() => turnedOff("FORCE_HYPERLINK") ?? sequences ?? unknown,
		),
		tabTitle: unless(
			capabilities.tabTitle,
			() =>
				pipe ?? turnedOff("ESSENCE_TAB_TITLE") ?? sequences ?? unknown,
		),
		tabProgress: unless(
			capabilities.tabProgress,
			() => turnedOff("ESSENCE_TAB_PROGRESS") ?? sequences ?? unknown,
		),
		notifications: unless(
			capabilities.notifications !== null,
			() =>
				pipe ??
				turnedOff("ESSENCE_NOTIFICATIONS") ??
				sequences ??
				unknown,
		),
		pager: unless(capabilities.pager, () =>
			choices.pager === false
				? "--no-pager turns it off"
				: pager !== null && env[pager]?.trim() === ""
					? `${pager} is empty`
					: (quietStream("stdout", stdout) ?? unknown),
		),
		keys: unless(capabilities.keys, () =>
			stdin.isTTY === true
				? (turnedOff("ESSENCE_KEYS") ?? "CI is set")
				: "stdin is not a terminal",
		),
		liveRegion: unless(capabilities.liveRegion, () => sequences ?? unknown),
	}
}

// #endregion

// Whether a text should go through the pager rather than straight to stdout. A
// line wider than the window takes a row for each time it wraps.
export function needsPager(capabilities: Capabilities, text: string): boolean {
	if (!capabilities.pager) {
		return false
	}

	let { width, height } = capabilities
	let rows = text
		.split("\n")
		.reduce(
			(sum, line) =>
				sum + Math.max(1, Math.ceil(visibleLength(line) / width)),
			0,
		)

	return rows > height
}
