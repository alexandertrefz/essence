import {
	commandGroups,
	type CommandSpec,
	commands,
	defaultCommand,
	globalOptions,
	optionGroups,
	type OptionSpec,
	PROGRAM,
	visibleOptions,
	withProgramName,
} from "./commands"
import { highlightJSON } from "./jsonHighlight"
import { columns, eachWord, padEnd, visibleLength, widest } from "./layout"
import { overviewSteps, renderNextSteps } from "./nextSteps"
import { shownPath } from "./paths"
import type { Palette } from "./theme"

// Help is rendered to a fixed measure rather than the terminal's width, so it
// scans well and reads the same everywhere.
const MAX_WIDTH = 88
const INDENT = "  "
const DEFINITION_GAP = 3

export type HelpContext = {
	palette: Palette
	width: number
	version: string
	programName: string
	// The project file that applies here, or null where there is none.
	projectFile: string | null
}

export function proseMeasure(context: HelpContext): number {
	return Math.max(40, Math.min(context.width, MAX_WIDTH))
}

export function wrap(text: string, width: number, indent = ""): Array<string> {
	let words = text.split(/\s+/).filter((word) => word !== "")
	let lines: Array<string> = []
	let current = indent

	for (let word of words) {
		if (current === indent) {
			current += word

			continue
		}

		if (visibleLength(current) + 1 + visibleLength(word) > width) {
			lines.push(current)
			current = indent + word

			continue
		}

		current += ` ${word}`
	}

	if (current !== indent) {
		lines.push(current)
	}

	return lines
}

function heading(context: HelpContext, text: string): string {
	return context.palette.strong(text.toUpperCase())
}

// `-o, --out <path>`, as the user types it. The two-column layout pads a missing
// short flag so long names align; the block layout does not pad.
function signature(
	option: OptionSpec,
	palette: Palette,
	padShort = true,
): string {
	let short =
		option.short === undefined
			? padShort
				? "    "
				: ""
			: `${palette.typeable(`-${option.short}`)}, `
	let name = palette.typeable(`--${option.name}`)
	let value =
		option.placeholder === undefined
			? ""
			: ` ${palette.placeholder(`<${option.placeholder}>`)}`

	return `${short}${name}${value}`
}

// A flag, such as `-h`, `--out` or the bare `--`.
const FLAG = "--?[a-z][a-z-]*|--(?![a-z-])"

// Something the reader can type, with the parts to fill in as placeholders. A
// flag in square brackets stays one to type, as in `[--stage <name>]`.
export function typed(text: string, palette: Palette): string {
	return text.replace(/<[^>]*>|\[[^\]]*\]|[^\s<[]+/g, (part) => {
		if (!/^[<[]/.test(part)) {
			return palette.typeable(part)
		}

		return part.replace(
			new RegExp(`(${FLAG})|[^\\s-]+`, "g"),
			(word, flag) =>
				flag === undefined
					? palette.placeholder(word)
					: palette.typeable(word),
		)
	})
}

// What stands out in the prose of the table: a span in backticks, a flag, which
// needs none, and a placeholder.
const INLINE = new RegExp(
	`\`([^\`]+)\`|(?<![\\w-])(?:${FLAG})|<[a-z][^<>]*>`,
	"g",
)

// Draws prose from the table. The backticks are never printed, so a pipe gets the
// words alone. `draw` styles the words between.
export function prose(
	text: string,
	context: HelpContext,
	draw: (word: string) => string = (word) => word,
): string {
	let { palette } = context
	let source = named(text, context)
	let drawn = ""
	let position = 0

	for (let { 0: whole, 1: code, index } of source.matchAll(INLINE)) {
		drawn += eachWord(source.slice(position, index), draw)
		drawn += typed(code ?? whole, palette)
		position = index + whole.length
	}

	return drawn + eachWord(source.slice(position), draw)
}

type Row = { left: string; right: string }

// The lines of each row: a name, with its wrapped explanation beside it. The
// explanations of all rows line up, and stand below the names where there is no
// room beside them.
function described(rows: Array<Row>, width: number): Array<Array<string>> {
	let leftWidth = widest(rows.map((row) => row.left))
	let rightWidth = width - leftWidth - DEFINITION_GAP

	return rows.map((row) => {
		if (rightWidth < 24) {
			return [row.left, ...wrap(row.right, width, INDENT.repeat(3))]
		}

		let [first = "", ...continuations] = wrap(row.right, rightWidth)

		return columns(
			[[row.left, first], ...continuations.map((line) => ["", line])],
			{ gap: DEFINITION_GAP, least: [leftWidth] },
		)
	})
}

function section(context: HelpContext, title: string): Array<string> {
	return ["", `${INDENT}${heading(context, title)}`, ""]
}

// The program name is substituted as each string enters the renderer, so widths
// are measured against the name the user reads.
function named(text: string, context: HelpContext): string {
	return withProgramName(text, context.programName)
}

function renderExamples(
	examples: CommandSpec["examples"],
	context: HelpContext,
): Array<string> {
	let { palette } = context
	let lines: Array<string> = []

	for (let [index, example] of examples.entries()) {
		if (index > 0) {
			lines.push("")
		}

		lines.push(
			`${INDENT}${INDENT}${palette.typeable(named(example.command, context))}`,
		)

		lines.push(
			...wrap(
				prose(example.description, context, palette.context),
				proseMeasure(context),
				INDENT.repeat(3),
			),
		)
	}

	return lines
}

// The expanded form, for command help: summary, explanation and default.
function renderDetailedOptions(
	options: Array<OptionSpec>,
	context: HelpContext,
): Array<string> {
	let { palette } = context
	let measure = proseMeasure(context)
	let lines: Array<string> = []

	for (let [index, option] of visibleOptions(options).entries()) {
		if (index > 0) {
			lines.push("")
		}

		lines.push(`${INDENT}${INDENT}${signature(option, palette, false)}`)

		lines.push(
			...wrap(prose(option.summary, context), measure, INDENT.repeat(3)),
			...wrap(
				prose(option.details ?? "", context, palette.context),
				measure,
				INDENT.repeat(3),
			),
		)

		if (option.defaultDescription !== undefined) {
			lines.push(
				`${INDENT}${INDENT}${INDENT}${palette.chrome(
					named(`Defaults to ${option.defaultDescription}.`, context),
				)}`,
			)
		}
	}

	return lines
}

// Where the text beside a label begins, and how wide it can be.
const LABEL_WIDTH = widest([...commandGroups, ...optionGroups]) + DEFINITION_GAP

function besideLabel(context: HelpContext): number {
	return proseMeasure(context) - INDENT.length - LABEL_WIDTH
}

// Lines that stand beside a label, as in `BUILD  run  Compile …`.
function labelled(
	label: string,
	lines: Array<string>,
	context: HelpContext,
): Array<string> {
	return lines.map(
		(line, index) =>
			INDENT +
			padEnd(index === 0 ? heading(context, label) : "", LABEL_WIDTH) +
			line,
	)
}

// Wraps names that can hold a space, and never breaks inside one.
function wrapNames(names: Array<string>, width: number): Array<string> {
	let lines: Array<string> = []

	for (let name of names) {
		let line = lines.at(-1)

		if (
			line === undefined ||
			visibleLength(line) + visibleLength(name) + 2 > width
		) {
			lines.push(name)
		} else {
			lines[lines.length - 1] = `${line}  ${name}`
		}
	}

	return lines
}

// The names of options alone, for the ones that get no line of their own.
function namesOf(
	options: Array<OptionSpec>,
	context: HelpContext,
): Array<string> {
	return wrapNames(
		options.map((option) =>
			signature(
				{ ...option, placeholder: undefined },
				context.palette,
				false,
			),
		),
		besideLabel(context),
	)
}

// `--minify` and `--no-minify` as the one `--[no-]minify`.
function foldTwins(options: Array<OptionSpec>): Array<OptionSpec> {
	let names = new Set(options.map((option) => option.name))

	return options
		.filter(
			({ name }) =>
				!(
					name.startsWith("no-") &&
					names.has(name.slice("no-".length))
				),
		)
		.map((option) =>
			names.has(`no-${option.name}`)
				? { ...option, name: `[no-]${option.name}` }
				: option,
		)
}

// A command's options by group. An option without one comes last, and a single
// group needs no name of its own.
function groupedOptions(
	command: CommandSpec,
): Array<{ label: string; options: Array<OptionSpec> }> {
	let options = visibleOptions(command.options)
	let groups = [...optionGroups, undefined]
		.map((group) => ({
			label: group ?? "options",
			options: options.filter((option) => option.group === group),
		}))
		.filter((group) => group.options.length > 0)

	return groups.length === 1 ? [{ label: "options", options }] : groups
}

// How to call a command, and its options: a line for each, and the rare ones by
// name.
function callingLines(
	command: CommandSpec,
	context: HelpContext,
): Array<string> {
	let { palette } = context
	let options = foldTwins(visibleOptions(command.options))
	let groups = groupedOptions({
		...command,
		options: options.filter((option) => option.rare !== true),
	})
	let rows = described(
		groups.flatMap((group) =>
			group.options.map((option) => ({
				left: signature(option, palette),
				right: prose(option.summary, context),
			})),
		),
		besideLabel(context),
	)
	let lines = [
		...labelled(
			"usage",
			command.usage.flatMap((usage) =>
				wrap(
					typed(named(usage, context), palette),
					besideLabel(context),
				).map((line, index) => (index === 0 ? "" : INDENT) + line),
			),
			context,
		),
		"",
	]

	for (let group of groups) {
		lines.push(
			...labelled(
				group.label,
				rows.splice(0, group.options.length).flat(),
				context,
			),
		)
	}

	lines.push(
		...labelled(
			"also",
			namesOf(
				options.filter((option) => option.rare === true),
				context,
			),
			context,
		),
	)

	// A passthrough Command's delegate knows nothing of `--json` or `--quiet`, so
	// the global Options are not listed.
	if (command.passthrough !== true) {
		lines.push(
			...labelled(
				"global",
				namesOf(visibleOptions(globalOptions), context),
				context,
			),
		)
	}

	return lines.at(-1) === "" ? lines.slice(0, -1) : lines
}

// The name and the summary, and the aliases where the line has room for them.
function commandTitle(
	command: CommandSpec,
	context: HelpContext,
): Array<string> {
	let { palette } = context
	let name = palette.strong(`${context.programName} ${command.name}`)
	let summary = named(command.summary, context)
	let lines = wrap(
		`${name} ${palette.context("—")} ${summary}`,
		proseMeasure(context),
		INDENT,
	)

	if (command.aliases.length === 0) {
		return lines
	}

	let aliases = palette.chrome(`alias: ${command.aliases.join(", ")}`)
	let last = lines.at(-1) ?? ""

	return visibleLength(last + aliases) + 2 > proseMeasure(context)
		? [...lines, `${INDENT}${aliases}`]
		: [...lines.slice(0, -1), `${last}  ${aliases}`]
}

// `help` and `--help` ask for everything, and `-h` for what fits one screen.
export type HelpForm = "short" | "full"

function pointer(
	command: string,
	purpose: string,
	context: HelpContext,
): string {
	let { palette } = context

	return `${INDENT}${palette.context("Run")} ${typed(
		named(command, context),
		palette,
	)} ${palette.context(purpose)}`
}

// Which project the commands run in, where nobody named any file.
function projectLine(context: HelpContext): string {
	let { palette, projectFile } = context

	return projectFile === null
		? `${INDENT}${palette.context("no project file —")} ${typed(
				named(`${PROGRAM} init`, context),
				palette,
			)} ${palette.context("writes one")}`
		: `${INDENT}${palette.context(
				`project file: ${shownPath(projectFile)}`,
			)}`
}

export function renderOverview(
	context: HelpContext,
	form: HelpForm = "full",
): string {
	let { palette } = context
	let names = columns(
		commands.map((command) => [
			palette.typeable(command.name),
			palette.chrome(command.aliases.join(", ")),
		]),
	)
	let commandRows = described(
		commands.map((command, index) => {
			let summary = named(command.summary, context)

			return {
				left: names[index],
				right:
					command === defaultCommand
						? `${summary} ${palette.chrome("(default)")}`
						: summary,
			}
		}),
		besideLabel(context),
	)
	let lines: Array<string> = []

	lines.push("")
	lines.push(
		`${INDENT}${palette.strong(context.programName)} ${palette.chrome(
			context.version,
		)} ${palette.context("— the Essence toolchain")}`,
	)
	lines.push("")
	lines.push(
		...labelled(
			"usage",
			[
				typed(
					named(`${PROGRAM} <command> [file...] [options]`, context),
					palette,
				),
				`${typed(
					named(`${PROGRAM} <file.es>`, context),
					palette,
				)}  ${palette.context(`the same as ${defaultCommand.name}`)}`,
			],
			context,
		),
	)
	lines.push("")

	let isRare = ({ rare }: CommandSpec): boolean =>
		form === "short" && rare === true

	for (let group of commandGroups) {
		let rows = commandRows.filter(
			(_, index) =>
				commands[index].group === group && !isRare(commands[index]),
		)

		lines.push(...labelled(group, rows.flat(), context))

		if (form === "full") {
			lines.push("")
		}
	}

	lines.push(
		...labelled(
			"also",
			wrapNames(
				commands
					.filter(isRare)
					.map(({ name }) => palette.typeable(name)),
				besideLabel(context),
			),
			context,
		),
		...labelled(
			"options",
			namesOf(visibleOptions(globalOptions), context),
			context,
		),
	)
	lines.push("")

	if (form === "short") {
		lines.push(
			pointer(
				`${PROGRAM} help <command>`,
				"for the manual of one.",
				context,
			),
			"",
		)

		return lines.join("\n")
	}

	lines.push(
		...renderNextSteps(
			overviewSteps(context.projectFile !== null),
			context,
		),
		"",
	)
	lines.push(
		pointer(
			`${PROGRAM} help <command>`,
			"for everything a single command can do.",
			context,
		),
		"",
		projectLine(context),
	)
	lines.push("")

	return lines.join("\n")
}

export function renderCommandHelp(
	command: CommandSpec,
	context: HelpContext,
	form: HelpForm = "full",
): string {
	let lines = [
		"",
		...commandTitle(command, context),
		"",
		...callingLines(command, context),
	]

	if (form === "short") {
		lines.push(
			"",
			pointer(
				`${PROGRAM} help ${command.name}`,
				"for the manual.",
				context,
			),
			"",
		)

		return lines.join("\n")
	}

	lines.push(...section(context, "description"))

	for (let [index, paragraph] of command.description.entries()) {
		if (index > 0) {
			lines.push("")
		}

		// An indented paragraph is an example out of the project file.
		lines.push(
			...(paragraph.startsWith(INDENT)
				? [INDENT.repeat(2) + highlightJSON(paragraph, context.palette)]
				: wrap(
						prose(paragraph, context),
						proseMeasure(context) - INDENT.length,
						INDENT.repeat(2),
					)),
		)
	}

	// In the order of the groups, as `-h` lists them.
	let specificOptions = groupedOptions(command).flatMap(
		(group) => group.options,
	)

	if (specificOptions.length > 0) {
		lines.push(...section(context, "options"))
		lines.push(...renderDetailedOptions(specificOptions, context))
	}

	if (command.passthrough !== true) {
		lines.push(...section(context, "global options"))
		lines.push(...renderDetailedOptions(globalOptions, context))
	}

	if (command.examples.length > 0) {
		lines.push(...section(context, "examples"))
		lines.push(...renderExamples(command.examples, context))
	}

	lines.push("")

	return lines.join("\n")
}

export function renderUsageLine(
	command: CommandSpec,
	context: HelpContext,
): string {
	return `${INDENT}${context.palette.context("Usage:")} ${typed(
		named(command.usage[0], context),
		context.palette,
	)}`
}
