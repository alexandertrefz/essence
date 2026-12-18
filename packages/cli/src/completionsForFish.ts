import type { Choices, CompletedCommand, Completions } from "./completions"
import { QUESTION } from "./start"

// The completion script for fish. Each `complete` line has the condition under which its
// candidate fits. fish itself quotes what it inserts.

// Between single quotes, fish reads only a backslash and the quote itself.
function quoted(text: string): string {
	return `'${text.replace(/[\\']/g, "\\$&")}'`
}

// The arguments of `complete` that say what can stand at a place.
function offering(choices: Choices): string {
	switch (choices.kind) {
		case "words":
			return `-f -a ${quoted(choices.words.join(" "))}`
		case "paths":
			return "-F"
		default:
			return `-f -a ${quoted(`(__essence_${choices.kind})`)}`
	}
}

function linesFor(program: string, command: CompletedCommand): Array<string> {
	let names = [command.name, ...command.aliases].join(" ")
	let complete = (condition: string, rest: string): string =>
		`complete -c ${program} -n ${quoted(condition)} ${rest}`
	let { afterSeparator, options, takes, words } = command

	return [
		...options.map((option) => {
			// What can no longer be typed once it stands on the line.
			let spellings = option.repeats
				? []
				: [
						`--${option.name}`,
						...(option.short === null ? [] : [`-${option.short}`]),
					]
			let excluded = [
				...spellings,
				...option.contradicts.map((name) => `--${name}`),
			]

			return complete(
				[
					`__essence_in ${names}`,
					...(excluded.length === 0
						? []
						: [`__essence_without ${excluded.join(" ")}`]),
				].join("; and "),
				[
					...(option.short === null ? [] : [`-s ${option.short}`]),
					`-l ${option.name}`,
					option.value === null
						? "-f"
						: option.value.choices.kind === "nothing"
							? "-x"
							: `-r ${offering(option.value.choices)}`,
					`-d ${quoted(option.summary)}`,
				].join(" "),
			)
		}),
		...(takes === null
			? []
			: [
					complete(
						takes.many
							? `__essence_in ${names}`
							: `__essence_in ${names}; and __essence_after ''`,
						offering(takes.choices),
					),
				]),
		...words.map(({ after, choices, multiple }) =>
			complete(
				`__essence_in ${names}; and __essence_after ${[
					`"${after.join(" ")}"`,
					...(multiple === true ? choices : []),
				].join(" ")}`,
				`-f -a ${quoted(choices.join(" "))}`,
			),
		),
		...(afterSeparator === null
			? []
			: [
					complete(
						`__essence_behind ${names}`,
						offering({ kind: afterSeparator }),
					),
				]),
	]
}

export function fishScript(completions: Completions): string {
	let { commands, fallback, program, programs, standalone } = completions
	let names = [...programs, ...standalone.map((each) => each.program)]
	let valued = commands
		.flatMap(({ options }) => options)
		.filter(({ value }) => value !== null)
	let longs = [...new Set(valued.map(({ name }) => `--${name}`))]
	let letters = [...new Set(valued.flatMap(({ short }) => short ?? []))]
	let described = (names: Array<[string, string]>): string =>
		names
			.map(
				([name, summary]) =>
					`\tprintf '%s\\t%s\\n' ${name} ${quoted(summary)}`,
			)
			.join("\n")

	return `# Completes Essence's commands in fish. Printed by: essence completions fish

# Asks essence for what only the project knows. Nothing is compiled or run.
function __essence_ask
	set -l program ${quoted(program)}
	test -x $program; or set program essence
	command $program ${QUESTION} $argv 2>/dev/null </dev/null
end

# The words before the cursor, from the program on. Variables can be set in front of it.
function __essence_line
	set -l is_program 0
	for word in (commandline -opc)
		if test $is_program = 1; or not string match -qr '^\\w+=' -- $word
			set is_program 1
			printf '%s\\n' $word
		end
	end
end

function __essence_typed
	set -l typed (__essence_line)
	set -e typed[1]
	for word in $typed
		printf '%s\\n' $word
	end
end

# The name of the command that is typed, or of the one that a line without one runs. A
# program that is one command alone has a name with a colon.
function __essence_command
	set -l typed (__essence_line)
	set -l program (string replace -r '.*/' '' -- $typed[1])
	switch $program
		case ${standalone.map((each) => each.program).join(" ")}
			echo ":$program"
			return
	end
	set -e typed[1]
	switch "$typed[1]"
		case ${commands.flatMap(({ aliases, name }) => [name, ...aliases]).join(" ")}
			echo $typed[1]
		case '*'
			echo ${fallback}
	end
end

# Whether the cursor is in one of these commands, and not behind --.
function __essence_in
	set -l typed (__essence_typed)
	contains -- -- $typed; and return 1
	contains -- (__essence_command) $argv; or return 1
	# The first word can still become the name of a command.
	test (count $typed) -gt 0; or string match -q ':*' -- $argv[1]; or string match -q -- '-*' (commandline -ct)
end

function __essence_behind
	contains -- -- (__essence_typed); and contains -- (__essence_command) $argv
end

# Whether the last word is an option that waits for its value.
function __essence_waits
	set -l typed (__essence_typed)
	test (count $typed) -gt 0; or return 1
	contains -- $typed[-1] ${longs.join(" ")}
	or string match -qr '^-[^-]*[${letters.join("")}]$' -- $typed[-1]
end

# Whether none of these options was typed. One that waits for its value still counts as
# not typed, since fish asks this before it completes the value.
function __essence_without
	set -l typed (__essence_typed)
	__essence_waits; and set -e typed[-1]
	for word in $typed
		for option in $argv
			switch $word
				case $option "$option=*"
					return 1
				case '--*'
				case '-*'
					string match -qr '^-[^-]$' -- $option
					and string match -q -- "*"(string sub -s 2 -- $option)"*" $word
					and return 1
			end
		end
	end
	return 0
end

# The arguments of the command, without its options and their values.
function __essence_arguments
	set -l typed (__essence_typed)
	set -l waits 0
	if test "$typed[1]" = (__essence_command)
		set -e typed[1]
	end
	for word in $typed
		if test $waits = 1
			set waits 0
		else if contains -- $word ${[...longs, ...letters.map((letter) => `-${letter}`)].join(" ")}
			set waits 1
		else if not string match -q -- '-*' $word
			printf '%s\\n' $word
		end
	end
end

# Whether the arguments are these words, and then only some of the others given here.
function __essence_after
	set -l typed (__essence_arguments)
	set -l wanted (string split -n ' ' -- $argv[1])
	set -e argv[1]
	for word in $wanted
		test "$typed[1]" = "$word"; or return 1
		set -e typed[1]
	end
	for word in $typed
		contains -- $word $argv; or return 1
	end
	return 0
end

function __essence_tests
	if contains -- --exact (__essence_typed)
		__essence_ask exact-tests
	else
		__essence_ask tests
	end
end

function __essence_tags
	__essence_ask tags
end

function __essence_sources
	__fish_complete_path (commandline -ct) | string match -r '^[^\\t]*(?:/|\\.es)(?:\\t.*)?$'
end

function __essence_folders
	__fish_complete_directories (commandline -ct)
end

function __essence_commands
${described(commands.map(({ name, summary }) => [name, summary]))}
end

function __essence_aliases
${described(
	commands.flatMap(({ aliases, name }) =>
		aliases.map((alias): [string, string] => [
			alias,
			`The same as ${name}`,
		]),
	),
)}
end

# The first word: a command, else an alias, else a file.
function __essence_first
	set -l start (commandline -ct)
	for offer in __essence_commands __essence_aliases
		set -l found ($offer | string match -- "$start*")
		if test (count $found) -gt 0
			printf '%s\\n' $found
			return
		end
	end
	__essence_sources
end

function __essence_is_first
	test (count (__essence_typed)) -eq 0; and not string match -q -- '-*' (commandline -ct)
end

# What an earlier load has set goes first.
${names.map((name) => `complete -c ${name} -e`).join("\n")}
${names.map((name) => `complete -c ${name} -f`).join("\n")}
${programs
	.flatMap((name) => [
		`complete -c ${name} -n __essence_is_first -f -a '(__essence_first)'`,
		...commands.flatMap((command) => linesFor(name, command)),
	])
	.join("\n")}
${standalone
	.flatMap(({ command, program: name }) =>
		linesFor(name, { ...command, name: `:${name}`, aliases: [] }),
	)
	.join("\n")}`
}
