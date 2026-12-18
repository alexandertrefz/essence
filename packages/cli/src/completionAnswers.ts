import { existsSync } from "node:fs"
import * as path from "node:path"

import { actsOnTerminal } from "@essence-lang/compiler/helpers"
import { relativeIdentityKey } from "@essence-lang/compiler/testing/identity"

import { PROJECT_FILE } from "./commands"
import { rememberedTestNames } from "./testNames"

// What a completion script asks for while somebody types. Every import here is paid for
// on each press of Tab, so this reads a few small files and loads no Compiler.

export const questions = ["tests", "exact-tests", "tags"] as const

export type Question = (typeof questions)[number]

// The nearest directory with a project file, as the Compiler's `findProjectFile`
// finds it. That module would load the whole Optimiser.
function projectRoot(from: string): string {
	for (let directory = from; ; directory = path.dirname(directory)) {
		if (existsSync(path.join(directory, PROJECT_FILE))) {
			return directory
		}

		if (directory === path.dirname(directory)) {
			return from
		}
	}
}

// The answers, each of which is one whole value. `typed` is what they have to start
// with. Where no test does, a name may start with it inside its suites, since a filter
// matches there too.
export function answersTo(
	question: Question,
	typed: string,
	directory: string,
): Array<string> {
	let entries = rememberedTestNames(projectRoot(directory))
	let tests = entries.flatMap((entry) => entry.tests)
	let fitting = (texts: Array<string>): Array<string> => [
		...new Set(
			texts.filter(
				(text) =>
					text !== "" && text.startsWith(typed) && isPrintable(text),
			),
		),
	]

	if (question === "tags") {
		return fitting(entries.flatMap((entry) => entry.tags)).sort()
	}

	if (question === "exact-tests") {
		return fitting(
			tests.map(({ row, steps }) =>
				relativeIdentityKey(
					{
						modulePath: null,
						suitePath: steps.slice(0, -1),
						name: steps.at(-1) ?? "",
					},
					row,
				),
			),
		)
	}

	let whole = fitting(tests.map(({ steps }) => steps.join("/")))

	return whole.length > 0
		? whole
		: fitting(tests.map(({ steps }) => steps.at(-1) ?? ""))
}

// An answer is a line of its own, and a shell shows it as it is. So a name with a line
// break or another character that acts on a terminal is never offered.
function isPrintable(text: string): boolean {
	return ![...text].some((character) =>
		actsOnTerminal(character.codePointAt(0)!),
	)
}

// Prints the answers, and nothing at all where anything goes wrong.
export function answer([question, typed = ""]: Array<string>): void {
	let known = questions.find((each) => each === question)

	if (known === undefined) {
		return
	}

	try {
		let answers = answersTo(known, typed, process.cwd())

		process.stdout.on("error", () => {})
		process.stdout.write(answers.map((text) => `${text}\n`).join(""))
	} catch {
		// A shell that gets no answer offers nothing.
	}
}
