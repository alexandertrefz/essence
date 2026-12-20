// Commands and their Options are described once, here. The `parseArgs` setup,
// the help screens, the suggestions and the usage lines all derive from it. A
// passthrough Command's Options are documented here but parsed by its delegate.

// Stands for the name the binary was invoked as, `essence` or `esc`, in every
// spec string. The help renderer substitutes it.
export const PROGRAM = "{program}"

// The name to render when a caller names none. Both executables in `bin/` name
// themselves, so only an in-process caller such as a spec reaches this.
export const DEFAULT_PROGRAM_NAME = "esc"

// The project file's name for the Help. This table imports nothing, and a spec
// checks it against the Compiler's `PROJECT_FILE_NAME`.
export const PROJECT_FILE = "essence.json"

export function withProgramName(text: string, programName: string): string {
	return text.replaceAll(PROGRAM, programName)
}

type OptionType = "string" | "boolean"

// The groups of a command's options, in the order the help shows them.
export const optionGroups = [
	"Select",
	"Output",
	"Run",
	"Report",
	"Extras",
	"Compile",
] as const

export type OptionGroup = (typeof optionGroups)[number]

export type OptionSpec = {
	name: string
	short?: string
	type: OptionType
	multiple?: boolean
	// What stands for the value in the help. A shell completes `a|b` as those words,
	// `path` and `file` as files, and `directory` as folders.
	placeholder?: string
	// What a shell offers for the value where the placeholder does not say it.
	completes?: "tests" | "tags" | "passes" | ReadonlyArray<string>
	summary: string
	details?: string
	defaultDescription?: string
	group?: OptionGroup
	// Whether `-h` only names the option, so that its screen stays short. The
	// manual says as much about it as about any other.
	rare?: boolean
	hidden?: boolean
}

export type Example = {
	command: string
	description: string
}

// The groups of the overview, in its order. Within one, the commands keep the
// order of the table.
export const commandGroups = [
	"Build",
	"Test",
	"Project",
	"Setup",
	"Editors",
] as const

export type CommandGroup = (typeof commandGroups)[number]

export type CommandSpec = {
	name: string
	aliases: Array<string>
	group: CommandGroup
	// Whether the `-h` of the overview only names the command, so that it fits one
	// screen. `help` shows it like any other.
	rare?: boolean
	summary: string
	description: Array<string>
	usage: Array<string>
	options: Array<OptionSpec>
	// The words it takes where others take files, by what is typed before them.
	words?: Array<{
		after: Array<string>
		choices: ReadonlyArray<string>
		multiple?: true
	}>
	// What a shell completes its arguments as, where they are not `words`.
	takes?: { kind: "sources" | "codes" | "commands"; many?: true }
	examples: Array<Example>
	acceptsProgramArguments?: boolean
	// Whether what follows `--` names files, so that one may start with `-`.
	acceptsFilesAfterSeparator?: true
	// A passthrough Command hands every argument after its name to another tool. Its
	// Options are documented for `help` but never parsed here, and the global
	// Options do not apply.
	passthrough?: true
}

export const globalOptions: Array<OptionSpec> = [
	{
		name: "help",
		short: "h",
		type: "boolean",
		summary: "Show help for a command and exit",
		details:
			"-h prints one screen: how to call the command, and its options. " +
			`--help prints the manual, as \`${PROGRAM} help <command>\` does.`,
	},
	{
		name: "version",
		short: "v",
		type: "boolean",
		summary: "Print the compiler version and exit",
	},
	{
		name: "verbose",
		type: "boolean",
		summary: "Include per-stage timings and resolved paths",
	},
	{
		name: "quiet",
		short: "q",
		type: "boolean",
		summary: "Print only Diagnostics — no report, no progress",
	},
	{
		name: "json",
		type: "boolean",
		summary: "Emit a machine-readable report on stdout",
		details:
			"Diagnostics, timings and output sizes are written to stdout as a " +
			"single JSON document, and nothing else is. Intended for editors, " +
			"CI checks and scripts. A program run or --execute starts still " +
			"runs, with its own output routed to stderr so the document stays " +
			"alone on stdout.",
	},
	{
		name: "color",
		type: "string",
		placeholder: "auto|always|never",
		summary: "When to colour the output",
		details:
			"`auto` colours it when stderr is a terminal, and honours NO_COLOR " +
			"and FORCE_COLOR. `always` and `never` override both.",
		defaultDescription: "auto",
	},
	{
		name: "diagnostics",
		type: "string",
		placeholder: "full|short|github",
		summary: "How to write Errors and warnings",
		details:
			"`full` shows the source under each one. `short` writes one line each, " +
			"as path:line:column: error[code]: message, for an editor or grep. " +
			"`github` writes the full reports in folded groups, and annotations " +
			"for the pull request. All of them go to stderr.",
		defaultDescription: "github on GitHub Actions, and full otherwise",
	},
	{
		name: "no-pager",
		type: "boolean",
		summary: "Print long text straight to the terminal",
		details:
			"Text taller than the screen opens in a pager otherwise: the one " +
			"ESSENCE_PAGER or PAGER names, or less. Setting the variable to " +
			"nothing turns paging off for every run.",
	},
]

const outputOption: OptionSpec = {
	name: "out",
	short: "o",
	type: "string",
	group: "Output",
	placeholder: "path",
	summary: "Where to write the compiled JavaScript",
	details:
		"With a single input this is the output file. With several inputs it " +
		"is a directory, and each source keeps its own name. Missing parent " +
		"directories are created. A project may name a directory once as " +
		`"build.out" in its ${PROJECT_FILE} instead.`,
	defaultDescription: "next to each source file",
}

const sourcemapOption: OptionSpec = {
	name: "sourcemap",
	type: "boolean",
	group: "Output",
	summary: "Emit a source map next to the output",
}

// `--no-sourcemap`, `--no-minify` and `--no-embed` override the settings
// `build.sourcemap`, `build.minify` and `build.embed` for one run. A flag beats
// the setting either way, and both twins at once are refused.
const noSourcemapOption: OptionSpec = {
	name: "no-sourcemap",
	type: "boolean",
	group: "Output",
	summary: "Emit no source map, whatever the project configured",
}

const minifyOption: OptionSpec = {
	name: "minify",
	type: "boolean",
	group: "Output",
	summary: "Minify the emitted JavaScript",
}

const noMinifyOption: OptionSpec = {
	name: "no-minify",
	type: "boolean",
	group: "Output",
	summary: "Emit unminified JavaScript, whatever the project configured",
}

// A build drops the `tests` block. This flag keeps it, for the debugger: the
// adapter spawns this command to get a bundle holding the test it steps through.
const testsOption: OptionSpec = {
	name: "tests",
	type: "boolean",
	group: "Output",
	rare: true,
	summary: "Compile the tests section into the bundle",
	details:
		"The bundle exports its test registry as `$tests` and runs nothing on " +
		"its own — `{program} test` is what runs a project's tests. What needs " +
		"this is a debugger, which has to load a bundle holding the test it is " +
		"stepping through.",
}

// Optimisation is on for every build, and these turn it down, so a misbehaving
// Program can be run without the Optimiser or without one pass.
const noOptimiseOption: OptionSpec = {
	name: "no-optimise",
	type: "boolean",
	group: "Compile",
	summary: "Turn every optimisation pass off",
	details:
		"Every pass is on by default. This turns the whole phase off, for the " +
		"user Program and the standard library alike — the shape to compare " +
		"against when an optimised build misbehaves.",
}

// `watch` and `test --watch` each say what they notify about.
const notifyOption = {
	name: "notify",
	type: "boolean",
	group: "Run",
	details:
		"A run that repeats the last result never notifies, and neither " +
		"does the first one. iTerm2, WezTerm, Ghostty, foot and " +
		"rxvt-unicode show a notification; any other terminal rings its bell.",
} as const satisfies Omit<OptionSpec, "summary">

// A run that refuses a Program over any warning, as CI asks. The project
// file says the same with `diagnostics.denyWarnings`.
const denyWarningsOption: OptionSpec = {
	name: "deny-warnings",
	type: "boolean",
	group: "Compile",
	summary: "Count every warning as an Error",
	details:
		"A Program with a warning is then refused: nothing is written and " +
		"the exit code is non-zero. The project file's " +
		"`diagnostics.severity` still turns a warning off, which this " +
		"leaves out. An essence.json can say it for every run with " +
		"`diagnostics.denyWarnings`.",
}

const withoutOptimisationOption: OptionSpec = {
	name: "without-optimisation",
	type: "string",
	group: "Compile",
	rare: true,
	multiple: true,
	placeholder: "pass",
	completes: "passes",
	summary: "Turn one optimisation pass off, by name",
	details:
		"Repeatable, and the name is the one the pass is documented under at " +
		"https://essencelang.org/docs/reference/optimisations. Every other " +
		"pass keeps running: no pass depends on another, so any set of them " +
		"emits a correct Program, and turning one off is how a suspect is named.",
}

// Builds a Module for a JavaScript host to import, with a Descriptor saying how
// to marshal its values. Not on `run`, which executes what it builds.
const embedOption: OptionSpec = {
	name: "embed",
	type: "boolean",
	group: "Output",
	summary: "Build a bundle JavaScript can load and call",
	details:
		"The bundle exports the runtime's own Type key and value constructors " +
		"beside the Module, and a <name>.descriptor.json is written next to " +
		"it — the boundary between Essence and JavaScript, written down at " +
		"build time. loadPrebuilt from @essence-lang/client reads the pair and " +
		"answers with the Module as JavaScript, with no compiler in reach. " +
		"Without this the output is a program, and a host importing it gets " +
		"Essence's own values.",
}

const noEmbedOption: OptionSpec = {
	name: "no-embed",
	type: "boolean",
	group: "Output",
	summary: "Build a program to run, whatever the project configured",
}

const jobsOption: OptionSpec = {
	name: "jobs",
	short: "j",
	type: "string",
	group: "Compile",
	placeholder: "count",
	summary: "How many files to compile in parallel",
	details:
		"Compilation of several files is spread across worker threads. Set to " +
		"1 to compile everything on the main thread, which makes stack traces " +
		"from Compiler crashes easier to read.",
	defaultDescription: "one per available CPU core, up to 4",
}

// The shells that `completions` writes a script for.
export const shells = ["zsh", "bash", "fish"] as const

export type Shell = (typeof shells)[number]

// What `essence dump` can print, in pipeline order. A spec checks it against the
// Compiler's `compileStages`.
export const dumpStages = [
	"parsed",
	"typed",
	"simplified",
	"optimised",
	"javascript",
] as const

export type DumpStage = (typeof dumpStages)[number]

const stageOption: OptionSpec = {
	name: "stage",
	type: "string",
	group: "Output",
	placeholder: "name",
	completes: dumpStages,
	summary: "The stage to print",
	details:
		"`parsed` is the syntax tree, `typed` is the tree with every Type " +
		"inferred, `simplified` and `optimised` are the trees the JavaScript is " +
		"written from, before and after optimisation, and `javascript` is the " +
		"entry module's own code, before the runtime is bundled with it.",
	defaultDescription: "javascript",
}

// What `essence cache clean` can be told to empty. The crash reports stay otherwise,
// since nothing can make them again.
export const cacheNames = [
	"cli",
	"compiler",
	"results",
	"client",
	"crashes",
] as const

export type CacheName = (typeof cacheNames)[number]

export const commands: Array<CommandSpec> = [
	{
		name: "build",
		aliases: ["b"],
		group: "Build",
		takes: { kind: "sources", many: true },
		summary: "Compile Essence sources to JavaScript",
		description: [
			"Runs the full Compiler pipeline over every given source file and " +
				"writes the resulting JavaScript. The output is a self-contained " +
				"ES module: the parts of the Essence runtime a program actually " +
				"uses are bundled into it, so it can be executed by Bun or Node, " +
				"or loaded in a browser, without further installation.",
			"Every Module a source imports is compiled with it and bundled into " +
				"the same file, and its Diagnostics are reported under its own " +
				"name. A dependency named on the command line as well is " +
				"compiled once and gets an output of its own.",
			"Every stage that reads the source runs, whatever the one before " +
				"it found, so one report holds every mistake in the file. " +
				"Nothing is built out of a Program that has an Error in it. " +
				"Warnings never stop a build.",
			"A project that always builds the same way writes it down once " +
				`instead, in the ${PROJECT_FILE} at its root — "out", ` +
				'"sourcemap", "minify", "embed", "optimise" and ' +
				'"withoutOptimisations", under "build":',
			'    { "build": { "out": "dist", "sourcemap": true } }',
			"A flag wins over the setting, and --no-sourcemap, --no-minify and " +
				"--no-embed are how one run says no to one of them. " +
				`\`${PROGRAM} init\` writes the file to start from.`,
		],
		usage: [
			`${PROGRAM} build <file...> [options]`,
			`${PROGRAM} <file...> [options]`,
		],
		options: [
			outputOption,
			{
				name: "watch",
				short: "w",
				type: "boolean",
				group: "Run",
				summary: "Rebuild whenever a source file changes",
			},
			{
				name: "execute",
				short: "e",
				type: "boolean",
				group: "Run",
				summary: "Execute the output once the build succeeds",
			},
			sourcemapOption,
			noSourcemapOption,
			minifyOption,
			noMinifyOption,
			embedOption,
			noEmbedOption,
			testsOption,
			noOptimiseOption,
			withoutOptimisationOption,
			denyWarningsOption,
			jobsOption,
		],
		examples: [
			{
				command: `${PROGRAM} HelloWorld.es`,
				description: "Compile one file to HelloWorld.js beside it",
			},
			{
				command: `${PROGRAM} build src/*.es -o dist/`,
				description: "Compile several files into a directory",
			},
			{
				command: `${PROGRAM} build App.es -o build/app.js --minify`,
				description: "Compile to an explicit path, minified",
			},
			{
				command: `${PROGRAM} build App.es -o dist/app.js --embed`,
				description: "Build a bundle JavaScript can load and call",
			},
		],
	},
	{
		name: "run",
		aliases: [],
		group: "Build",
		takes: { kind: "sources" },
		summary: "Compile a source file and execute it immediately",
		description: [
			"Compiles a single source file and runs it, without leaving a " +
				"JavaScript file beside it — the output goes to the bundle " +
				"cache, where the next run of the unchanged file reuses it. " +
				"Pass --out to keep the compiled file at a path of your own.",
			"The program's output is streamed through as it is produced, and " +
				`${PROGRAM} exits with the program's own exit code. Stdout ` +
				`carries only that output: what ${PROGRAM} says about the run ` +
				"goes to stderr. Arguments " +
				"after a bare -- are handed to the program rather than read by " +
				`${PROGRAM}.`,
			`What the project's ${PROJECT_FILE} says under "build" holds here ` +
				'too — a project that names an "out" keeps the compiled file ' +
				"there rather than in the cache — and every flag wins over the " +
				"setting it mirrors.",
		],
		usage: [`${PROGRAM} run <file> [options] [-- <program arguments...>]`],
		options: [
			{
				...outputOption,
				summary: "Keep the compiled JavaScript at this path",
				details:
					"Without this the compiled file is scratch work: it is " +
					"written to the bundle cache, leaving the source tree " +
					"untouched.",
				defaultDescription: "the bundle cache",
			},
			sourcemapOption,
			noSourcemapOption,
			minifyOption,
			noMinifyOption,
			noOptimiseOption,
			withoutOptimisationOption,
			denyWarningsOption,
		],
		examples: [
			{
				command: `${PROGRAM} run HelloWorld.es`,
				description: "Compile and execute in one step",
			},
			{
				command: `${PROGRAM} run App.es -- --port 8080`,
				description: "Forward arguments to the compiled program",
			},
		],
		acceptsProgramArguments: true,
	},
	{
		name: "check",
		aliases: [],
		group: "Build",
		takes: { kind: "sources", many: true },
		summary: "Type-check sources without writing any output",
		description: [
			"Runs the Parser, Enricher and Validator and reports every " +
				"Diagnostic they find, then stops — no JavaScript is generated " +
				"and nothing is written to disk.",
			"This is the fastest way to find out whether a Program is valid, " +
				"and the form intended for editors, pre-commit hooks and CI. " +
				"Combined with --json it produces a Diagnostic list that can be " +
				"consumed by other tools, each Diagnostic under the file it was " +
				"written in.",
			`Every Diagnostic names its code, and \`${PROGRAM} explain\` prints ` +
				"what a code means and how to fix it.",
			"Every Module a source imports is checked with it. A file given " +
				"twice over — named on the command line and imported by another " +
				"file that was — is checked once and reported once.",
			"The `tests { … }` block is checked too, which no build does: a " +
				"build drops the section, and the one command a project runs " +
				"to be told whether it is correct would otherwise say nothing " +
				"about a third of the file.",
		],
		usage: [`${PROGRAM} check <file...> [options]`],
		options: [jobsOption, denyWarningsOption],
		examples: [
			{
				command: `${PROGRAM} check src/*.es`,
				description: "Type-check a whole directory of sources",
			},
			{
				command: `${PROGRAM} check src/*.es --json`,
				description: "Produce Diagnostics for another tool to read",
			},
		],
	},
	{
		name: "explain",
		aliases: [],
		group: "Build",
		takes: { kind: "codes" },
		summary: "Explain the code of a Diagnostic",
		description: [
			"Prints the entry for a code: what it means, a report that shows " +
				"it, the fix, and the pages that teach the construct behind " +
				"it. Every report names its code, such as missing-return.",
			"The entries are those of the website, and they come with " +
				`${PROGRAM}, so they describe the version that is installed ` +
				"and need no network.",
			"With --json, the entry is written as Markdown in a JSON " +
				"document, beside its code and its address.",
		],
		usage: [`${PROGRAM} explain <code>`],
		options: [],
		examples: [
			{
				command: `${PROGRAM} explain missing-return`,
				description: "Read the entry for one code",
			},
		],
	},
	{
		name: "watch",
		aliases: ["w"],
		group: "Build",
		takes: { kind: "sources", many: true },
		summary: "Recompile automatically whenever a source changes",
		description: [
			"Compiles the given sources, then stays running and recompiles " +
				"each one as it is saved. Rebuilds reuse warm worker threads, so " +
				"they are noticeably faster than repeated one-shot builds.",
			"Every Module the sources import is watched as well, and saving one " +
				"rebuilds the sources that import it rather than the Module " +
				"itself.",
			"While watching, press `r` to force a rebuild, `c` to clear the " +
				"screen and `q` — or `Ctrl+C` — to quit.",
			"With --execute, stdout carries only the program's output: what " +
				`${PROGRAM} says about the builds goes to stderr.`,
			`Everything the project's ${PROJECT_FILE} says under "build" holds ` +
				"here as it does for a one-shot build, and every flag wins over " +
				"the setting it mirrors.",
		],
		usage: [
			`${PROGRAM} watch <file...> [options]`,
			`${PROGRAM} build <file...> --watch`,
		],
		options: [
			outputOption,
			{
				name: "execute",
				short: "e",
				type: "boolean",
				group: "Run",
				summary: "Execute the output once a rebuild succeeds",
			},
			{
				name: "clear",
				type: "boolean",
				group: "Run",
				summary: "Clear the screen before each rebuild",
			},
			{
				...notifyOption,
				summary: "Notify when the build breaks or works again",
			},
			sourcemapOption,
			noSourcemapOption,
			minifyOption,
			noMinifyOption,
			embedOption,
			noEmbedOption,
			noOptimiseOption,
			withoutOptimisationOption,
			denyWarningsOption,
			jobsOption,
		],
		examples: [
			{
				command: `${PROGRAM} watch App.es`,
				description: "Rebuild App.js on every save",
			},
			{
				command: `${PROGRAM} watch App.es --execute --clear`,
				description: "Rebuild, clear, and re-run on every save",
			},
		],
	},
	{
		name: "dump",
		aliases: [],
		group: "Build",
		takes: { kind: "sources" },
		summary: "Print what one Compiler stage makes of a source",
		description: [
			"Compiles one source in this process and prints one stage's " +
				"output to stdout. A tree is printed as JSON, with each Type " +
				"spelled as it would be written and each position as " +
				"line:column-line:column.",
			"This is for finding the stage that miscompiles a Program. Dump " +
				"the stages in order and read where the output stops matching " +
				"the source. To find an optimisation pass, compare the " +
				"javascript stage with and without --without-optimisation.",
			"Diagnostics go to stderr. The parsed and typed stages are " +
				"printed even when the Program has errors, since a recovered " +
				"tree is often what needs reading. The later stages need a " +
				"Program without errors.",
		],
		usage: [`${PROGRAM} dump <file> [--stage <name>] [options]`],
		options: [
			stageOption,
			noOptimiseOption,
			{ ...withoutOptimisationOption, rare: false },
		],
		examples: [
			{
				command: `${PROGRAM} dump app.es --stage typed`,
				description: "Print the tree with every Type inferred",
			},
			{
				command: `${PROGRAM} dump app.es --without-optimisation inline-loops`,
				description: "Print the JavaScript with one pass turned off",
			},
		],
	},
	{
		name: "test",
		aliases: ["t"],
		group: "Test",
		takes: { kind: "sources", many: true },
		summary: "Compile the tests and run them",
		description: [
			"Compiles every module that writes a `tests { … }` section — and " +
				"every `*.tests.es` file — with the tests enriched, then runs " +
				"them in this process and reports what held. Without " +
				"arguments every Essence source under the PROJECT is " +
				`searched — the directory holding its ${PROJECT_FILE}, or the ` +
				"working directory where no project file governs — skipping " +
				".git, node_modules, dist, build and .claude, so that the same " +
				"command run in a nested directory runs the same tests. With " +
				"arguments only those files, or every source under a directory " +
				"named as one, read against the working directory.",
			"A failed assertion is reported as an ordinary Essence Diagnostic " +
				"— the asserted Expression underlined, and the value of every " +
				"sub-expression the Compiler recorded shown at the span it was " +
				"written at. Whatever a failing test printed is shown with it " +
				"rather than interleaved with the report.",
			"Selection happens here rather than in the source: --filter " +
				"matches a substring of a test's suites and name joined by /, " +
				"--tag runs only the tests carrying one of the given tags and " +
				"--skip-tag leaves them out. --skip-tag wins over --tag. A " +
				"project may skip tags by default by writing them in the " +
				`${PROJECT_FILE} at its root, which \`${PROGRAM} init\` writes to ` +
				"start from:",
			'    { "test": { "skipTags": ["slow"] } }',
			"A tag that list leaves out still runs when --tag asks for it by " +
				"name, which is how a nightly job runs what a working day " +
				"skips.",
			"The directories a walk stays out of are written in the same " +
				"file — a corpus of deliberately broken sources, an example a " +
				"book quotes, a vendored copy — relative to the " +
				`${PROJECT_FILE} that names them:`,
			'    { "exclude": ["fixtures/broken"] }',
			'It sits outside "test" because it is not a statement about ' +
				"testing: it says which directories are not this project's " +
				"sources, and the editor reads the same list to decide what " +
				"its Problems panel speaks for.",
			"It narrows the WALK and nothing else: a file named on the " +
				"command line was asked about by name and is still compiled " +
				"and still reported.",
			"--watch stays up and re-runs on every save. Only the tests a " +
				"change reached run again — the entries whose module graph " +
				"holds the file that changed — and the report is cleared and " +
				"reprinted whole, so what is on screen is the state of the " +
				"project rather than a log. Press `t` to filter by the name of " +
				"a test, as --filter does, `p` by the path of a file, and " +
				"`Escape` to see everything again. `f` re-runs the tests that " +
				"failed, `u` records the snapshots that differ, `r` re-runs " +
				"everything, `c` clears and `q` — or `Ctrl+C` — quits.",
			"--json writes the event stream instead of the report: one JSON " +
				"object per line on stdout and nothing else, the same stream " +
				"the editor's live session reads. Diagnostics stay on stderr. " +
				"Under --watch the stream carries on, one run-start … run-end " +
				"per re-run.",
			"--bench measures the benchmarks as well. A benchmark is timed " +
				"rather than judged, which takes hundreds of runs of its body " +
				"— so it is left out of an ordinary run and counted as " +
				"deselected. The first measurement is recorded as a baseline " +
				"in __benchmarks__ beside the source; later runs compare " +
				"against it, and one a quarter slower FAILS. Accept a new " +
				"time with `--bench --update`. A table under the report shows " +
				"each time beside its baseline, with a bar on a log scale. " +
				"Where several suites of a file hold a benchmark of one " +
				"name, it also says which suite is faster, and by how much.",
			"--contracts tests what the declarations themselves promise: one " +
				"generated goal per Namespace Method, calling it with values " +
				"drawn from the declared Types and expecting the answer to " +
				"hold every conjunct of the return Type's refinement. A " +
				"project may ask for them by default in the same file:",
			'    { "test": { "contracts": true } }',
			"--mutate answers the question coverage can not: coverage says a " +
				"line RAN, and mutation says a bug there would be CAUGHT. The " +
				"project is compiled once with counters in it and run once to " +
				"learn which tests reach which lines; then, for every site a " +
				"test reaches, the Compiler is asked to tell one deliberate " +
				"lie about the code and only the tests that reach it are run " +
				"again. A mutant nothing notices is named with the sentence " +
				"that says what was changed. The baseline is the run " +
				`that \`${PROGRAM} test\` makes — goals included, where they are ` +
				"asked for — and it has to be green and unfocused: a focus " +
				"silences most of the suite, which would report every site " +
				"the silenced tests cover as one no test reaches. " +
				"--mutation-limit caps how many are tried and --strict makes " +
				"a survivor exit non-zero.",
			"--coverage compiles the tests with counters in them and reports " +
				"what ran: lines and branches as percentages, Match arms as " +
				"taken out of total, every line, branch and arm nothing " +
				"reached named by the Method it stands in, and every Case of " +
				"a choice no test ever built. --coverage-report writes lcov or json " +
				"beside the table, into --coverage-out.",
			"The exit code is 0 when everything that ran passed, 1 when a test " +
				"failed, and 2 when a run nobody narrowed still holds a " +
				"`focused` test — so a focus left behind while iterating can " +
				"not land unnoticed. It is 3 when every test passed and a " +
				"--coverage run of the whole project is below " +
				"`test.coverage.minimum`.",
		],
		usage: [`${PROGRAM} test [file...] [options]`],
		options: [
			{
				name: "watch",
				short: "w",
				type: "boolean",
				group: "Run",
				summary: "Stay up and re-run the tests a change reaches",
				details:
					"Only the entries whose module graph holds the file that " +
					"changed are compiled and run again; everything else keeps " +
					"the result it had. A `focused` test left behind never " +
					"fails a watching run — it is how iterating works.",
			},
			{
				...notifyOption,
				rare: true,
				summary:
					"With --watch, notify when the tests fail or pass again",
				details: `It needs --watch. ${notifyOption.details}`,
			},
			{
				name: "filter",
				short: "f",
				type: "string",
				group: "Select",
				placeholder: "text",
				completes: "tests",
				summary: "Run only the tests whose name contains this",
				details:
					"Matched against the enclosing suites and the name joined " +
					'by /: `-f "totals/sums a column"` picks that test in the ' +
					"suite totals rather than every test of its name, and a " +
					"suite's name picks every test in it. The name is matched " +
					"as the report shows it and as the template it was written " +
					"as — so a row of a table test is selected by what fills " +
					"its holes, and a name with a hole in it is still selected " +
					"by the text around them. A benchmark's baseline heading, " +
					"given whole, picks the one entry it heads, a row of a " +
					"table included. A filter that names no test says so.",
			},
			{
				name: "exact",
				type: "boolean",
				group: "Select",
				rare: true,
				summary:
					"With --filter, run only the one test of that whole name",
				details:
					"The text is then a test's suites and name as the source " +
					"writes them, joined by /, and a row of a table test ends " +
					'in its number, counted from 0: "totals/sums a column/2". ' +
					"A / or a \\ inside a name has a \\ before it. Only the " +
					"files of the run count, not the ones they import. A " +
					"failed test prints such a command where its name alone " +
					"would run other tests too. It needs --filter.",
			},
			{
				name: "tag",
				type: "string",
				group: "Select",
				multiple: true,
				placeholder: "tag",
				completes: "tags",
				summary: "Run only the tests carrying this tag",
				details:
					"Repeatable, and repeats are a union: `--tag network --tag " +
					"slow` runs everything carrying either. A test's tags are " +
					"its own plus every enclosing suite's.",
			},
			{
				name: "skip-tag",
				type: "string",
				group: "Select",
				multiple: true,
				placeholder: "tag",
				completes: "tags",
				summary: "Leave out the tests carrying this tag",
				details:
					"Repeatable, and it wins over --tag. Tests left out are " +
					"counted rather than failed.",
			},
			{
				name: "list",
				type: "boolean",
				group: "Select",
				summary: "List the tests this would run, and run none",
				details:
					"Shows the tests that the same command would run, as the " +
					"tree of the report, with the text that --filter matched " +
					"underlined. The sources are type-checked and nothing of " +
					"the program runs. What a file needs is remembered, so " +
					"only changed files are checked again. A name that only " +
					"the running program can fill in is listed as one that " +
					"may match. The last line counts what was left out, and " +
					"why. --json writes a line for each test, with its file " +
					"and its position. It goes with every option that picks " +
					"tests, and with none that needs a run, such as --watch.",
			},
			{
				name: "reporter",
				type: "string",
				group: "Report",
				rare: true,
				placeholder: "tree|files|dots|junit",
				summary: "How to list the tests",
				details:
					"`tree` lists every test under its file and its suites. `files` " +
					"writes one line for each file, and the tree of every file " +
					"where a test failed. `dots` writes one character for each " +
					"test. Failed tests are reported in full under all of them. " +
					"`junit` lists the tests as without the option, and also " +
					"writes an XML file for the test tab of GitLab, Jenkins, " +
					"Buildkite or Azure.",
				defaultDescription:
					"dots in CI, files where the tree is taller than the screen, and tree otherwise",
			},
			{
				name: "reporter-out",
				type: "string",
				group: "Report",
				rare: true,
				placeholder: "file",
				summary: "Where --reporter junit writes",
				details:
					"Missing folders are made. The report of an earlier run is " +
					"removed when the run starts, so that one that ends early " +
					"leaves no old results.",
				defaultDescription: "junit.xml in the working directory",
			},
			{
				name: "bench",
				type: "boolean",
				group: "Extras",
				summary: "Measure the benchmarks as well",
				details:
					'Every `benchmark "…" { … }` is timed: its body is run in ' +
					"batches until one takes long enough to measure, several " +
					"batches are taken, and the middle one answers. The time " +
					"of a single run is compared against the baseline in " +
					"__benchmarks__ beside the source — a quarter slower fails " +
					"the test, a fifth faster passes and says so, and a " +
					"benchmark nothing has recorded records one and passes. A " +
					"baseline keeps the processor and the Bun version it was " +
					"measured with. One from elsewhere is marked in the table " +
					"and fails only what is over four times slower, since the " +
					"code is not all that differs. `--bench --update` records " +
					"it here.",
			},
			{
				name: "contracts",
				type: "boolean",
				group: "Extras",
				summary: "Test what a Namespace's declarations promise",
				details:
					"A checked refinement is a property, and a Method that " +
					"writes one in its return Type has already stated the " +
					"property its answer holds. This runs it: the receiver and " +
					"every Argument are generated from the declared Types, the " +
					"Method is called, and the answer is expected to hold each " +
					"conjunct the return Type promises. A Method that never " +
					"comes back fails its goal whatever it declared — a " +
					"signature is a promise to answer over the domain it " +
					"names. The goals are reported under a `contracts` suite " +
					"beside the tests the project wrote, and a Method nothing " +
					"could build a goal for is named once per Namespace.",
			},
			{
				name: "no-contracts",
				type: "boolean",
				group: "Extras",
				summary: "Run without goals whatever the project configured",
				details:
					"The way out of `test.contracts` for one run: a " +
					"project that always tests its declarations still gets a " +
					"plain run on demand — while a broken declaration is " +
					"repaired, or when only the written tests are the " +
					"question. The flag wins over the setting in both " +
					"directions, and saying both flags at once is refused.",
			},
			{
				name: "mutate",
				type: "boolean",
				group: "Extras",
				summary: "Report which deliberate bugs the tests catch",
				details:
					"Compiles the tests once, runs them once to learn which " +
					"tests reach which lines, and then compiles the project " +
					"again for every mutant — a comparison rotated a step, a " +
					"Case swapped for its sibling, an `if` turned inside out, " +
					"a literal nudged — running only the tests that reach the " +
					"site. A mutant no test notices is a SURVIVOR, and is " +
					"named with the sentence that says what was changed. The " +
					"run is information rather than a verdict and exits 0; " +
					"--strict makes a survivor a failure.",
			},
			{
				name: "mutation-limit",
				type: "string",
				group: "Extras",
				rare: true,
				placeholder: "count",
				summary: "How many mutants --mutate compiles at most",
				details:
					"Every covered site by default. A mutant costs a compile " +
					"and a run of the tests that reach it, so a large project " +
					"is worth narrowing — the sites are taken in file order, " +
					"so the same limit answers about the same mutants twice. " +
					"It caps what is JUDGED and nothing else: a site no test " +
					"reaches costs neither a compile nor a run, and is " +
					"reported whatever the limit. The report says where the " +
					"limit stopped and how many sites it left alone.",
			},
			{
				name: "strict",
				type: "boolean",
				group: "Extras",
				rare: true,
				summary: "Make a surviving mutant fail the run",
				details:
					"A mutation score is information, so --mutate exits 0 " +
					"whatever it found. This is what a CI job that holds a " +
					"project to its score asks for: a survivor exits 1, the " +
					"way a failing test does.",
			},
			{
				name: "coverage",
				type: "boolean",
				group: "Report",
				summary: "Report what the tests reached",
				details:
					"Compiles with an instrumentation pass on, so the run " +
					"counts every Statement, both sides of every branch, every " +
					"Match arm and every Choice Case a source constructs. " +
					"Because the language is exhaustive, an arm nothing took " +
					"and a Case nothing built are complete statements rather " +
					"than guesses — both are named in the report. A run of the " +
					"whole project also lists the source files that no test " +
					"reaches, at 0%: every file the walk finds, apart from " +
					"what `exclude` names. They are compiled and never run.",
			},
			{
				name: "coverage-report",
				type: "string",
				group: "Report",
				rare: true,
				placeholder: "lcov|json",
				summary: "Write the coverage as a file as well as a table",
				details:
					"`lcov` writes the tracefile every coverage viewer reads, " +
					"with Match arms written as branches. `json` writes the " +
					"Compiler's own vocabulary — the arms, the doorways and " +
					"the scope each point stands in — which lcov has no way of " +
					"saying. Implies --coverage. A project may name the format " +
					"once as `test.coverage.report` instead, which says how a " +
					"coverage run reports and never asks for one.",
			},
			{
				name: "coverage-out",
				type: "string",
				group: "Report",
				rare: true,
				placeholder: "directory",
				summary: "Where --coverage-report writes",
				details:
					"Defaults to what `test.coverage.out` names in " +
					`${PROJECT_FILE}, and to the folder \`coverage\` in ` +
					"the working directory where nothing does. The file is called " +
					"lcov.info or coverage.json after the format.",
			},
			{
				name: "update",
				type: "boolean",
				group: "Run",
				summary: "Record every snapshot this run produced",
				details:
					"An inline snapshot is written back into the " +
					"source through the formatter, and a stored one into the " +
					"file's `__snapshots__` companion. A snapshot nothing has " +
					"recorded is written whether this is asked for or not — " +
					"what it asks for is REPLACING one that differs, which is " +
					"otherwise the failure.",
			},
			{
				name: "seed",
				type: "string",
				group: "Run",
				rare: true,
				placeholder: "hex",
				summary: "Draw every property test's values from this seed",
				details:
					"A run makes one up and prints it beside a property that " +
					"failed, so the run that found a counterexample can be run " +
					"again exactly. Each test folds its own identity into the " +
					"seed, so replaying one test with --filter draws what the " +
					"whole run drew for it.",
			},
			{
				name: "cases",
				type: "string",
				group: "Run",
				rare: true,
				placeholder: "count",
				summary: "How many values each property test runs for",
				details:
					"100 by default, or what `test.cases` says in " +
					`${PROJECT_FILE}. A property that failed reports how many ` +
					"cases it took and the smallest value it could shrink the " +
					"failure to.",
			},
			// A test run compiles, so it can turn the Optimiser down too. Neither flag
			// touches `--coverage`, whose instrumentation pass still runs.
			{ ...noOptimiseOption, rare: true },
			withoutOptimisationOption,
			{ ...denyWarningsOption, rare: true },
			{ ...jobsOption, rare: true },
		],
		examples: [
			{
				command: `${PROGRAM} test`,
				description: "Run every test under the working directory",
			},
			{
				command: `${PROGRAM} test Standings.es`,
				description: "Run one file's tests",
			},
			{
				command: `${PROGRAM} test -f leader`,
				description: "Run the tests whose name mentions the leader",
			},
			{
				command: `${PROGRAM} test --list -f leader`,
				description: "See which tests that picks, without a run",
			},
			{
				command: `${PROGRAM} test --watch`,
				description: "Stay up and re-run what each save reaches",
			},
			{
				command: `${PROGRAM} test --skip-tag slow --json`,
				description: "Emit the event stream, leaving the slow ones out",
			},
			{
				command: `${PROGRAM} test --coverage-report lcov`,
				description: "Report what the tests reached, and write lcov",
			},
			{
				command: `${PROGRAM} test --update`,
				description: "Accept every snapshot this run produced",
			},
			{
				command: `${PROGRAM} test --bench`,
				description: "Measure the benchmarks against their baselines",
			},
			{
				command: `${PROGRAM} test --contracts`,
				description: "Also test what every declaration promises",
			},
			{
				command: `${PROGRAM} test --mutate src/Standings.es`,
				description: "Ask which deliberate bugs one file's tests catch",
			},
		],
	},
	{
		name: "init",
		aliases: [],
		group: "Project",
		// The summary describes the file rather than naming it, and the description
		// names it.
		summary: "Write the file a project's settings live in",
		description: [
			`Writes an ${PROJECT_FILE} into the working directory — the file ` +
				"every Essence tool reads a project's settings out of, and " +
				"whose directory IS the project: what a test run with no " +
				"arguments walks, and what the editor's Problems panel speaks " +
				"for.",
			"What it writes is a starting point rather than an inventory: the " +
				"two settings a project reaches for first, both at their " +
				"defaults, each under the sentence that says what it is for. " +
				`\`${PROGRAM} help test\` and \`${PROGRAM} help build\` document the ` +
				"rest, each beside the flag it mirrors.",
			"The file is JSON with comments and trailing commas allowed, as " +
				"tsconfig.json is, because a project file is where the reason " +
				"behind a setting gets written down.",
			`A directory that already holds an ${PROJECT_FILE} is left alone. ` +
				"One ABOVE this directory is not in the way — a project may " +
				"hold another, and a package of a monorepo that runs its own " +
				"tests is one — but the run says which file that is, because " +
				"nothing the outer one says reaches this project afterwards.",
		],
		usage: [`${PROGRAM} init`],
		options: [],
		examples: [
			{
				command: `${PROGRAM} init`,
				description: "Start a project file in this directory",
			},
		],
	},
	{
		name: "format",
		aliases: ["fmt"],
		group: "Project",
		takes: { kind: "sources", many: true },
		summary: "Format Essence sources in place",
		description: [
			"Rewrites every given source into Essence's one canonical layout: " +
				"tabs for indentation, and lines laid out to fit a fixed measure. " +
				"There is nothing to configure, so a formatted file reads the " +
				"same way for everyone who opens it.",
			"An argument may be a path, a glob, or a directory — a directory " +
				"stands for every .es file under it. A directory or a glob skips " +
				"node_modules, .git, dist, build and .claude, and what the " +
				"project's essence.json excludes; a file named on its own is " +
				"always formatted. A source that does not parse " +
				"is reported with the Diagnostic the Parser gave and left " +
				"untouched; formatting is refused rather than guessed at.",
		],
		usage: [
			`${PROGRAM} format <files...> [options]`,
			`${PROGRAM} format --check <files...>`,
			`${PROGRAM} format --diff <files...>`,
		],
		options: [
			{
				name: "check",
				type: "boolean",
				summary: "Name the files that are not formatted; write nothing",
				details:
					"Each file that would change or does not parse is named, and " +
					"the exit code is non-zero if there is one. This is the form " +
					"intended for CI checks and pre-commit hooks.",
			},
			{
				name: "diff",
				type: "boolean",
				summary: "Show what would change; write nothing",
				details:
					"In a terminal the spaces and tabs that change are drawn, and " +
					"many lines that are re-indented the same way are folded into " +
					"one. A pipe gets a plain patch, which git apply and patch " +
					"read. Alone it exits with 0. With --check the exit code says " +
					"whether every file is formatted.",
			},
			{
				name: "stdin",
				type: "boolean",
				summary: "Format standard input onto standard output",
				details:
					"One Program is read from standard input, so no file " +
					"arguments are taken. Standard output holds the formatted " +
					"source and nothing else. Combined with --check nothing is " +
					"written there, and only the verdict is reported.",
			},
			{
				name: "stdin-filepath",
				type: "string",
				placeholder: "path",
				summary: "The path standard input should be read as",
				details:
					"Some sources are only themselves at a particular path — the " +
					"standard library's declarations are — so an Editor " +
					"formatting an unsaved buffer says where that buffer lives. " +
					"Only meaningful together with --stdin.",
			},
		],
		examples: [
			{
				command: `${PROGRAM} format src/*.es`,
				description: "Format a directory of sources in place",
			},
			{
				command: `${PROGRAM} format --check src/`,
				description: "Fail if anything under src/ is unformatted",
			},
			{
				command: `${PROGRAM} format --diff src/ | git apply`,
				description:
					"Format through a patch, which can be looked at first",
			},
		],
		acceptsFilesAfterSeparator: true,
	},
	{
		name: "doctor",
		aliases: [],
		group: "Setup",
		summary: "Check that everything is ready to build",
		description: [
			"Looks at what a build depends on: the toolchain and the runtime " +
				"it runs on, the VS Code extension, the project file, the " +
				"sources, the caches and the terminal. It also builds a small " +
				"program in memory, which shows that the compiler works on " +
				"this computer.",
			"Each problem comes with what to do about it. The last line is " +
				"READY TO BUILD where a build would work, also where there " +
				"are warnings, and NOT READY TO BUILD where something would " +
				"stop it. The exit code is 1 only then.",
			"What a terminal can not do is no problem. It is listed with the " +
				"reason, such as a variable that turns it off.",
			"With --json, the report is made for a public bug report. It has " +
				"no paths, no names out of the project and no values of " +
				"variables. Nothing is sent anywhere.",
		],
		usage: [`${PROGRAM} doctor`],
		options: [],
		examples: [
			{
				command: `${PROGRAM} doctor`,
				description: "See whether this project is ready to build",
			},
			{
				command: `${PROGRAM} doctor --json`,
				description: "Write what a bug report needs",
			},
		],
	},
	{
		name: "cache",
		aliases: [],
		group: "Setup",
		rare: true,
		summary: "Show what the caches hold, or empty them",
		description: [
			"Lists every cache of the toolchain with its size, its folder and " +
				"what it is for. A variable such as `ESSENCE_CLI_CACHE` moves " +
				"one or turns it off, and the list says where one does.",
			"`clean` empties the caches named after it, or all of them. It does " +
				"not ask first: what a cache holds is made again when it is " +
				"needed, and a run that is going on is not disturbed.",
			"Two things are not made again. The last size of each output is in " +
				"`cli`, so after a clean the next build does not say how much " +
				"one grew. The reports of compiler crashes stay, unless " +
				"`crashes` is named.",
			"Only files that the toolchain wrote are deleted, told by their " +
				"names and places. Anything else in the folder of a cache " +
				"stays, and so does the folder. No link is followed.",
		],
		usage: [`${PROGRAM} cache`, `${PROGRAM} cache clean [name...]`],
		options: [],
		words: [
			{ after: [], choices: ["clean"] },
			{ after: ["clean"], choices: cacheNames, multiple: true },
		],
		examples: [
			{
				command: `${PROGRAM} cache`,
				description: "See how much space each cache takes",
			},
			{
				command: `${PROGRAM} cache clean`,
				description: "Empty every cache, and keep the crash reports",
			},
			{
				command: `${PROGRAM} cache clean results`,
				description: "Forget the results of the tests",
			},
			{
				command: `${PROGRAM} cache clean crashes`,
				description: "Delete the reports of compiler crashes",
			},
		],
	},
	{
		name: "completions",
		aliases: [],
		group: "Setup",
		rare: true,
		summary: "Print the completion script for a shell",
		description: [
			"The script makes the Tab key complete commands, options, files, the " +
				"codes of Diagnostics, and the names of tests after --filter. " +
				"The command prints it and does nothing else. What turns it on " +
				"is a line in the file that the shell reads at its start, as in " +
				"the examples. In ~/.zshrc it goes below compinit, where that " +
				"is called.",
			"The names and tags of tests are those that the last runs of " +
				`\`${PROGRAM} test\` saw in the project. Completing never ` +
				"compiles or runs anything.",
		],
		usage: [`${PROGRAM} completions <${shells.join("|")}>`],
		options: [],
		words: [{ after: [], choices: shells }],
		examples: [
			{
				command: `eval "$(${PROGRAM} completions zsh)"`,
				description: "Complete in zsh, as a line of ~/.zshrc",
			},
			{
				command: `eval "$(${PROGRAM} completions bash)"`,
				description:
					"Complete in bash, as a line of ~/.bashrc, or of " +
					"~/.bash_profile on macOS",
			},
			{
				command: `${PROGRAM} completions fish | source`,
				description:
					"Complete in fish, as a line of ~/.config/fish/config.fish",
			},
		],
	},
	{
		name: "lsp",
		aliases: [],
		group: "Editors",
		rare: true,
		summary: "Start the Essence Language Server over stdio",
		description: [
			"Serves Diagnostics, hovers, completions, definitions, references, " +
				"renames and formatting to an Editor over the Language Server " +
				"Protocol, reading requests from standard input and writing " +
				"responses to standard output.",
			"This is started by an Editor rather than by hand: it prints nothing " +
				"a person would want to read, and stays running until the Editor " +
				"closes the connection. Whatever arguments the Editor's client " +
				"passes are left for the Server to read.",
		],
		usage: [`${PROGRAM} lsp`],
		options: [],
		examples: [],
		passthrough: true,
	},
	{
		name: "dap",
		aliases: [],
		group: "Editors",
		rare: true,
		summary: "Start the Essence Debug Adapter over stdio",
		description: [
			"Serves breakpoints, stepping, call stacks, variables and " +
				"evaluation to an Editor over the Debug Adapter Protocol, " +
				"reading requests from standard input and writing responses to " +
				"standard output. Programs are compiled with this compiler " +
				"before they are launched.",
			"This is started by an Editor rather than by hand: it prints " +
				"nothing a person would want to read, and stays running until " +
				"the debug session ends.",
		],
		usage: [`${PROGRAM} dap`],
		options: [],
		examples: [],
		passthrough: true,
	},
	{
		name: "help",
		aliases: [],
		group: "Project",
		takes: { kind: "commands" },
		summary: `Show help for ${PROGRAM} or for a single command`,
		description: [
			"Prints the manual of a command: every option in full, and worked " +
				"examples. Without a name it prints the overview of all " +
				"commands.",
			"A manual is long, so on a terminal it opens in a pager. After a " +
				"command, --help prints the same manual, and -h only its " +
				"first screen: how to call the command, and a line for each " +
				"option that is used often.",
		],
		usage: [`${PROGRAM} help [command]`],
		options: [],
		examples: [
			{
				command: `${PROGRAM} help build`,
				description: "Read the manual of the build command",
			},
			{
				command: `${PROGRAM} build -h`,
				description: "See its options on one screen",
			},
		],
	},
]

export function findCommand(name: string): CommandSpec | undefined {
	return commands.find(
		(command) => command.name === name || command.aliases.includes(name),
	)
}

// The command an invocation falls back to when none is named, resolved once so
// it cannot be missing.
export const defaultCommand: CommandSpec = commands[0]

export function optionsFor(command: CommandSpec): Array<OptionSpec> {
	if (command.passthrough === true) {
		return command.options
	}

	return [...command.options, ...globalOptions]
}

export function visibleOptions(options: Array<OptionSpec>): Array<OptionSpec> {
	return options.filter((option) => option.hidden !== true)
}
