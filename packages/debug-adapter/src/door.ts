import { DEBUG_STORE } from "@essence-lang/compiler/rewriter/names"

import type { CdpConnection } from "./cdp"
import { DESCRIBE_BATCH_SOURCE, type DescribedValue } from "./render"

// What the adapter puts into the program, under the one name it adds to the
// global object. Breakpoints and evaluations call it, and it reads what a
// debuggable program keeps under `DEBUG_STORE`. See "Evaluating Essence" in
// DEVELOPMENT.md.

export const DEBUGGER_GLOBAL = "$essenceDebugger"

// A hit count: how the number of hits compares with the one given.
export type HitRule = [operator: string, count: number]

type Evaluate = (...values: Array<unknown>) => unknown
type Make = (runtime: Record<string, unknown>) => Evaluate
// The namespace of each runtime module, and the names at the top of each Module.
type Store = {
	runtime: Record<string, unknown>
	modules: Map<string, Record<string, unknown>>
}
type Installed = ((payload: string) => void) & {
	// What an evaluation reads: a name at the top of its Module, and the Function
	// its `make` answers once the runtime is there.
	read(
		own: Record<string, unknown> | null,
		name: string,
		shown: string,
	): unknown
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
	send: Installed,
	storeName: string,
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

	// Asked for at each use, since the program makes it as it starts.
	let store = () =>
		(globalThis as Record<symbol, unknown>)[Symbol.for(storeName)] as
			| Store
			| undefined

	// A provided Method may live in another Module, so the rest are asked too.
	send.read = (own, name, shown) => {
		let scope = [own, ...(store()?.modules.values() ?? [])].find(
			(each): each is Record<string, unknown> =>
				each !== null && name in each,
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
		let runtime = store()?.runtime

		if (runtime === undefined) {
			throw new Error(
				"This bundle was not built by a debug session, so only names can be evaluated in it.",
			)
		}

		return make(runtime)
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
const INSTALL_DOOR_SOURCE = `(() => {
	let name = ${JSON.stringify(DEBUGGER_GLOBAL)}
	let send = globalThis[name]

	Object.defineProperty(globalThis, name, { enumerable: false })
	;(${installDoor.toString()})(send, ${JSON.stringify(DEBUG_STORE)}, ${DESCRIBE_BATCH_SOURCE})
})()`

// The adapter's side of it.
export class Door {
	private readonly definitions = new Map<string, string>()
	// The script a page runs before its own, which holds all of this.
	private onNewDocument: string | null = null

	constructor(
		private readonly cdp: CdpConnection,
		// A page that loads anew starts without it.
		private readonly isPage = false,
	) {}

	// The binding is there from now on, so reports can be listened for.
	async install(): Promise<void> {
		await this.cdp.send("Runtime.addBinding", { name: DEBUGGER_GLOBAL })
		await this.cdp.send("Runtime.evaluate", {
			expression: INSTALL_DOOR_SOURCE,
		})

		if (this.isPage) {
			await this.cdp.send("Page.enable")
			await this.keepForNewDocuments()
		}
	}

	// What the breakpoints evaluate, each under the key its use names.
	async define(definitions: Array<[string, string]>): Promise<void> {
		for (let [key, make] of definitions) {
			this.definitions.set(key, make)
			await this.cdp.send("Runtime.evaluate", {
				expression: definitionOf(key, make),
			})
		}

		if (this.isPage && definitions.length > 0) {
			await this.keepForNewDocuments()
		}
	}

	private async keepForNewDocuments(): Promise<void> {
		let former = this.onNewDocument
		let { identifier } = await this.cdp.send<{ identifier: string }>(
			"Page.addScriptToEvaluateOnNewDocument",
			{
				source: [
					INSTALL_DOOR_SOURCE,
					...[...this.definitions].map(([key, make]) =>
						definitionOf(key, make),
					),
				].join("\n;"),
			},
		)

		this.onNewDocument = identifier

		if (former !== null) {
			await this.cdp.send("Page.removeScriptToEvaluateOnNewDocument", {
				identifier: former,
			})
		}
	}
}

function definitionOf(key: string, make: string): string {
	return `${DEBUGGER_GLOBAL}.define(${JSON.stringify(key)}, ${make})`
}
