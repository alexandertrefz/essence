import type { common, parser } from "@essence-lang/interfaces"

import { type GenericBindings } from "../types/substitution"
import type { HeldLiteralReports } from "./contextualParameters"
import type { Enrichment } from "./enrichment"

// What an Invocation's candidate decided about the Nodes that read their
// position, held until the call keeps that candidate. See "Probe recordings" in
// DEVELOPMENT.md.

// One kind of Node a probe records a decision for. A record goes into the
// innermost running probe, or straight into the committed records where no
// probe runs, and a lookup reads innermost first.
export class ProbeTable<Node extends object, Value> {
	private readonly committed = new WeakMap<Node, Value>()

	record(node: Node, value: Value): void {
		let innermost = runningProbes.at(-1)

		if (innermost === undefined) {
			this.committed.set(node, value)
		} else {
			innermost.layerOf(this).set(node, value)
		}
	}

	lookup(node: Node): Value | undefined {
		for (let index = runningProbes.length - 1; index >= 0; index--) {
			let value = runningProbes[index].recorded(this, node)

			if (value !== undefined) {
				return value
			}
		}

		return this.committed.get(node)
	}
}

// What one probe recorded: a layer per table, and the decisions written onto
// Argument Nodes. A decision is held as the work to do, since the Node belongs to
// the typer of the Invocation being probed. See `decideWrittenArguments`.
export class ProbeRecording {
	private readonly layers = new Map<
		ProbeTable<object, unknown>,
		Map<object, unknown>
	>()
	readonly decided: Array<() => void> = []

	layerOf<Node extends object, Value>(
		table: ProbeTable<Node, Value>,
	): Map<Node, Value> {
		let key = table as unknown as ProbeTable<object, unknown>
		let layer = this.layers.get(key) ?? new Map<object, unknown>()

		this.layers.set(key, layer)

		return layer as Map<Node, Value>
	}

	recorded<Node extends object, Value>(
		table: ProbeTable<Node, Value>,
		node: Node,
	): Value | undefined {
		let layer = this.layers.get(
			table as unknown as ProbeTable<object, unknown>,
		)

		return layer?.get(node) as Value | undefined
	}

	// Records everything again, into the enclosing probe or the committed
	// records.
	commit(): void {
		for (let [table, layer] of this.layers) {
			for (let [node, value] of layer) {
				table.record(node, value)
			}
		}

		for (let decide of this.decided) {
			recordDecidedArgument(decide)
		}
	}

	copy(): ProbeRecording {
		let copy = new ProbeRecording()

		for (let [table, layer] of this.layers) {
			copy.layers.set(table, new Map(layer))
		}

		copy.decided.push(...this.decided)

		return copy
	}
}

// The recordings of the probes running, innermost last.
let runningProbes: Array<ProbeRecording> = []

// How many probes enclose the work running now.
export function probeDepth(): number {
	return runningProbes.length
}

// Runs `work` under a recording of its own, which nothing keeps unless the
// caller commits it.
export function speculatively<Result>(work: () => Result): {
	result: Result
	recording: ProbeRecording
} {
	let recording = new ProbeRecording()

	runningProbes.push(recording)

	try {
		return { result: work(), recording }
	} finally {
		runningProbes.pop()
	}
}

// Runs `work` and drops whatever it recorded.
export function discardingRecordings<Result>(work: () => Result): Result {
	return speculatively(work).result
}

// Runs `work` as a question only: what it recorded and what it reported are
// both dropped.
export function silently<Result>(
	enrichment: Enrichment,
	work: (trial: Enrichment) => Result,
): Result {
	return discardingRecordings(() => work(enrichment.trial()))
}

// Keeps what a probe recorded. Nothing for an undefined recording.
export function commitRecording(recording: ProbeRecording | undefined): void {
	recording?.commit()
}

// Runs `work` under a copy of `recording`, as a dispatch branch does for its
// copy of a literal. What the copy's body records is dropped with it.
export function underRecording<Result>(
	recording: ProbeRecording,
	work: () => Result,
): Result {
	runningProbes.push(recording.copy())

	try {
		return work()
	} finally {
		runningProbes.pop()
	}
}

// The same rail for a decision written onto an Argument Node.
export function recordDecidedArgument(decide: () => void): void {
	let innermost = runningProbes.at(-1)

	if (innermost === undefined) {
		decide()
	} else {
		innermost.decided.push(decide)
	}
}

// The candidates of one call, each read under a recording of its own. Every
// path through the call settles it once. Where literal reports are held, they
// are released then too.
export class CandidateProbes {
	private last: ProbeRecording | undefined

	constructor(private readonly literalReports: HeldLiteralReports | null) {}

	probe<Result>(work: () => Result): {
		result: Result
		recording: ProbeRecording
	} {
		let literalReports = this.literalReports
		let probed = speculatively(() =>
			literalReports === null ? work() : literalReports.during(work),
		)

		this.last = probed.recording

		return probed
	}

	// Keeps the winner's recording. Where none won, the last probe's stands in,
	// which keeps a literal from also reporting its Parameters as uninferable.
	// A winner reads its literals again, so held literal reports stand only
	// where none won.
	settle(winner: ProbeRecording | null): void {
		this.literalReports?.release(winner === null)
		commitRecording(winner ?? this.last)
	}

	// Leaves the call to a resolution that probes it afresh: the held literal
	// reports stand, and no recording is kept.
	handOff(): void {
		this.literalReports?.release(true)
	}

	// Leaves the call to dispatch branches, which read the literals again and
	// keep their own recordings: the held literal reports are dropped.
	dispatched(): void {
		this.literalReports?.release(false)
	}
}

// What a contextually typed Function literal resolved to, and the position and
// bindings it was resolved against. `expectedType` is null for a literal no call
// matched.
export type RecordedContextualFunctionType = {
	resolved: common.FunctionType
	expectedType: common.FunctionType | null
	bindings: GenericBindings | null
	// The return Type the Parameter declared, its Type Parameters left open.
	declaredReturn: common.Type | null
}

// The Parameter Type an Argument was matched against, for a prefixed Case
// construction that reads its Type Arguments off it, as in `take(Holder#Bare)`.
// It is kept with the call's bindings.
export type RecordedCaseValueContext = {
	expectedType: common.Type
	bindings: GenericBindings | null
}

export const contextualFunctionTypes = new ProbeTable<
	parser.FunctionDefinitionNode,
	RecordedContextualFunctionType
>()

export const contextualCaseValueTypes = new ProbeTable<
	parser.CaseValueNode,
	RecordedCaseValueContext
>()

// The position a written container was matched against, where a literal
// inside it reads its position, kept as a Case construction's is.
export const contextualContainerTypes = new ProbeTable<
	parser.ExpressionNode,
	RecordedCaseValueContext
>()

// The position a member path was matched against, kept as a Case
// construction's is.
export const contextualMemberPathTypes = new ProbeTable<
	parser.MemberPathNode,
	RecordedCaseValueContext
>()
