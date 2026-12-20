import type { common } from "@essence-lang/interfaces"

import type { LinkedModule } from "../modules/index"
import { optimise, type OptimiserOptions } from "../optimiser/index"
import { printType } from "../printType"
import { simplify } from "../simplifier/index"
import { isTypeRecord } from "../types/index"
import { generateModules } from "./emit"

// What one stage makes of one Module, for `essence dump` and for an editor that
// shows it beside the source.

// In pipeline order.
export const compileStages = [
	"parsed",
	"typed",
	"simplified",
	"optimised",
	"javascript",
] as const

export type CompileStage = (typeof compileStages)[number]

type StageRequest = {
	// Every Module the entry reaches, in the order their bodies run.
	modules: Array<LinkedModule>
	entryPath: string
	sourceFileName: string
	optimisation?: OptimiserOptions
}

// The stages past validation, through the emitter's own hooks, so each is
// what a build makes of the entry.
export async function laterStage(
	stage: Exclude<CompileStage, "parsed" | "typed">,
	{ modules, entryPath, sourceFileName, optimisation }: StageRequest,
): Promise<string> {
	let entry = modules.find(
		(module) => module.module.filePath === entryPath,
	)!.program
	let seen: Partial<Record<CompileStage, unknown>> = {}
	let sources = await generateModules(
		{
			modules: modules.map((module) => ({
				filePath: module.module.filePath,
				program: module.program,
				sourceText: module.module.sourceText,
			})),
			entryPath,
			sourceFileName,
			outputFileName: sourceFileName.replace(/\.es$/, ".js"),
			optimisation,
		},
		{
			simplify: (program, options) => {
				let simplified = simplify(program, options)

				if (program === entry) {
					seen.simplified = simplified
				}

				return simplified
			},
			optimise: (program, options) => {
				let optimised = optimise(program, options)

				if (program === seen.simplified) {
					seen.optimised = optimised
				}

				return optimised
			},
		},
	)

	return stage === "javascript"
		? (sources.sources.get(sources.entry) ?? "")
		: stageJSON(seen[stage])
}

// A stage's tree as JSON a reader can scan. Each Type is spelled as it would
// be written, each Position is `line:column-line:column`, and a cycle is cut
// where it closes.
export function stageJSON(root: unknown): string {
	let ancestors = new Set<object>()

	let plain = (value: unknown): unknown => {
		if (typeof value === "bigint") {
			return value.toString()
		}

		if (typeof value !== "object" || value === null) {
			return value
		}

		if (ancestors.has(value)) {
			return "[cycle]"
		}

		let spelled = spelledLeaf(value)

		if (spelled !== null) {
			return spelled
		}

		ancestors.add(value)

		try {
			if (Array.isArray(value) || value instanceof Set) {
				return [...value].map(plain)
			}

			let entries =
				value instanceof Map
					? [...value].map(([key, entry]) => [String(key), entry])
					: Object.entries(value)

			return Object.fromEntries(
				entries.map(([key, entry]) => [key, plain(entry)]),
			)
		} finally {
			ancestors.delete(value)
		}
	}

	return JSON.stringify(plain(root), null, 2)
}

// A Type or a Position, spelled in one line, or null for anything else.
function spelledLeaf(value: object): string | null {
	let record = value as Record<string, unknown>

	if (isPosition(record)) {
		let { start, end } = record

		return `${start.line}:${start.column}-${end.line}:${end.column}`
	}

	if (!isTypeRecord(record)) {
		return null
	}

	// A Protocol is not a Type, and is only ever named.
	return record["kind"] === "Protocol"
		? `protocol ${String(record["name"])}`
		: printType(record as common.Type)
}

function isPosition(record: Record<string, unknown>): record is {
	start: { line: number; column: number }
	end: { line: number; column: number }
} {
	let isPoint = (point: unknown): boolean =>
		typeof point === "object" &&
		point !== null &&
		typeof (point as { line?: unknown }).line === "number" &&
		typeof (point as { column?: unknown }).column === "number"

	return (
		Object.keys(record).length === 2 &&
		isPoint(record["start"]) &&
		isPoint(record["end"])
	)
}
