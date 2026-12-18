import { constants } from "node:fs"
import { access, readFile, stat } from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"

import {
	defaultConfiguration,
	PROJECT_FILE_NAME,
	type ProjectConfiguration,
	readProjectConfiguration,
} from "@essence-lang/compiler/configuration"
import { containsErrors, traceOf } from "@essence-lang/compiler/diagnostics"

import { EXIT_FAILURE, EXIT_SUCCESS } from "./actions"
import { UsageError } from "./args"
import { bytesOf, surveyCaches } from "./caches"
import {
	type Capabilities,
	detectCapabilities,
	explainCapabilities,
	explainedCapabilities,
} from "./capabilities"
import { type CommandSpec, findCommand, PROGRAM } from "./commands"
import { type CLIContext, issuesPage } from "./context"
import { errorName, ownFrames } from "./crashIssue"
import { surveyTests } from "./discovery"
import { renderDoctor } from "./doctorReport"
import { renderCounts } from "./init"
import { shownPath } from "./paths"
import { formatBytes, formatDuration, nameFiles } from "./report"
import { systemFailureOf } from "./trace"

// `essence doctor`, which looks at what a build depends on. See "The doctor" in
// DEVELOPMENT.md.

export type Problem = {
	// Names the kind of the problem in a public report. It is always a text of ours.
	id: string
	// For the person at the screen, so these may name their files.
	message: string
	help: string
	// Where it is in a file that the report does not name.
	line?: number
	column?: number
	keepsFromBuilding?: true
}

export type Finding = {
	// What the screen says besides the problems.
	lines: Array<string>
	problems: Array<Problem>
	// Where there is nothing to check, and that is fine.
	isAbsent?: true
	// WARNING: `--json` writes these, and that ends up in public bug reports. So they
	// hold no path, no name from the project and no value of a variable.
	facts: Record<string, unknown>
}

export type Checked = Finding & { name: string }

// What a check learns for those after it.
type Shared = { configuration: ProjectConfiguration }

type Check = {
	name: string
	// In milliseconds. A check that needs longer is left behind, and the next one starts.
	patience: number
	run: (context: CLIContext, shared: Shared) => Promise<Finding>
}

const REINSTALL =
	"Install @essence-lang/cli again. If that does not help, report it at " +
	`${issuesPage}.`
const SETTINGS = "https://essencelang.org/docs/reference/project-file"

function messageOf(error: unknown): string {
	return (
		systemFailureOf(error)?.message ??
		(error instanceof Error ? error.message : String(error))
	)
}

// #region The toolchain

const OLDEST_NODE = 22

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
	darwin: "macOS",
	linux: "Linux",
	win32: "Windows",
}

export function checkRuntime(
	versions: { node: string; bun?: string } = process.versions,
): { name: string; problems: Array<Problem> } {
	if (versions.bun !== undefined) {
		return { name: `Bun ${versions.bun}`, problems: [] }
	}

	return {
		name: `Node ${versions.node}`,
		problems:
			Number.parseInt(versions.node) >= OLDEST_NODE
				? []
				: [
						{
							id: "old-runtime",
							message: `Node ${versions.node} is too old. Essence needs Node ${OLDEST_NODE} or newer.`,
							help: "Install a newer one from https://nodejs.org.",
							keepsFromBuilding: true,
						},
					],
	}
}

async function checkToolchain({
	palette,
	version,
}: CLIContext): Promise<Finding> {
	let runtime = checkRuntime()
	let system = SYSTEMS[process.platform] ?? process.platform

	return {
		lines: [
			`${palette.measure(version)} on ${runtime.name}, ${system} ${process.arch}`,
			palette.path(shownPath(path.dirname(import.meta.dirname))),
		],
		problems: runtime.problems,
		facts: {
			version,
			runtime: runtime.name,
			platform: process.platform,
			arch: process.arch,
			osRelease: os.release(),
		},
	}
}

// It uses the standard library and the runtime, as nearly every program does.
const PROGRAM_SOURCE = `import {
	from host { terminal }
}

implementation {
	constant numbers = [1, 2, 3]

	terminal::print("Essence")
}

export { numbers }
`

// Builds a program in memory, since nothing else shows that every part of the toolchain
// is there and works on this computer.
async function checkCompiler(): Promise<Finding> {
	let started = performance.now()
	let failed = (message: string, facts: Finding["facts"] = {}): Finding => ({
		lines: [],
		problems: [
			{
				id: "compiler-failed",
				message: `The compiler can not build a test program: ${message}`,
				help: REINSTALL,
				keepsFromBuilding: true,
			},
		],
		facts: { works: false, ...facts },
	})

	try {
		let { compileToMemory } = await import("@essence-lang/compiler/embed")
		let entry = path.join(os.tmpdir(), "EssenceDoctor.es")
		let { code, diagnostics } = await compileToMemory(entry, {
			host: {
				readFile: (file) =>
					path.basename(file) === path.basename(entry)
						? PROGRAM_SOURCE
						: undefined,
			},
		})

		if (containsErrors(diagnostics) || code === "") {
			return failed(diagnostics[0]?.message ?? "nothing came out of it", {
				code: diagnostics[0]?.code ?? null,
			})
		}
	} catch (error) {
		let trace = traceOf(error)

		return failed(messageOf(error), {
			error: errorName(trace),
			frames: ownFrames(trace),
		})
	}

	let duration = performance.now() - started

	return {
		lines: [`built a test program in ${formatDuration(duration)}`],
		problems: [],
		facts: { works: true, durationMs: Math.round(duration) },
	}
}

// Where VS Code and the editors made from it keep the list of their extensions, in the
// home directory. Others are not guessed at.
const EDITORS: Array<[name: string, folder: string]> = [
	["VS Code", ".vscode"],
	["VS Code Insiders", ".vscode-insiders"],
	["VS Code Server", ".vscode-server"],
	["VSCodium", ".vscode-oss"],
	["Cursor", ".cursor"],
	["Windsurf", ".windsurf"],
]

const EXTENSION = "essence.essence-language"

// The version that an editor lists, or null where it lists none.
export function extensionVersion(list: string): string | null {
	let entries: unknown

	try {
		entries = JSON.parse(list)
	} catch {
		return null
	}

	let found = (Array.isArray(entries) ? entries : []).find(
		(entry) => entry?.identifier?.id?.toLowerCase?.() === EXTENSION,
	)
	let version: unknown = found?.version

	// Another program wrote this, and it goes into a public report.
	return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)
		? version
		: null
}

async function checkExtension({ palette }: CLIContext): Promise<Finding> {
	let found: Array<{ editor: string; version: string }> = []

	for (let [editor, folder] of EDITORS) {
		let list = path.join(
			os.homedir(),
			folder,
			"extensions",
			"extensions.json",
		)
		let version = extensionVersion(
			await readFile(list, "utf8").catch(() => ""),
		)

		if (version !== null) {
			found.push({ editor, version })
		}
	}

	return {
		lines:
			found.length === 0
				? [
						palette.context(
							"not found in VS Code or an editor made from it",
						),
					]
				: found.map(
						({ editor, version }) =>
							`${palette.measure(version)} in ${editor}`,
					),
		problems: [],
		...(found.length === 0 ? { isAbsent: true as const } : {}),
		facts: { extensions: found },
	}
}

// #endregion

// #region The project

function foldersAbove(directory: string): Array<string> {
	let parent = path.dirname(directory)

	return parent === directory
		? [directory]
		: [directory, ...foldersAbove(parent)]
}

// What has this name. Opening a pipe waits for somebody to write into it.
async function lookAt(
	file: string,
): Promise<"file" | "unreadable" | "pipe" | null> {
	try {
		let found = await stat(file)

		if (found.isFIFO()) {
			return "pipe"
		}

		await access(file, constants.R_OK)

		return found.isFile() ? "file" : "unreadable"
	} catch (error) {
		let { code } = error as NodeJS.ErrnoException

		return code === "ENOENT" || code === "ENOTDIR" ? null : "unreadable"
	}
}

// Whether files can be written into a folder, or into the nearest one above it that
// exists, where it would be created.
async function canWriteInto(folder: string): Promise<boolean> {
	for (let each of foldersAbove(path.resolve(folder))) {
		try {
			if (!(await stat(each)).isDirectory()) {
				return false
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				continue
			}

			return false
		}

		try {
			await access(each, constants.W_OK)

			return true
		} catch {
			return false
		}
	}

	return false
}

async function checkProject(
	{ palette }: CLIContext,
	shared: Shared,
): Promise<Finding> {
	let problems: Array<Problem> = []

	// The reader passes over a file that it can not read, and never comes back from a
	// pipe. So everything it would open is looked at first.
	for (let folder of foldersAbove(process.cwd())) {
		let file = path.join(folder, PROJECT_FILE_NAME)
		let kind = await lookAt(file)

		for (let name of [PROJECT_FILE_NAME, "package.json"]) {
			let pipe = path.join(folder, name)

			if ((await lookAt(pipe)) === "pipe") {
				return {
					lines: [],
					problems: [
						{
							id: "blocking-project-file",
							message: `${shownPath(pipe)} is a pipe, and every command waits for it.`,
							help: "Put an ordinary file in its place, or remove it.",
							keepsFromBuilding: true,
						},
					],
					facts: { found: false },
				}
			}
		}

		if (kind === "unreadable") {
			problems.push({
				id: "unreadable-project-file",
				message: `${shownPath(file)} can not be read, so none of its settings apply.`,
				help: "It has to be a file that you may read.",
			})
		}

		if (kind === "file") {
			break
		}
	}

	let configuration = readProjectConfiguration()
	let { filePath } = configuration

	shared.configuration = configuration

	for (let { diagnostics, filePath: file } of configuration.problems) {
		for (let { code, message, position } of diagnostics) {
			let start = position?.start
			let place =
				start === undefined ? "" : `:${start.line}:${start.column}`

			problems.push({
				id: code ?? "setting",
				message: `${shownPath(file)}${place} ${message}`,
				help: `A setting that can not be read keeps its default. They are listed at ${SETTINGS}.`,
				line: start?.line,
				column: start?.column,
			})
		}
	}

	let { out } = configuration.build

	if (out !== null && !(await canWriteInto(out))) {
		problems.push({
			id: "unwritable-output",
			message: `Nothing can be written into ${shownPath(out)}, which "build.out" names.`,
			help: "Check the permissions of the folder, or name another one.",
			keepsFromBuilding: true,
		})
	}

	return {
		lines: [
			filePath === null
				? palette.context(
						`No ${PROJECT_FILE_NAME} applies here. \`${PROGRAM} init\` writes one.`,
					)
				: palette.path(shownPath(filePath)),
		],
		problems,
		...(filePath === null ? { isAbsent: true as const } : {}),
		facts: { found: filePath !== null },
	}
}

// As long as `essence init` counts for.
const COUNTING = 1000

async function checkSources(
	{ palette, report }: CLIContext,
	{ configuration: { exclude, root } }: Shared,
): Promise<Finding> {
	let deadline = performance.now() + COUNTING
	let survey = await surveyTests(
		findCommand("test")!,
		{ root: root ?? process.cwd(), exclude },
		() => performance.now() > deadline,
	)
	let { isWhole, sources, tests } = survey
	let unparsed = tests?.unparsed ?? []
	let names = nameFiles(unparsed.map((file) => shownPath(file)))

	return {
		lines: [
			sources.length === 0
				? palette.context(
						isWhole
							? "none here yet"
							: "none found in the first second",
					)
				: renderCounts(survey, report),
		],
		problems:
			unparsed.length === 0
				? []
				: [
						{
							id: "unparsed-sources",
							message: `${names} ${
								unparsed.length === 1
									? "does not parse, so its"
									: "do not parse, so their"
							} tests can not run.`,
							help: `\`${PROGRAM} check\` says why. Add a folder to "exclude" if its sources are not this project's.`,
						},
					],
		...(sources.length === 0 ? { isAbsent: true as const } : {}),
		facts: {
			complete: isWhole,
			sources: sources.length,
			filesWithTests: tests?.files ?? null,
			tests: tests?.count ?? null,
			unparsed: tests === null ? null : unparsed.length,
		},
	}
}

// #endregion

// #region The computer

async function checkCaches({ palette }: CLIContext): Promise<Finding> {
	let surveys = await surveyCaches()
	let problems: Array<Problem> = []

	for (let { folder, isOff, name, problem, variable } of surveys) {
		// The reports are in the folder of `cli`. That one is written to also when it is
		// turned off, since `run` needs a file to run.
		if (name === "crashes" || (isOff && name !== "cli")) {
			continue
		}

		if (problem !== null || !(await canWriteInto(folder))) {
			problems.push({
				id: `unwritable-cache-${name}`,
				message: `The cache ${shownPath(folder)} can not be written to.${
					name === "cli"
						? ` \`${PROGRAM} run\` and \`${PROGRAM} test\` need it.`
						: ""
				}`,
				help: `Check the permissions of the folder, or name another one with ${variable}.`,
			})
		}
	}

	if (!(await canWriteInto(os.tmpdir()))) {
		problems.push({
			id: "unwritable-temporary-folder",
			message: `Nothing can be written into the temporary folder ${shownPath(os.tmpdir())}. \`${PROGRAM} run\` and \`${PROGRAM} test\` need it.`,
			help: "Check its permissions, or name another one with TMPDIR.",
		})
	}

	let states = surveys.flatMap(({ isOff, name, variable }) =>
		isOff && name !== "crashes" ? [`${variable} turns ${name} off`] : [],
	)

	return {
		lines: [
			`${palette.measure(
				formatBytes(bytesOf(surveys.flatMap(({ files }) => files))),
			)} in all. \`${PROGRAM} cache\` lists them.`,
			...states.map(palette.context),
		],
		problems,
		facts: {
			caches: surveys.map(({ files, isOff, movedBy, name }) => ({
				name,
				enabled: !isOff,
				movedBy,
				files: files.length,
				bytes: bytesOf(files),
			})),
		},
	}
}

const COLOR_LEVELS = ["no colour", "16 colours", "256 colours", "24-bit colour"]

const CAPABILITY_NAMES: Record<(typeof explainedCapabilities)[number], string> =
	{
		color: "colour",
		unicode: "Unicode",
		hyperlinks: "links",
		tabTitle: "tab title",
		tabProgress: "tab progress",
		notifications: "notifications",
		pager: "pager",
		keys: "keys",
		liveRegion: "live progress",
	}

// The terminals that `capabilities.ts` tells apart. Any other name could be anything.
const TERMINALS = new Set([
	"Apple_Terminal",
	"ghostty",
	"iTerm.app",
	"tmux",
	"vscode",
	"WezTerm",
	"WarpTerminal",
])

// The variables that change what the toolchain does. A public report has the names of
// those that are set, and never a value.
const VARIABLES = [
	"CI",
	"COLUMNS",
	"COLORTERM",
	"ESSENCE_CLI_CACHE",
	"ESSENCE_CLIENT_CACHE",
	"ESSENCE_COMPILER_CACHE",
	"ESSENCE_EDITOR",
	"ESSENCE_KEYS",
	"ESSENCE_NOTIFICATIONS",
	"ESSENCE_PAGER",
	"ESSENCE_RESULTS_CACHE",
	"ESSENCE_TAB_PROGRESS",
	"ESSENCE_TAB_TITLE",
	"ESSENCE_UNICODE",
	"FORCE_COLOR",
	"FORCE_HYPERLINK",
	"LC_ALL",
	"LC_CTYPE",
	"LANG",
	"NO_COLOR",
	"PAGER",
	"XDG_CACHE_HOME",
]

// Asked again, since `--json` turns colours off whatever the terminal can do.
async function checkTerminal({
	options,
	palette,
	terminal,
}: CLIContext): Promise<Finding> {
	let choices = { color: options.color, pager: !options.noPager }
	let streams = {
		stdin: process.stdin,
		stdout: terminal.stdout,
		stderr: terminal.stderr,
	}
	let capabilities: Capabilities = detectCapabilities(choices, streams)
	let reasons = explainCapabilities(capabilities, choices, streams)
	let { colorLevel, height, notifications, width } = capabilities
	let shown = (name: (typeof explainedCapabilities)[number]): string =>
		name === "color"
			? COLOR_LEVELS[colorLevel]!
			: name === "notifications"
				? `notifications (${notifications})`
				: CAPABILITY_NAMES[name]
	let on = explainedCapabilities.filter((name) => reasons[name] === null)
	let program = process.env.TERM_PROGRAM ?? ""
	// In a pipe, nearly all of them are off for one reason.
	let off = new Map<string, Array<string>>()

	for (let name of explainedCapabilities) {
		let reason = reasons[name]

		if (reason !== null) {
			off.set(reason, [
				...(off.get(reason) ?? []),
				CAPABILITY_NAMES[name],
			])
		}
	}

	return {
		lines: [
			`${width} columns, ${height} rows`,
			...(on.length === 0 ? [] : [`on: ${on.map(shown).join(", ")}`]),
			...[...off].map(
				([reason, names]) =>
					`off: ${names.join(", ")} ${palette.context(`(${reason})`)}`,
			),
		],
		problems: [],
		facts: {
			program: TERMINALS.has(program) ? program : null,
			width,
			height,
			colorLevel,
			notifications,
			on,
			off: Object.fromEntries(
				explainedCapabilities.flatMap((name) =>
					reasons[name] === null ? [] : [[name, reasons[name]]],
				),
			),
			variables: VARIABLES.filter((name) => process.env[name]),
		},
	}
}

// #endregion

// #region Running the checks

// The compiler reads the standard library for the first time on a new computer, so it
// gets longer. It also comes last, since it keeps the thread busy.
const checks: Array<Check> = [
	{ name: "essence", patience: 3000, run: checkToolchain },
	{ name: "extension", patience: 3000, run: checkExtension },
	{ name: "project", patience: 3000, run: checkProject },
	{ name: "sources", patience: 3000, run: checkSources },
	{ name: "caches", patience: 5000, run: checkCaches },
	{ name: "terminal", patience: 3000, run: checkTerminal },
	{ name: "compiler", patience: 20_000, run: checkCompiler },
]

function unchecked(id: string, message: string): Finding {
	return {
		lines: [],
		problems: [
			{
				id,
				message,
				help: "Nothing else depends on this check. Run the command again to repeat it.",
			},
		],
		facts: {},
	}
}

// Runs one check. A check that throws or never ends is a warning of its own.
export async function settle(
	{ name, patience, run }: Check,
	context: CLIContext,
	shared: Shared,
): Promise<{ checked: Checked; isLate: boolean }> {
	let timer: ReturnType<typeof setTimeout> | undefined
	let late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), patience)
	})

	try {
		let finding = await Promise.race([run(context, shared), late])

		return {
			checked: {
				name,
				...(finding ??
					unchecked(
						"check-too-slow",
						`This took longer than ${formatDuration(patience)}, so it was given up.`,
					)),
			},
			isLate: finding === null,
		}
	} catch (error) {
		return {
			checked: {
				name,
				...unchecked(
					"check-failed",
					`This could not be checked: ${messageOf(error)}`,
				),
			},
			isLate: false,
		}
	} finally {
		clearTimeout(timer)
	}
}

function toJSON(
	checked: Array<Checked>,
	{ version }: CLIContext,
	command: CommandSpec,
): string {
	let problems = checked.flatMap((each) => each.problems)
	let isReady = !problems.some((problem) => problem.keepsFromBuilding)

	return JSON.stringify(
		{
			version,
			command: command.name,
			ok: isReady,
			verdict: !isReady
				? "not-ready"
				: problems.length > 0
					? "ready-with-warnings"
					: "ready",
			checks: Object.fromEntries(
				checked.map(({ facts, name, problems: own }) => [
					name,
					{
						...facts,
						// The messages name files and settings, so they are left out.
						problems: own.map(
							({ column, id, keepsFromBuilding, line }) => ({
								id,
								severity: keepsFromBuilding
									? "error"
									: "warning",
								line: line ?? null,
								column: column ?? null,
							}),
						),
					},
				]),
			),
		},
		null,
		2,
	)
}

// Ends the process while a check still waits for a file. Node would wait with it, since it
// joins the threads that read files when it exits. A process that is replaced has none.
function leave(code: number): never {
	if (
		process.versions.bun === undefined &&
		process.platform !== "win32" &&
		process.execve !== undefined
	) {
		process.execve("/bin/sh", ["sh", "-c", `exit ${code}`], {})
	}

	process.exit(code)
}

export async function runDoctor(
	context: CLIContext,
	command: CommandSpec,
	names: Array<string>,
): Promise<number> {
	let { options, programName, terminal } = context

	if (names.length > 0) {
		throw new UsageError(
			`${programName} doctor takes no names.`,
			command,
			"It looks at the project of the working directory.",
			{ places: [{ kind: "file", text: names[0]! }] },
		)
	}

	let shared: Shared = { configuration: defaultConfiguration() }
	let checked: Array<Checked> = []
	let isLate = false

	for (let check of checks) {
		let settled = await settle(check, context, shared)

		checked.push(settled.checked)
		isLate ||= settled.isLate
	}

	let hasFailed = checked.some(({ problems }) =>
		problems.some((problem) => problem.keepsFromBuilding),
	)
	let code = hasFailed ? EXIT_FAILURE : EXIT_SUCCESS

	if (options.json) {
		terminal.out(toJSON(checked, context, command))
	} else {
		let print = hasFailed ? terminal.err : terminal.out

		print(renderDoctor(checked, context))
	}

	// What a late check waits for would keep the process alive.
	if (isLate) {
		await Promise.all(
			[terminal.stdout, terminal.stderr].map(
				(stream) =>
					new Promise<void>((resolve) => {
						stream.write("", () => resolve())
					}),
			),
		)
		leave(code)
	}

	return code
}

// #endregion
