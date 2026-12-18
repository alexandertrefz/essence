import type {
	Choices,
	CompletedCommand,
	CompletedOption,
	Completions,
} from "./completions"
import { QUESTION } from "./start"

// The completion script for zsh. The table becomes the argument lists of `_arguments`,
// which reads options, their values and what they rule out.

// A text as one word of the script. The shell reads nothing in it.
export function quoted(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`
}

function actionOf(choices: Choices): string {
	switch (choices.kind) {
		case "words":
			return `(${choices.words.join(" ")})`
		case "sources":
			return "_essence_sources"
		case "paths":
			return "_files"
		case "folders":
			return "_files -/"
		case "tests":
			return "_essence_tests"
		case "tags":
			return "_essence_tags"
		case "commands":
			return "_essence_commands"
		case "nothing":
			// A single space offers nothing, and still says what is expected.
			return " "
	}
}

// What `_arguments` reads between brackets and colons.
function escaped(text: string): string {
	return text.replace(/[\\[\]:]/g, "\\$&")
}

// One specification for each spelling of an option.
function specificationsOf(option: CompletedOption): Array<string> {
	let spellings = [
		...(option.short === null ? [] : [`-${option.short}`]),
		`--${option.name}`,
	]
	let excluded = [
		...(option.repeats ? [] : spellings),
		...option.contradicts.map((name) => `--${name}`),
	]

	return spellings.map((spelling) => {
		let takesValue = option.value !== null
		let mark = !takesValue ? "" : spelling.startsWith("--") ? "=" : "+"

		return quoted(
			[
				excluded.length === 0 ? "" : `(${excluded.join(" ")})`,
				option.repeats ? "*" : "",
				`${spelling}${mark}[${escaped(option.summary)}]`,
				option.value === null
					? ""
					: `:${escaped(option.value.name)}:${actionOf(option.value.choices)}`,
			].join(""),
		)
	})
}

function argumentsOf({ options, takes, words }: CompletedCommand): string {
	let positions =
		takes !== null
			? [
					quoted(
						`${takes.many ? "*" : "1"}:${argumentName(takes.choices)}:${actionOf(takes.choices)}`,
					),
				]
			: words.length > 0
				? [quoted("*:word:->words")]
				: []

	return [...options.flatMap(specificationsOf), ...positions]
		.map((specification) => ` \\\n\t\t\t${specification}`)
		.join("")
}

function argumentName(choices: Choices): string {
	return choices.kind === "sources"
		? "Essence source"
		: choices.kind === "commands"
			? "command"
			: "code"
}

// The branches for a command: how its options are read, what stands after `--`, and its
// fixed words.
function branchOf(command: CompletedCommand): string {
	let lines = [
		`\t(${[command.name, ...command.aliases].join("|")})`,
		...(command.afterSeparator === null
			? ["\t\t(( after )) && return 1"]
			: [
					`\t\tif (( after )); then`,
					`\t\t\t${actionOf({ kind: command.afterSeparator })}`,
					"\t\t\treturn",
					"\t\tfi",
				]),
	]

	if (
		command.options.length === 0 &&
		command.takes === null &&
		command.words.length === 0
	) {
		return [...lines, "\t\t_message 'no arguments'", "\t\t;;"].join("\n")
	}

	lines.push(`\t\t_arguments -s -S${argumentsOf(command)} && result=0`)

	if (command.words.length > 0) {
		lines.push(
			`\t\t[[ $state == words ]] || return result`,
			...command.words.map(
				({ after, choices, multiple }) =>
					`\t\t_essence_words ${quoted(after.join(" "))} ${
						multiple === true ? "many" : "one"
					} ${choices.join(" ")} && result=0`,
			),
		)
	}

	return [...lines, "\t\t;;"].join("\n")
}

export function zshScript(completions: Completions): string {
	let { commands, fallback, program, programs, standalone } = completions
	let described = (names: Array<[string, string]>): string =>
		names
			.map(
				([name, summary]) =>
					` \\\n\t\t${quoted(`${name}:${summary.replace(/[\\:]/g, "\\$&")}`)}`,
			)
			.join("")
	// A standalone program is a command of its own here, under a name nobody types.
	let branches = [
		...commands,
		...standalone.map((each) => ({
			...each.command,
			name: `:${each.program}`,
			aliases: [],
		})),
	]
	let names = [...programs, ...standalone.map((each) => each.program)]

	return `#compdef ${names.join(" ")}
# Completes Essence's commands in zsh. Printed by: essence completions zsh

# Asks essence for what only the project knows. Nothing is compiled or run.
_essence_ask() {
	local program=${quoted(program)}

	[[ -x $program ]] || program=essence
	command $program ${QUESTION} "$@" 2>/dev/null </dev/null
}

_essence_commands() {
	local -a names=(${described(
		commands.map(({ name, summary }) => [name, summary]),
	)}
	)
	local -a aliases=(${described(
		commands.flatMap(({ aliases, name }) =>
			aliases.map((alias): [string, string] => [
				alias,
				`The same as ${name}`,
			]),
		),
	)}
	)

	_describe -t commands command names ||
		_describe -t aliases alias aliases
}

# Unlike _files, this never falls back to files of another kind.
_essence_sources() {
	local expl

	_wanted files expl 'Essence source' _path_files -g '*.es(-.) *(-/)'
}

# The answers are lines that hold no control character. compadd quotes them.
_essence_tests() {
	local question=tests
	local -a answers

	(( \${words[(I)--exact]} )) && question=exact-tests
	answers=("\${(@f)$(_essence_ask $question)}")
	_essence_answers test
}

_essence_tags() {
	local -a answers

	answers=("\${(@f)$(_essence_ask tags)}")
	_essence_answers tag
}

_essence_answers() {
	local expl

	answers=("\${(@)answers:#}")
	# A value that starts with a dash is read as one only after an equals sign.
	[[ $IPREFIX == *= ]] || answers=("\${(@)answers:#-*}")
	(( $#answers )) || return 1
	_wanted $1s expl $1 compadd -a answers ||
		_wanted $1s expl $1 compadd -M 'l:|=* r:|=*' -a answers
}

# Offers fixed words where the right ones stand before them.
_essence_words() {
	local after=$1 how=$2 expl
	local -a before=("\${(@)line[1,-2]}") rest choices
	local -a needed=(\${=after})

	shift 2
	choices=("$@")
	[[ "\${(j: :)before[1,$#needed]}" == "$after" ]] || return 1
	rest=("\${(@)before[$#needed+1,-1]}")
	rest=("\${(@)rest:#}")
	if (( $#rest )); then
		[[ $how == many && -z \${rest:|choices} ]] || return 1
		choices=("\${(@)choices:|rest}")
	fi
	_wanted words expl word compadd -a choices
}

_essence() {
	local context state state_descr line curcontext=$curcontext
	local name=\${service:t} command result=1
	local -i after=0
	typeset -A opt_args

	case $name in
	(${standalone.map((each) => each.program).join("|")})
		command=:$name
		;;
	(*)
		if (( CURRENT == 2 )) && [[ $PREFIX$SUFFIX != -* ]]; then
			_essence_commands || _essence_sources
			return
		fi
		command=\${(Q)words[2]}
		case $command in
		(${commands
			.flatMap(({ aliases, name }) => [name, ...aliases])
			.join("|")})
			shift words
			(( CURRENT-- ))
			;;
		(*)
			command=${fallback}
			;;
		esac
		;;
	esac

	curcontext=\${curcontext%:*:*}:essence-\${command#:}:
	# Nothing after -- belongs to essence.
	(( \${words[(i)--]} < CURRENT )) && after=1

	case $command in
${branches.map(branchOf).join("\n")}
	esac

	return result
}

# Loaded by a line of .zshrc, or found in a folder of fpath as a file called _essence.
if [[ \${funcstack[1]-} == _essence ]]; then
	_essence "$@"
else
	if (( ! \${+functions[compdef]} )); then
		autoload -Uz compinit && compinit -i
	fi
	compdef _essence ${names.join(" ")}
fi`
}
