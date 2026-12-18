import {
	type CommandSpec,
	commands,
	findCommand,
	globalOptions,
	type OptionSpec,
	PROGRAM,
	visibleOptions,
	withProgramName,
} from "./commands"
import { columns, visibleLength, widest } from "./layout"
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

// A list of names, each with its wrapped explanation beside it.
function definitions(
	rows: Array<{ left: string; right: string }>,
	context: HelpContext,
): Array<string> {
	let leftWidth = widest(rows.map((row) => row.left)) + DEFINITION_GAP
	let rightWidth = proseMeasure(context) - INDENT.length * 2 - leftWidth

	return columns(
		rows.flatMap((row) => {
			let [first = "", ...continuations] =
				rightWidth < 24 ? [row.right] : wrap(row.right, rightWidth)

			return [
				[row.left, first],
				...continuations.map((continuation) => ["", continuation]),
			]
		}),
		{ gap: DEFINITION_GAP },
	).map((line) => `${INDENT}${INDENT}${line}`)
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

		for (let line of wrap(
			named(example.description, context),
			proseMeasure(context) - INDENT.length * 3,
		)) {
			lines.push(`${INDENT}${INDENT}${INDENT}${palette.context(line)}`)
		}
	}

	return lines
}

// The compact form, for reference lists: only the summary.
function renderCompactOptions(
	options: Array<OptionSpec>,
	context: HelpContext,
): Array<string> {
	return definitions(
		visibleOptions(options).map((option) => ({
			left: signature(option, context.palette),
			right: named(option.summary, context),
		})),
		context,
	)
}

// The expanded form, for command help: summary, explanation and default.
function renderDetailedOptions(
	options: Array<OptionSpec>,
	context: HelpContext,
): Array<string> {
	let { palette } = context
	let width = proseMeasure(context) - INDENT.length * 3
	let lines: Array<string> = []

	for (let [index, option] of visibleOptions(options).entries()) {
		if (index > 0) {
			lines.push("")
		}

		lines.push(`${INDENT}${INDENT}${signature(option, palette, false)}`)

		for (let line of wrap(named(option.summary, context), width)) {
			lines.push(`${INDENT}${INDENT}${INDENT}${line}`)
		}

		if (option.details !== undefined) {
			for (let line of wrap(named(option.details, context), width)) {
				lines.push(
					`${INDENT}${INDENT}${INDENT}${palette.context(line)}`,
				)
			}
		}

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

export function renderOverview(context: HelpContext): string {
	let { palette } = context
	let lines: Array<string> = []

	lines.push("")
	lines.push(
		`${INDENT}${palette.strong(context.programName)} ${palette.chrome(
			context.version,
		)} ${palette.context("— the Essence toolchain")}`,
	)

	lines.push(...section(context, "usage"))
	lines.push(
		...definitions(
			[
				{
					left: palette.typeable(
						named(
							`${PROGRAM} <command> [file...] [options]`,
							context,
						),
					),
					right: "",
				},
				{
					left: palette.typeable(
						named(`${PROGRAM} <file.es>`, context),
					),
					right: palette.context(
						named(`same as: ${PROGRAM} build <file.es>`, context),
					),
				},
			],
			context,
		),
	)

	lines.push(...section(context, "commands"))
	lines.push(
		...definitions(
			commands.map((command) => ({
				left: palette.typeable(command.name),
				right:
					command.name === "build"
						? `${named(command.summary, context)} ${palette.chrome(
								"(default)",
							)}`
						: named(command.summary, context),
			})),
			context,
		),
	)

	let buildCommand = findCommand("build")

	lines.push(...section(context, "common options"))
	lines.push(
		...renderCompactOptions(
			[...(buildCommand?.options ?? []), ...globalOptions],
			context,
		),
	)

	lines.push(...section(context, "examples"))
	lines.push(
		...renderExamples(
			[
				...(buildCommand?.examples.slice(0, 2) ?? []),
				{
					command: `${PROGRAM} run HelloWorld.es`,
					description: "Compile and execute in one step",
				},
				{
					command: `${PROGRAM} watch src/*.es`,
					description: "Rebuild automatically on every save",
				},
				{
					command: `${PROGRAM} format src/*.es`,
					description: "Format a directory of sources in place",
				},
			],
			context,
		),
	)

	lines.push("")
	lines.push(
		`${INDENT}${palette.context("Run")} ${palette.typeable(
			named(`${PROGRAM} help <command>`, context),
		)} ${palette.context("for everything a single command can do.")}`,
	)
	lines.push(
		`${INDENT}${palette.context("Run")} ${palette.typeable(
			named(`${PROGRAM} explain <code>`, context),
		)} ${palette.context("for what the code of a Diagnostic means.")}`,
	)
	lines.push("")

	return lines.join("\n")
}

export function renderCommandHelp(
	command: CommandSpec,
	context: HelpContext,
): string {
	let { palette } = context
	let width = proseMeasure(context) - INDENT.length * 2
	let lines: Array<string> = []

	lines.push("")
	lines.push(
		`${INDENT}${palette.strong(
			`${context.programName} ${command.name}`,
		)} ${palette.context("—")} ${named(command.summary, context)}`,
	)

	if (command.aliases.length > 0) {
		lines.push(
			`${INDENT}${palette.chrome(`alias: ${command.aliases.join(", ")}`)}`,
		)
	}

	lines.push(...section(context, "usage"))

	for (let usage of command.usage) {
		lines.push(
			`${INDENT}${INDENT}${palette.typeable(named(usage, context))}`,
		)
	}

	lines.push(...section(context, "description"))

	for (let [index, paragraph] of command.description.entries()) {
		if (index > 0) {
			lines.push("")
		}

		for (let line of wrap(
			named(paragraph, context),
			width - INDENT.length,
		)) {
			lines.push(`${INDENT}${INDENT}${line}`)
		}
	}

	let specificOptions = visibleOptions(command.options)

	if (specificOptions.length > 0) {
		lines.push(...section(context, "options"))
		lines.push(...renderDetailedOptions(specificOptions, context))
	}

	// A passthrough Command's delegate knows nothing of `--json` or `--quiet`, so
	// the global Options are not listed.
	if (command.passthrough !== true) {
		lines.push(...section(context, "global options"))
		lines.push(...renderCompactOptions(globalOptions, context))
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
	return `${INDENT}${context.palette.context("Usage:")} ${context.palette.typeable(
		named(command.usage[0], context),
	)}`
}
