import type { Choices, CompletedCommand, Completions } from "./completions"
import { quoted } from "./completionsForZsh"
import { QUESTION } from "./start"

// The completion script for bash, from the 3.2 of macOS on and without the package
// `bash-completion`. So it reads the line itself: 3.2 neither splits words where the
// later versions do, nor quotes what it inserts.

function valueOf(choices: Choices): string {
	return choices.kind === "words"
		? `words ${choices.words.join(" ")}`
		: choices.kind
}

function branchOf(command: CompletedCommand): string {
	let { afterSeparator, options, takes, words } = command

	return [
		`\t${[command.name, ...command.aliases].join("|")})`,
		...(takes === null
			? []
			: [
					`\t\ttakes=${quoted(valueOf(takes.choices))}`,
					...(takes.many ? ["\t\tmany=1"] : []),
				]),
		...(afterSeparator === null ? [] : [`\t\tafter=${afterSeparator}`]),
		...words.map(
			({ after, choices, multiple }) =>
				`\t\t_essence_position ${quoted(after.join(" "))} ${
					multiple === true ? "many" : "one"
				} ${choices.join(" ")}`,
		),
		...options.map(
			({ contradicts, name, repeats, short, summary, value }) =>
				`\t\t_essence_option ${name} ${short ?? "''"} ${
					repeats ? "many" : "one"
				} ${quoted(contradicts.join(" "))} ${quoted(summary)}${
					value === null ? "" : ` ${valueOf(value.choices)}`
				}`,
		),
		"\t\t;;",
	].join("\n")
}

// What the script does is the same for every table. This part reads the line, and offers
// texts and files.
const READING = `# A name, its letter, how often it can be typed, what it contradicts, its summary, and
# what its value is.
_essence_option() {
	names+=("$1") letters+=("$2") repeats+=("$3") contradicts+=("$4") summaries+=("$5")
	shift 5
	values+=("$*")
}

# The words that have to stand before, how often one can follow, and the choices.
_essence_position() {
	befores+=("$1") counts+=("$2")
	shift 2
	choices+=("$*")
}

# Splits the line up to the cursor as the shell will, and runs nothing in it. Sets the
# whole words, and of the last one its text, its open quote, and \`kept\`: the part that
# bash does not replace, since its own word starts later.
_essence_read_line() {
	local line=\${COMP_LINE:0:COMP_POINT} char next kept_at='' opened='' started='' i

	current='' quote='' redirects=''
	for (( i = 0; i < \${#line}; i++ )); do
		char=\${line:i:1}
		if [[ $quote == "'" ]]; then
			if [[ $char == "'" ]]; then quote=''; else current+=$char; fi
		elif [[ $char == '\\' ]]; then
			(( i += 1 ))
			next=\${line:i:1}
			[[ $quote == '"' && $next != ['"\\$\`'] ]] && current+=$char
			current+=$next started=1
		elif [[ $quote == '"' ]]; then
			if [[ $char == '"' ]]; then quote=''; else current+=$char; fi
		else
			case $char in
			"'"|'"')
				quote=$char opened=$current started=1
				;;
			' '|$'\\t'|$'\\n')
				if [[ -n $started ]]; then
					[[ -n $redirects ]] || typed+=("$current")
					redirects=''
				fi
				current='' started='' kept_at=''
				;;
			'<'|'>')
				[[ -z $started || $current == [0-9\\&] ]] || typed+=("$current")
				current='' started='' kept_at='' redirects=1
				;;
			*)
				current+=$char started=1
				[[ $COMP_WORDBREAKS == *"$char"* ]] && kept_at=$current
				;;
			esac
		fi
	done
	kept=$kept_at
	[[ -z $quote ]] || kept=$opened
}

# Quotes a text for where it is inserted, so that the shell reads it as it is. An
# exclamation mark is looked up in the history even between double quotes.
_essence_quote() {
	local text=$1 special=' !"#$&()*;<>?[\\]^\`{|}~'"'" char i

	[[ $quote != '"' ]] || special='"$\\\`'
	quoted=''
	for (( i = 0; i < \${#text}; i++ )); do
		char=\${text:i:1}
		if [[ $quote == "'" ]]; then
			if [[ $char == "'" ]]; then quoted+="'\\\\''"; else quoted+=$char; fi
		elif [[ $quote == '"' && $char == '!' ]]; then
			quoted+='"\\!"'
		elif [[ $special == *"$char"* ]]; then
			quoted+="\\\\$char"
		else
			quoted+=$char
		fi
	done
}

# Offers a value, where it goes on from what was typed. \`lead\` stands before every value,
# as the --color= of --color=auto does.
_essence_offer() {
	local whole=$lead$1 raw='' quoted end=' '

	[[ $whole == "$current"* && $whole == "$kept"* ]] || return 1
	# The shell expands a tilde only where it is not quoted.
	if [[ -z $kept && -n $tilde ]]; then
		raw='~/' whole=\${whole:2}
	else
		whole=\${whole:\${#kept}}
	fi
	_essence_quote "$whole"
	# bash closes an open quote itself.
	[[ -z $quote && $1 != */ || -n \${3:-} ]] || end=''
	[[ -z $quote ]] || end=''
	COMPREPLY+=("$raw$quoted$end")
	notes+=("\${2:-}")
}

# Files, read by a shell of its own, so that the options of this one stay as they are.
_essence_list_files() (
	set +f +u
	shopt -u failglob nullglob dotglob
	unset GLOBIGNORE
	for file in "$1"*; do
		[[ -e $file && $file != *[[:cntrl:]]* ]] || continue
		case \${file##*/} in .|..) continue ;; esac
		if [[ -d $file ]]; then
			printf '%s/\\n' "$file"
		elif [[ $2 == paths || $2 == sources && $file == *.es ]]; then
			printf '%s\\n' "$file"
		fi
	done
)

_essence_files() {
	local typed_path=\${current:\${#lead}} home='' file tilde=''

	if [[ -z $lead$quote && $typed_path == '~/'* ]]; then
		tilde=1 home=$HOME/
		typed_path=$home\${typed_path:2}
	fi
	while IFS= read -r file; do
		[[ -n $file ]] || continue
		# It would be read as an option.
		[[ -z $lead$separated && $file == -* ]] && continue
		[[ -z $tilde ]] || file="~/\${file:\${#home}}"
		_essence_offer "$file" ''
	done <<< "$(_essence_list_files "$typed_path" "$1")"
}`

// This one offers what the table says, and shows the summaries.
const OFFERING = `# Offers what can be a value: \`words\` with the words, or one of the kinds.
_essence_values() {
	local kind=$1 answer tilde=''

	shift
	case $kind in
	words)
		for answer in "$@"; do _essence_offer "$answer" ''; done
		;;
	sources|paths|folders)
		_essence_files "$kind"
		;;
	commands)
		_essence_commands
		;;
	tests|tags)
		[[ $kind == tests && $seen == *' exact '* ]] && kind=exact-tests
		while IFS= read -r answer; do
			# A value that starts with a dash is read as one only after an equals sign.
			[[ -z $answer || -z $lead && $answer == -* ]] && continue
			_essence_offer "$answer" '' end
		done <<< "$(_essence_ask "$kind" "\${current:\${#lead}}")"
		;;
	esac
}

# Where an option stands in the table, by its name or its letter.
_essence_find() {
	for (( found = 0; found < \${#names[@]}; found++ )); do
		[[ $1 == "--\${names[found]}" || $1 == "-\${letters[found]}" ]] && return
	done
	return 1
}

# Notes an option that was typed. \`waits\` is the kind of a value that has to follow.
_essence_note() {
	local i

	case $1 in
	--*=*)
		_essence_find "\${1%%=*}" && seen+="\${names[found]} \${contradicts[found]} "
		;;
	--*)
		if _essence_find "$1"; then
			seen+="\${names[found]} \${contradicts[found]} " waits=\${values[found]}
		fi
		;;
	*)
		for (( i = 1; i < \${#1}; i++ )); do
			_essence_find "-\${1:i:1}" || return
			seen+="\${names[found]} \${contradicts[found]} "
			if [[ -n \${values[found]} ]]; then
				(( i + 1 < \${#1} )) || waits=\${values[found]}
				return
			fi
		done
		;;
	esac
}

# Shows what each candidate is for. bash inserts only what they have in common, which
# ends before the first summary. Where it would insert a whole one, there are none.
_essence_describe() {
	local width=0 room i entry note

	(( \${#COMPREPLY[@]} > 1 )) || return
	case \${COMP_TYPE:-9} in 9|33|63|64) ;; *) return ;; esac
	if [[ -z \${COMP_TYPE:-} && $(bind -q menu-complete 2>/dev/null) == *invoked* ]]; then
		return
	fi
	for entry in "\${COMPREPLY[@]}"; do
		(( \${#entry} > width )) && width=\${#entry}
	done
	room=$(( \${COLUMNS:-80} - width - 4 ))
	(( room > 20 )) || return
	for (( i = 0; i < \${#COMPREPLY[@]}; i++ )); do
		note=\${notes[i]}
		[[ -n $note ]] || continue
		(( \${#note} > room )) && note=\${note:0:room-3}...
		printf -v entry '%-*s (%s)' "$width" "\${COMPREPLY[i]}" "$note"
		COMPREPLY[i]=$entry
	done
}`

export function bashScript(completions: Completions): string {
	let { commands, fallback, program, programs, standalone } = completions
	let branches = [
		...commands,
		...standalone.map((each) => ({
			...each.command,
			name: `:${each.program}`,
			aliases: [],
		})),
	]
	let offers = (names: Array<{ name: string; summary: string }>): string =>
		names
			.map(
				({ name, summary }) =>
					`\t_essence_offer ${name} ${quoted(summary)}`,
			)
			.join("\n")

	return `# Completes Essence's commands in bash. Printed by: essence completions bash

# Asks essence for what only the project knows. Nothing is compiled or run.
_essence_ask() {
	local program=${quoted(program)}

	[[ -x $program ]] || program=essence
	command "$program" ${QUESTION} "$@" 2>/dev/null </dev/null
}

# What each command takes. Fails for a word that is no command.
_essence_table() {
	case $1 in
${branches.map(branchOf).join("\n")}
	*)
		return 1
		;;
	esac
}

${READING}

_essence_commands() {
${offers(commands)}
	(( \${#COMPREPLY[@]} )) && return
${offers(
	commands.flatMap(({ aliases, name }) =>
		aliases.map((alias) => ({
			name: alias,
			summary: `The same as ${name}`,
		})),
	),
)}
}

${OFFERING}

_essence() {
	local IFS=$' \\t\\n'
	local typed=() current kept quote redirects lead='' separated='' tilde='' notes=()
	local names=() letters=() repeats=() contradicts=() summaries=() values=()
	local befores=() counts=() choices=() takes='' many='' after=''
	local seen=' ' waits='' found before='' arguments=0 at=0 name i word rest

	COMPREPLY=()
	_essence_read_line

	# Variables can be set in front of the program.
	while (( at + 1 < \${#typed[@]} )) && [[ \${typed[at]} == [a-zA-Z_]*=* ]]; do
		(( at += 1 ))
	done
	(( at < \${#typed[@]} )) || return 0
	name=\${typed[at]##*/}
	(( at += 1 ))

	if [[ -n $redirects ]]; then
		_essence_files paths
		return 0
	fi

	case $name in
	${standalone.map((each) => each.program).join("|")})
		_essence_table ":$name"
		;;
	*)
		if (( at == \${#typed[@]} )) && [[ $current != -* ]]; then
			_essence_commands
			(( \${#COMPREPLY[@]} )) || _essence_files sources
			_essence_describe
			return 0
		fi
		if (( at < \${#typed[@]} )) && _essence_table "\${typed[at]}"; then
			(( at += 1 ))
		else
			_essence_table ${fallback}
		fi
		;;
	esac

	for (( i = at; i < \${#typed[@]}; i++ )); do
		word=\${typed[i]}
		if [[ $word == -- ]]; then
			separated=1
			break
		elif [[ -n $waits ]]; then
			waits=''
		elif [[ $word == -?* ]]; then
			_essence_note "$word"
		else
			before+="\${before:+ }$word"
			(( arguments += 1 ))
		fi
	done

	if [[ -n $separated ]]; then
		# Nothing after -- belongs to essence.
		[[ -z $after ]] || _essence_files "$after"
	elif [[ -n $waits ]]; then
		_essence_values $waits
	elif [[ $current == --*=* ]]; then
		lead=\${current%%=*}=
		_essence_find "\${lead%=}" && _essence_values \${values[found]}
	elif [[ $current == -* ]]; then
		for (( i = 0; i < \${#names[@]}; i++ )); do
			[[ $seen == *" \${names[i]} "* && \${repeats[i]} != many ]] && continue
			_essence_offer "--\${names[i]}" "\${summaries[i]}"
			[[ -n \${letters[i]} && $current == "-\${letters[i]}" ]] &&
				_essence_offer "$current" "\${summaries[i]}"
		done
	elif [[ -n $takes ]]; then
		(( arguments == 0 )) || [[ -n $many ]] && _essence_values $takes
	else
		for (( i = 0; i < \${#befores[@]}; i++ )); do
			[[ "$before " == "\${befores[i]}\${befores[i]:+ }"* ]] || continue
			rest=\${before:\${#befores[i]}}
			[[ -z $rest || \${counts[i]} == many ]] || continue
			for word in \${choices[i]}; do
				[[ "$rest " == *" $word "* ]] || _essence_offer "$word" ''
			done
		done
	fi
	_essence_describe
	return 0
}

complete -o nospace -F _essence ${programs.join(" ")} ${standalone
		.map((each) => each.program)
		.join(" ")}`
}
