import * as path from "node:path"

import type { DebugProtocol } from "@vscode/debugprotocol"

import { planBreakpoint, statementAt } from "./breakpoints"
import type { CdpConnection } from "./cdp"
import { breakpointExpression, type BreakpointRules } from "./conditions"
import type { Door } from "./door"
import type { Evaluation } from "./evaluation"
import type { GeneratedPosition, OriginalPosition } from "./maps"
import {
	addressKey,
	type Script,
	type ScriptPlace,
	type Scripts,
} from "./scripts"

// The breakpoints a client asked for, and the ones V8 was given for them. See
// "The scripts of a program" in DEVELOPMENT.md.

type Requested = {
	// What the client was told, and is told again once a later script takes it.
	answer: DebugProtocol.Breakpoint
	rules: BreakpointRules
	placesIn: (script: Script) => Array<Planned>
	answerFor: (
		planned: { line: number },
		original: OriginalPosition | null,
	) => Partial<DebugProtocol.Breakpoint>
	// The scripts it was looked for in, by address.
	asked: Set<string>
	// The CDP breakpoints that stand for it.
	identifiers: Array<string>
}

type Planned =
	| { position: GeneratedPosition; line: number }
	| { problem: string }

export type Program = {
	cdp: CdpConnection
	scripts: Scripts
	door: Door
}

export type BreakpointHost = {
	evaluated: (
		text: string,
		place: ScriptPlace,
		use: "condition" | "shown",
	) => Promise<{ name: string } | Evaluation | { problem: string }>
	// How the client spells the path of a source.
	spell: (source: string) => string
	// What to say of a file that no script was made from.
	missingFile: () => string
}

export class ClientBreakpoints {
	private readonly lines = new Map<string, Array<Requested>>()
	private functions: Array<Requested> = []
	private count = 0

	// How many of the client's breakpoints each CDP breakpoint stands for, where
	// more than one does.
	private readonly shared = new Map<string, number>()

	// The breakpoints without rules, by their CDP breakpoint. V8 takes one
	// breakpoint for each place, so a function's and a line's may be the same.
	private readonly plain = new Map<
		string,
		{ place: string; original: OriginalPosition | null }
	>()

	// Where each breakpoint that reports something stands, by its key.
	private readonly reporting = new Map<string, OriginalPosition>()

	// Requests and arriving scripts change the same breakpoints, one at a time.
	private last: Promise<unknown> = Promise.resolve()

	constructor(
		private readonly program: Program,
		private readonly host: BreakpointHost,
	) {}

	// DAP replaces the breakpoints of a file as a whole.
	setLines(
		clientPath: string,
		requested: Array<DebugProtocol.SourceBreakpoint>,
	): Promise<Array<DebugProtocol.Breakpoint>> {
		return this.inOrder(async () => {
			await this.remove(this.lines.get(clientPath) ?? [])

			let all = requested.map((each) =>
				this.lineBreakpoint(clientPath, each),
			)

			this.lines.set(clientPath, all)

			return this.answersOf(all)
		})
	}

	setFunctions(
		requested: Array<DebugProtocol.FunctionBreakpoint>,
	): Promise<Array<DebugProtocol.Breakpoint>> {
		return this.inOrder(async () => {
			await this.remove(this.functions)
			this.functions = requested.map((each) =>
				this.functionBreakpoint(each),
			)

			return this.answersOf(this.functions)
		})
	}

	// Looks for the place of every breakpoint in a script the program has just
	// read. Answers the ones the client has to hear of.
	addScript(script: Script): Promise<Array<DebugProtocol.Breakpoint>> {
		return this.inOrder(async () => {
			let changed: Array<DebugProtocol.Breakpoint> = []

			for (let each of [...this.lines.values()].flat()) {
				if (await this.placeIn(script, each)) {
					changed.push(each.answer)
				}
			}

			for (let each of this.functions) {
				if (await this.placeIn(script, each)) {
					changed.push(each.answer)
				}
			}

			return changed
		})
	}

	// Whether a CDP breakpoint stands for a function's alone.
	isFunctions(identifier: string): boolean {
		return this.functions.some(({ identifiers }) =>
			identifiers.includes(identifier),
		)
	}

	placeOfReport(key: string): OriginalPosition | null {
		return this.reporting.get(key) ?? null
	}

	private async inOrder<Answer>(work: () => Promise<Answer>) {
		let mine = this.last.then(work)

		this.last = mine.catch(() => {})

		return mine
	}

	private lineBreakpoint(
		clientPath: string,
		{ line, column, ...rules }: DebugProtocol.SourceBreakpoint,
	): Requested {
		return {
			answer: {
				id: ++this.count,
				verified: false,
				line,
				message: this.host.missingFile(),
			},
			rules,
			asked: new Set(),
			identifiers: [],
			placesIn: (script) => {
				let source = script.map?.sourceFor(clientPath) ?? null

				if (source === null) {
					return []
				}

				let plan = planBreakpoint(script.map!, source, line)

				if ("problem" in plan) {
					return [plan]
				}

				return [
					{
						line: plan.line,
						position:
							(column === undefined
								? null
								: statementAt(script, source, line, column)) ??
							plan.generated,
					},
				]
			},
			// A column in the answer makes the client draw it inside the line, so
			// only one that was asked for has one.
			answerFor: (planned, original) => ({
				line: original?.line ?? planned.line,
				...(column === undefined || original === null
					? {}
					: { column: original.column + 1 }),
			}),
		}
	}

	private functionBreakpoint({
		name,
		...rules
	}: DebugProtocol.FunctionBreakpoint): Requested {
		return {
			answer: {
				id: ++this.count,
				verified: false,
				message: `no function the program uses is called '${name}'`,
			},
			rules,
			asked: new Set(),
			identifiers: [],
			// An overload set, or Methods of one name, are one breakpoint here.
			placesIn: (script) =>
				(script.bundle?.functionEntries(name) ?? []).map(
					(position) => ({
						position,
						line:
							script.map?.originalPositionFor(position)?.line ??
							0,
					}),
				),
			answerFor: ({ line }, original) => ({
				line: original?.line ?? line,
				...(original === null
					? {}
					: {
							source: {
								name: path.basename(original.source),
								path: this.host.spell(original.source),
							},
						}),
			}),
		}
	}

	private async answersOf(
		all: Array<Requested>,
	): Promise<Array<DebugProtocol.Breakpoint>> {
		for (let each of all) {
			// The newest comes last, so its answer is the one that stays.
			for (let script of [...this.program.scripts].toReversed()) {
				await this.placeIn(script, each)
			}
		}

		return all.map(({ answer }) => answer)
	}

	// Sets a breakpoint wherever it belongs in one script. Answers whether that
	// changed what the client knows.
	private async placeIn(
		script: Script,
		requested: Requested,
	): Promise<boolean> {
		let key = addressKey(script)

		if (requested.asked.has(key)) {
			return false
		}

		requested.asked.add(key)

		let before = requested.answer
		let answer: DebugProtocol.Breakpoint | null = null

		for (let planned of requested.placesIn(script)) {
			let placed =
				"problem" in planned
					? planned
					: await this.place(
							{ script, position: planned.position },
							requested.rules,
						)

			if ("problem" in placed) {
				// An older copy that took it counts for more.
				if (!requested.answer.verified) {
					requested.answer = {
						...requested.answer,
						message: placed.problem,
					}
				}
			} else if ("line" in planned) {
				requested.identifiers.push(placed.identifier)
				answer ??= {
					id: before.id,
					verified: true,
					...requested.answerFor(planned, placed.original),
				}
			}
		}

		requested.answer = answer ?? requested.answer

		return JSON.stringify(requested.answer) !== JSON.stringify(before)
	}

	private async remove(all: Array<Requested>): Promise<void> {
		for (let breakpointId of all.flatMap((each) => each.identifiers)) {
			let others = (this.shared.get(breakpointId) ?? 1) - 1

			if (others > 0) {
				this.shared.set(breakpointId, others)
				continue
			}

			this.shared.delete(breakpointId)
			this.plain.delete(breakpointId)
			await this.program.cdp
				.send("Debugger.removeBreakpoint", { breakpointId })
				.catch(() => {})
		}
	}

	// Sets one breakpoint at a place of a script, which the script's map put there.
	private async place(
		scriptPlace: ScriptPlace,
		{ condition, hitCondition, logMessage }: BreakpointRules,
	): Promise<
		| { identifier: string; original: OriginalPosition | null }
		| { problem: string }
	> {
		let { cdp, door } = this.program
		let { script, position } = scriptPlace

		// The same breakpoint keeps its key, and so its hit count, when the client
		// sends a file's breakpoints again.
		let rules = { condition, hitCondition, logMessage }
		let key = JSON.stringify([addressKey(script), position, rules])
		let checked = await breakpointExpression(key, rules, (text, use) =>
			this.host.evaluated(text, scriptPlace, use),
		)

		if ("problem" in checked) {
			return checked
		}

		await door.define(checked.definitions)

		let place = `${addressKey(script)}:${position.line}:${position.column}`
		let standing = [...this.plain].find(([, each]) => each.place === place)

		if (standing !== undefined && checked.expression === null) {
			let [identifier, { original }] = standing

			this.shared.set(identifier, (this.shared.get(identifier) ?? 1) + 1)

			return { identifier, original }
		}

		try {
			let { breakpointId, locations } = await cdp.send<{
				breakpointId: string
				locations: Array<{ lineNumber: number; columnNumber?: number }>
			}>("Debugger.setBreakpointByUrl", {
				...script.address,
				lineNumber: position.line,
				columnNumber: position.column,
				condition: checked.expression ?? undefined,
			})

			// V8 may slide the breakpoint to the nearest breakable position, so
			// that position's source line is reported.
			let [actual] = locations
			let original =
				script.map?.originalPositionFor(
					actual === undefined
						? position
						: {
								line: actual.lineNumber,
								column: actual.columnNumber ?? 0,
							},
				) ?? null

			if (original !== null) {
				this.reporting.set(key, original)
			}

			if (checked.expression === null) {
				this.plain.set(breakpointId, { place, original })
			}

			return { identifier: breakpointId, original }
		} catch (error) {
			return {
				problem: error instanceof Error ? error.message : String(error),
			}
		}
	}
}
