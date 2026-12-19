import { parseArgs, type ParseArgsConfig } from "node:util"

import { closestMatch, editDistance } from "@essence-lang/compiler/helpers"
import {
	isOptimiserPassName,
	type OptimiserOptions,
	optimiserPassNames,
} from "@essence-lang/compiler/optimiser"
import {
	type CoverageReportFormat,
	coverageReportFormats,
	isCoverageReportFormat,
} from "@essence-lang/compiler/testing"

import { type ColorChoice, colorChoices } from "./capabilities"
import {
	type CommandSpec,
	commands,
	DEFAULT_PROGRAM_NAME,
	defaultCommand,
	type DumpStage,
	dumpStages,
	findCommand,
	type OptionSpec,
	optionsFor,
	visibleOptions,
} from "./commands"
import { type DiagnosticFormat, diagnosticFormats } from "./diagnosticFormats"
import type { HelpForm } from "./help"

// Where on the command line a mistake is. It is named by what it means, since most code
// that finds one has no command line at hand. An option is named without its dashes.
export type Place =
	// `closest` is the command that was probably meant.
	| { kind: "command"; closest: string }
	| { kind: "argument"; index: number }
	| { kind: "option"; name: string }
	| { kind: "value"; name: string; text: string }
	| { kind: "file"; text: string }
	// Every file after the first.
	| { kind: "extraFiles" }
	| { kind: "separator" }

// What was very likely meant instead of the one word that is wrong. Leave it out where
// the command would then write or delete what the typed one did not ask for.
export type Correction = {
	words: Array<string>
	// What they replace: the wrong part of an argument, or more than that.
	over?: "part" | "argument" | "argumentAndNext"
}

// A mistake the user could have typed. It carries its Command, so the entry
// point prints the right usage line beside it.
export class UsageError extends Error {
	readonly command: CommandSpec | null
	readonly suggestion: string | null
	readonly places: Array<Place>
	readonly correction: Correction | null

	constructor(
		message: string,
		command: CommandSpec | null = null,
		suggestion: string | null = null,
		{
			places = [],
			correction = null,
		}: { places?: Array<Place>; correction?: Correction | null } = {},
	) {
		super(message)
		this.name = "UsageError"
		this.command = command
		this.suggestion = suggestion
		this.places = places
		this.correction = correction
	}
}

// The name that was probably meant. It becomes a correction only where no other name is
// as close, and never turns `--no-x` into `--x`.
export function closestName(
	typed: string,
	candidates: Array<string>,
): { name: string; suggestion: string; correction: Correction | null } | null {
	let possible = typed.startsWith("--no-")
		? candidates.filter((each) => each.startsWith("--no-"))
		: candidates
	let dashes = /^-*/.exec(typed)![0]
	let bare = (name: string): string =>
		dashes === "" ? name : name.replace(/^-+/, "")
	let closest = closestMatch(bare(typed), possible.map(bare))

	if (closest === null) {
		return null
	}

	let name = possible.find((each) => bare(each) === closest)!
	let distance = editDistance(bare(typed), closest)
	let isOnly = possible.every(
		(each) =>
			each === name || editDistance(bare(typed), bare(each)) > distance,
	)

	return {
		name,
		suggestion: `Did you mean "${name}"?`,
		correction: isOnly ? { words: [name] } : null,
	}
}

// Where an option's value is none of the ones it can have.
function refusedValue(
	message: string,
	command: CommandSpec,
	{ name, text }: { name: string; text: string },
	allowed: ReadonlyArray<string>,
	fallback: string | null = null,
): UsageError {
	let closest = closestName(text, [...allowed])

	return new UsageError(message, command, closest?.suggestion ?? fallback, {
		places: [{ kind: "value", name, text }],
		correction: closest?.correction,
	})
}

export function contradiction(
	command: CommandSpec | null,
	names: [string, string],
	reason = "say one",
): UsageError {
	return new UsageError(
		`--${names[0]} and --${names[1]} contradict each other — ${reason}.`,
		command,
		null,
		{ places: names.map((name) => ({ kind: "option", name })) },
	)
}

// How `essence test` lists its tests. See `chooseReporter`.
export const testReporters = ["tree", "files", "dots"] as const

export type TestReporter = (typeof testReporters)[number]

// `junit` lists nothing. It writes a file, beside the list that the run has anyway.
const reporterChoices = [...testReporters, "junit"] as const

export type OptionValues = {
	// Which help was asked for, if any: `-h` is the short one.
	help: HelpForm | null
	version: boolean
	verbose: boolean
	quiet: boolean
	json: boolean
	color: ColorChoice
	// Null where the command line does not say, so that the context decides.
	diagnostics: DiagnosticFormat | null
	noPager: boolean
	out: string | undefined
	watch: boolean
	execute: boolean
	clear: boolean
	notify: boolean
	// Flags a project may also set, each with its negation. `resolveProjectOptions`
	// combines them with the settings and refuses both twins at once.
	sourcemap: boolean
	noSourcemap: boolean
	minify: boolean
	noMinify: boolean
	// Whether the bundle carries a runtime bridge, with a Descriptor beside it.
	embed: boolean
	noEmbed: boolean
	// Whether `essence build` keeps the tests section, as a debugger asks.
	tests: boolean
	noOptimise: boolean
	// Whether every warning counts as an Error, beside the project's levels.
	denyWarnings: boolean
	// The pass names `--without-optimisation` was given, already checked against
	// the registry.
	withoutOptimisation: Array<string>
	jobs: number | undefined
	// How `essence test` narrows a run. `filter` is a substring of a test's
	// suites and name joined by `/`.
	filter: string | undefined
	// Whether `filter` names one test whole, rather than a part of it.
	exact: boolean
	// Whether the tests are only listed.
	list: boolean
	tag: Array<string>
	skipTag: Array<string>
	// Null where the run picks one itself.
	reporter: TestReporter | null
	// The file that `--reporter junit` writes, or null for a run without it.
	junit: string | null
	// `coverage` turns the instrumentation pass on. `coverageReport` names a file
	// format to write beside the table, and `coverageOut` a directory.
	coverage: boolean
	coverageReport: CoverageReportFormat | null
	coverageOut: string | undefined
	// Whether the run asks what its tests would catch. `mutationLimit` caps how many
	// mutants are compiled; null means every covered site.
	mutate: boolean
	mutationLimit: number | null
	// Whether a surviving mutant fails the run. Without it, `--mutate` exits 0.
	strict: boolean
	// Whether benchmarks are measured too. Everything else still runs, since a
	// measurement of a wrong body means nothing.
	bench: boolean
	// Whether the run also tests what a Namespace's declarations promise, beside
	// every written test.
	contracts: boolean
	noContracts: boolean
	// Whether a differing snapshot, or a measurement outside its band, is recorded
	// rather than failed. A new snapshot is recorded either way.
	update: boolean
	// The seed property tests draw from, and how many cases each runs. A run without
	// a seed makes one and reports it beside any failure.
	seed: string | undefined
	cases: number | null
	// The stage `essence dump` prints.
	stage: DumpStage
	// Whether `essence format` only looks, and where it reads from.
	check: boolean
	// Whether `essence format` prints what would change, and writes nothing.
	diff: boolean
	stdin: boolean
	stdinFilepath: string | undefined
}

export type Invocation = {
	command: CommandSpec
	commandWasExplicit: boolean
	options: OptionValues
	files: Array<string>
	programArguments: Array<string>
	// Every token after a passthrough Command's name, exactly as typed, for its
	// delegate to parse. Empty for every other Command.
	rawArguments: Array<string>
}

// The Options before anything is read: what a passthrough Command leaves them at,
// and what an unreadable command line is reported with.
export const emptyOptions: OptionValues = {
	help: null,
	version: false,
	verbose: false,
	quiet: false,
	json: false,
	color: "auto",
	diagnostics: null,
	noPager: false,
	out: undefined,
	watch: false,
	execute: false,
	clear: false,
	notify: false,
	sourcemap: false,
	noSourcemap: false,
	minify: false,
	noMinify: false,
	embed: false,
	noEmbed: false,
	tests: false,
	noOptimise: false,
	denyWarnings: false,
	withoutOptimisation: [],
	jobs: undefined,
	filter: undefined,
	exact: false,
	list: false,
	tag: [],
	skipTag: [],
	reporter: null,
	junit: null,
	coverage: false,
	coverageReport: null,
	coverageOut: undefined,
	mutate: false,
	mutationLimit: null,
	strict: false,
	bench: false,
	contracts: false,
	noContracts: false,
	update: false,
	seed: undefined,
	cases: null,
	stage: "javascript",
	check: false,
	diff: false,
	stdin: false,
	stdinFilepath: undefined,
}

// The optimisation flags as the Compiler reads them; none named runs every pass.
// `--coverage` turns the instrumentation pass on, and only `essence test` offers
// it.
export function optimiserOptionsFor(options: OptionValues): OptimiserOptions {
	return {
		enabled: !options.noOptimise,
		disabledPasses: new Set(options.withoutOptimisation),
		coverage: options.coverage,
	}
}

export function toParseArgsOptions(
	options: Array<OptionSpec>,
): NonNullable<ParseArgsConfig["options"]> {
	let result: NonNullable<ParseArgsConfig["options"]> = {}

	for (let option of options) {
		result[option.name] = {
			type: option.type,
			...(option.short === undefined ? {} : { short: option.short }),
			...(option.multiple === true ? { multiple: true } : {}),
		}
	}

	return result
}

// Everything after a bare `--` belongs to the compiled program, or names files for
// `format`. Splitting it off first keeps `parseArgs` from mixing the two.
export function splitProgramArguments(argv: Array<string>): {
	own: Array<string>
	program: Array<string>
} {
	let separator = argv.indexOf("--")

	if (separator === -1) {
		return { own: argv, program: [] }
	}

	return {
		own: argv.slice(0, separator),
		program: argv.slice(separator + 1),
	}
}

// How to report a command line that can not be used, read without the parser. The
// last readable `--color` wins, and a program's own arguments are not read.
export function readReportingOptions(argv: Array<string>): OptionValues {
	let { own } = splitProgramArguments(argv)
	let color = emptyOptions.color

	for (let [index, argument] of own.entries()) {
		let raw =
			argument === "--color"
				? own[index + 1]
				: /^--color=(.*)$/.exec(argument)?.[1]

		color = colorChoices.find((name) => name === raw) ?? color
	}

	return { ...emptyOptions, json: own.includes("--json"), color }
}

// An alias of one letter is close to every word of two.
export function closestCommand(typed: string): ReturnType<typeof closestName> {
	return closestName(
		typed,
		commands
			.flatMap(({ name, aliases }) => [name, ...aliases])
			.filter((name) => name.length > 1),
	)
}

function resolveCommand(argv: Array<string>): {
	command: CommandSpec
	explicit: boolean
	rest: Array<string>
} {
	let first = argv[0]

	if (first === undefined || first.startsWith("-")) {
		return {
			command: defaultCommand,
			explicit: false,
			rest: argv,
		}
	}

	let command = findCommand(first)

	if (command !== undefined) {
		return { command, explicit: true, rest: argv.slice(1) }
	}

	// A first argument that is not a Command is a file name, as in
	// `esc HelloWorld.es`. Only something that looks like a Command name gets a
	// suggestion.
	if (!first.includes(".") && !first.includes("/") && !first.includes("\\")) {
		let closest = closestCommand(first)

		if (closest !== null) {
			throw new UsageError(
				`Unknown command "${first}".`,
				null,
				closest.suggestion,
				{
					places: [{ kind: "command", closest: closest.name }],
					correction: closest.correction,
				},
			)
		}
	}

	return {
		command: defaultCommand,
		explicit: false,
		rest: argv,
	}
}

// `build, watch and test take --embed.`, for an option that this command does not take.
function describeOwners(name: string): string | null {
	let owners = commands.filter(({ options }) =>
		visibleOptions(options).some((option) => option.name === name),
	)
	let names = owners.map((owner) => owner.name)
	let last = names.pop()

	return last === undefined
		? null
		: names.length === 0
			? `Only ${last} takes --${name}.`
			: `${names.join(", ")} and ${last} take --${name}.`
}

function unknownOption(
	argument: string,
	index: number,
	flag: string,
	command: CommandSpec,
	programName: string,
): UsageError {
	let names = visibleOptions(optionsFor(command)).map(
		(option) => `--${option.name}`,
	)
	// `-minify` is read as seven short options.
	let long = /^-([^-][^=]+)/.exec(argument)?.[1]
	let isLong = long !== undefined && names.includes(`--${long}`)
	let typed = isLong ? `-${long}` : flag
	let closest = isLong
		? {
				suggestion: `Did you mean "--${long}"?`,
				correction: { words: [`--${long}`] },
			}
		: typed.startsWith("--")
			? closestName(typed, names)
			: null
	let owners = describeOwners(typed.replace(/^--/, ""))
	let refuse = (
		suggestion: string | null,
		correction: Correction | null = null,
	): UsageError =>
		new UsageError(
			`Unknown option "${typed}" for ${programName} ${command.name}.`,
			command,
			suggestion,
			{ places: [{ kind: "argument", index }], correction },
		)

	if (owners !== null) {
		return refuse(owners)
	}

	if (closest !== null) {
		return refuse(closest.suggestion, closest.correction)
	}

	return command.acceptsProgramArguments === true
		? refuse("What the program should read goes after --.", {
				words: ["--", argument],
				over: "argument",
			})
		: refuse(null)
}

// `auto, always or never`
function listed(names: ReadonlyArray<string>): string {
	return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`
}

function missingValue(
	argument: string,
	index: number,
	option: OptionSpec,
	next: string | undefined,
	command: CommandSpec,
): UsageError {
	let choices = option.placeholder?.split("|") ?? []
	let joined = `--${option.name}=${next}`
	// `-f "- adds"` has a value that can not be an option.
	let isValue =
		next !== undefined &&
		/^-(?:[^A-Za-z-]|.*\s)/s.test(next) &&
		(argument === `-${option.short}` || argument === `--${option.name}`)

	return new UsageError(
		choices.length > 1
			? `${argument} needs a value: ${listed(choices)}.`
			: `${argument} needs a value, as in ${argument} <${option.placeholder}>.`,
		command,
		isValue ? "Write a value that starts with a dash after an =." : null,
		{
			places: [{ kind: "argument", index }],
			correction: isValue
				? { words: [joined], over: "argumentAndNext" }
				: null,
		},
	)
}

function unwantedValue(
	option: OptionSpec,
	text: string,
	command: CommandSpec,
): UsageError {
	let name =
		text === "true"
			? option.name
			: text === "false" && !option.name.startsWith("no-")
				? `no-${option.name}`
				: null
	let isKnown = optionsFor(command).some((each) => each.name === name)

	return new UsageError(
		`--${option.name} takes no value.`,
		command,
		isKnown ? `Did you mean "--${name}"?` : null,
		{
			places: [{ kind: "value", name: option.name, text }],
			correction: isKnown
				? { words: [`--${name}`], over: "argument" }
				: null,
		},
	)
}

// The first word that `parseArgs` refuses, in words of our own. `start` is where
// `args` begins on the command line.
function describeParseError(
	args: Array<string>,
	start: number,
	command: CommandSpec,
	programName: string,
): UsageError {
	let options = optionsFor(command)
	let { tokens = [] } = parseArgs({
		args,
		options: toParseArgsOptions(options),
		allowPositionals: true,
		strict: false,
		tokens: true,
	})

	for (let token of tokens) {
		if (token.kind !== "option") {
			continue
		}

		let argument = args[token.index]!
		let index = token.index + start
		let option = options.find(({ name }) => name === token.name)

		if (option === undefined) {
			return unknownOption(
				argument,
				index,
				token.rawName,
				command,
				programName,
			)
		}

		if (option.type === "boolean" && token.value !== undefined) {
			return unwantedValue(option, token.value, command)
		}

		if (
			option.type === "string" &&
			(token.value === undefined ||
				(token.inlineValue === false && /^-./s.test(token.value)))
		) {
			return missingValue(argument, index, option, token.value, command)
		}
	}

	return new UsageError("Could not read the given arguments.", command)
}

function readColor(raw: string | undefined, command: CommandSpec): ColorChoice {
	if (raw === undefined) {
		return "auto"
	}

	let choice = colorChoices.find((name) => name === raw)

	if (choice === undefined) {
		throw refusedValue(
			`--color expects auto, always or never, but got "${raw}".`,
			command,
			{ name: "color", text: raw },
			colorChoices,
		)
	}

	return choice
}

// The commands that print no Diagnostics under `--json`, or hold them in its
// document. `essence test` writes its events there and keeps them on stderr.
const JSON_REPLACES_DIAGNOSTICS = new Set([
	"build",
	"run",
	"check",
	"watch",
	"format",
])

function readDiagnosticFormat(
	{ diagnostics: raw, json }: { diagnostics?: unknown; json?: unknown },
	command: CommandSpec,
): DiagnosticFormat | null {
	if (raw === undefined) {
		return null
	}

	let format = diagnosticFormats.find((name) => name === raw)

	if (format === undefined) {
		throw refusedValue(
			`--diagnostics expects full, short or github, but got "${String(raw)}".`,
			command,
			{ name: "diagnostics", text: String(raw) },
			diagnosticFormats,
		)
	}

	if (json === true && JSON_REPLACES_DIAGNOSTICS.has(command.name)) {
		throw contradiction(command, ["json", "diagnostics"])
	}

	return format
}

// The flags that go with every reporter but `junit`, each with the reason.
const REFUSED_BY_JUNIT: Array<[string, string]> = [
	[
		"mutate",
		"a mutation run judges the tests, and has no results of its own",
	],
	["watch", "a session has no end, and a report is written at the end"],
]

function readReporter(
	values: Record<string, unknown>,
	command: CommandSpec,
): Pick<OptionValues, "reporter" | "junit"> {
	let { reporter: raw, "reporter-out": out } = values

	if (raw !== "junit" && out !== undefined) {
		throw new UsageError(
			"--reporter-out names a file, and only --reporter junit writes one.",
			command,
			"Add --reporter junit.",
			{ places: [{ kind: "option", name: "reporter-out" }] },
		)
	}

	if (raw === undefined) {
		return { reporter: null, junit: null }
	}

	let reporter = reporterChoices.find((name) => name === raw)

	if (reporter === undefined) {
		throw refusedValue(
			`--reporter expects tree, files, dots or junit, but got "${String(raw)}".`,
			command,
			{ name: "reporter", text: String(raw) },
			reporterChoices,
		)
	}

	if (reporter === "junit") {
		for (let [other, reason] of REFUSED_BY_JUNIT) {
			if (values[other] === true) {
				throw contradiction(command, [other, "reporter"], reason)
			}
		}

		if (out === "") {
			throw new UsageError(
				"--reporter-out expects a file name, but got nothing.",
				command,
				"Leave it out to write junit.xml.",
				{ places: [{ kind: "option", name: "reporter-out" }] },
			)
		}

		return { reporter: null, junit: (out as string) ?? "junit.xml" }
	}

	// Each of the two writes something else instead of the list of tests.
	for (let other of ["json", "mutate"]) {
		if (values[other] === true) {
			throw contradiction(command, [other, "reporter"])
		}
	}

	return { reporter, junit: null }
}

// One run has no earlier result to compare with. `watch` has no `--watch`, since it
// always stays up.
function readNotify(
	{ notify, watch }: { notify?: unknown; watch?: unknown },
	command: CommandSpec,
): boolean {
	if (notify === true && watch !== true && command.name !== "watch") {
		throw new UsageError(
			"--notify needs --watch, since one run alone has no change to report.",
			command,
			"Try --watch --notify.",
			{
				places: [{ kind: "option", name: "notify" }],
				correction: {
					words: ["--watch", "--notify"],
					over: "argument",
				},
			},
		)
	}

	return notify === true
}

// On its own there is no name to be exact about.
function readExact(
	{ exact, filter }: { exact?: unknown; filter?: unknown },
	command: CommandSpec,
): boolean {
	if (exact === true && filter === undefined) {
		throw new UsageError(
			"--exact needs --filter, since it says how the filter names a test.",
			command,
			'Try --exact --filter "suite/name".',
			{ places: [{ kind: "option", name: "exact" }] },
		)
	}

	return exact === true
}

function readJobs(
	raw: string | undefined,
	command: CommandSpec,
): number | undefined {
	if (raw === undefined) {
		return undefined
	}

	let value = Number(raw)

	if (!Number.isInteger(value) || value < 1) {
		throw new UsageError(
			`--jobs expects a whole number of at least 1, but got "${raw}".`,
			command,
			null,
			{ places: [{ kind: "value", name: "jobs", text: raw }] },
		)
	}

	return value
}

// A tag in the source is lower-case and not empty, so `--tag` refuses any other
// spelling rather than silently selecting nothing.
function readTags(
	raw: Array<string> | undefined,
	option: "tag" | "skip-tag",
	command: CommandSpec,
): Array<string> {
	let names = raw ?? []

	for (let name of names) {
		let places: Array<Place> = [{ kind: "value", name: option, text: name }]

		if (name === "") {
			throw new UsageError(`--${option} expects a tag.`, command, null, {
				places,
			})
		}

		if (name !== name.toLowerCase()) {
			throw new UsageError(
				`--${option} expects a lower-case tag, but got "${name}".`,
				command,
				`Did you mean "${name.toLowerCase()}"?`,
				{ places, correction: { words: [name.toLowerCase()] } },
			)
		}
	}

	return names
}

// How many cases a property test runs, read as text because `parseArgs` has no
// numeric Options. A malformed count is refused.
function readCases(
	raw: string | undefined,
	command: CommandSpec,
): number | null {
	if (raw === undefined) {
		return null
	}

	let count = Number(raw)

	if (!Number.isSafeInteger(count) || count < 1) {
		throw new UsageError(
			`--cases expects a whole number of at least 1, but got "${raw}".`,
			command,
			"Try --cases 100.",
			{ places: [{ kind: "value", name: "cases", text: raw }] },
		)
	}

	return count
}

// Read like `--cases`. A limit of zero would judge nothing.
function readMutationLimit(
	raw: string | undefined,
	command: CommandSpec,
): number | null {
	if (raw === undefined) {
		return null
	}

	let count = Number(raw)

	if (!Number.isSafeInteger(count) || count < 1) {
		throw new UsageError(
			`--mutation-limit expects a whole number of at least 1, but got "${raw}".`,
			command,
			"Try --mutation-limit 50.",
			{ places: [{ kind: "value", name: "mutation-limit", text: raw }] },
		)
	}

	return count
}

// Refuses a misspelt format name. A directory with no format is refused later,
// by `resolveProjectOptions`, since a project file may name the format.
function readCoverageReport(
	raw: string | undefined,
	command: CommandSpec,
): CoverageReportFormat | null {
	if (raw === undefined) {
		return null
	}

	if (!isCoverageReportFormat(raw)) {
		throw refusedValue(
			`There is no coverage report format called "${raw}".`,
			command,
			{ name: "coverage-report", text: raw },
			coverageReportFormats,
			`Try ${coverageReportFormats.join(" or ")}.`,
		)
	}

	return raw
}

function readStage(raw: string | undefined, command: CommandSpec): DumpStage {
	if (raw === undefined) {
		return "javascript"
	}

	let stage = dumpStages.find((name) => name === raw)

	if (stage === undefined) {
		throw refusedValue(
			`There is no stage called "${raw}".`,
			command,
			{ name: "stage", text: raw },
			dumpStages,
			`Try ${listed(dumpStages)}.`,
		)
	}

	return stage
}

// Checked here, since the Optimiser would silently ignore a misspelt pass. The
// message lists every valid name.
function readDisabledPasses(
	raw: Array<string> | undefined,
	command: CommandSpec,
): Array<string> {
	let names = raw ?? []

	for (let name of names) {
		if (isOptimiserPassName(name)) {
			continue
		}

		throw refusedValue(
			`There is no optimisation pass named "${name}".`,
			command,
			{ name: "without-optimisation", text: name },
			optimiserPassNames,
			`The passes are: ${optimiserPassNames.join(", ")}.`,
		)
	}

	return names
}

// The flags `--mutate` refuses, each with the reason it prints.
const REFUSED_BY_MUTATE: Array<[string, string]> = [
	[
		"watch",
		"a mutation run compiles the project once per mutant, which is not what a save should start",
	],
	[
		"bench",
		"a benchmark measures a machine, and a mutant is not slower or faster — it is wrong",
	],
	...["coverage", "coverage-report"].map((name): [string, string] => [
		name,
		"a mutation run already compiles with the counters in, and what it reports is what the tests would CATCH rather than what they reached",
	]),
	[
		"update",
		"a mutant that changes a snapshot would be RECORDED, and the run would rewrite the project it was asked about",
	],
]

// The same for `--list`. Each of them asks for something that only a run has.
const REFUSED_BY_LIST: Array<[string, string]> = [
	["watch", "a list is printed once, and a session stays up"],
	["mutate", "a mutation run judges the tests, and a list runs none"],
	...["coverage", "coverage-report", "coverage-out"].map(
		(name): [string, string] => [
			name,
			"a list runs nothing, so nothing is reached",
		],
	),
	["update", "a list runs nothing, so there is nothing to record"],
	...["reporter", "reporter-out"].map((name): [string, string] => [
		name,
		"a reporter shows how tests ended, and a list runs none",
	]),
]

function refuseContradictions(
	values: Record<string, unknown>,
	command: CommandSpec,
): void {
	if (values.list === true) {
		for (let [name, reason] of REFUSED_BY_LIST) {
			if (values[name] !== undefined) {
				throw contradiction(command, ["list", name], reason)
			}
		}
	}

	if (values.mutate === true) {
		for (let [name, reason] of REFUSED_BY_MUTATE) {
			if (values[name] !== undefined) {
				throw contradiction(command, ["mutate", name], reason)
			}
		}
	}

	if (values.contracts === true && values["no-contracts"] === true) {
		throw contradiction(command, ["contracts", "no-contracts"])
	}
}

// The longer form wins where both are given.
function readHelp(names: Array<string>): HelpForm | null {
	return names.includes("--help")
		? "full"
		: names.includes("-h")
			? "short"
			: null
}

// A passthrough Command's arguments belong to its delegate, so they are not read.
// Only `--help` is answered from esc's own Command table, so `essence lsp --help`
// starts no Server.
function parsePassthrough(
	argv: Array<string>,
	command: CommandSpec,
): Invocation {
	let rawArguments = argv.slice(1)
	return {
		command,
		commandWasExplicit: true,
		options: { ...emptyOptions, help: readHelp(rawArguments) },
		files: [],
		programArguments: [],
		rawArguments,
	}
}

// With tokens, since only they tell `-h` from `--help`.
function readTokens(args: Array<string>, command: CommandSpec) {
	return parseArgs({
		args,
		options: toParseArgsOptions(optionsFor(command)),
		allowPositionals: true,
		strict: true,
		tokens: true,
	})
}

export function parseArguments(
	argv: Array<string>,
	programName: string = DEFAULT_PROGRAM_NAME,
): Invocation {
	let leading = argv[0] === undefined ? undefined : findCommand(argv[0])

	if (leading !== undefined && leading.passthrough === true) {
		return parsePassthrough(argv, leading)
	}

	let { own, program } = splitProgramArguments(argv)
	let { command, explicit, rest } = resolveCommand(own)
	let parsed: ReturnType<typeof readTokens>

	try {
		parsed = readTokens(rest, command)
	} catch {
		throw describeParseError(rest, explicit ? 1 : 0, command, programName)
	}

	let values = parsed.values as Record<
		string,
		string | boolean | Array<string> | undefined
	>

	let takesFiles = command.acceptsFilesAfterSeparator === true

	if (
		program.length > 0 &&
		!takesFiles &&
		command.acceptsProgramArguments !== true
	) {
		throw new UsageError(
			`${programName} ${command.name} does not pass arguments to a program.`,
			command,
			`Only ${programName} run forwards arguments after --.`,
			{ places: [{ kind: "separator" }] },
		)
	}

	refuseContradictions(values, command)

	return {
		command,
		commandWasExplicit: explicit,
		options: {
			help: readHelp(
				parsed.tokens.flatMap((token) =>
					token.kind === "option" ? [token.rawName] : [],
				),
			),
			version: values.version === true,
			verbose: values.verbose === true,
			quiet: values.quiet === true,
			json: values.json === true,
			color: readColor(values.color as string | undefined, command),
			diagnostics: readDiagnosticFormat(values, command),
			noPager: values["no-pager"] === true,
			out: values.out as string | undefined,
			watch: values.watch === true,
			execute: values.execute === true,
			clear: values.clear === true,
			notify: readNotify(values, command),
			sourcemap: values.sourcemap === true,
			noSourcemap: values["no-sourcemap"] === true,
			minify: values.minify === true,
			noMinify: values["no-minify"] === true,
			embed: values.embed === true,
			noEmbed: values["no-embed"] === true,
			tests: values.tests === true,
			noOptimise: values["no-optimise"] === true,
			denyWarnings: values["deny-warnings"] === true,
			withoutOptimisation: readDisabledPasses(
				values["without-optimisation"] as Array<string> | undefined,
				command,
			),
			jobs: readJobs(values.jobs as string | undefined, command),
			filter: values.filter as string | undefined,
			exact: readExact(values, command),
			list: values.list === true,
			tag: readTags(
				values.tag as Array<string> | undefined,
				"tag",
				command,
			),
			skipTag: readTags(
				values["skip-tag"] as Array<string> | undefined,
				"skip-tag",
				command,
			),
			...readReporter(values, command),
			// Naming a report format asks for coverage.
			coverage:
				values.coverage === true ||
				values["coverage-report"] !== undefined,
			coverageReport: readCoverageReport(
				values["coverage-report"] as string | undefined,
				command,
			),
			coverageOut: values["coverage-out"] as string | undefined,
			mutate: values.mutate === true,
			mutationLimit: readMutationLimit(
				values["mutation-limit"] as string | undefined,
				command,
			),
			strict: values.strict === true,
			bench: values.bench === true,
			contracts: values.contracts === true,
			noContracts: values["no-contracts"] === true,
			update: values.update === true,
			seed: values.seed as string | undefined,
			cases: readCases(values.cases as string | undefined, command),
			stage: readStage(values.stage as string | undefined, command),
			check: values.check === true,
			diff: values.diff === true,
			stdin: values.stdin === true,
			stdinFilepath: values["stdin-filepath"] as string | undefined,
		},
		files: [
			...parsed.positionals.map((positional) => String(positional)),
			...(takesFiles ? program : []),
		],
		programArguments: takesFiles ? [] : program,
		rawArguments: [],
	}
}
