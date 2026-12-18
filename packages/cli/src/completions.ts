import { readFileSync } from "node:fs"

import { optimiserPassNames } from "@essence-lang/compiler/optimiser"

import { EXIT_SUCCESS, EXIT_USAGE } from "./actions"
import { closestName, UsageError } from "./args"
import {
	type CommandSpec,
	commands,
	globalOptions,
	type OptionSpec,
	optionsFor,
	type Shell,
	shells,
	visibleOptions,
	withProgramName,
} from "./commands"
import { bashScript } from "./completionsForBash"
import { fishScript } from "./completionsForFish"
import { zshScript } from "./completionsForZsh"
import type { CLIContext } from "./context"
import { entriesFileFor, readEntries } from "./explain"
import { columns } from "./layout"
import { printUsageError } from "./usageError"

// `essence completions <shell>` prints a script that completes what the command table
// holds. Nothing about a command is written here. See "Completing in a shell" in
// DEVELOPMENT.md.

// What can stand at a place. `words` are in the script, `tests` and `tags` are asked for
// while somebody types, and the shell finds the files itself. `nothing` is a value that
// only the user knows, such as a count.
export type Choices =
	| { kind: "words"; words: ReadonlyArray<string> }
	| {
			kind:
				| "sources"
				| "paths"
				| "folders"
				| "tests"
				| "tags"
				| "commands"
				| "nothing"
	  }

export type CompletedOption = {
	name: string
	short: string | null
	summary: string
	repeats: boolean
	// The other names that no longer fit once this one was typed, such as `no-minify`.
	contradicts: Array<string>
	value: { name: string; choices: Choices } | null
}

export type CompletedCommand = {
	name: string
	aliases: Array<string>
	summary: string
	options: Array<CompletedOption>
	takes: { choices: Choices; many: boolean } | null
	words: NonNullable<CommandSpec["words"]>
	// What stands after `--`. None of it belongs to the command itself.
	afterSeparator: "paths" | "sources" | null
}

export type Completions = {
	// The program that is asked, as a whole path.
	program: string
	// The names that all the commands are completed for.
	programs: Array<string>
	commands: Array<CompletedCommand>
	// The command that a line without one runs.
	fallback: string
	// The programs that are one command alone.
	standalone: Array<{ program: string; command: CompletedCommand }>
}

// The programs of the other packages, each of which is one command under its own name.
const STANDALONE = { esfmt: "format", esls: "lsp", esdap: "dap" } as const

// What `esfmt` takes beside the options of `format`. It has no `-v`.
const STANDALONE_GLOBALS = globalOptions.flatMap((option) =>
	option.name === "help"
		? [option]
		: option.name === "version"
			? [{ ...option, short: undefined }]
			: [],
)

// The programs of this package, under both its names.
const PROGRAMS = ["essence", "esc"]

function plain(text: string): string {
	return withProgramName(text, "essence")
		.replaceAll("`", "")
		.replaceAll(" — ", ": ")
}

function choicesOf({ completes, placeholder = "" }: OptionSpec): Choices {
	if (completes === "passes") {
		return { kind: "words", words: optimiserPassNames }
	}

	if (completes === "tests" || completes === "tags") {
		return { kind: completes }
	}

	if (completes !== undefined) {
		return { kind: "words", words: completes }
	}

	if (placeholder.includes("|")) {
		return { kind: "words", words: placeholder.split("|") }
	}

	return {
		kind:
			placeholder === "path" || placeholder === "file"
				? "paths"
				: placeholder === "directory"
					? "folders"
					: "nothing",
	}
}

function completedOptions(options: Array<OptionSpec>): Array<CompletedOption> {
	let visible = visibleOptions(options)
	let names = new Set(visible.map((option) => option.name))

	return visible.map((option) => ({
		name: option.name,
		short: option.short ?? null,
		summary: plain(option.summary),
		repeats: option.multiple === true,
		contradicts: [
			`no-${option.name}`,
			option.name.replace(/^no-/, ""),
		].filter((other) => other !== option.name && names.has(other)),
		value:
			option.type === "string"
				? {
						name: option.placeholder ?? "value",
						choices: choicesOf(option),
					}
				: null,
	}))
}

function completedCommand(
	command: CommandSpec,
	codes: Array<string>,
	options: Array<OptionSpec> = optionsFor(command),
): CompletedCommand {
	let { takes } = command

	return {
		name: command.name,
		aliases: command.aliases,
		summary: plain(command.summary),
		options: completedOptions(options),
		takes:
			takes === undefined
				? null
				: {
						choices:
							takes.kind === "codes"
								? { kind: "words", words: codes }
								: { kind: takes.kind },
						many: takes.many === true,
					},
		words: command.words ?? [],
		afterSeparator:
			command.acceptsProgramArguments === true
				? "paths"
				: command.acceptsFilesAfterSeparator === true
					? "sources"
					: null,
	}
}

export function completionsFor(
	program: string,
	codes: Array<string>,
	table: Array<CommandSpec> = commands,
): Completions {
	return {
		program,
		programs: PROGRAMS,
		commands: table.map((command) => completedCommand(command, codes)),
		fallback: table[0]!.name,
		standalone: Object.entries(STANDALONE).flatMap(
			([name, commandName]) => {
				let command = table.find((each) => each.name === commandName)

				if (command === undefined) {
					return []
				}

				return [
					{
						program: name,
						command: completedCommand(command, codes, [
							...command.options,
							...(command.passthrough === true
								? []
								: STANDALONE_GLOBALS),
						]),
					},
				]
			},
		),
	}
}

const SCRIPTS: Record<Shell, (completions: Completions) => string> = {
	zsh: zshScript,
	bash: bashScript,
	fish: fishScript,
}

export function completionScript(
	shell: Shell,
	completions: Completions,
): string {
	return SCRIPTS[shell](completions)
}

// Where each shell reads a line that turns the completions on.
export function installation(
	programName: string,
	platform: string = process.platform,
): Record<Shell, { file: string; line: string }> {
	return {
		zsh: {
			file: "~/.zshrc",
			line: `eval "$(${programName} completions zsh)"`,
		},
		// The Terminal of macOS starts every shell as a login shell.
		bash: {
			file: platform === "darwin" ? "~/.bash_profile" : "~/.bashrc",
			line: `eval "$(${programName} completions bash)"`,
		},
		fish: {
			file: "~/.config/fish/config.fish",
			line: `${programName} completions fish | source`,
		},
	}
}

// How to turn the completions on, with the shell of the reader first.
export function renderInstallation(
	{ palette, programName }: Pick<CLIContext, "palette" | "programName">,
	{
		shell = process.env.SHELL ?? "",
		platform = process.platform,
	}: { shell?: string; platform?: string } = {},
): string {
	let lines = installation(programName, platform)
	let own = shells.find((name) => shell.split("/").at(-1) === name)
	let ordered = [...shells].sort(
		(left, right) => Number(right === own) - Number(left === own),
	)

	return [
		`  ${palette.strong("INSTALL")}  ${palette.context(
			"Add the line for your shell to its file, and open a new terminal.",
		)}`,
		"",
		...columns(
			ordered.map((name) => [
				`    ${palette.path(lines[name].file)}`,
				palette.typeable(lines[name].line),
			]),
			{ gap: 3 },
		),
		"",
	].join("\n")
}

// A script without the codes still completes everything else.
function readCodes(): Array<string> {
	try {
		return [
			...readEntries(
				readFileSync(entriesFileFor(import.meta.dirname), "utf8"),
			).keys(),
		]
	} catch {
		return []
	}
}

export function runCompletions(
	context: CLIContext,
	command: CommandSpec,
	requested: Array<string>,
): number {
	let [name] = requested
	let shell = shells.find((each) => each === name)

	if (shell !== undefined && requested.length === 1) {
		// The script is all that stdout gets, since the shell runs whatever is there.
		context.terminal.out(
			completionScript(
				shell,
				completionsFor(process.argv[1] ?? "", readCodes()),
			),
		)

		return EXIT_SUCCESS
	}

	if (shell !== undefined) {
		throw new UsageError(
			`${context.programName} completions takes a single shell.`,
			command,
			null,
			{ places: [{ kind: "extraFiles" }] },
		)
	}

	let closest = name === undefined ? null : closestName(name, [...shells])

	// On stderr, so that a shell never runs it by mistake.
	printUsageError(
		context,
		new UsageError(
			name === undefined
				? `${context.programName} completions needs the name of a shell.`
				: `There are no completions for the shell "${name}".`,
			command,
			name === undefined
				? null
				: (closest?.suggestion ?? "Try zsh, bash or fish."),
			name === undefined
				? {}
				: {
						places: [{ kind: "file", text: name }],
						correction: closest?.correction,
					},
		),
		context.argv,
	)

	if (!context.options.json) {
		context.terminal.err(renderInstallation(context))
	}

	return EXIT_USAGE
}
