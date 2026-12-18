import { actsOnTerminal } from "../helpers/terminalText"

// A text as one word of a command, for a reader who copies it into a shell.

// What no shell reads as anything but itself.
const PLAIN = /^[\w@+:,./-]+$/

// What still means something between double quotes. `!` does where a person types,
// since an interactive shell looks it up in the history.
const READ_IN_DOUBLE_QUOTES = /["$`\\!]/

// Double quotes where they are enough, since they read the same in most shells.
export function shellWord(text: string): string {
	if (PLAIN.test(text)) {
		return text
	}

	if ([...text].some(isInvisible)) {
		return `$'${[...text].map(escaped).join("")}'`
	}

	return READ_IN_DOUBLE_QUOTES.test(text)
		? `'${text.replaceAll("'", "'\\''")}'`
		: `"${text}"`
}

function isInvisible(character: string): boolean {
	return actsOnTerminal(character.codePointAt(0) ?? 0)
}

// The bytes in octal, since older shells do not know `\u`.
function escaped(character: string): string {
	if (character === "'" || character === "\\") {
		return `\\${character}`
	}

	return isInvisible(character)
		? [...new TextEncoder().encode(character)]
				.map((byte) => `\\${byte.toString(8).padStart(3, "0")}`)
				.join("")
		: character
}
