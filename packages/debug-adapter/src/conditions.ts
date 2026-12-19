import { DEBUGGER_GLOBAL, type HitRule } from "./door"
import type { Evaluation } from "./evaluation"

// Breakpoints that decide for themselves whether to stop: by a condition, by how
// often they were reached, or never, where they only log. See "Breakpoints that
// decide" in DEVELOPMENT.md.

export type BreakpointRules = {
	condition?: string
	hitCondition?: string
	logMessage?: string
}

// What the program sends back through the binding.
export type BreakpointReport = { key: string; text?: string; error?: string }

// What a breakpoint asks of its expressions. A value to show may be a name
// alone, which is read as it is. A condition is always compiled, so its Type is
// known.
export type Evaluate = (
	text: string,
	use: "condition" | "shown",
) => Promise<{ name: string } | Evaluation | { problem: string }>

// The condition the inspector is given, or null for a breakpoint that always
// stops. `key` names the breakpoint, and its count lives as long as its key.
// `definitions` go to the program first, each under the key its use names.
export async function breakpointExpression(
	key: string,
	{ condition, hitCondition, logMessage }: BreakpointRules,
	evaluate: Evaluate,
): Promise<
	| { expression: string | null; definitions: Array<[string, string]> }
	| { problem: string }
> {
	let isGiven = (text: string | undefined): text is string =>
		text !== undefined && text.trim() !== ""
	let definitions: Array<[string, string]> = []

	if (!isGiven(condition) && !isGiven(hitCondition) && !isGiven(logMessage)) {
		return { expression: null, definitions }
	}

	let hit = isGiven(hitCondition) ? hitRuleOf(hitCondition) : null

	if (isGiven(hitCondition) && hit === null) {
		return {
			problem: `'${hitCondition}' is no hit count. Write a number, or a comparison such as '> 5' or '% 10'.`,
		}
	}

	// The JavaScript that reads an expression's value at the breakpoint.
	let use = (evaluated: { name: string } | Evaluation): string => {
		if ("name" in evaluated) {
			return evaluated.name
		}

		let own = `${key} ${definitions.length}`

		definitions.push([own, evaluated.make])

		return `${DEBUGGER_GLOBAL}.defined(${JSON.stringify(own)})(${evaluated.arguments.join(", ")})`
	}
	let test: string | null = null

	if (isGiven(condition)) {
		let evaluated = await evaluate(condition, "condition")

		if ("problem" in evaluated) {
			return evaluated
		}

		if (!("name" in evaluated) && !evaluated.isBoolean) {
			return {
				problem: `A condition is a Boolean, and '${condition}' is of Type '${evaluated.type}'.`,
			}
		}

		test = use(evaluated)
	}

	let parts: Array<string> = []

	for (let part of isGiven(logMessage) ? logParts(logMessage) : []) {
		if (typeof part === "string") {
			parts.push(JSON.stringify(part))
			continue
		}

		let evaluated = await evaluate(part.expression, "shown")

		if ("problem" in evaluated) {
			return evaluated
		}

		parts.push(`[${use(evaluated)}]`)
	}

	let lazily = (text: string) => `() => (${text})`

	return {
		definitions,
		expression: `${DEBUGGER_GLOBAL}.check(${[
			JSON.stringify(key),
			JSON.stringify(hit),
			test === null ? "null" : lazily(test),
			isGiven(logMessage) ? lazily(`[${parts.join(", ")}]`) : "null",
		].join(", ")})`,
	}
}

// As the JavaScript debugger reads one: a number alone means exactly that hit.
function hitRuleOf(text: string): HitRule | null {
	let match = /^(>|>=|={1,3}|<|<=|%)?\s*(\d+)$/.exec(text.trim())

	return match === null ? null : [match[1] ?? "=", Number(match[2])]
}

// The text of a log message and the expressions between its braces. A brace
// behind a `\` is text, and so is one that nothing closes.
export function logParts(
	message: string,
): Array<string | { expression: string }> {
	let parts: Array<string | { expression: string }> = []
	let text = ""

	for (let index = 0; index < message.length; index++) {
		let character = message[index]!

		if (
			character === "\\" &&
			(message[index + 1] === "{" || message[index + 1] === "}")
		) {
			text += message[index + 1]
			index += 1
			continue
		}

		let end = character === "{" ? closingBrace(message, index) : null
		let expression =
			end === null ? "" : message.slice(index + 1, end).trim()

		if (end === null || expression === "") {
			text += character
			continue
		}

		if (text !== "") {
			parts.push(text)
			text = ""
		}

		parts.push({ expression })
		index = end
	}

	return text === "" ? parts : [...parts, text]
}

// Where the brace at `start` closes, past the braces and quotes inside it.
function closingBrace(text: string, start: number): number | null {
	let depth = 0
	let isQuoted = false

	for (let index = start; index < text.length; index++) {
		let character = text[index]!

		if (isQuoted) {
			if (character === "\\") {
				index += 1
			} else if (character === '"') {
				isQuoted = false
			}
		} else if (character === '"') {
			isQuoted = true
		} else if (character === "{") {
			depth += 1
		} else if (character === "}") {
			depth -= 1

			if (depth === 0) {
				return index
			}
		}
	}

	return null
}
