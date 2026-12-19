import { DEBUGGER_GLOBAL } from "@essence-lang/compiler/rewriter/names"

import { DESCRIBE_BATCH_SOURCE, type DescribedValue } from "./render"

// What the adapter puts into the program, under the one name it adds to the
// global object. A debuggable bundle hands its runtime and names to it, and
// breakpoints and evaluations call it. See "Evaluating Essence" in
// DEVELOPMENT.md.

export { DEBUGGER_GLOBAL }

// A hit count: how the number of hits compares with the one given.
export type HitRule = [operator: string, count: number]

type Evaluate = (...values: Array<unknown>) => unknown
type Make = (runtime: Record<string, unknown>) => Evaluate
type Door = ((payload: string) => void) & {
	// What a debuggable bundle hands over as it starts: the namespace of each
	// runtime module, and the names at the top of each Module.
	runtime: Record<string, unknown> | null
	modules: Map<string, Record<string, unknown>>
	adopt(runtime: Record<string, unknown>): void
	expose(module: string, scope: Record<string, unknown>): void
	// What an evaluation reads: a name at the top of a Module, and the Function
	// its `make` answers once the runtime is there.
	read(module: string, name: string, shown: string): unknown
	start(make: Make): Evaluate
	// The evaluations of the breakpoints, each made on its first use.
	define(key: string, make: Make): void
	defined(key: string): Evaluate
	check(
		key: string,
		hit: HitRule | null,
		condition: (() => unknown) | null,
		parts: (() => Array<string | [unknown]>) | null,
	): boolean
}

// Runs in the program, so it must stay self-contained, as the functions of
// `render.ts` do. `send` is the binding, which takes a String.
function installDoor(
	send: Door,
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

	send.read = (module, name, shown) => {
		let scope = [send.modules.get(module), ...send.modules.values()].find(
			(each) => each !== undefined && name in each,
		)

		// What the compiler emits reads a few globals of JavaScript, too.
		if (scope === undefined && name in globalThis) {
			return (globalThis as Record<string, unknown>)[name]
		}

		if (scope === undefined) {
			throw new ReferenceError(`'${shown}' can not be read here.`)
		}

		if (scope[name] === undefined) {
			throw new ReferenceError(`'${shown}' has no value yet.`)
		}

		return scope[name]
	}
	send.start = (make) => {
		if (send.runtime === null) {
			throw new Error(
				"This bundle was not built by a debug session, so only names can be evaluated in it.",
			)
		}

		return make(send.runtime)
	}

	let makes = new Map<string, Make>()
	let made = new Map<string, Evaluate>()

	send.define = (key, make) => {
		makes.set(key, make)
	}
	send.defined = (key) => {
		let evaluate = made.get(key) ?? send.start(makes.get(key)!)

		made.set(key, evaluate)

		return evaluate
	}

	// The JavaScript value in a String or a Boolean.
	let plain = (value: unknown) =>
		value !== null && typeof value === "object" && "value" in value
			? value.value
			: value

	let textOf = (value: unknown) => {
		let text = plain(value)

		return typeof text === "string"
			? text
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
			if (condition !== null && plain(condition()) !== true) {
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
export const INSTALL_DOOR_SOURCE = `(() => {
	let name = ${JSON.stringify(DEBUGGER_GLOBAL)}
	let send = globalThis[name]

	Object.defineProperty(globalThis, name, { enumerable: false })
	;(${installDoor.toString()})(send, ${DESCRIBE_BATCH_SOURCE})
})()`
