import { DEBUGGER_GLOBAL } from "@essence-lang/compiler/rewriter/names"

import { rewriteNames } from "./expressions"
import { isSingleWord } from "./names"
import { DESCRIBE_BATCH_SOURCE, type DescribedValue } from "./render"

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

// The one name this adds to the program's global object.
export const BREAKPOINT_BINDING = DEBUGGER_GLOBAL

type HitRule = [operator: string, count: number]

type Checker = ((payload: string) => void) & {
	// What a debuggable bundle hands over as it starts: the namespace of each
	// runtime module, and the names at the top of each Module.
	runtime: Record<string, unknown> | null
	modules: Map<string, Record<string, unknown>>
	adopt(runtime: Record<string, unknown>): void
	expose(module: string, scope: Record<string, unknown>): void
	plain(value: unknown): unknown
	check(
		key: string,
		hit: HitRule | null,
		condition: (() => unknown) | null,
		parts: (() => Array<string | [unknown]>) | null,
	): boolean
}

// Runs in the program, so it must stay self-contained, as the functions of
// `render.ts` do. `send` is the binding, which takes a String.
function installChecker(
	send: Checker,
	describe: (...values: Array<unknown>) => string,
): void {
	let counts = new Map<string, number>()
	let failed = new Set<string>()
	let report = (key: string, error: unknown) => {
		if (!failed.has(key)) {
			failed.add(key)
			send(JSON.stringify({ key, error: String(error) }))
		}
	}

	send.runtime = null
	send.modules = new Map()
	send.adopt = (runtime) => {
		send.runtime = runtime
	}
	send.expose = (module, scope) => {
		send.modules.set(module, scope)
	}

	// An Integer, a String and a Boolean are the JavaScript value they hold.
	send.plain = (value) => {
		if (value === null || typeof value !== "object") {
			return value
		}

		let symbol = Object.getOwnPropertySymbols(value).find(
			(candidate) => candidate.description === "$type",
		)
		let tag =
			symbol === undefined
				? null
				: (value as Record<symbol, unknown>)[symbol]

		return tag === "Integer" || tag === "String" || tag === "Boolean"
			? (value as { value: unknown }).value
			: value
	}

	let textOf = (value: unknown) => {
		let plain = send.plain(value)

		return typeof plain === "string"
			? plain
			: ((JSON.parse(describe(value)) as Array<DescribedValue>)[0]!
					.display ?? String(value))
	}
	let meets = ([operator, count]: HitRule, hits: number) => {
		switch (operator) {
			case ">":
				return hits > count
			case ">=":
				return hits >= count
			case "<":
				return hits < count
			case "<=":
				return hits <= count
			case "%":
				return hits % count === 0
			default:
				return hits === count
		}
	}

	send.check = (key, hit, condition, parts) => {
		try {
			if (condition !== null && !send.plain(condition())) {
				return false
			}

			let hits = (counts.get(key) ?? 0) + 1

			counts.set(key, hits)

			if (hit !== null && !meets(hit, hits)) {
				return false
			}

			if (parts === null) {
				return true
			}

			let text = parts()
				.map((part) =>
					typeof part === "string" ? part : textOf(part[0]),
				)
				.join("")

			send(JSON.stringify({ key, text }))
		} catch (error) {
			report(key, error)
		}

		return false
	}
}

// Tested here as a value and sent to the program as its source text.
export const INSTALL_CHECKER_SOURCE = `(() => {
	let name = ${JSON.stringify(BREAKPOINT_BINDING)}
	let send = globalThis[name]

	Object.defineProperty(globalThis, name, { enumerable: false })
	;(${installChecker.toString()})(send, ${DESCRIBE_BATCH_SOURCE})
})()`

// The condition the inspector is given, or null for a breakpoint that always
// stops. `key` names the breakpoint, and its count lives as long as its key.
export function breakpointExpression(
	key: string,
	{ condition, hitCondition, logMessage }: BreakpointRules,
	generatedName: (name: string) => string | null,
): { expression: string | null } | { problem: string } {
	let isGiven = (text: string | undefined): text is string =>
		text !== undefined && text.trim() !== ""

	if (!isGiven(condition) && !isGiven(hitCondition) && !isGiven(logMessage)) {
		return { expression: null }
	}

	let hit = isGiven(hitCondition) ? hitRuleOf(hitCondition) : null

	if (isGiven(hitCondition) && hit === null) {
		return {
			problem: `'${hitCondition}' is no hit count. Write a number, or a comparison such as '> 5' or '% 10'.`,
		}
	}

	let test = isGiven(condition) ? plainly(condition, generatedName) : null

	if (isGiven(condition) && test === null) {
		return { problem: notJavaScript(condition) }
	}

	let parts: Array<string> = []

	for (let part of isGiven(logMessage) ? logParts(logMessage) : []) {
		if (typeof part === "string") {
			parts.push(JSON.stringify(part))
			continue
		}

		// A name alone is shown as its own value is, so a Rational or a List is
		// spelled as Essence spells it.
		let value =
			(isSingleWord(part.expression)
				? generatedName(part.expression)
				: null) ?? plainly(part.expression, generatedName)

		if (value === null) {
			return { problem: notJavaScript(part.expression) }
		}

		parts.push(`[${value}]`)
	}

	let lazily = (text: string) => `() => (${text}\n)`

	return {
		expression: `${BREAKPOINT_BINDING}.check(${[
			JSON.stringify(key),
			JSON.stringify(hit),
			test === null ? "null" : lazily(test),
			isGiven(logMessage) ? lazily(`[${parts.join(", ")}]`) : "null",
		].join(", ")})`,
	}
}

function notJavaScript(text: string): string {
	return `'${text}' is no JavaScript expression. The debugger reads conditions and log messages as JavaScript.`
}

// The expression over the bundle's names, with each value read as JavaScript has
// it. One whose member is read stays as it is, so `count.value` works too.
function plainly(
	text: string,
	generatedName: (name: string) => string | null,
): string | null {
	let word = text.trim()

	// `ok?` is a name of the author's and no JavaScript.
	if (isSingleWord(word)) {
		let generated = generatedName(word)

		if (generated !== null) {
			return generated
		}
	}

	return rewriteNames(text, (name, { parent, start }) => {
		let generated = generatedName(name)
		let isValue = !(
			(parent.type === "MemberExpression" &&
				parent.object.start === start) ||
			(parent.type === "CallExpression" &&
				parent.callee.start === start) ||
			parent.type === "UpdateExpression" ||
			(parent.type === "AssignmentExpression" &&
				parent.left.start === start)
		)

		return generated === null || !isValue
			? generated
			: `${BREAKPOINT_BINDING}.plain(${generated})`
	})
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
	let quote: string | null = null

	for (let index = start; index < text.length; index++) {
		let character = text[index]!

		if (quote !== null) {
			if (character === "\\") {
				index += 1
			} else if (character === quote) {
				quote = null
			}
		} else if ("\"'`".includes(character)) {
			quote = character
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
